<script setup lang="ts">
/**
 * 内容分析（PRD §6.3-3）
 * 分类占比 + 关键词词云 + 深度/答案长度分布
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { rpc } from '@/utils/messaging/client';
import type { ContentStats, DocIssueReport } from '@/utils/shared/api-types';
import { describeError, toApiError } from '@/utils/shared/errors';
import type { ApiError, SiteKey } from '@/utils/shared/types';
import { siteDisplayName } from '@/utils/shared/constants';
import DonutChart from '@/components/charts/DonutChart.vue';
import BarChart from '@/components/charts/BarChart.vue';
import WordCloud from '@/components/charts/WordCloud.vue';
import EmptyState from '@/components/base/EmptyState.vue';
import SchemeSwitcher from '@/components/domain/SchemeSwitcher.vue';
import { useSchemeStore } from '@/stores/scheme';
import { useUiStore } from '@/stores/ui';

const scheme = useSchemeStore();
const ui = useUiStore();
const router = useRouter();

const data = ref<ContentStats | null>(null);
const loading = ref(false);
const error = ref<ApiError | null>(null);
const rebuilding = ref(false);

async function load(rebuild = false) {
  if (!scheme.activeId) return;
  loading.value = true;
  error.value = null;
  try {
    data.value = await rpc('stats.content', { schemeId: scheme.activeId, rebuildKeywords: rebuild });
  } catch (e) {
    error.value = toApiError(e);
  } finally {
    loading.value = false;
    rebuilding.value = false;
  }
}

onMounted(async () => {
  if (!scheme.loaded) await scheme.load();
  await load();
  await loadAudit();
});

watch(
  () => scheme.activeId,
  () => void load(),
);

async function rebuild() {
  rebuilding.value = true;
  await load(true);
  if (!error.value) ui.showToast('关键词已重建');
}

function onKeyword(term: string) {
  void navigator.clipboard?.writeText(term);
  ui.showToast(`已复制「${term}」`);
}

const cats = computed(() => data.value?.categories ?? []);
const keywords = computed(() => data.value?.keywords ?? []);
const depths = computed(() => data.value?.depthByCategory ?? []);
const platforms = computed(() => data.value?.answerLenBySite ?? []);
const catTotal = computed(() => cats.value.reduce((a, c) => a + c.count, 0));
const donutItems = computed(() => cats.value.map((c) => ({ label: c.name, value: c.count, color: c.color })));
const depthBars = computed(() =>
  depths.value.map((d) => ({ label: d.name, value: Math.round(d.avgTurns * 10) / 10 })),
);
const platformBars = computed(() => platforms.value.map((p) => ({ label: p.name, value: p.avgChars })));
const depthHeight = computed(() => Math.max(150, depthBars.value.length * 30 + 30));
const platformHeight = computed(() => Math.max(150, platformBars.value.length * 30 + 30));

/* ──────────────────── 文档体检：残缺 / 重复 ──────────────────── */

const audit = ref<DocIssueReport | null>(null);
const auditing = ref(false);
const resolving = ref<'' | 'keep' | 'delete' | 'unkeep'>('');
const picked = ref<string[]>([]);

async function loadAudit(refresh = false) {
  auditing.value = true;
  try {
    // 体检要读全部会话 + 少量消息（母子校验），大库可能超过默认 10s
    audit.value = await rpc(
      'docs.audit',
      refresh ? { refresh: true } : {},
      { timeoutMs: 30_000 },
    );
    // 报告换了，旧的选择可能已不存在：直接清空，避免「删了个空」
    picked.value = picked.value.filter((id) =>
      audit.value!.incomplete.some((d) => d.id === id) ||
      audit.value!.duplicateGroups.some((g) => g.items.some((d) => d.id === id)),
    );
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    auditing.value = false;
  }
}

function toggleDoc(id: string) {
  const i = picked.value.indexOf(id);
  if (i >= 0) picked.value.splice(i, 1);
  else picked.value.push(id);
}

function pickAllDocs() {
  const ids = [
    ...(audit.value?.incomplete ?? []).map((d) => d.id),
    ...(audit.value?.duplicateGroups ?? []).flatMap((g) => g.items.map((d) => d.id)),
  ];
  picked.value = [...new Set(ids)];
}

async function resolveDocs(action: 'keep' | 'delete') {
  if (!picked.value.length || resolving.value) return;
  const n = picked.value.length;
  if (
    action === 'delete' &&
    !window.confirm(
      `删除 ${n} 篇文档？会同时删除库内会话与磁盘上对应的 md 文件，不可恢复。\n（只想稍后再看请选「批量保留」）`,
    )
  ) {
    return;
  }
  resolving.value = action;
  try {
    const res = await rpc('docs.resolve', { ids: [...picked.value], action });
    if (action === 'delete') {
      ui.showToast(`已删除 ${res.deleted} 篇${res.fileErrors ? `，${res.fileErrors} 个文件删除失败` : ''}`);
      await load();
    } else {
      ui.showToast(`已保留 ${res.kept} 篇，之后不再提示`);
    }
    picked.value = [];
    await loadAudit(true);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    resolving.value = '';
  }
}

const siteName = (s: SiteKey) => siteDisplayName(s);

/** 误点「保留」后能撤回：把所有保留决定清掉，文档重新进入体检 */
async function unkeepAll() {
  if (resolving.value) return;
  if (!window.confirm('把这些文档重新纳入体检范围？（只清「保留」标记，不删任何东西）')) return;
  resolving.value = 'unkeep';
  try {
    const res = await rpc('docs.resolve', { ids: [], action: 'unkeep' });
    ui.showToast(`已恢复 ${res.kept} 篇到体检范围`);
    await loadAudit(true);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    resolving.value = '';
  }
}

const threshold = computed(() => audit.value?.threshold ?? 100);
const issueTotal = computed(
  () => (audit.value?.incompleteCount ?? 0) + (audit.value?.duplicateCount ?? 0),
);

/** 页面右上角「刷新」：统计与文档体检一起重算 */
async function refreshAll() {
  await Promise.all([load(), loadAudit(true)]);
}

/** 去文档库看这篇的内容：删除前先看一眼，避免误删 */
function inspectDoc(id: string) {
  void router.push({ path: '/library', query: { conv: id } });
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>内容分析</h1>
        <div class="sub">分类口径随当前方案变化</div>
      </div>
      <div class="row">
        <SchemeSwitcher />
        <button class="btn" :disabled="loading || auditing" @click="refreshAll">
          {{ loading || auditing ? '统计中…' : '刷新' }}
        </button>
      </div>
    </div>

    <div v-if="error" class="card error-text" style="margin-bottom: 12px">{{ describeError(error) }}</div>

    <div class="card" style="margin-bottom: 12px">
      <div class="card-title">
        <h2>文档体检</h2>
        <div class="row">
          <span class="small muted">
            ≤ {{ threshold }} 字记为异常 · 重复按「内容一致 / 标题相同 / 母子关系」识别
          </span>
          <button class="btn btn-sm" :disabled="auditing" @click="loadAudit(true)">
            {{ auditing ? '扫描中…' : '重新扫描' }}
          </button>
        </div>
      </div>

      <div class="doc-summary">
        <span class="badge danger">异常 {{ audit?.incompleteCount ?? 0 }}</span>
        <span class="badge warn">重复 {{ audit?.duplicateCount ?? 0 }}</span>
        <span class="badge">已保留 {{ audit?.keptCount ?? 0 }}</span>
        <button
          v-if="audit?.keptCount"
          class="btn btn-sm btn-ghost"
          :disabled="!!resolving"
          title="清掉「保留」标记，把这些文档重新纳入体检"
          @click="unkeepAll"
        >
          {{ resolving === 'unkeep' ? '恢复中…' : '恢复已保留' }}
        </button>
        <span class="small muted">
          共体检 {{ audit?.scanned ?? 0 }} 篇{{ audit?.cached ? ' · 缓存结果' : '' }}
        </span>
        <span style="flex: 1" />
        <span class="small muted">已选 {{ picked.length }}</span>
        <button class="btn btn-sm" :disabled="!issueTotal" @click="pickAllDocs">全选</button>
        <button class="btn btn-sm" :disabled="!picked.length" @click="picked = []">清空</button>
        <button
          class="btn btn-sm"
          :disabled="!picked.length || !!resolving"
          title="不删除，只是以后体检不再提示"
          @click="resolveDocs('keep')"
        >
          {{ resolving === 'keep' ? '保留中…' : '批量保留' }}
        </button>
        <button
          class="btn btn-sm btn-danger"
          :disabled="!picked.length || !!resolving"
          @click="resolveDocs('delete')"
        >
          {{ resolving === 'delete' ? '删除中…' : '批量删除' }}
        </button>
      </div>

      <div class="grid grid-2" style="align-items: start">
        <div>
          <div class="section-title">
            异常文档
            <span class="small muted">（字数太少，多半是采集时页面没渲染出来）</span>
          </div>
          <div v-if="audit?.incomplete.length" class="scroll doc-list">
            <label v-for="d in audit.incomplete" :key="d.id" class="doc-row">
              <input
                type="checkbox"
                :checked="picked.includes(d.id)"
                style="width: auto; flex: 0 0 auto"
                @change="toggleDoc(d.id)"
              />
              <div class="doc-main">
                <div class="doc-title">{{ d.title }}</div>
                <div class="small muted">
                  {{ siteName(d.site) }} · {{ d.charCount }} 字 · {{ d.messageCount }} 条 ·
                  {{ d.exported ? '已落盘' : '未落盘' }}
                </div>
              </div>
              <button class="btn btn-sm btn-ghost" @click.prevent.stop="inspectDoc(d.id)">查看</button>
              <span class="badge danger">异常</span>
            </label>
          </div>
          <EmptyState v-else icon="✓" text="没有异常文档" hint="字数都在阈值以上" />
        </div>

        <div>
          <div class="section-title">
            重复文档
            <span class="small muted">（同一篇对话的副本，或一篇被另一篇完整包含）</span>
          </div>
          <div v-if="audit?.duplicateGroups.length" class="scroll doc-list">
            <div v-for="g in audit.duplicateGroups" :key="g.key" class="dup-group">
              <div class="dup-head small">
                <span class="badge warn">{{ g.kind === 'parentChild' ? '母子' : g.kind === 'identical' ? '同内容' : '同标题' }}</span>
                {{ g.label }}
              </div>
              <label v-for="d in g.items" :key="d.id" class="doc-row">
                <input
                  type="checkbox"
                  :checked="picked.includes(d.id)"
                  style="width: auto; flex: 0 0 auto"
                  @change="toggleDoc(d.id)"
                />
                <div class="doc-main">
                  <div class="doc-title">{{ d.title }}</div>
                  <div class="small muted">
                    {{ siteName(d.site) }} · {{ d.charCount }} 字 · {{ d.messageCount }} 条 ·
                    {{ d.exported ? '已落盘' : '未落盘' }}
                  </div>
                </div>
                <button class="btn btn-sm btn-ghost" @click.prevent.stop="inspectDoc(d.id)">查看</button>
                <span v-if="d.role" class="badge" :class="d.role === '子' ? 'warn' : ''">{{ d.role }}</span>
              </label>
            </div>
          </div>
          <EmptyState v-else icon="✓" text="没有重复文档" hint="内容、标题与母子关系都没撞上" />
        </div>
      </div>

      <p class="small muted" style="margin: 10px 0 0">
        「保留」只记一个决定，不删文件也不改内容：之后体检和文档库都不再把它当问题文档。
        删除会同时删掉库内会话与磁盘上对应的 md，无法恢复。
      </p>
    </div>

    <div class="grid grid-2" style="align-items: start">
      <div class="card">
        <div class="card-title">
          <h2>分类占比</h2>
          <span class="small muted">过细分类会被标记</span>
        </div>
        <DonutChart v-if="donutItems.length" :items="donutItems" :height="270" :center-label="`${catTotal}`" />
        <EmptyState v-else icon="▦" text="当前方案还没有分类" hint="去「分类管理」新建，或用 AI 建议分类" />
      </div>

      <div class="card">
        <div class="card-title">
          <h2>分类明细</h2>
          <span v-if="data?.keywordsSource === 'cache'" class="badge">关键词缓存</span>
        </div>
        <table v-if="cats.length">
          <thead>
            <tr>
              <th>分类</th>
              <th style="text-align: right">会话</th>
              <th style="text-align: right">占比</th>
              <th style="text-align: right">标记</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in cats" :key="c.id">
              <td>
                <span class="dot" :style="{ background: c.color, marginRight: '6px' }" />{{ c.name }}
              </td>
              <td style="text-align: right">{{ c.count }}</td>
              <td style="text-align: right">{{ c.pct.toFixed(1) }}%</td>
              <td style="text-align: right">
                <span v-if="c.overSplit" class="badge warn">过细</span>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState v-else icon="◌" text="暂无分类数据" />
      </div>
    </div>

    <div class="card" style="margin-top: 12px">
      <div class="card-title">
        <h2>高频关键词</h2>
        <div class="row">
          <span class="small muted">TF-IDF · {{ keywords.length }} 个词 · 点击复制</span>
          <button class="btn btn-sm" :disabled="rebuilding" @click="rebuild">
            {{ rebuilding ? '重建中…' : '重建' }}
          </button>
        </div>
      </div>
      <WordCloud v-if="keywords.length" :items="keywords" @select="onKeyword" />
      <EmptyState v-else icon="✦" text="暂无关键词" hint="采集到 5 条以上会话后自动计算，也可点「重建」" />
    </div>

    <div class="grid grid-2" style="margin-top: 12px; align-items: start">
      <div class="card">
        <div class="card-title"><h2>各分类平均轮次</h2></div>
        <BarChart v-if="depthBars.length" horizontal :height="depthHeight" :items="depthBars" />
        <EmptyState v-else icon="◌" text="暂无数据" />
      </div>
      <div class="card">
        <div class="card-title">
          <h2>各平台答案长度</h2>
          <span class="small muted">按会话所属平台聚合 · 平均字符数</span>
        </div>
        <BarChart v-if="platformBars.length" horizontal :height="platformHeight" :items="platformBars" />
        <EmptyState v-else icon="◌" text="还没有会话数据" hint="抓取任意平台后这里会按平台对比答案长度" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.doc-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.doc-list {
  max-height: 320px;
}
.doc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 4px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
}
.doc-row:last-child {
  border-bottom: none;
}
.doc-main {
  flex: 1;
  min-width: 0;
}
.doc-title {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dup-group {
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 6px 8px;
  margin-bottom: 8px;
}
.dup-group:last-child {
  margin-bottom: 0;
}
.dup-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 4px;
  border-bottom: 1px dashed var(--border);
  margin-bottom: 2px;
}
</style>

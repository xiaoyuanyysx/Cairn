<script setup lang="ts">
/**
 * AI 沉淀（PRD §6.3-6）
 * 意图闸门 → 提问 / 摘要 / 待办
 *
 * 分类相关（批量分类、分类建议、分类任务进度）统一在「分类管理」里，见 Classify.vue。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { rpc } from '@/utils/messaging/client';
import type { ActionItemRow, AskResult, IntentResult } from '@/utils/shared/api-types';
import type { AiJob, AskRecord, ConversationSummary } from '@/utils/shared/types';
import { describeError } from '@/utils/shared/errors';
import EmptyState from '@/components/base/EmptyState.vue';
import ConvRow from '@/components/domain/ConvRow.vue';
import { useJobStore } from '@/stores/job';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { dateTimeMinute } from '@/utils/shared/util';

const ui = useUiStore();
const job = useJobStore();
const settings = useSettingsStore();

const query = ref('');
const intent = ref<IntentResult | null>(null);
const asking = ref(false);
const answer = ref<AskResult | null>(null);

const convs = ref<ConversationSummary[]>([]);
const picked = ref<string[]>([]);
const items = ref<ActionItemRow[]>([]);
const busy = ref('');
const jobs = ref<AiJob[]>([]);

/* 提问记录：每次问答都会落一条 askLog + 一篇本地会话，这里只读快照 */
const history = ref<AskRecord[]>([]);
const historyTotal = ref(0);
const expanded = ref('');

const aiReady = computed(() => {
  const s = settings.settings;
  return Boolean(s?.ai.providers.some((p) => p.hasKey) || s?.ai.providers.some((p) => p.kind === 'ollama'));
});
const defaultModel = computed(() => settings.settings?.ai.defaultModelId || '未设置');

async function loadConvs() {
  const res = await rpc('conv.list', { limit: 30, filter: { sort: 'lastMessageAt', order: 'desc' } });
  convs.value = res.items;
}

async function loadItems() {
  const res = await rpc('ai.actionItems.list', { limit: 50, filter: { status: 'open' } });
  items.value = res.items;
}

async function loadJobs() {
  const res = await rpc('ai.job.list', { limit: 20 });
  // 分类任务归「分类管理」，这里只留摘要 / 待办 / 问答
  jobs.value = res.items.filter((j) => j.type === 'summary' || j.type === 'actionItems' || j.type === 'ask').slice(0, 8);
}

async function loadHistory() {
  const res = await rpc('ai.ask.history', { limit: 20 });
  history.value = res.items;
  historyTotal.value = res.total;
}

onMounted(async () => {
  if (!settings.settings) await settings.load();
  job.attach();
  await Promise.all([loadConvs(), loadItems(), loadJobs(), loadHistory()]);
});

onUnmounted(() => job.detach());

function toggle(id: string) {
  const i = picked.value.indexOf(id);
  if (i >= 0) picked.value.splice(i, 1);
  else picked.value.push(id);
}

async function judge() {
  const q = query.value.trim();
  if (!q) return;
  try {
    intent.value = await rpc('intent.judge', { query: q });
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function ask(force = false) {
  const q = query.value.trim();
  if (!q) return;
  asking.value = true;
  try {
    if (!intent.value) await judge();
    // Level 0 拦截时用户点「仍然发送」才带 allowOverride
    answer.value = await rpc('ai.ask', { query: q, allowOverride: force });
    await Promise.all([loadJobs(), loadHistory()]);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    asking.value = false;
  }
}

function toggleHistory(id: string) {
  expanded.value = expanded.value === id ? '' : id;
}

/** 把历史问题填回输入框再问一次（上下文可能已经变了，所以不直接复用旧答案） */
async function reAsk(q: string) {
  query.value = q;
  intent.value = null;
  await ask(false);
}

async function removeHistory(id: string) {
  try {
    await rpc('ai.ask.remove', { id });
    if (expanded.value === id) expanded.value = '';
    await loadHistory();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function clearHistory() {
  if (!historyTotal.value) return;
  if (!window.confirm('清空全部提问记录？对话库里已沉淀的问答文档会保留。')) return;
  try {
    const res = await rpc('ai.ask.clear');
    ui.showToast(`已清空 ${res.removed} 条提问记录`);
    expanded.value = '';
    await loadHistory();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function start(type: 'summary' | 'actionItems') {
  if (!picked.value.length) {
    ui.showToast('先勾选要处理的会话', 'error');
    return;
  }
  if (type === 'summary' && picked.value.length > 20) {
    ui.showToast('一次最多 20 条，避免费用失控', 'error');
    return;
  }
  busy.value = type;
  try {
    await rpc('ai.job.start', { type, convIds: [...picked.value] });
    ui.showToast('任务已排队，进度见下方');
    picked.value = [];
    await loadJobs();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function setItemStatus(row: ActionItemRow, status: ActionItemRow['status']) {
  try {
    await rpc('ai.actionItems.update', { id: row.id, status });
    await loadItems();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function control(j: AiJob, action: 'pause' | 'resume' | 'cancel') {
  try {
    // 分开写以保住 method 的字面量类型（动态拼接会退化成 string）
    if (action === 'pause') await rpc('ai.job.pause', { jobId: j.id });
    else if (action === 'resume') await rpc('ai.job.resume', { jobId: j.id });
    else await rpc('ai.job.cancel', { jobId: j.id });
    await loadJobs();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

const jobTypeLabel: Record<AiJob['type'], string> = {
  classify: '批量分类',
  summary: '会话摘要',
  actionItems: '待办提取',
  ask: '问答',
  suggestCategories: '分类建议',
};const statusBadge = (s: AiJob['status']) =>
  s === 'completed' ? 'ok' : s === 'failed' ? 'danger' : s === 'running' ? 'brand' : s === 'paused' ? 'warn' : '';
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>AI 沉淀</h1>
        <div class="sub">先本地判意图，像「整理文档」的请求才会外发</div>
      </div>
      <div class="row small muted">
        <span class="badge" :class="aiReady ? 'ok' : 'danger'">{{ aiReady ? '模型已配置' : '未配置模型' }}</span>
        <span class="mono">{{ defaultModel }}</span>
      </div>
    </div>

    <div v-if="!aiReady" class="card" style="margin-bottom: 12px">
      <div class="row-between">
        <div>
          <strong>还没有可用的 AI 服务</strong>
          <div class="small muted">填一个 OpenAI 兼容的 baseUrl + Key 即可，也可用本地 Ollama 完全离线</div>
        </div>
        <RouterLink class="btn btn-primary" to="/settings">去设置</RouterLink>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <h2>问我已沉淀的对话</h2>
        <span class="small muted">答案只基于本库内容，附引用</span>
      </div>
      <textarea v-model="query" rows="3" placeholder="例如：上次讨论的扩展打包方案最终结论是什么？" />
      <div class="row" style="margin-top: 8px">
        <button class="btn" :disabled="!query.trim()" @click="judge">判断意图</button>
        <button class="btn btn-primary" :disabled="!query.trim() || asking" @click="ask(false)">
          {{ asking ? '生成中…' : '提问' }}
        </button>
        <span v-if="intent" class="badge" :class="intent.verdict === 'doc_task' ? 'ok' : 'warn'">
          {{ intent.verdict }} · L{{ intent.level }}{{ intent.blocked ? ' · 已拦截' : '' }}
        </span>
      </div>

      <div v-if="intent?.blocked" class="notice">
        <div>
          <strong>这条提问不像文档任务</strong>
          <div class="small muted">{{ intent.reason }}</div>
        </div>
        <button class="btn btn-sm" @click="ask(true)">仍然发送</button>
      </div>

      <div v-if="answer" class="answer">
        <div class="answer-head small muted">
          {{ answer.tokensIn }} in / {{ answer.tokensOut }} out · ¥{{ answer.costEst.toFixed(4) }}
          <span v-if="answer.retrieved"> · 参考 {{ answer.retrieved }} 条会话</span>
        </div>
        <div
          v-if="answer.retrieved === 0"
          class="small"
          style="margin-bottom: 6px; color: #c0392b"
        >
          {{
            answer.totalConversations === 0
              ? '本地还没有会话：先抓取几条再问。'
              : '没检索到相关会话，回答只能靠模型猜。到「设置 → 维护」点一次「重建统计（全部）」建立索引后重试。'
          }}
        </div>
        <pre class="answer-body">{{ answer.answer }}</pre>
        <div v-if="answer.citations.length" class="cites">
          <div v-for="c in answer.citations" :key="c.convId" class="cite">
            <div class="small"><strong>{{ c.title }}</strong></div>
            <div class="small muted">{{ c.snippet }}</div>
          </div>
        </div>
        <div class="small muted" style="margin-top: 8px">
          这次问答已存进对话库（平台记为「本地问答」），可分类、导出、被检索。
        </div>
      </div>

      <!-- 提问记录：每次提问一条，可回看 / 重问 / 删记录 -->
      <div v-if="history.length" class="history">
        <div class="row-between" style="margin-bottom: 6px">
          <div class="row" style="gap: 6px">
            <strong class="small">提问记录</strong>
            <span class="badge">{{ historyTotal }}</span>
          </div>
          <button class="btn btn-sm btn-ghost" @click="clearHistory">清空</button>
        </div>
        <div v-for="h in history" :key="h.id" class="hrow">
          <div class="hhead" @click="toggleHistory(h.id)">
            <span class="hq">{{ h.query }}</span>
            <span class="small muted mono nowrap">{{ dateTimeMinute(h.createdAt) }}</span>
          </div>
          <div class="small muted">
            参考 {{ h.retrieved }} 条
            <span v-if="h.retrieveSource === 'title'"> · 标题兜底</span>
            <span v-if="h.model"> · {{ h.model }}</span>
            · ¥{{ h.costEst.toFixed(4) }}
          </div>
          <div v-if="expanded === h.id" class="hbody">
            <pre class="answer-body">{{ h.answer }}</pre>
            <div v-if="h.citations.length" class="cites">
              <div v-for="c in h.citations" :key="c.convId" class="cite">
                <div class="small"><strong>{{ c.title }}</strong></div>
                <div class="small muted">{{ c.snippet }}</div>
              </div>
            </div>
            <div class="row" style="margin-top: 8px; flex-wrap: wrap">
              <button class="btn btn-sm" @click="reAsk(h.query)">再问一次</button>
              <RouterLink class="btn btn-sm btn-ghost" :to="{ path: '/library', query: { conv: h.convId } }">
                看这篇文档
              </RouterLink>
              <button class="btn btn-sm btn-ghost" title="只删这条记录，对话库里的文档保留" @click="removeHistory(h.id)">
                删记录
              </button>
            </div>
          </div>
        </div>
        <div v-if="historyTotal > history.length" class="small muted" style="margin-top: 6px">
          只显示最近 {{ history.length }} 条，共 {{ historyTotal }} 条
        </div>
      </div>
    </div>

    <div class="grid grid-2" style="margin-top: 12px; align-items: start">
      <div class="card">
        <div class="card-title">
          <h2>批量处理</h2>
          <span class="small muted">已选 {{ picked.length }}</span>
        </div>
        <div class="row" style="margin-bottom: 8px; flex-wrap: wrap">
          <button class="btn btn-sm" :disabled="busy === 'summary'" @click="start('summary')">生成摘要</button>
          <button class="btn btn-sm" :disabled="busy === 'actionItems'" @click="start('actionItems')">提取待办</button>
          <RouterLink class="btn btn-sm btn-ghost" to="/classify">分类 / 分类建议 →</RouterLink>
        </div>
        <div class="conv-list scroll">
          <ConvRow
            v-for="c in convs"
            :key="c.id"
            :conv="c"
            selectable
            :selected="picked.includes(c.id)"
            @toggle="toggle"
          />
        </div>
        <EmptyState v-if="!convs.length" icon="◌" text="还没有会话可处理" />
      </div>

      <div class="stack">
        <div class="card">
          <div class="card-title">
            <h2>任务</h2>
            <button class="btn btn-sm" @click="loadJobs">刷新</button>
          </div>
          <div v-if="jobs.length" class="stack" style="gap: 8px">
            <div v-for="j in jobs" :key="j.id" class="job">
              <div class="row-between">
                <div class="row" style="gap: 6px">
                  <span class="badge" :class="statusBadge(j.status)">{{ j.status }}</span>
                  <strong class="small">{{ jobTypeLabel[j.type] }}</strong>
                </div>
                <span class="small muted mono">¥{{ j.costEst.toFixed(4) }}</span>
              </div>
              <div class="bar" style="margin: 6px 0">
                <i :style="{ width: `${j.total ? Math.round((j.done / j.total) * 100) : 0}%` }" />
              </div>
              <div class="row-between small muted">
                <span>{{ j.done }} / {{ j.total }} · {{ j.model }}</span>
                <span>{{ dateTimeMinute(j.startedAt) }}</span>
              </div>
              <div class="row" style="margin-top: 6px; gap: 4px">
                <button v-if="j.status === 'running'" class="btn btn-sm" @click="control(j, 'pause')">暂停</button>
                <button v-if="j.status === 'paused'" class="btn btn-sm" @click="control(j, 'resume')">继续</button>
                <button
                  v-if="j.status === 'running' || j.status === 'paused' || j.status === 'queued'"
                  class="btn btn-sm btn-danger"
                  @click="control(j, 'cancel')"
                >
                  取消
                </button>
                <span v-if="j.error" class="small error-text">{{ j.error.message }}</span>
              </div>
            </div>
          </div>
          <EmptyState v-else icon="✦" text="暂无任务" />
        </div>

        <div class="card">
          <div class="card-title">
            <h2>待办</h2>
            <span class="badge">{{ items.length }}</span>
          </div>
          <div v-if="items.length" class="stack" style="gap: 6px">
            <div v-for="it in items" :key="it.id" class="todo-item">
              <div style="flex: 1; min-width: 0">
                <div class="small">{{ it.text }}</div>
                <div class="small muted">
                  {{ it.convTitle ?? it.convId }}
                  <span v-if="it.dueHint"> · {{ it.dueHint }}</span>
                </div>
              </div>
              <button class="btn btn-sm" @click="setItemStatus(it, 'done')">完成</button>
              <button class="btn btn-sm btn-ghost" @click="setItemStatus(it, 'ignored')">忽略</button>
            </div>
          </div>
          <EmptyState v-else icon="✓" text="没有待办" hint="对会话跑一次「提取待办」" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
textarea {
  resize: vertical;
}
.notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
  padding: 9px 11px;
  border: 1px solid #f3d9b3;
  background: var(--warn-weak);
  border-radius: 9px;
}
.answer {
  margin-top: 12px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.answer-body {
  white-space: pre-wrap;
  font-family: inherit;
  font-size: 12.5px;
  margin: 6px 0 0;
  line-height: 1.7;
}
.cites {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.cite {
  border-left: 2px solid var(--brand-weak);
  padding-left: 8px;
}
.conv-list {
  max-height: 320px;
}
.history {
  margin-top: 14px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
.hrow {
  padding: 7px 0;
  border-bottom: 1px solid var(--border);
}
.hrow:last-of-type {
  border-bottom: none;
}
.hhead {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  cursor: pointer;
}
.hq {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nowrap {
  white-space: nowrap;
}
.hbody {
  margin-top: 6px;
  padding: 8px 10px;
  background: var(--bg-soft);
  border-radius: 8px;
}
.job {
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 8px 10px;
}
.todo-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
}
.todo-item:last-child {
  border-bottom: none;
}
</style>

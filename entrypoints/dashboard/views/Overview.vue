<script setup lang="ts">
/**
 * 总量概览（PRD §6.3-1）
 * 四个核心数字 + 平台分布 + 最近采集 + 待处理入口
 */
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { rpc } from '@/utils/messaging/client';
import { useAsyncData } from '@/composables/useAsyncData';
import StatCard from '@/components/base/StatCard.vue';
import DonutChart from '@/components/charts/DonutChart.vue';
import EmptyState from '@/components/base/EmptyState.vue';
import ConvRow from '@/components/domain/ConvRow.vue';
import { CAPTURE_SITE_META_LIST, siteDisplayName } from '@/utils/shared/constants';
import { toDateOnly } from '@/utils/shared/util';

const router = useRouter();

/**
 * 首次安装不再单开引导页，改为在这里提示「还没设保存位置」。
 * null 表示尚未检测出来，避免闪一下提示条。
 */
const dirBound = ref<boolean | null>(null);
onMounted(async () => {
  const st = await rpc('export.dir.status').catch(() => null);
  dirBound.value = st ? st.bound : null;
});

const overview = useAsyncData(() => rpc('stats.overview'), { stores: ['conversations'] });
const usage = useAsyncData(() => rpc('stats.usage', {}), { stores: ['conversations'] });
const today = useAsyncData(() => rpc('stats.today'), { stores: ['conversations', 'assignments', 'sites'] });
const recent = useAsyncData(
  () => rpc('conv.list', { limit: 6, filter: { sort: 'lastMessageAt', order: 'desc' } }),
  { stores: ['conversations', 'assignments'] },
);

const o = computed(() => overview.data.value);
const t = computed(() => today.data.value);
const convTotal = computed(() => o.value?.convTotal ?? 0);
const sitesTotal = computed(() => o.value?.sitesTotal ?? CAPTURE_SITE_META_LIST.length);

const num = (n: number | undefined) => (n ?? 0).toLocaleString('zh-CN');

const platformItems = computed(() =>
  (usage.data.value?.platformShare ?? []).map((p) => ({
    label: siteDisplayName(p.site),
    value: p.count,
  })),
);

const recentItems = computed(() => recent.data.value?.items ?? []);

const keptHint = computed(() => {
  if (!o.value?.firstCapturedAt) return '还没有数据';
  return `自 ${toDateOnly(o.value.firstCapturedAt)} 起 ${o.value.keptDays} 天`;
});

const weekNew = computed(() => o.value?.weekConv.value ?? 0);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>总量概览</h1>
        <div class="sub">本机累计沉淀，数据不上传</div>
      </div>
      <button class="btn" :disabled="overview.loading.value" @click="overview.reload()">
        {{ overview.loading.value ? '刷新中…' : '刷新' }}
      </button>
    </div>

    <div v-if="overview.error.value" class="card error-text" style="margin-bottom: 12px">
      {{ overview.error.value.message }}
    </div>

    <div v-if="dirBound === false" class="card setup-hint">
      <div>
        <strong>还没设置保存位置</strong>
        <div class="small muted">
          现在采集只入库、不写文件。选一个文件夹后，每条会话都会存成 Markdown。
        </div>
      </div>
      <button class="btn btn-sm btn-primary" @click="router.push('/settings')">去设置</button>
    </div>

    <div class="grid grid-4">
      <StatCard
        label="会话总数"
        :value="num(o?.convTotal)"
        :pct="o?.weekConv.pct"
        foot="本周新增"
        :hint="keptHint"
      />
      <StatCard label="消息总数" :value="num(o?.msgTotal)" foot="问答往返" />
      <StatCard
        label="正文字数"
        :value="num(o?.charTotal)"
        :pct="o?.weekChars.pct"
        foot="本周新增"
      />
      <StatCard label="估算 Token" :value="num(o?.tokenEst)" foot="按 1.5 字/token" hint="仅供成本预估" />
    </div>

    <div class="grid grid-2" style="margin-top: 12px; align-items: start">
      <div class="card">
        <div class="card-title">
          <h2>平台分布</h2>
          <span class="small muted">已覆盖 {{ o?.sitesCovered ?? 0 }} / {{ sitesTotal }} 站</span>
        </div>
        <DonutChart v-if="platformItems.length" :items="platformItems" :height="252" :center-label="`${convTotal}`" />
        <EmptyState
          v-else
          icon="◔"
          text="还没有采集记录"
          hint="打开任一 AI 对话页面，点侧边栏的「采集当前会话」"
        />
      </div>

      <div class="stack">
        <div class="card">
          <div class="card-title"><h2>待处理</h2></div>
          <div class="stack" style="gap: 8px">
            <button class="todo" @click="router.push('/classify')">
              <span>
                <strong>{{ t?.pending.unassigned ?? 0 }}</strong>
                <span class="small muted"> 条会话未分类</span>
              </span>
              <span class="badge brand">去分类 →</span>
            </button>
            <button class="todo" @click="router.push('/health')">
              <span>
                <strong>{{ t?.pending.healthWarnings ?? 0 }}</strong>
                <span class="small muted"> 个站点采集异常</span>
              </span>
              <span class="badge" :class="t?.pending.healthWarnings ? 'warn' : ''">查看 →</span>
            </button>
            <button class="todo" @click="router.push('/library')">
              <span>
                <strong>{{ num(weekNew) }}</strong>
                <span class="small muted"> 条本周新增会话</span>
              </span>
              <span class="badge">文档库 →</span>
            </button>
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <h2>最近采集</h2>
            <RouterLink to="/library" class="small">全部</RouterLink>
          </div>
          <div v-if="recentItems.length">
            <ConvRow
              v-for="c in recentItems"
              :key="c.id"
              :conv="c"
              @open="router.push({ path: '/library', query: { conv: c.id } })"
            />
          </div>
          <EmptyState v-else icon="◌" text="暂无会话" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.setup-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 12px;
  border-left: 3px solid var(--brand);
}
.todo {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface);
  width: 100%;
  text-align: left;
}
.todo:hover {
  background: var(--surface-2);
}
.todo strong {
  font-size: 16px;
  font-weight: 650;
}
</style>

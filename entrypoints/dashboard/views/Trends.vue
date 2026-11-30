<script setup lang="ts">
/**
 * 时间趋势（PRD §6.3-4）
 * 单指标趋势 + 按站点拆分
 */
import { computed, onMounted, ref, watch } from 'vue';
import { rpc } from '@/utils/messaging/client';
import type { TrendStats } from '@/utils/shared/api-types';
import { toApiError } from '@/utils/shared/errors';
import type { ApiError } from '@/utils/shared/types';
import LineChart from '@/components/charts/LineChart.vue';
import StatCard from '@/components/base/StatCard.vue';
import EmptyState from '@/components/base/EmptyState.vue';
import { siteDisplayName } from '@/utils/shared/constants';
import { deltaPct } from '@/utils/shared/util';

type Metric = 'messages' | 'conversations' | 'chars';
type Range = 30 | 90 | 365;

const METRICS: { key: Metric; label: string }[] = [
  { key: 'conversations', label: '会话数' },
  { key: 'messages', label: '消息数' },
  { key: 'chars', label: '字数' },
];
const RANGES: { key: Range; label: string }[] = [
  { key: 30, label: '近 30 天' },
  { key: 90, label: '近 90 天' },
  { key: 365, label: '近一年' },
];

const metric = ref<Metric>('conversations');
const range = ref<Range>(30);
const showBySite = ref(false);
const data = ref<TrendStats | null>(null);
const loading = ref(false);
const error = ref<ApiError | null>(null);

async function load() {
  loading.value = true;
  error.value = null;
  try {
    data.value = await rpc('stats.trends', { metric: metric.value, range: range.value });
  } catch (e) {
    error.value = toApiError(e);
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch([metric, range], load);

const labels = computed(() => (data.value?.series ?? []).map((p) => p.date));

const series = computed(() => {
  if (!data.value) return [];
  if (!showBySite.value) {
    return [{ name: METRICS.find((m) => m.key === metric.value)!.label, data: data.value.series.map((p) => p.value) }];
  }
  return data.value.bySite
    .map((s) => ({
      name: siteDisplayName(s.site),
      data: s.points.map((p) => p.value),
      total: s.points.reduce((a, p) => a + p.value, 0),
    }))
    .filter((s) => s.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);
});

const total = computed(() => (data.value?.series ?? []).reduce((a, p) => a + p.value, 0));
const peakDay = computed(() => {
  const s = data.value?.series ?? [];
  if (!s.length) return null;
  return s.reduce((best, p) => (p.value > best.value ? p : best), s[0]!);
});

/** 与上一个等长区间对比：用前半段 vs 后半段近似 */
const halfDelta = computed(() => {
  const s = data.value?.series ?? [];
  if (s.length < 4) return null;
  const mid = Math.floor(s.length / 2);
  const prev = s.slice(0, mid).reduce((a, p) => a + p.value, 0);
  const cur = s.slice(mid).reduce((a, p) => a + p.value, 0);
  return deltaPct(cur, prev);
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>时间趋势</h1>
        <div class="sub">按消息时间归日，缺日补 0</div>
      </div>
      <div class="row">
        <div class="seg">
          <button v-for="m in METRICS" :key="m.key" :class="{ on: metric === m.key }" @click="metric = m.key">
            {{ m.label }}
          </button>
        </div>
        <select v-model.number="range" style="width: auto">
          <option v-for="r in RANGES" :key="r.key" :value="r.key">{{ r.label }}</option>
        </select>
      </div>
    </div>

    <div v-if="error" class="card error-text" style="margin-bottom: 12px">{{ error.message }}</div>

    <div class="grid grid-3" style="margin-bottom: 12px">
      <StatCard
        label="区间总量"
        :value="total.toLocaleString('zh-CN')"
        :pct="halfDelta"
        foot="后半段 vs 前半段"
      />
      <StatCard
        label="日均"
        :value="Math.round((total / Math.max(1, series.length)) * 10) / 10"
        :foot="`共 ${(data?.series ?? []).length} 天`"
      />
      <StatCard
        label="峰值日"
        :value="peakDay ? peakDay.value : '—'"
        :foot="peakDay ? peakDay.date : '暂无数据'"
      />
    </div>

    <div class="card">
      <div class="card-title">
        <h2>{{ showBySite ? '按站点拆分（Top 5）' : '总体趋势' }}</h2>
        <label class="row small muted" style="cursor: pointer">
          <input v-model="showBySite" type="checkbox" style="width: auto" />
          按站点
        </label>
      </div>
      <LineChart v-if="series.length && labels.length" :labels="labels" :series="series" :height="300" area />
      <EmptyState v-else icon="↗" text="该区间还没有数据" hint="换个时间范围，或先去采集" />
    </div>

    <div class="card" style="margin-top: 12px">
      <div class="card-title">
        <h2>站点贡献</h2>
        <span class="small muted">区间内 {{ metric === 'chars' ? '字数' : metric === 'messages' ? '消息数' : '会话数' }}</span>
      </div>
      <table v-if="data?.bySite.length">
        <thead>
          <tr>
            <th>站点</th>
            <th style="text-align: right">合计</th>
            <th style="text-align: right">日均</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in [...data.bySite].sort((a, b) => b.points.reduce((x, p) => x + p.value, 0) - a.points.reduce((x, p) => x + p.value, 0))" :key="s.site">
            <td>{{ siteDisplayName(s.site) }}</td>
            <td style="text-align: right">{{ s.points.reduce((a, p) => a + p.value, 0).toLocaleString('zh-CN') }}</td>
            <td style="text-align: right">
              {{ Math.round((s.points.reduce((a, p) => a + p.value, 0) / Math.max(1, s.points.length)) * 10) / 10 }}
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState v-else icon="◌" text="暂无站点数据" />
    </div>
  </div>
</template>

<style scoped>
.seg {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface);
}
.seg button {
  border: none;
  background: transparent;
  padding: 5px 12px;
  font-size: 12px;
  color: var(--text-2);
}
.seg button.on {
  background: var(--brand-weak);
  color: var(--brand);
  font-weight: 600;
}
</style>

<script setup lang="ts">
/**
 * 使用习惯（PRD §6.3-2）
 * 时段热力图 + 平台占比 + 会话深度指标
 */
import { computed, ref } from 'vue';
import { rpc } from '@/utils/messaging/client';
import { useAsyncData } from '@/composables/useAsyncData';
import StatCard from '@/components/base/StatCard.vue';
import Heatmap from '@/components/charts/Heatmap.vue';
import BarChart from '@/components/charts/BarChart.vue';
import EmptyState from '@/components/base/EmptyState.vue';
import { siteDisplayName } from '@/utils/shared/constants';

const metric = ref<'messages' | 'conversations'>('messages');
const usage = useAsyncData(() => rpc('stats.usage', { heatmapMetric: metric.value }), {
  stores: ['conversations'],
});

const u = computed(() => usage.data.value);
const num = (n: number | undefined) => (n ?? 0).toLocaleString('zh-CN');

function switchMetric(m: 'messages' | 'conversations') {
  if (metric.value === m) return;
  metric.value = m;
  void usage.reload();
}

const platformItems = computed(() =>
  (u.value?.platformShare ?? []).map((p) => ({
    label: siteDisplayName(p.site),
    value: p.count,
  })),
);

const platformCount = computed(() => u.value?.platformShare.length ?? 0);
const otherHint = computed(() =>
  u.value?.other ? `另有 ${u.value.other.count} 条其他平台（${u.value.other.pct.toFixed(1)}%）` : 'Top 5 之外合并为「其他」',
);
const barHeight = computed(() => Math.max(140, platformItems.value.length * 30 + 30));

const peak = computed(() => {
  const m = u.value?.heatmap.matrix;
  if (!m) return null;
  const days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  let best = { v: 0, d: 0, h: 0 };
  m.forEach((row, d) =>
    row.forEach((v, h) => {
      if (v > best.v) best = { v, d, h };
    }),
  );
  if (!best.v) return null;
  return `${days[best.d]} ${String(best.h).padStart(2, '0')}:00 前后最活跃`;
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>使用习惯</h1>
        <div class="sub">用本地时间近似统计（采集时刻落位），不做时区换算</div>
      </div>
      <div class="seg">
        <button :class="{ on: metric === 'messages' }" @click="switchMetric('messages')">按消息</button>
        <button :class="{ on: metric === 'conversations' }" @click="switchMetric('conversations')">按会话</button>
      </div>
    </div>

    <div class="grid grid-4">
      <StatCard label="平均轮次" :value="u?.avgTurnsPerConv ?? 0" foot="消息数 / 会话" />
      <StatCard label="平均字数" :value="num(u?.avgCharsPerConv)" foot="每会话正文" />
      <StatCard label="字数中位数" :value="num(u?.medianCharsPerConv)" foot="抗极端值" />
      <StatCard label="平台数" :value="platformCount" :foot="otherHint" />
    </div>

    <div class="card" style="margin-top: 12px">
      <div class="card-title">
        <h2>时段热力图</h2>
        <span v-if="peak" class="small muted">{{ peak }}</span>
      </div>
      <Heatmap
        v-if="u?.heatmap"
        :matrix="u.heatmap.matrix"
        :max="u.heatmap.max"
        :metric="u.heatmap.metric"
      />
      <EmptyState v-else icon="◑" text="暂无时间分布数据" />
      <div class="legend small muted">色深代表数量；鼠标悬停查看具体数值</div>
    </div>

    <div class="card" style="margin-top: 12px">
      <div class="card-title">
        <h2>各平台会话数</h2>
        <span class="small muted">Top 5 + 其他</span>
      </div>
      <BarChart v-if="platformItems.length" :items="platformItems" horizontal :height="barHeight" />
      <EmptyState v-else icon="◌" text="暂无平台数据" />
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
.legend {
  margin-top: 8px;
}
</style>

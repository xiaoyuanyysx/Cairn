<script setup lang="ts">
import { computed } from 'vue';
import EChart from './EChart.vue';
import { AXIS_STYLE, PALETTE } from './theme';

const props = defineProps<{
  labels: string[];
  series: { name: string; data: number[]; color?: string }[];
  height?: number;
  area?: boolean;
}>();

const option = computed(() => ({
  color: PALETTE,
  grid: { left: 34, right: 12, top: 18, bottom: 24 },
  tooltip: { trigger: 'axis', confine: true },
  xAxis: {
    type: 'category',
    data: props.labels,
    boundaryGap: false,
    ...AXIS_STYLE,
    axisLabel: {
      ...AXIS_STYLE.axisLabel,
      interval: Math.max(0, Math.floor(props.labels.length / 6) - 1),
      formatter: (v: string) => v.slice(5),
    },
  },
  yAxis: { type: 'value', ...AXIS_STYLE, minInterval: 1 },
  series: props.series.map((s, i) => ({
    name: s.name,
    type: 'line',
    data: s.data,
    smooth: true,
    symbol: 'none',
    lineStyle: { width: 2, color: s.color ?? PALETTE[i % PALETTE.length] },
    itemStyle: { color: s.color ?? PALETTE[i % PALETTE.length] },
    ...(props.area && props.series.length === 1
      ? {
          areaStyle: {
            opacity: 0.14,
            color: s.color ?? PALETTE[i % PALETTE.length],
          },
        }
      : {}),
  })),
}));
</script>

<template>
  <EChart :option="option" :height="height ?? 240" />
</template>

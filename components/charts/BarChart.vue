<script setup lang="ts">
import { computed } from 'vue';
import EChart from './EChart.vue';
import { AXIS_STYLE, PALETTE } from './theme';

const props = defineProps<{
  items: { label: string; value: number; color?: string }[];
  height?: number;
  horizontal?: boolean;
}>();

const option = computed(() => {
  const labels = props.items.map((i) => i.label);
  const data = props.items.map((i, idx) => ({
    value: i.value,
    itemStyle: { color: i.color ?? PALETTE[idx % PALETTE.length], borderRadius: [0, 4, 4, 0] },
  }));

  const categoryAxis = { type: 'category', data: labels, ...AXIS_STYLE, axisLabel: { ...AXIS_STYLE.axisLabel, fontSize: 11 } };
  const valueAxis = { type: 'value', ...AXIS_STYLE, minInterval: 1 };

  return {
    grid: props.horizontal
      ? { left: 96, right: 20, top: 8, bottom: 20 }
      : { left: 34, right: 12, top: 16, bottom: 28 },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true },
    xAxis: props.horizontal ? valueAxis : { ...categoryAxis, axisLabel: { ...categoryAxis.axisLabel, interval: 0, rotate: labels.length > 6 ? 30 : 0 } },
    yAxis: props.horizontal ? { ...categoryAxis, inverse: true } : valueAxis,
    series: [{ type: 'bar', data, barMaxWidth: 16 }],
  };
});
</script>

<template>
  <EChart :option="option" :height="height ?? 240" />
</template>

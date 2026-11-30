<script setup lang="ts">
import { computed } from 'vue';
import EChart from './EChart.vue';
import { PALETTE } from './theme';

const props = defineProps<{
  items: { label: string; value: number; color?: string }[];
  height?: number;
  centerLabel?: string;
}>();

const option = computed(() => ({
  color: PALETTE,
  tooltip: { trigger: 'item', confine: true, formatter: '{b}：{c}（{d}%）' },
  legend: {
    bottom: 0,
    icon: 'circle',
    itemWidth: 8,
    itemHeight: 8,
    textStyle: { color: '#5b6678', fontSize: 11 },
  },
  series: [
    {
      type: 'pie',
      radius: ['52%', '74%'],
      center: ['50%', '44%'],
      avoidLabelOverlap: true,
      label: { show: false },
      data: props.items.map((i, idx) => ({
        name: i.label,
        value: i.value,
        itemStyle: { color: i.color ?? PALETTE[idx % PALETTE.length] },
      })),
    },
  ],
  graphic: props.centerLabel
    ? [
        {
          type: 'text',
          left: 'center',
          top: '38%',
          style: { text: props.centerLabel, fill: '#1b2330', fontSize: 16, fontWeight: 600 },
        },
      ]
    : undefined,
}));
</script>

<template>
  <EChart :option="option" :height="height ?? 260" />
</template>

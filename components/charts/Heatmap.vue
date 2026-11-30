<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  /** [7][24]，0=周一 */
  matrix: number[][];
  max: number;
  metric: 'messages' | 'conversations';
}>();

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const CELL = 13;
const GAP = 3;
const LEFT = 36;
const TOP = 4;
const BOTTOM = 20;

const width = LEFT + 24 * (CELL + GAP);
const height = TOP + 7 * (CELL + GAP) + BOTTOM;

const LEVELS = ['#f1f3f6', '#e0e3ff', '#b9beff', '#8589f5', '#5b57e8', '#3f38c9'];

const max = computed(() => Math.max(1, props.max));

function colorOf(v: number): string {
  if (!v) return LEVELS[0]!;
  const ratio = v / max.value;
  const idx = Math.min(LEVELS.length - 1, 1 + Math.floor(ratio * (LEVELS.length - 1)));
  return LEVELS[idx] ?? LEVELS[0]!;
}

function titleOf(day: number, hour: number): string {
  const v = props.matrix[day]?.[hour] ?? 0;
  const unit = props.metric === 'messages' ? '条消息' : '个会话';
  return `${DAYS[day]} ${String(hour).padStart(2, '0')}:00 · ${v} ${unit}`;
}

const cells = computed(() =>
  DAYS.flatMap((_, day) =>
    Array.from({ length: 24 }, (_, hour) => ({
      day,
      hour,
      x: LEFT + hour * (CELL + GAP),
      y: TOP + day * (CELL + GAP),
      fill: colorOf(props.matrix[day]?.[hour] ?? 0),
      title: titleOf(day, hour),
    })),
  ),
);
</script>

<template>
  <svg :viewBox="`0 0 ${width} ${height}`" class="heatmap" role="img" aria-label="对话时间分布热力图">
    <text
      v-for="(d, i) in DAYS"
      :key="d"
      :x="LEFT - 6"
      :y="TOP + i * (CELL + GAP) + CELL - 3"
      text-anchor="end"
      class="axis"
    >
      {{ d }}
    </text>

    <rect
      v-for="c in cells"
      :key="`${c.day}-${c.hour}`"
      :x="c.x"
      :y="c.y"
      :width="CELL"
      :height="CELL"
      rx="2.5"
      :fill="c.fill"
    >
      <title>{{ c.title }}</title>
    </rect>

    <text
      v-for="h in [0, 3, 6, 9, 12, 15, 18, 21]"
      :key="h"
      :x="LEFT + h * (CELL + GAP) + CELL / 2"
      :y="TOP + 7 * (CELL + GAP) + 13"
      text-anchor="middle"
      class="axis"
    >
      {{ h }}
    </text>
  </svg>
</template>

<style scoped>
.heatmap {
  width: 100%;
  height: auto;
}
.axis {
  fill: #8a94a6;
  font-size: 9px;
}
</style>

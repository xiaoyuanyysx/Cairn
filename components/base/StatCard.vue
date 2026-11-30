<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  label: string;
  value: string | number;
  foot?: string;
  pct?: number | null;
  hint?: string;
  clickable?: boolean;
}>();

const dir = computed(() => {
  if (props.pct === null || props.pct === undefined) return 'flat';
  if (props.pct > 0) return 'up';
  if (props.pct < 0) return 'down';
  return 'flat';
});

const text = computed(() => {
  if (props.pct === null || props.pct === undefined) return '—';
  const n = Math.abs(props.pct);
  return `${n.toFixed(1)}%`;
});
</script>

<template>
  <div class="card stat-card" :class="{ clickable }">
    <div class="stat">
      <span class="label">{{ label }}</span>
      <span class="value">{{ value }}</span>
      <span class="foot">
        <span v-if="pct !== undefined" class="delta" :class="dir">
          {{ dir === 'up' ? '↑' : dir === 'down' ? '↓' : '·' }} {{ text }}
        </span>
        <span v-if="foot">{{ foot }}</span>
        <span v-if="hint" class="muted"> · {{ hint }}</span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.stat-card {
  min-width: 0;
}
.clickable {
  cursor: pointer;
}
.clickable:hover {
  border-color: #cfd6e4;
}
</style>

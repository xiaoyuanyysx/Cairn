<script setup lang="ts">
defineProps<{ icon?: string; text: string; hint?: string }>();
</script>

<template>
  <div class="empty">
    <div class="icon">{{ icon ?? '◌' }}</div>
    <div>{{ text }}</div>
    <div v-if="hint" class="small muted" style="margin-top: 4px">{{ hint }}</div>
    <slot />
  </div>
</template>

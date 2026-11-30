<script setup lang="ts">
import { onMounted } from 'vue';
import { useSchemeStore } from '@/stores/scheme';

const store = useSchemeStore();
const emit = defineEmits<{ (e: 'change', id: string): void }>();

onMounted(async () => {
  if (!store.loaded) await store.load();
});

async function onChange(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  await store.activate(id);
  emit('change', id);
}
</script>

<template>
  <div class="row" style="gap: 6px">
    <select :value="store.activeId" style="width: auto; min-width: 130px" @change="onChange">
      <option v-for="s in store.schemes" :key="s.id" :value="s.id">{{ s.name }}</option>
    </select>
    <span v-if="store.active" class="badge">{{ store.active.allowMulti ? '多分类' : '单分类' }}</span>
  </div>
</template>

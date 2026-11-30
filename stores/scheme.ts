import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { Category, Scheme } from '@/utils/shared/types';
import { rpc } from '@/utils/messaging/client';

export const useSchemeStore = defineStore('scheme', () => {
  const schemes = ref<Scheme[]>([]);
  const activeId = ref('');
  const categories = ref<Category[]>([]);
  const loaded = ref(false);

  const active = computed(() => schemes.value.find((s) => s.id === activeId.value) ?? null);
  const allowMulti = computed(() => active.value?.allowMulti ?? false);
  const categoryById = computed(() => new Map(categories.value.map((c) => [c.id, c])));

  async function load(): Promise<void> {
    const res = await rpc('scheme.list');
    schemes.value = res.items;
    activeId.value = res.activeId;
    await loadCategories();
    loaded.value = true;
  }

  async function loadCategories(): Promise<void> {
    if (!activeId.value) {
      categories.value = [];
      return;
    }
    const res = await rpc('category.list', { schemeId: activeId.value });
    categories.value = res.items;
  }

  async function activate(id: string): Promise<void> {
    await rpc('scheme.activate', { id });
    activeId.value = id;
    await loadCategories();
  }

  return { schemes, activeId, categories, active, allowMulti, categoryById, loaded, load, loadCategories, activate };
});

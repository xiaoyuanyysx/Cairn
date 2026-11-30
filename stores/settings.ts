import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { DeepPartial, Settings } from '@/utils/shared/types';
import { rpc } from '@/utils/messaging/client';

export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<Settings | null>(null);
  const loading = ref(false);

  async function load(): Promise<void> {
    loading.value = true;
    try {
      settings.value = await rpc('settings.get');
    } finally {
      loading.value = false;
    }
  }

  async function patch(p: DeepPartial<Settings>): Promise<void> {
    settings.value = await rpc('settings.patch', p);
  }

  async function reset(scope: 'all' | 'capture' | 'classify' | 'ai' | 'intent' | 'ui'): Promise<void> {
    settings.value = await rpc('settings.reset', { scope });
  }

  return { settings, loading, load, patch, reset };
});

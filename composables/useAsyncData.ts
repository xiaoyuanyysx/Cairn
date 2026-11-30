/**
 * 只读数据获取：内置 evt.db.changed 订阅自动失效（ARCHITECTURE §7.3）
 */
import { onMounted, onUnmounted, ref, type Ref } from 'vue';
import { browser } from 'wxt/browser';
import type { ApiError } from '@/utils/shared/types';
import type { Envelope } from '@/utils/messaging/protocol';
import { toApiError } from '@/utils/shared/errors';

export interface AsyncData<T> {
  data: Ref<T | null>;
  loading: Ref<boolean>;
  error: Ref<ApiError | null>;
  reload: () => Promise<void>;
}

export function useAsyncData<T>(
  loader: () => Promise<T>,
  opts: { stores?: string[]; immediate?: boolean } = {},
): AsyncData<T> {
  const data = ref<T | null>(null) as Ref<T | null>;
  const loading = ref(false);
  const error = ref<ApiError | null>(null);
  let seq = 0;

  async function reload(): Promise<void> {
    const my = ++seq;
    loading.value = true;
    error.value = null;
    try {
      const res = await loader();
      if (my === seq) data.value = res;
    } catch (e) {
      if (my === seq) error.value = toApiError(e);
    } finally {
      if (my === seq) loading.value = false;
    }
  }

  const listener = (msg: unknown) => {
    const env = msg as Envelope;
    if (!env || env.kind !== 'evt' || env.method !== 'evt.db.changed') return;
    const stores = (env.payload as { stores?: string[] })?.stores ?? [];
    if (!opts.stores?.length || stores.some((s) => opts.stores!.includes(s))) void reload();
  };

  onMounted(() => {
    if (opts.immediate !== false) void reload();
    browser.runtime.onMessage.addListener(listener);
  });
  onUnmounted(() => {
    browser.runtime.onMessage.removeListener(listener);
  });

  return { data, loading, error, reload };
}

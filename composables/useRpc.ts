/**
 * UI 侧 RPC 封装：统一错误文案 + loading 态
 */
import { ref } from 'vue';
import { rpc } from '@/utils/messaging/client';
import type { Method, MethodMap } from '@/utils/messaging/protocol';
import type { ApiError } from '@/utils/shared/types';
import { describeError, errorText, toApiError } from '@/utils/shared/errors';

export function useRpc() {
  const loading = ref(false);
  const error = ref<ApiError | null>(null);

  async function call<M extends Method>(
    method: M,
    payload?: MethodMap[M]['req'],
  ): Promise<MethodMap[M]['res'] | null> {
    loading.value = true;
    error.value = null;
    try {
      // 兼容 req 为 void 的方法
      // rpc 的 rest 参数是条件类型，这里统一收窄成两参数签名再调用
      const call = rpc as unknown as (m: M, p?: unknown) => Promise<MethodMap[M]['res']>;
      const res = await call(method, payload);
      return res;
    } catch (e) {
      const err = toApiError(e);
      error.value = err;
      return null;
    } finally {
      loading.value = false;
    }
  }

  return { loading, error, call, errorText };
}

export function useToast() {
  const message = ref('');
  const kind = ref<'ok' | 'error'>('ok');
  let timer: ReturnType<typeof setTimeout> | null = null;

  function show(text: string, k: 'ok' | 'error' = 'ok') {
    message.value = text;
    kind.value = k;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      message.value = '';
    }, 2600);
  }

  function fail(e: unknown) {
    show(describeError(e), 'error');
  }

  return { message, kind, show, fail };
}

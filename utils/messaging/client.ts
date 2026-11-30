/**
 * L1 · UI/CS 侧 RPC 客户端（INTERFACES §3.2）
 */
import { browser } from 'wxt/browser';
import { KeeperError, toApiError } from '@/utils/shared/errors';
import { RPC_TIMEOUTS } from '@/utils/shared/constants';
import type { Envelope, Method, MethodMap } from './protocol';
import { PROTOCOL_VERSION, makeEnvelope } from './protocol';

export interface RpcOptions {
  /** 超时毫秒数；传 0 表示不设超时（长对话翻屏要翻很久，只能等它翻完） */
  timeoutMs?: number;
  signal?: AbortSignal;
}

type RpcArgs<M extends Method> = MethodMap[M]['req'] extends void
  ? [payload?: void, opts?: RpcOptions]
  : [payload: MethodMap[M]['req'], opts?: RpcOptions];

function timeoutFor(method: string): number {
  if (method === 'capture.active') return RPC_TIMEOUTS.CAPTURE_ACTIVE;
  if (method.startsWith('ai.')) return RPC_TIMEOUTS.AI_JOB;
  return RPC_TIMEOUTS.DEFAULT;
}

export async function rpc<M extends Method>(method: M, ...args: RpcArgs<M>): Promise<MethodMap[M]['res']> {
  const [payload, opts] = args as [unknown, RpcOptions | undefined];
  const env = makeEnvelope('req', method, payload);
  const timeoutMs = opts?.timeoutMs ?? timeoutFor(method);

  const res = (await Promise.race([
    browser.runtime.sendMessage(env) as Promise<Envelope<MethodMap[M]['res']>>,
    new Promise<never>((_, reject) => {
      // timeoutMs <= 0：不设超时，只等 abort
      const t = timeoutMs > 0 ? setTimeout(() => reject(new KeeperError('E_CANCELLED', '后台响应超时', { method })), timeoutMs) : null;
      opts?.signal?.addEventListener('abort', () => {
        if (t) clearTimeout(t);
        reject(new KeeperError('E_CANCELLED', '请求已取消'));
      });
    }),
  ]).catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    if (/Receiving end does not exist|Could not establish connection/i.test(msg)) {
      throw new KeeperError('E_METHOD_NOT_FOUND', '后台未就绪，请重新加载扩展');
    }
    throw e;
  })) as Envelope<MethodMap[M]['res']>;

  if (!res || typeof res !== 'object') {
    throw new KeeperError('E_INTERNAL', '后台返回了空响应');
  }
  if (res.error) throw new KeeperError(res.error.code, res.error.message, res.error.detail);
  return res.payload as MethodMap[M]['res'];
}

/** BG → CS：tabs.sendMessage 的 thin wrapper（envelope + 错误包装） */
export async function csRpc<T = unknown>(
  tabId: number,
  method: string,
  payload?: unknown,
  opts: { timeoutMs?: number } = {},
): Promise<T> {
  const env: Envelope = {
    v: PROTOCOL_VERSION,
    kind: 'req',
    id: crypto.randomUUID(),
    method,
    ...(payload !== undefined ? { payload } : {}),
    ts: Date.now(),
  };
  try {
    // 默认按短请求算超时；长时间任务（cs.parse 翻屏）必须显式传 timeoutMs: 0
    const timeoutMs = opts.timeoutMs ?? RPC_TIMEOUTS.DEFAULT;
    const res = (await Promise.race([
      browser.tabs.sendMessage(tabId, env) as Promise<Envelope<T>>,
      new Promise<never>((_, reject) =>
        // timeoutMs <= 0：不设超时（内容脚本会一直翻到顶再返回）
        timeoutMs > 0
          ? setTimeout(() => reject(new KeeperError('E_READINESS_TIMEOUT', '页面响应超时')), timeoutMs)
          : new Promise<never>(() => undefined),
      ),
    ])) as Envelope<T>;
    if (!res) throw new KeeperError('E_ADAPTER_MISSING', '页面未响应');
    if (res.error) throw new KeeperError(res.error.code, res.error.message, res.error.detail);
    return res.payload as T;
  } catch (e) {
    if (e instanceof KeeperError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    if (/Receiving end does not exist|Could not establish connection/i.test(msg)) {
      throw new KeeperError('E_ADAPTER_MISSING', '内容脚本未注入，请刷新页面');
    }
    throw new KeeperError('E_ADAPTER_MISSING', msg.slice(0, 60));
  }
}

/** 给 UI 用的安全包装：把任意异常转成 ApiError 再抛 */
export async function safeRpc<M extends Method>(
  method: M,
  ...args: RpcArgs<M>
): Promise<{ ok: true; data: MethodMap[M]['res'] } | { ok: false; error: ReturnType<typeof toApiError> }> {
  try {
    const data = await rpc(method, ...args);
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: toApiError(e) };
  }
}

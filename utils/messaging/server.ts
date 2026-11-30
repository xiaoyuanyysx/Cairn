/**
 * L1 · BG 侧方法注册表与分发（ARCHITECTURE §6.1）
 *
 * 分发策略：静态表 + 每个 handler 声明 needs，由 guards 统一校验，
 * 让「BG 里调 picker」这类错误在开发期就抛，而不是线上静默失败。
 */
import { browser } from 'wxt/browser';
import { KeeperError, toApiError } from '@/utils/shared/errors';
import type { Envelope, Method, MethodMap, Needs, SenderInfo } from './protocol';
import { PROTOCOL_VERSION } from './protocol';
import {
  REQUIRED_KEYS,
  assertEnvelope,
  assertNeeds,
  assertSender,
  assertShape,
  toSenderInfo,
} from './guards';

type Handler<M extends Method> = (
  payload: MethodMap[M]['req'],
  sender: SenderInfo,
) => Promise<MethodMap[M]['res']> | MethodMap[M]['res'];

interface Registration {
  needs: Needs;
  handle: (payload: unknown, sender: SenderInfo) => Promise<unknown> | unknown;
}

const registry = new Map<string, Registration>();

export function register<M extends Method>(method: M, needs: Needs, handle: Handler<M>): void {
  registry.set(method, {
    needs,
    handle: handle as (p: unknown, s: SenderInfo) => Promise<unknown> | unknown,
  });
}

export function registeredMethods(): string[] {
  return [...registry.keys()];
}

function resEnvelope<T>(id: string, method: string, payload?: T, error?: Envelope['error']): Envelope<T> {
  return {
    v: PROTOCOL_VERSION,
    kind: 'res',
    id,
    method,
    ...(payload !== undefined ? { payload } : {}),
    ...(error ? { error } : {}),
    ts: Date.now(),
  };
}

export async function dispatch(raw: unknown, rawSender: unknown): Promise<Envelope> {
  let env: Envelope;
  try {
    env = assertEnvelope(raw);
  } catch (e) {
    const err = toApiError(e);
    return resEnvelope((raw as Envelope)?.id ?? '', (raw as Envelope)?.method ?? '', undefined, err);
  }

  try {
    const sender = assertSender(rawSender);
    const reg = registry.get(env.method);
    if (!reg) {
      // 九成是扩展没重新加载：Chrome 按 manifest 版本缓存 SW 脚本，
      // 版本号不变的「重新加载」可能仍在跑旧的 background → 新页面对旧后台
      throw new KeeperError(
        'E_METHOD_NOT_FOUND',
        `未实现的方法：${env.method}（后台版本可能是旧的，请在扩展管理页重新加载扩展）`,
      );
    }
    assertNeeds(reg.needs, sender);
    assertShape(env.method as Method, env.payload, REQUIRED_KEYS[env.method as Method]);

    const payload = await reg.handle(env.payload, sender);
    return resEnvelope(env.id, env.method, payload);
  } catch (e) {
    const err = toApiError(e);
    if (err.code === 'E_INTERNAL') console.error('[aick] handler failed', env.method, e);
    return resEnvelope(env.id, env.method, undefined, err);
  }
}

let installed = false;

/** 在 background 装配最后调用一次 */
export function installServer(): void {
  if (installed) return;
  installed = true;

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // 只处理 req；evt 由 UI 侧自己的 listener 消费
    if (!message || (message as Envelope).kind !== 'req') return false;
    dispatch(message, sender)
      .then((res) => sendResponse(res))
      .catch((e) => {
        const err = toApiError(e);
        const m = message as Envelope;
        sendResponse(resEnvelope(m.id, m.method, undefined, err));
      });
    return true; // 保持消息通道，异步 sendResponse
  });
}

export function senderOf(sender: unknown): SenderInfo {
  return toSenderInfo(sender);
}

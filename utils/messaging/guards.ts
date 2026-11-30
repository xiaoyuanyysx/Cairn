/**
 * L1 · 入口校验（ARCHITECTURE §6.1）
 * 所有 handler 必须先过这里：协议版本、来源、payload 形状。
 */
import { browser } from 'wxt/browser';
import type { Envelope, Method, Needs, SenderInfo } from './protocol';
import { PROTOCOL_VERSION } from './protocol';
import { KeeperError } from '@/utils/shared/errors';

const EXTENSION_URL_RE = /^(chrome|moz)-extension:\/\//;

export function toSenderInfo(sender: unknown): SenderInfo {
  const s = sender as {
    tab?: { id?: number; url?: string };
    frameId?: number;
    id?: string;
    url?: string;
    origin?: string;
    documentId?: string;
  } | null;

  /**
   * 绝对不能再用 `typeof sender.tab === 'undefined'` 来判断扩展页面。
   * dashboard / settings 都是用 tabs.create 在标签页里打开的，
   * Chrome 对这种页面同样会填 sender.tab，旧判据会把它们误判成普通网页，
   * 进而让所有 needs='userGesture' 的方法在 assertNeeds 里被拒（E_INVALID_ARG）。
   *
   * 唯一可靠的判据是协议：扩展页面 = chrome-extension:// / moz-extension://，
   * 内容脚本 = 站点地址。要求「所有已知 URL 都是扩展协议」，宁可从严。
   */
  const urls = [s?.url, s?.tab?.url, s?.origin].filter(
    (u): u is string => typeof u === 'string' && u.length > 0,
  );
  const fromExtensionPage = urls.length > 0 && urls.every((u) => EXTENSION_URL_RE.test(u));

  return {
    tabId: s?.tab?.id,
    tabUrl: s?.tab?.url,
    frameId: s?.frameId,
    fromExtensionPage,
    documentId: s?.documentId,
  };
}

/** 只接受本扩展 origin；拒绝网页直接调 BG */
export function assertSender(sender: unknown): SenderInfo {
  const raw = sender as { id?: string; url?: string; origin?: string } | null;
  const selfId = browser.runtime.id;
  if (raw?.id && raw.id !== selfId) {
    throw new KeeperError('E_INVALID_ARG', '非法的消息来源');
  }
  const info = toSenderInfo(sender);
  if (!raw?.id) {
    // content script 的消息一定带 id；没有 id 说明来自普通网页
    throw new KeeperError('E_INVALID_ARG', '非法的消息来源');
  }
  if (!info.fromExtensionPage && typeof info.tabId !== 'number') {
    // 扩展页面（扩协议 URL）或已注入内容脚本的标签页，二者之外一律拒绝
    throw new KeeperError('E_INVALID_ARG', '非法的消息来源');
  }
  return info;
}

export function assertEnvelope(env: unknown): Envelope {
  const e = env as Envelope | null;
  if (!e || typeof e !== 'object') throw new KeeperError('E_INVALID_ARG', '消息格式错误');
  if (e.v !== PROTOCOL_VERSION) {
    throw new KeeperError('E_INVALID_ARG', `协议版本不匹配（期望 ${PROTOCOL_VERSION}）`, {
      expectedVersion: PROTOCOL_VERSION,
      got: e.v,
    });
  }
  if (e.kind !== 'req') throw new KeeperError('E_INVALID_ARG', '只接受 req 消息');
  if (typeof e.method !== 'string' || !e.method) {
    throw new KeeperError('E_INVALID_ARG', '缺少 method');
  }
  return e;
}

export function assertNeeds(needs: Needs, sender: SenderInfo): void {
  if (needs === 'tab' && typeof sender.tabId !== 'number') {
    throw new KeeperError('E_NO_ACTIVE_TAB', '该操作需要在站点标签页中发起');
  }
  if (needs === 'userGesture' && !sender.fromExtensionPage) {
    // BG 无法感知用户激活态，只能要求调用方是扩展页面（ADR-03）
    throw new KeeperError('E_INVALID_ARG', '该操作必须在看板或设置页中发起');
  }
}

/** 轻量形状校验：只校验必须存在的顶层字段 */
export function assertShape(
  method: Method,
  payload: unknown,
  requireKeys: string[] = [],
): void {
  if (!requireKeys.length) return;
  const p = payload as Record<string, unknown> | null;
  for (const key of requireKeys) {
    if (p == null || p[key] === undefined) {
      throw new KeeperError('E_INVALID_ARG', `${method} 缺少参数 ${key}`);
    }
  }
}

export const REQUIRED_KEYS: Partial<Record<Method, string[]>> = {
  'capture.job.pause': ['jobId'],
  'capture.job.resume': ['jobId'],
  'capture.job.cancel': ['jobId'],
  'capture.job.retryFailed': ['jobId'],
  'capture.job.start': ['scope', 'mode'],
  'sites.account.probe': ['site'],
  'sites.health.reset': ['site'],
  'sites.enabled.set': ['site', 'enabled'],
  'conv.get': ['id', 'withMessages'],
  'conv.delete': ['ids', 'deleteFiles'],
  'conv.markSourceDeleted': ['ids'],
  'scheme.create': ['name'],
  'scheme.update': ['id'],
  'scheme.activate': ['id'],
  'scheme.delete': ['id', 'confirm'],
  'category.list': ['schemeId'],
  'category.create': ['schemeId', 'name'],
  'category.update': ['id'],
  'category.reorder': ['schemeId', 'orderedIds'],
  'category.delete': ['id'],
  'category.impact': ['id'],
  'assign.set': ['schemeId', 'convIds', 'categoryIds', 'mode'],
  'assign.unlock': ['schemeId', 'convIds'],
  'assign.bulkApply': ['schemeId', 'fromCategoryId', 'toCategoryIds'],
  'export.dir.bind': ['handleKey', 'displayPath', 'channel'],
  'export.conv': ['convIds'],
  'export.refreshFrontMatter': ['convIds'],
  'stats.content': ['schemeId'],
  'stats.trends': ['metric', 'range'],
  'docs.resolve': ['ids', 'action'],
  'ai.provider.upsert': ['provider'],
  'ai.provider.remove': ['id'],
  'ai.provider.test': ['providerId', 'modelId'],
  'ai.model.setDefault': ['modelRef'],
  'ai.job.start': ['type'],
  'ai.suggest.list': ['schemeId'],
  'ai.job.pause': ['jobId'],
  'ai.job.resume': ['jobId'],
  'ai.job.cancel': ['jobId'],
  'ai.job.retryBatch': ['jobId', 'batchIndex'],
  'ai.actionItems.update': ['id', 'status'],
  'intent.judge': ['query'],
  'ai.ask': ['query'],
  'ai.ask.remove': ['id'],
  'storage.clearCache': ['what'],
  'db.wipe': ['confirm'],
};

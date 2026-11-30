/**
 * L3 · 单会话采集（ARCHITECTURE §6.4）
 *
 * 不变量：
 *  - 入库成功即视为采集成功；落盘失败只降级为 pendingExport
 *  - 采集更新不清除分类与锁定（只写 conversations/messages/attachments）
 *  - contentHash 相同则不写文件（由 exportService 判定）
 */
import { browser } from 'wxt/browser';
import { KeeperError, toApiError } from '@/utils/shared/errors';
import type { Account, CaptureLog, Conversation, SiteKey } from '@/utils/shared/types';
import { isoNow, uuid } from '@/utils/shared/util';
import type { CaptureResult } from '@/utils/shared/api-types';
import { siteDisplayName } from '@/utils/shared/constants';
import { isPlaceholderAccountName } from '@/utils/shared/account';
import { csRpc } from '@/utils/messaging/client';
import { broadcast } from '@/utils/messaging/ports';
import { resolve } from '@/utils/adapters/registry';
import { normalizeConversation } from '@/utils/adapters/normalize';
import type { RawConversation } from '@/utils/adapters/types';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as siteRepo from '@/utils/db/repos/sites';
import * as accountRepo from '@/utils/db/repos/accounts';
import { addCaptureLog, pruneCaptureLogs } from '@/utils/db/repos/logs';
import { getExportState } from '@/utils/db/repos/exportState';
import { recordHealth } from './health';
import { persistCapture } from './persist';
import { exportConversations } from '../export/exportService';

export interface SenderInfoLike {
  tabId?: number;
  tabUrl?: string;
}

async function pickTab(tabId?: number, sender?: SenderInfoLike): Promise<{ id: number; url: string }> {
  const id = tabId ?? sender?.tabId;
  if (typeof id !== 'number') {
    throw new KeeperError('E_NO_ACTIVE_TAB', '请先在目标站点打开一个对话页');
  }
  try {
    const tab = await browser.tabs.get(id);
    return { id, url: tab.url ?? sender?.tabUrl ?? '' };
  } catch {
    throw new KeeperError('E_NO_ACTIVE_TAB', '标签页已关闭，请重新打开');
  }
}

async function detectAccount(tabId: number, site: SiteKey): Promise<{ account: Account; uncertain: boolean }> {
  try {
    const acc = await csRpc<Account | null>(tabId, 'cs.detectAccount', undefined, { timeoutMs: 6_000 });
    // 只有认出真实昵称才落库：占位名（未知账号 / 未登录）写进去会让站点管理凭空多一个账号
    if (acc && acc.isLoggedIn && !isPlaceholderAccountName(acc.displayName)) {
      const saved = await accountRepo.upsertDetected({
        id: acc.id,
        site,
        displayName: acc.displayName,
        ...(acc.avatarUrl ? { avatarUrl: acc.avatarUrl } : {}),
        isLoggedIn: true,
      });
      return { account: saved, uncertain: false };
    }
  } catch {
    /* 探测失败不阻断采集 */
  }
  const siteName = siteDisplayName(site);
  return {
    account: {
      id: `${site}:default`,
      site,
      displayName: `${siteName} 默认账号`,
      isLoggedIn: true,
      detectedAt: isoNow(),
      lastSeenAt: isoNow(),
    },
    uncertain: true,
  };
}

function noExportReason(e: unknown): CaptureResult['skipReason'] {
  const code = toApiError(e).code;
  if (code === 'E_PERMISSION_DENIED') return 'permission-denied';
  if (code === 'E_DIR_NOT_BOUND') return 'no-directory';
  if (code === 'E_QUOTA_EXCEEDED') return 'quota';
  return 'permission-denied';
}

/**
 * cs.parse 的最长等待：0 = 不限时。
 *
 * 虚拟列表要一屏一屏往上翻，几百条的会话翻 2~3 分钟很正常。以前给 20s/30s/150s，
 * 结果都是「翻到一半被掐断，只导出最后一屏」。既然内容脚本本身会在翻到顶 / 连续
 * 空转时自己停，外层就不该再拿秒数猜它要跑多久 —— 导完为止。
 */
const PARSE_TIMEOUT_MS = 0;

/**
 * 正在翻屏解析的标签页。
 *
 * 既然不设时间预算，就必须留一个「叫停」的口子：否则某页卡住时，
 * 侧边栏的按钮会一直转圈，批量任务也停在原地。
 */
const inFlightParses = new Set<number>();

/**
 * 中断正在进行的采集。
 *
 * 三个粒度：`tabId`（单页）、`tabIds`（某个任务占用的那些标签页）、都不给（全部）。
 * 多任务并存时**不能**再随手用「全部」：取消任务 A 会把任务 B 正在翻屏的页面
 * 一起叫停，B 的那一条就白采了（还会计成失败）。
 */
export async function cancelActiveCapture(p: {
  tabId?: number;
  tabIds?: number[];
}): Promise<{ ok: boolean }> {
  const targets = p.tabId
    ? [p.tabId]
    : p.tabIds
      ? p.tabIds.filter((id) => inFlightParses.has(id))
      : [...inFlightParses];
  let ok = false;
  for (const id of targets) {
    try {
      await csRpc(id, 'cs.abort', undefined, { timeoutMs: 3_000 });
      ok = true;
    } catch {
      /* 页面已关闭 / 内容脚本不在：忽略，集合照样清掉 */
    }
    inFlightParses.delete(id);
  }
  return { ok };
}

/**
 * 把「正在这个标签页上做的事」登记进可中断集合。
 *
 * 以前只有 `cs.parse`（翻屏解析）会登记，而 `cs.list`（滚侧边栏列清单）要跑几分钟 ——
 * 用户点取消时 `cancelActiveCapture` 找不到这个标签页，连 `cs.abort` 都不会发，
 * 只能干等清单自己滚完。这个包装让「列清单」也变成可中断的操作。
 */
export async function withCancelableTab<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  inFlightParses.add(tabId);
  try {
    return await fn();
  } finally {
    inFlightParses.delete(tabId);
  }
}

export async function captureActive(
  p: {
    tabId?: number;
    exportNow?: boolean;
    /**
     * 侧边栏行上读到的时间（很多站点只给「昨天 / 11月20日」）。
     * 会话里没有消息时间戳时用它当 `lastMessageAt` —— 否则文件名的日期会变成
     * 「导出这一天」，看起来每份文档都是今天聊的。
     */
    lastMessageAt?: string;
  },
  sender?: SenderInfoLike,
): Promise<CaptureResult> {
  const started = Date.now();
  const tab = await pickTab(p.tabId, sender);
  const url = new URL(tab.url);
  const hit = resolve(url);
  if (!hit) throw new KeeperError('E_UNSUPPORTED_SITE', '当前页面不是支持的 AI 平台');

  const { siteKey, adapter } = hit;
  const siteRow = await siteRepo.get(siteKey);
  if (siteRow && !siteRow.enabled) throw new KeeperError('E_SITE_DISABLED', '该站点已停用');

  // 1) 探活（CS 未注入时给出可执行提示）
  try {
    await csRpc(tab.id, 'cs.ping', undefined, { timeoutMs: 5_000 });
  } catch {
    throw new KeeperError('E_ADAPTER_MISSING', '内容脚本未注入，请刷新页面后重试');
  }

  // 2) 账号
  const { account, uncertain } = await detectAccount(tab.id, siteKey);

  // 3) readiness（超时按快照采集，不失败）
  let partial = false;
  try {
    const ready = await csRpc<{ ready: boolean; partial: boolean }>(
      tab.id,
      'cs.readiness',
      { timeoutMs: 15_000 },
      { timeoutMs: 20_000 },
    );
    partial = ready.partial || !ready.ready;
  } catch {
    partial = true;
  }

  // 4) 解析
  // 虚拟列表的长对话要一屏一屏往上翻（100 条的会话可能翻 80+ 屏、几百条要翻几分钟），
  // 任何秒级超时都会在翻到一半时把请求掐断，表现为「只导出最后一屏」。所以这里不限时：
  // 内容脚本翻到顶（或连续空转）后自己返回，上层只负责等。
  let raw: RawConversation;
  inFlightParses.add(tab.id);
  try {
    raw = await csRpc<RawConversation>(tab.id, 'cs.parse', { mode: 'current' }, { timeoutMs: PARSE_TIMEOUT_MS });
  } catch (e) {
    const err = toApiError(e);
    // 用户主动停止（cs.abort）：不是站点问题，别记错误日志、也别拉低站点健康度
    if (err.code === 'E_CANCELLED') throw e;
    await addCaptureLog(buildLog(siteKey, 'error', adapter.version, started, err.code));
    await recordHealth(siteKey, 'error', adapter.version);
    throw e;
  } finally {
    inFlightParses.delete(tab.id);
  }

  if (!raw || !raw.turns?.length) {
    await addCaptureLog(buildLog(siteKey, 'empty', adapter.version, started, 'E_PARSE_EMPTY'));
    await recordHealth(siteKey, 'empty', adapter.version);
    throw new KeeperError('E_PARSE_EMPTY', '未解析到消息，站点可能已改版');
  }

  // 页面里没有消息时间戳时，用侧边栏行上读到的时间兜底（只到日期粒度）。
  // 归一化器优先用最后一条消息的 createdAt，这里只是「没有更好的信息」时的补位。
  if (!raw.lastMessageAt && p.lastMessageAt) raw.lastMessageAt = p.lastMessageAt;

  // 虚拟列表没翻到顶 / 还有洞时解析层会标 partial；
  // 「页面文本快照」（结构化解析失败后的兜底）也一定是 partial —— 它不分角色、
  // 不含思考/附件，不能当成完整会话覆盖旧数据
  if (raw.partial) partial = true;
  const snapshot = Boolean(raw.snapshot);
  // 结构自愈的结果：多轮、能看，但角色可能是猜的、思考/附件基本没有
  const recovered = Boolean(raw.recovered);

  // 5) 归一化
  const existing = await convRepo.findByRemote(siteKey, account.id, raw.remoteId);

  // 快照只用来「补空白」，绝不能覆盖已有的结构化记录：
  // 一条完整会话（多条消息、带思考/附件）被一整页纯文本顶掉就是不可逆的数据损失。
  // 这种情况保留旧数据 + 明确报错，让健康度亮起来等人去修适配器。
  if (snapshot && existing && !existing.snapshot) {
    await addCaptureLog(buildLog(siteKey, 'partial', adapter.version, started, 'E_PARSE_EMPTY', existing.id));
    await recordHealth(siteKey, 'empty', adapter.version);
    throw new KeeperError('E_PARSE_EMPTY', '本次未解析到消息，已保留上次的完整记录');
  }

  // 结构自愈同理，但放宽一档：它至少分出了轮次，条数比旧记录多时允许覆盖（补齐长对话）
  if (
    recovered &&
    existing &&
    !existing.snapshot &&
    !existing.recovered &&
    existing.messageCount >= raw.turns.length
  ) {
    await addCaptureLog(buildLog(siteKey, 'partial', adapter.version, started, 'E_PARSE_EMPTY', existing.id));
    await recordHealth(siteKey, 'empty', adapter.version);
    throw new KeeperError('E_PARSE_EMPTY', '本次只解析出降级结果，已保留上次的完整记录');
  }

  /**
   * 这次只采到一部分，而库里那条更完整。
   *
   * 长对话没翻到顶、页面还在渲染、虚拟列表只挂了几条 —— 都会走到这里。
   * 以前照样覆盖：批量重跑一遍，好好的一条长会话就被截成十几条，用户看到的
   * 是「导出来的东西不对 / 变短了」，而且没有第二次机会（旧数据已经没了）。
   * 和快照兜底同样的原则：残缺结果绝不覆盖完整记录。
   */
  if (partial && existing && !existing.partial && raw.turns.length < existing.messageCount) {
    // 记日志但不失败：数据没丢，失败的只是「这一次没采全」。
    // 判成失败会让批量任务计入「连续空采」，几次之后整批被暂停 —— 那才是真事故。
    await addCaptureLog(buildLog(siteKey, 'partial', adapter.version, started, 'E_READINESS_TIMEOUT', existing.id));
    await recordHealth(siteKey, 'success', adapter.version);
    const state = await getExportState(existing.id);
    return {
      convId: existing.id,
      site: siteKey,
      title: existing.title,
      messageCount: existing.messageCount,
      charCount: existing.charCount,
      partial: true,
      updated: false,
      exported: false,
      skipped: true,
      skipReason: 'unchanged',
      ...(state?.filePath ? { filePath: state.filePath } : {}),
      durationMs: Date.now() - started,
    };
  }

  // 条数变少时才读旧消息：区分「原站删了消息」和「这次采得更干净（去重后条目变少）」
  const previous =
    existing && raw.turns.length < existing.messageCount ? await msgRepo.listByConv(existing.id) : null;
  const { conv, messages, attachments } = await normalizeConversation({
    raw,
    site: siteKey,
    accountId: account.id,
    accountUncertain: uncertain,
    adapterVersion: adapter.version,
    existing,
    previous,
    partial,
    capturedAt: isoNow(),
  });

  // 6) 入库（单事务）
  const result: CaptureLog['result'] = partial ? 'partial' : 'success';
  await persistCapture({
    conv,
    messages,
    attachments,
    existing,
    log: buildLog(
      siteKey,
      result,
      adapter.version,
      started,
      // 快照/结构自愈要留明确痕迹：日志里能看出「这次是结构化解析失败」，健康度标 warning，
      // 否则改版会静默地降级，永远没人去修选择器
      snapshot || recovered ? 'E_PARSE_EMPTY' : partial ? 'E_READINESS_TIMEOUT' : undefined,
      conv.id,
    ),
    firstQuery: messages.find((m) => m.role === 'user')?.content,
  });

  await recordHealth(siteKey, snapshot || recovered ? 'empty' : 'success', adapter.version);
  void pruneCaptureLogs(800);

  // 7) 落盘（失败不影响采集结果）
  let exported = false;
  let skipped = false;
  let skipReason: CaptureResult['skipReason'];
  let filePath: string | undefined;

  if (p.exportNow !== false) {
    try {
      const batch = await exportConversations([conv.id]);
      const fail = batch.failed[0];
      if (fail) {
        skipReason = noExportReason({ code: fail.code, retryable: true, message: '' });
      } else if (batch.written > 0) {
        exported = true;
      } else {
        skipped = true;
        skipReason = 'unchanged';
      }
    } catch (e) {
      skipReason = noExportReason(e);
    }
    const state = await getExportState(conv.id);
    filePath = state?.filePath;
  }

  await broadcast('evt.db.changed', { stores: ['conversations', 'messages'] });

  return {
    convId: conv.id,
    site: siteKey,
    title: conv.title,
    messageCount: conv.messageCount,
    charCount: conv.charCount,
    partial,
    updated: Boolean(existing),
    exported,
    skipped,
    ...(skipReason ? { skipReason } : {}),
    ...(filePath ? { filePath } : {}),
    // 降级解析要让用户当场看见：否则「导出后角色全错」会被当成新 bug 报上来
    ...(snapshot ? { degraded: 'snapshot' as const } : recovered ? { degraded: 'recovered' as const } : {}),
    durationMs: Date.now() - started,
  };
}

function buildLog(
  site: SiteKey,
  result: CaptureLog['result'],
  adapterVersion: number,
  started: number,
  errorCode?: CaptureLog['errorCode'],
  convId?: string,
): CaptureLog {
  return {
    id: uuid(),
    site,
    ...(convId ? { convId } : {}),
    result,
    durationMs: Date.now() - started,
    adapterVersion,
    ...(errorCode ? { errorCode } : {}),
    at: isoNow(),
  };
}

/** 采集日志补写（供 jobRunner 复用） */
export async function logCapture(
  site: SiteKey,
  result: CaptureLog['result'],
  adapterVersion: number,
  started: number,
  errorCode?: CaptureLog['errorCode'],
  convId?: string,
): Promise<void> {
  await addCaptureLog(buildLog(site, result, adapterVersion, started, errorCode, convId));
}

/** 供导出服务复用的会话加载 */
export async function loadConvBundle(convId: string): Promise<{
  conv: Conversation;
  messages: Awaited<ReturnType<typeof msgRepo.listByConv>>;
}> {
  const conv = await convRepo.get(convId);
  if (!conv) throw new KeeperError('E_NOT_FOUND', '会话不存在');
  return { conv, messages: await msgRepo.listByConv(convId) };
}

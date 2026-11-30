/**
 * Content Script：只做「桥接 + 按需解析」，不碰 DB / storage / 网络。
 *
 * 依赖图约束（ARCHITECTURE §3）：import 链上只允许 shared(L0) + adapters(L2) + 自身。
 */
import { browser } from 'wxt/browser';
import { HOST_PERMISSIONS, LIMITS, TICK_PORT_NAME } from '@/utils/shared/constants';
import type { SiteKey } from '@/utils/shared/types';
import { KeeperError, toApiError } from '@/utils/shared/errors';
import type { CsMethod, Envelope } from '@/utils/messaging/protocol';
import { PROTOCOL_VERSION } from '@/utils/messaging/protocol';
import { resolve } from '@/utils/adapters/registry';
import type { AdapterContext, ConvStub, RawConversation } from '@/utils/adapters/types';
import { isStreaming, waitFor } from '@/utils/adapters/dom';
import { buildSnapshotConversation } from '@/utils/adapters/snapshot';
import { minimalProbe } from '@/utils/adapters/diagnostics';
import { countChatAnchors, convIdFromAnywhere } from '@/utils/adapters/sidebar';
import { applySniff, sniffedMessageTime, sniffedSessions } from '@/utils/adapters/netsniff';
import { sleep } from '@/utils/shared/util';

const RISK_SELECTORS = [
  '[class*="captcha"]',
  'iframe[src*="captcha"]',
  '[id*="captcha"]',
  '[class*="verify-slider"]',
];

function detectRiskControl(doc: Document): boolean {
  for (const sel of RISK_SELECTORS) {
    if (doc.querySelector(sel)) return true;
  }
  const text = doc.body?.innerText?.slice(0, 500) ?? '';
  return /人机验证|完成验证|安全验证|访问验证|unusual traffic/i.test(text);
}

type Hit = NonNullable<ReturnType<typeof resolve>>;

function currentSite(): Hit {
  const hit = resolve(new URL(location.href));
  if (!hit) throw new KeeperError('E_UNSUPPORTED_SITE', '当前页面不是支持的 AI 平台');
  return hit;
}

/**
 * 当前页的会话 id。
 *
 * 优先用适配器自己的规则：各站 URL 形态差别很大（`/chat/{id}`、`/chat/{agent}/{id}`、
 * `/c/{id}`），通用「取路径末段」在 `?from=history` 之类的页面上会取错。
 * 批量采集靠它核对「点完之后真的跳到目标会话了」，取错就等于没校验。
 */
function convIdNow(adapter: Hit['adapter']): string | null {
  try {
    const url = new URL(location.href);
    const hit = adapter.convIdFromUrl?.(url);
    if (hit) return hit;
    // 站点规则只认 pathname；hash 路由（`#/chat/{id}`）与 `?chatId=` 在这里兜底，
    // 否则「打开后核对会话」这一步对这类站点永远失效
    const anywhere = convIdFromAnywhere(url);
    if (anywhere) return anywhere;
    return url.pathname.match(/\/([A-Za-z0-9_-]{8,})\/?$/)?.[1] ?? null;
  } catch {
    return null;
  }
}

let abort = new AbortController();

/**
 * 最近一次「等流式结束」的结果与时刻。
 *
 * 一次采集里 readiness 会被问三遍（cs.open / cs.readiness / cs.parse 内部），
 * 每遍至少 0.5~1 秒。刚等过就没有必要再等 —— 批量跑几百条时这是几分钟的差距。
 * 记住**结果**而不只是时刻：cs.open 判过 partial 的话，后两次不能谎报 ready。
 */
let lastReady: { at: number; ready: boolean; partial: boolean } = {
  at: 0,
  ready: true,
  partial: false,
};

/** 复用窗口：这段时间内刚做过稳定判定，且页面没在流式输出，就直接复用结果 */
const READINESS_REUSE_MS = 1_500;

function markReady(res: { ready: boolean; partial: boolean }): void {
  lastReady = { at: Date.now(), ready: res.ready, partial: res.partial };
}

function reusableReady(): { ready: boolean; partial: boolean } | null {
  if (Date.now() - lastReady.at >= READINESS_REUSE_MS) return null;
  if (isStreaming(document)) return null;
  return { ready: lastReady.ready, partial: lastReady.partial };
}

/**
 * 隐藏标签页里的等待。
 *
 * Chrome 会把隐藏标签页的 `setTimeout` 压到 ≥1 秒：翻屏一屏本来 100ms，节流后变
 * 1 秒，几十屏就是几十秒 —— 这正是「开了多标签并发也没快多少」的原因（后台标签页
 * 全在被节流）。页面间的端口消息不受计时器节流影响，所以让后台每 50ms 敲一下，
 * 这里的 sleep 按「敲击」推进；前台标签页仍走普通计时器，不受影响。
 *
 * 兜底：后台不可达（端口没连上 / SW 刚被回收）时退回普通计时器，宁可慢，不能卡死。
 */
const tickWaiters = new Set<() => void>();
let tickPort: ReturnType<typeof browser.runtime.connect> | null = null;

function ensureTickPort(): void {
  if (tickPort) return;
  try {
    tickPort = browser.runtime.connect({ name: TICK_PORT_NAME });
    tickPort.onMessage.addListener(() => {
      for (const wake of [...tickWaiters]) wake();
    });
    tickPort.onDisconnect.addListener(() => {
      tickPort = null;
      // 端口断了：把等在节拍上的调用唤醒，让它们自行退回计时器
      for (const wake of [...tickWaiters]) wake();
    });
  } catch {
    tickPort = null;
  }
}

let tickLastUse = 0;
/**
 * 采集结束后别一直挂着端口：连着端口会让 SW 一直不进入空闲、白耗电。
 * 一分钟没有等待就主动断开，下次要采集时再连。
 */
setInterval(() => {
  if (!tickPort) return;
  if (!tickWaiters.size && Date.now() - tickLastUse > 60_000) {
    try {
      tickPort.disconnect();
    } catch {
      /* ignore */
    }
    tickPort = null;
  }
}, 30_000);

function tickSleep(ms: number): Promise<void> {
  if (document.visibilityState !== 'hidden' || ms <= 0) return sleep(ms);
  ensureTickPort();
  tickLastUse = Date.now();
  return new Promise<void>((resolve) => {
    const started = Date.now();
    const wake = (): void => {
      if (Date.now() - started < ms) return;
      tickWaiters.delete(wake);
      resolve();
    };
    tickWaiters.add(wake);
    setTimeout(() => {
      tickWaiters.delete(wake);
      resolve();
    }, ms + 250);
  });
}

function makeCtx(site: SiteKey): AdapterContext {
  return {
    doc: document,
    url: new URL(location.href),
    signal: abort.signal,
    log: (level, msg, detail) => {
      if (level === 'debug') return;
      console[level === 'error' ? 'error' : 'warn'](`[aick:${site}] ${msg}`, detail ?? '');
    },
    sleep: tickSleep,
    waitFor: (predicate, opts) => waitFor(predicate, { ...opts, signal: abort.signal }),
  };
}

function respond(id: string, method: string, payload: unknown): Envelope {
  return { v: PROTOCOL_VERSION, kind: 'res', id, method, payload, ts: Date.now() };
}

function errorResponse(id: string, method: string, e: unknown): Envelope {
  return { v: PROTOCOL_VERSION, kind: 'res', id, method, error: toApiError(e), ts: Date.now() };
}

/* ──────────────────────────── 方法实现 ──────────────────────────── */

let snifferAlive = false;
let snifferWaiters: Array<(alive: boolean) => void> = [];

/** MAIN world 探针回了 pong */
function noteSnifferPong(): void {
  snifferAlive = true;
  const waiters = snifferWaiters;
  snifferWaiters = [];
  for (const w of waiters) w(true);
}

/**
 * 问一下 MAIN world 探针在不在。
 *
 * 内容脚本可能在「扩展更新前就打开的标签页」里被重新注入，此时页面里并没有
 * 探针 —— 光看「没读到时间」分不清是站点不给还是探针没装，所以要一次握手。
 */
function pingSniffer(timeoutMs = 300): Promise<boolean> {
  if (snifferAlive) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (alive: boolean) => {
      if (done) return;
      done = true;
      snifferWaiters = snifferWaiters.filter((w) => w !== waiter);
      resolve(alive);
    };
    const waiter = (alive: boolean) => finish(alive);
    snifferWaiters.push(waiter);
    try {
      window.postMessage({ __aickSniffPing: 1 }, '*');
    } catch {
      finish(false);
      return;
    }
    setTimeout(() => finish(false), timeoutMs);
  });
}

async function handle(method: CsMethod, payload: unknown): Promise<unknown> {
  // 叫停当前的翻屏解析：翻屏本身不设超时（导完为止），所以必须留一个能中断的入口。
  // 放在 currentSite() 之前 —— 哪怕页面已经跳走/不再受支持，也要能停下来。
  if (method === 'cs.abort') {
    abort.abort();
    abort = new AbortController();
    // 叫停后页面状态未知：下一次必须重新等稳定，不能复用旧结论
    lastReady.at = 0;
    return { ok: true };
  }

  const { siteKey: site, adapter } = currentSite();
  const ctx = makeCtx(site);

  switch (method) {
    case 'cs.ping':
      return { alive: true, site, adapterVersion: adapter.version };

    case 'cs.detectAccount':
      return adapter.detectAccount(ctx);

    case 'cs.readiness': {
      // cs.open 刚做完一轮稳定判定：没有新的流式输出就直接复用，
      // 否则每条会话都要在「渲染稳定」上重复烧掉 0.5~1 秒
      const reused = reusableReady();
      if (reused) return { ...reused, elapsedMs: 0 };
      const requested = (payload as { timeoutMs?: number } | undefined)?.timeoutMs ?? LIMITS.READINESS_TIMEOUT_MS;
      const timeoutMs = Math.min(LIMITS.READINESS_TIMEOUT_MS, Math.max(3_000, requested));
      const res = await adapter.readiness(ctx, { timeoutMs });
      markReady(res);
      return { ready: res.ready, partial: res.partial, elapsedMs: res.elapsedMs };
    }

    case 'cs.parse': {
      // 固定顺序：readiness → parseConversation（不允许跳过，避免采到半截流式输出）。
      // 但刚等过就别再等一遍：captureActive 进来时先调 cs.readiness，这里再等一次
      // 纯属重复 —— 每条会话白花 0.6~1 秒，几百条就是几分钟。
      if (!reusableReady()) {
        markReady(await adapter.readiness(ctx, { timeoutMs: LIMITS.READINESS_TIMEOUT_MS }));
      }
      let raw: RawConversation | null = null;
      try {
        raw = await adapter.parseConversation(ctx);
      } catch (e) {
        // 解析器自己抛错（改版后最常见）：不直接当失败，记一笔后走快照兜底
        if (ctx.signal.aborted) throw new KeeperError('E_CANCELLED', '采集已取消');
        ctx.log('warn', '解析失败，尝试页面快照兜底', e);
      }
      // 用户点了「停止」：翻屏不设超时，被中断时手上只有半截数据，不能当完整会话入库
      if (ctx.signal.aborted) throw new KeeperError('E_CANCELLED', '采集已取消');
      if (raw?.turns.length) return raw;

      // 0 轮：先排除风控/登录墙，再做快照。快照的意义是「改版了也不丢内容」，
      // 而不是把风控页存成一条空会话
      if (detectRiskControl(document)) {
        throw new KeeperError('E_RISK_CONTROL', '站点触发风控，请稍后重试');
      }
      const snap = await buildSnapshotConversation({
        doc: document,
        url: new URL(location.href),
        base: raw,
      });
      if (!snap) throw new KeeperError('E_PARSE_EMPTY', '未解析到消息，站点可能已改版');
      ctx.log(
        'warn',
        snap.mode === 'structure' ? '结构自愈接管，已按块降级解析' : '结构化解析为空，已退化为页面文本快照',
        { site, mode: snap.mode, turns: snap.conv.turns.length },
      );
      return snap.conv;
    }

    case 'cs.list': {
      if (!adapter.listConversations) return { items: [], hasMore: false };
      // 每日上限取消后，会话清单不再按「今天还能采几条」截断：全量就是全部。
      // 2000 是给「几千条的超大账号」留的硬上限，避免一次把所有行都渲染出来拖死页面。
      const p = payload as { max?: number; scrollBudgetMs?: number } | undefined;
      const max = Math.min(5000, p?.max ?? 200);
      /**
       * 滚动预算也要透传：清单是「一直滚到最底部」才完整的，上千条会话要滚
       * 六七十屏 + 若干次分页请求。上层只想读一条 URL 时给个短预算（不陪着滚），
       * 全量清单则给足（否则滚到一半就被掐断，看起来就像「只抓到一百多条」）。
       */
      const scrollBudgetMs =
        typeof p?.scrollBudgetMs === 'number' && p.scrollBudgetMs > 0 ? p.scrollBudgetMs : undefined;
      const listed = await adapter.listConversations(ctx, {
        max,
        ...(scrollBudgetMs ? { scrollBudgetMs } : {}),
      });
      // 附带一个极廉价的诊断值：列表为空时，批量任务能把「页面本来就没链接」
      // 和「有链接但没认出来」区分开写进失败原因
      return { ...listed, debug: { chatAnchors: countChatAnchors(document) } };
    }

    case 'cs.open': {
      if (!adapter.openConversation) return { ok: false, ready: false, convId: null };
      const stub = (payload as { stub: ConvStub }).stub;
      const out = await adapter.openConversation(ctx, stub);
      // 适配器可以只返回布尔值，也可以带上「为什么没打开」
      const ok = typeof out === 'boolean' ? out : out.ok;
      const reason = typeof out === 'boolean' ? undefined : out.reason;
      if (!ok) return { ok: false, ready: false, convId: convIdNow(adapter), ...(reason ? { reason } : {}) };
      // 这里的 readiness 只用来告诉上层「渲染好了没」，不必等满：
      // 真正采集前 captureActive 还会再等一次（那一次的结果在 1.5s 内会被 cs.parse 复用），
      // 这里只给它一个短预算，别把批量拖慢
      const ready = await adapter.readiness(ctx, { timeoutMs: 1_200, stableMs: 200 });
      markReady(ready);
      return { ok: true, ready: ready.ready, convId: convIdNow(adapter) };
    }

    case 'cs.pageState': {
      // 指纹用于「打开下一条会话后内容是否真的换过来了」：适配器没实现时给空串，
      // 上层会退回只核对 URL（老行为），不会因此判错
      const sig = adapter.pageSignature?.(ctx);
      return {
        site,
        convId: convIdNow(adapter),
        streaming: isStreaming(document),
        sig: sig?.sig ?? '',
        count: sig?.count ?? 0,
      };
    }

    /**
     * 从页面自己的接口响应里读到的会话时间。
     *
     * 批量任务用它批量修正「当时只能写成采集日」的老记录（一次请求就能拿到整页
     * 会话列表的时间）。取不到时返回空数组，上层保持原样。
     */
    case 'cs.times': {
      const href = location.href;
      // 探针在不在，决定了上层要不要刷新标签页（扩展更新前打开的页面没有它）
      const alive = await pingSniffer();
      return {
        alive,
        ...(sniffedMessageTime(href) ? { maxMessageAt: sniffedMessageTime(href) } : {}),
        sessions: sniffedSessions(href),
      };
    }

    case 'cs.probe': {
      // 适配器自己知道选择器；未实现时给一份最小快照（至少能看到页面标记）
      if (adapter.probe) return adapter.probe(ctx);
      return minimalProbe({
        site,
        url: location.href,
        doc: document,
        messageSelectors: ['[data-message-author-role]', '[data-message-id]', '[class*="message"]'],
      });
    }

    default:
      throw new KeeperError('E_METHOD_NOT_FOUND', `未实现：${method}`);
  }
}

/* ──────────────────────────── 入口 ──────────────────────────── */

export default defineContentScript({
  matches: HOST_PERMISSIONS,
  runAt: 'document_idle',

  main() {
    // background 会在「扩展重载后仍在的旧标签页」里兜底 executeScript，
    // 这里必须幂等：重复注入只保留一份 onMessage 监听
    const scope = window as unknown as { __aickContent?: number };
    if (scope.__aickContent) return;
    scope.__aickContent = 1;

    window.addEventListener('pagehide', () => {
      sendAutoTick('pagehide');
      abort.abort();
      abort = new AbortController();
    });

    /**
     * MAIN world 的嗅探脚本转发过来的接口摘要。
     * 只收同窗口的来源（`ev.source === window`），页面里其它 iframe 的消息不认。
     */
    window.addEventListener('message', (ev) => {
      if (ev.source !== window) return;
      const data = ev.data as
        | { __aickSniff?: number; __aickSniffPong?: number; href?: string; messageMax?: number; sessions?: unknown }
        | undefined;
      if (!data) return;
      if (data.__aickSniffPong === 1) {
        noteSnifferPong();
        return;
      }
      if (data.__aickSniff !== 1) return;
      const href = typeof data.href === 'string' && data.href ? data.href : location.href;
      const sessions = Array.isArray(data.sessions)
        ? (data.sessions as Array<{ id?: string; title?: string; at?: number }>)
            .filter((s) => s && typeof s.at === 'number' && s.at > 0)
            .map((s) => ({ ...(s.id ? { id: String(s.id) } : {}), ...(s.title ? { title: String(s.title) } : {}), at: s.at as number }))
        : [];
      applySniff(href, {
        ...(typeof data.messageMax === 'number' && data.messageMax > 0 ? { messageMax: data.messageMax } : {}),
        sessions,
      });
    });

    // 内容脚本比 MAIN world 晚注入：要一次「首屏补发」，否则页面刚打开时
    // 那几个请求（会话列表 / 消息历史）就白丢了
    try {
      window.postMessage({ __aickSniffAsk: 1 }, '*');
    } catch {
      /* 页面禁用 postMessage 时忽略 */
    }

    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      const env = message as Envelope;
      if (!env || env.v !== PROTOCOL_VERSION || env.kind !== 'req') return false;
      if (!env.method.startsWith('cs.')) return false;

      handle(env.method as CsMethod, env.payload)
        .then((payload) => sendResponse(respond(env.id, env.method, payload)))
        .catch((e) => sendResponse(errorResponse(env.id, env.method, e)));
      return true;
    });

    installAutoSync();
  },
});

/* ──────────────────────────── 自动同步触发（FR-C3） ──────────────────────────── */

const lastTick = new Map<string, number>();
const DEDUP_MS = 60_000;

function sendAutoTick(trigger: 'pagehide' | 'visibility-hidden' | 'spa-route-change'): void {
  let siteKey: SiteKey | null = null;
  try {
    siteKey = resolve(new URL(location.href))?.siteKey ?? null;
  } catch {
    return;
  }
  if (!siteKey) return;

  const convId = location.pathname;
  const now = Date.now();
  if (now - (lastTick.get(convId) ?? 0) < DEDUP_MS) return;
  lastTick.set(convId, now);

  try {
    void browser.runtime
      .sendMessage({
        v: PROTOCOL_VERSION,
        kind: 'req',
        id: crypto.randomUUID(),
        method: 'capture.autoTick',
        payload: { trigger, convId, ts: now },
        ts: now,
      })
      .catch(() => undefined);
  } catch {
    /* BG 未就绪时丢弃，不影响页面 */
  }
}

function installAutoSync(): void {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sendAutoTick('visibility-hidden');
  });

  let lastPath = location.pathname;
  const onRoute = () => {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    sendAutoTick('spa-route-change');
  };

  const push = history.pushState.bind(history);
  history.pushState = (data: unknown, unused: string, url?: string | URL | null) => {
    push(data, unused, url);
    setTimeout(onRoute, 300);
  };

  const replace = history.replaceState.bind(history);
  history.replaceState = (data: unknown, unused: string, url?: string | URL | null) => {
    replace(data, unused, url);
    setTimeout(onRoute, 300);
  };

  window.addEventListener('popstate', () => setTimeout(onRoute, 300));
}

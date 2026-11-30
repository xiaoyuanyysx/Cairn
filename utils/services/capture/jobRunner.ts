/**
 * L3 · 全量采集任务（ARCHITECTURE §4.3 / §6.4）
 *
 * 调度粒度：
 *  - **任务级并行**：`runners` 是 jobId → RunnerFlags 的表，最多 3 个任务同时跑；
 *    每个任务独占自己的标签页/窗口（tabOwners 防抢），暂停/取消只作用于本任务。
 *  - **站点内并行**：按 capture.concurrency 开多个 worker，谁空下来谁领下一条
 *    （见 SiteQueue / runSite），会话间只补足最小间隔（convGap）。
 *
 * 为什么额外 worker 要单独开窗口：Chrome 里同一个窗口只有一个标签页是
 * `visible`，其余标签页既会被计时器节流（setTimeout ≥1s），虚拟列表也常常不渲染 ——
 * 以前用同窗口的后台标签页做「并发」，两条采不全就自动回退串行，用户看到的
 * 就是「多线程根本没同时跑」。给每个 worker 一个**不抢焦点的小窗口**后，它的
 * 标签页是可见的，渲染与计时器都和前台一样，并行才真的成立。
 *
 * 每完成一个会话写一次检查点（串行写），SW 被回收后可从 convIndex 续跑。
 */
import { browser } from 'wxt/browser';
import { KeeperError, describeError, toApiError } from '@/utils/shared/errors';
import type { CaptureJob, ErrorCode, Settings, SiteKey } from '@/utils/shared/types';
import { sleep, uuid } from '@/utils/shared/util';
import { SITE_KEYS } from '@/utils/shared/types';
import { isCaptureSite, siteHomeUrl } from '@/utils/shared/constants';
import type { CaptureJobState } from '@/utils/shared/api-types';
import { getSettings } from '@/utils/settings/store';
import { csRpc } from '@/utils/messaging/client';
import { broadcast, publish } from '@/utils/messaging/ports';
import { resolve } from '@/utils/adapters/registry';
import type { ConvStub } from '@/utils/adapters/types';
import * as siteRepo from '@/utils/db/repos/sites';
import * as jobRepo from '@/utils/db/repos/captureJobs';
import * as convRepo from '@/utils/db/repos/conversations';
import * as stateRepo from '@/utils/db/repos/exportState';
import { captureActive, cancelActiveCapture, withCancelableTab } from './captureService';
import { beginExportBatch, endExportBatch, exportConversations } from '@/utils/services/export/exportService';
import { createCheckpoint, saveCheckpoint } from './checkpoint';
import { isRiskControlError, RISK_CONTROL_HINT } from './rateLimit';

interface RunnerFlags {
  jobId: string;
  paused: boolean;
  cancelled: boolean;
  /** 本任务独占的标签页（主标签页 + 并发 worker），取消时只掐这些 */
  tabs: Set<number>;
  /** 本任务自己开的窗口（里面只有采集标签页），收尾时关掉 */
  windows: Set<number>;
  /** 站点 → 本任务在这一站点的「主标签页」 */
  siteTabs: Map<SiteKey, number>;
}

/** 同时在跑的任务上限：再多浏览器会被十几个标签页+窗口拖垮 */
export const MAX_PARALLEL_JOBS = 3;

/** jobId → 运行中的任务 */
const runners = new Map<string, RunnerFlags>();

/**
 * tabId → jobId。
 *
 * 两个任务同时跑时，`findTabForSite` 会看到对方正在用的标签页：直接复用就变成
 * 两个任务抢同一个页面（一个在翻这条、另一个要求切到那条），双方都采不全。
 * 所以标签页要登记归属，已经被占用的一律不碰。
 */
const tabOwners = new Map<number, string>();

export function isRunning(): boolean {
  return runners.size > 0;
}

/**
 * 任务是不是「还在跑」。
 *
 * 界面判断「有没有任务在跑」只能用这个，不能拿「runners 里有没有它」代替：
 * 任务收尾时先写终态、再落盘索引/关窗口（大库要几秒），最后才摘运行表 ——
 * 那几秒里 `runningJobIds()` 里还挂着一个已经 completed 的任务。界面若照着
 * 它渲染，就会留下一条「批量抓取中 100%」的幽灵行；而且界面一看到终态就停
 * 轮询，这条行会一直挂到重新打开面板 —— 用户看到的就是「全部抓完了却不结束」。
 */
export function isLiveJobStatus(status: string): boolean {
  return status === 'running' || status === 'queued';
}

/** 兼容旧调用：随便取一个正在跑的任务（UI 请用 runningJobIds） */
export function currentJobId(): string | null {
  return runners.keys().next().value ?? null;
}

export function runningJobIds(): string[] {
  return [...runners.keys()];
}

/**
 * 这个标签页是不是正被某个**还在跑**的采集任务占着。
 *
 * 暂停的任务会把主标签页「停放」起来（归属还留着，续跑要复用它），但那不算占用：
 * 用户暂停期间想手动下载当前对话，不该被一句「该标签页正被任务占用」挡住。
 */
export function isTabBusy(tabId: number): boolean {
  const owner = tabOwners.get(tabId);
  return Boolean(owner && runners.has(owner));
}

/** 某个任务当前占用的标签页（取消/看门狗用） */
export function jobTabIds(jobId: string): number[] {
  return [...(runners.get(jobId)?.tabs ?? [])];
}

function claimTab(flags: RunnerFlags, tabId: number): void {
  flags.tabs.add(tabId);
  tabOwners.set(tabId, flags.jobId);
}

function releaseTab(flags: RunnerFlags, tabId: number): void {
  flags.tabs.delete(tabId);
  if (tabOwners.get(tabId) === flags.jobId) tabOwners.delete(tabId);
}

function newRunner(jobId: string): RunnerFlags {
  return {
    jobId,
    paused: false,
    cancelled: false,
    tabs: new Set<number>(),
    windows: new Set<number>(),
    siteTabs: new Map<SiteKey, number>(),
  };
}

/* ──────────────────────────── tab / window 槽位 ──────────────────────────── */

/** 「进入页面获取数据」预先开好的标签页（sites.batchExport 登记，startJob 取用） */
const preferredTabs = new Map<SiteKey, number>();

export function preferTabForSite(site: SiteKey, tabId: number): void {
  preferredTabs.set(site, tabId);
}

/**
 * 主标签页用哪个：优先「刚为用户打开的那个」，其次是已有标签页。
 *
 * 不能随便挑一个：后台标签页**不绘制**，而元宝/千问这类站点的侧边栏是虚拟滚动，
 * 隐藏标签里可能一条都不渲染 —— 批量采集就会「侧边栏认不出来，只抓到当前页一条」。
 * 已经被别的任务占住的标签页也一律跳过（见 tabOwners）。
 */
async function findFreeTabForSite(site: SiteKey): Promise<number | null> {
  const tabs = await browser.tabs.query({});
  const hits: { id: number; active: boolean; lastAccessed?: number }[] = [];
  for (const t of tabs) {
    if (!t.url || typeof t.id !== 'number') continue;
    if (tabOwners.has(t.id)) continue;
    try {
      const hit = resolve(new URL(t.url));
      if (hit?.siteKey === site) {
        hits.push({ id: t.id, active: Boolean(t.active), lastAccessed: t.lastAccessed });
      }
    } catch {
      /* ignore */
    }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return hits[0]!.id;
}

/** 等内容脚本可用（新标签页/新窗口可能还在加载） */
async function waitForCs(tabId: number, attempts: number, delayMs: number): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    try {
      await csRpc(tabId, 'cs.ping', undefined, { timeoutMs: 2_000 });
      return true;
    } catch {
      if (i === attempts - 1) return false;
      await sleep(delayMs);
    }
  }
  return false;
}

async function tabAlive(tabId: number): Promise<boolean> {
  try {
    await browser.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

/**
 * 给某个任务开一个**独立窗口**里的标签页。
 *
 * 独立窗口的标签页是 `visible`：虚拟列表会渲染、`setTimeout` 也不会被压到 1 秒。
 * `focused: false` 保证不抢用户焦点 —— 用户还在原来的窗口里干自己的事。
 * 同一个窗口里再开标签页是没用的：同窗口只有一个 visible，其余照样是隐藏标签。
 */
async function openSlotWindow(site: SiteKey, flags: RunnerFlags): Promise<number | null> {
  try {
    const win = await browser.windows.create({
      url: siteHomeUrl(site) ?? 'about:blank',
      focused: false,
      type: 'normal',
    });
    if (win?.id !== undefined) {
      flags.windows.add(win.id);
      void setWorkerWindow(win.id, true);
    }
    const tabId = win?.tabs?.[0]?.id;
    if (typeof tabId !== 'number') return null;
    claimTab(flags, tabId);
    await waitForCs(tabId, 25, 400);
    return tabId;
  } catch {
    return null;
  }
}

/**
 * 采集窗口的白色名单（存在 storage 里）。
 *
 * SW 被回收时来不及关窗口，那些「只有采集用标签页」的窗口就会留在桌面上。
 * 记住它们的 id，下次 SW 起来先关掉 —— 否则每崩一次多几个窗口。
 */
const WORKER_WINDOWS_KEY = 'aick:workerWindows';

async function workerWindowIds(): Promise<number[]> {
  try {
    const stored = await browser.storage.local.get(WORKER_WINDOWS_KEY);
    const raw = stored?.[WORKER_WINDOWS_KEY];
    return Array.isArray(raw) ? raw.filter((x): x is number => typeof x === 'number') : [];
  } catch {
    return [];
  }
}

async function setWorkerWindow(windowId: number, open: boolean): Promise<void> {
  try {
    const ids = new Set(await workerWindowIds());
    if (open) ids.add(windowId);
    else ids.delete(windowId);
    await browser.storage.local.set({ [WORKER_WINDOWS_KEY]: [...ids] });
  } catch {
    /* 记不住就下次多点残留窗口，不影响采集 */
  }
}

/** SW 启动时清掉上一次被回收时留下的采集窗口 */
export async function closeOrphanWorkerWindows(): Promise<void> {
  const ids = await workerWindowIds();
  if (!ids.length) return;
  for (const id of ids) await browser.windows.remove(id).catch(() => undefined);
  await browser.storage.local.set({ [WORKER_WINDOWS_KEY]: [] }).catch(() => undefined);
}

/** 同一个窗口里开一个后台标签页（parallelWindows 关掉时的退路） */
async function openSlotTab(site: SiteKey, flags: RunnerFlags): Promise<number | null> {
  try {
    const tab = await browser.tabs.create({ url: siteHomeUrl(site) ?? 'about:blank', active: false });
    if (typeof tab.id !== 'number') return null;
    claimTab(flags, tab.id);
    await waitForCs(tab.id, 25, 400);
    return tab.id;
  } catch {
    return null;
  }
}

/**
 * 这个任务的「主标签页」（用户能看见进度的那一个）。
 *
 * 顺序：本任务这个站点已有的标签页 → 「进入页面获取数据」预先打开的 → 用户已开着的
 * 空标签页 → 新窗口（已有别的任务在跑时）/ 新前台标签页。
 */
async function ensureSiteTab(site: SiteKey, flags: RunnerFlags, settings: Settings): Promise<number> {
  const owned = flags.siteTabs.get(site);
  if (owned !== undefined) {
    if (!(await tabAlive(owned))) {
      flags.siteTabs.delete(site);
      releaseTab(flags, owned);
    } else if (await waitForCs(owned, 25, 400)) {
      // 预先登记/暂停停放过的标签页：可能还在后台或还在加载。先切到前台 ——
      // 侧边栏和消息区的虚拟列表只在可见标签里渲染，后台标签直接采会一片空白。
      const tab = await browser.tabs.get(owned).catch(() => null);
      if (tab && !tab.active) await browser.tabs.update(owned, { active: true }).catch(() => undefined);
      return owned;
    } else {
      throw new KeeperError('E_ADAPTER_MISSING', '站点页面未就绪，请稍后重试');
    }
  }

  const adopt = (tabId: number): number => {
    claimTab(flags, tabId);
    flags.siteTabs.set(site, tabId);
    return tabId;
  };

  // 「进入页面获取数据」时后台已经开好了标签页：优先用它，别再多开一个
  const preferred = preferredTabs.get(site);
  if (preferred !== undefined) {
    preferredTabs.delete(site);
    if ((await tabAlive(preferred)) && !tabOwners.has(preferred)) {
      const tab = await browser.tabs.get(preferred).catch(() => null);
      if (tab && !tab.active) await browser.tabs.update(preferred, { active: true }).catch(() => undefined);
      await waitForCs(preferred, 20, 300);
      return adopt(preferred);
    }
  }

  // 已有别的任务在跑：共用一个窗口只会互相抢 visible，主标签页也放进自己的窗口
  const isolate = Boolean(settings.capture.parallelWindows) && runners.size > 1;
  if (!isolate) {
    const existing = await findFreeTabForSite(site);
    if (existing !== null) {
      // 复用用户已打开的标签页，但要把它切到前台：侧边栏/消息区的虚拟滚动只在
      // 可见标签里渲染，后台标签里 DOM 是「没渲染过」的状态，识别率会掉到 0
      const tab = await browser.tabs.get(existing).catch(() => null);
      if (tab && !tab.active) await browser.tabs.update(existing, { active: true }).catch(() => undefined);
      return adopt(existing);
    }
  } else {
    const isolated = await openSlotWindow(site, flags);
    if (isolated !== null) {
      flags.siteTabs.set(site, isolated);
      return isolated;
    }
  }

  const tab = await browser.tabs.create({ url: siteHomeUrl(site) ?? 'about:blank', active: true });
  if (typeof tab.id !== 'number') throw new KeeperError('E_NO_ACTIVE_TAB', '无法创建站点标签页');
  // 等页面可用（CS 注入 + 首屏渲染）
  if (!(await waitForCs(tab.id, 20, 500))) {
    throw new KeeperError('E_ADAPTER_MISSING', '站点页面未就绪，请稍后重试');
  }
  return adopt(tab.id);
}

interface SiteTimeProbe {
  alive: boolean;
  sessions: Array<{ id?: string; title?: string; at: string }>;
}

/**
 * 读一次页面接口里的会话时间（MAIN world 探针转发过来的那份）。
 *
 * 探针是在 `document_start` 装的，所以「页面从加载到首屏请求」这一段它都看得到；
 * 但如果标签页是**扩展更新前**就打开的，页面里根本没有探针 —— 这时返回的
 * `alive` 是 false，刷新一次让探针装上。只刷一次，再拿不到就按「站点没给时间」
 * 处理，不反复折腾用户的标签页。
 */
async function readSiteTimes(tabId: number, flags: RunnerFlags): Promise<SiteTimeProbe | null> {
  const read = async (): Promise<SiteTimeProbe | null> => {
    try {
      return await csRpc<SiteTimeProbe>(tabId, 'cs.times', undefined, { timeoutMs: 2_000 });
    } catch {
      return null;
    }
  };

  let res = await read();
  // 内容脚本可能刚注入、还没装好监听：给它几秒
  for (let i = 0; i < 8 && !res && !halted(flags); i++) {
    await sleep(400);
    res = await read();
  }
  if (res?.alive) return res;

  await browser.tabs.reload(tabId).catch(() => undefined);
  for (let i = 0; i < 12 && !halted(flags); i++) {
    await sleep(600);
    res = await read();
    if (res?.alive) return res;
  }
  return res;
}

/** 全局同时在用的采集窗口上限：多任务叠加时别把桌面铺满 */
const MAX_WORKER_WINDOWS = 6;function workerWindowCount(): number {
  let n = 0;
  for (const f of runners.values()) n += f.windows.size;
  return n;
}

/**
 * 给并发 worker 开一个槽位。
 *
 * `isolate` = 独立窗口（真正的并行）；否则退回同窗口后台标签页（老行为，站点
 * 不渲染时会被 parallelOk 检测到并回退串行）。
 */
async function ensureWorkerSlot(
  site: SiteKey,
  flags: RunnerFlags,
  isolate: boolean,
): Promise<number | null> {
  const slot = isolate ? await openSlotWindow(site, flags) : await openSlotTab(site, flags);
  return slot;
}

/** 关掉一个 worker 槽位：窗口里的那个标签页直接用窗口关（避免留下空窗口） */
async function closeSlot(tabId: number, flags: RunnerFlags): Promise<void> {
  try {
    const tab = await browser.tabs.get(tabId);
    if (tab.windowId !== undefined && flags.windows.has(tab.windowId)) {
      flags.windows.delete(tab.windowId);
      await browser.windows.remove(tab.windowId).catch(() => undefined);
      void setWorkerWindow(tab.windowId, false);
    } else {
      await browser.tabs.remove(tabId).catch(() => undefined);
    }
  } catch {
    /* 已经关掉了 */
  }
  releaseTab(flags, tabId);
}

/**
 * MV3 保活。
 *
 * Service Worker 空闲约 30 秒就会被回收，而一次采集里最长的一段（翻屏解析）
 * 可能几分钟都不产生任何消息 —— 只靠 UI 的 Port 心跳不够：用户切到 AI 站点
 * 那个标签页后，看板变成后台页，`setInterval` 被节流到 1 分钟，中间的空窗
 * 正好把 SW 打死。表现就是「前面几十条都在导，然后突然整个任务不动了」。
 *
 * 任务在跑的时候周期性调一次扩展 API，把空闲计时器顶回去（官方推荐做法）。
 */
function startKeepAlive(): () => void {
  const timer = setInterval(() => {
    void browser.runtime.getPlatformInfo().catch(() => undefined);
  }, 20_000);
  return () => clearInterval(timer);
}

/**
 * 「任务卡住不结束」的兜底看门狗。
 *
 * 正常情况下每条会话都会写检查点（currentConvTitle / done），所以 `updatedAt`
 * 一直在动；单条会话最坏也就 5 分钟（PER_CONV_DEADLINE_MS）。如果 12 分钟里
 * 一条检查点都没写，基本就是某个 await 永远不返回了（页面/RPC 悬挂、标签页被
 * 用户关掉后 CS 不再响应……）。这种时候用户看到的是「进度条满了但一直转圈」，
 * 除了手动取消没有别的出路。
 *
 * 做法：把任务落成 paused 并写清原因，同时掐掉本任务标签页里正在跑的解析 ——
 * 那个 await 往往就卡在这里，掐掉之后 worker 会以 E_CANCELLED 正常退出，
 * 用户点「继续」就能从断点接着跑。
 */
const STALL_MS = 12 * 60_000;

function startStallWatch(jobId: string, flags: RunnerFlags): () => void {
  const timer = setInterval(() => {
    void (async () => {
      if (flags.cancelled || flags.paused) return;
      const job = await jobRepo.get(jobId).catch(() => null);
      if (!job || !isLiveJobStatus(job.status)) return;
      const idle = Date.now() - new Date(job.updatedAt).getTime();
      if (idle < STALL_MS) return;

      flags.paused = true;
      await saveCheckpoint(jobId, {
        status: 'paused',
        message: `任务已 ${Math.round(idle / 60_000)} 分钟没有进展，已暂停。点「继续」会从断点接着跑。`,
      }).catch(() => undefined);
      // 把卡住的解析掐掉：这条 await 不结束，worker 永远走不到下一轮
      await cancelActiveCapture({ tabIds: [...flags.tabs] }).catch(() => undefined);
    })();
  }, 60_000);
  return () => clearInterval(timer);
}

/* ──────────────────────────── 主循环 ──────────────────────────── */

/** 点击没生效时的兜底：直接把标签页导航到会话 URL，并等 CS 重新注入 */
async function navigateTabTo(tabId: number, url: string): Promise<void> {
  await browser.tabs.update(tabId, { url, active: false });
  await sleep(350); // 先让旧文档开始卸载，避免 ping 到上一页
  for (let i = 0; i < 40; i++) {
    try {
      await csRpc(tabId, 'cs.ping', undefined, { timeoutMs: 2_000 });
      return;
    } catch {
      await sleep(300);
    }
  }
  throw new KeeperError('E_ADAPTER_MISSING', '会话页加载超时');
}

/**
 * 只等 CS 可用（不导航）。
 * 用于「合成点击触发了整页跳转」的情况：旧文档被销毁，cs.open 的响应永远回不来，
 * 但页面其实已经切到目标会话了。
 */
async function waitTabReady(tabId: number, timeoutMs = 8_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await csRpc(tabId, 'cs.ping', undefined, { timeoutMs: 2_000 });
      return true;
    } catch {
      await sleep(300);
    }
  }
  return false;
}

/**
 * stub 里「URL 上能体现出来」的会话 id。
 *
 * `sid:` / `u:` / `t:` 这三种是本地生成的（行属性、链接哈希、标题哈希），
 * 跟 URL 上出现的 id 对不上，拿来比较只会把所有会话判成失败。
 */
function urlConvIdOfStub(stub: ConvStub): string | null {
  const raw = stub.remoteId ?? '';
  if (!raw || /^(sid|u|t):/.test(raw)) return null;
  const id = raw.split('#')[0]!;
  return id.length >= 4 ? id : null;
}

/** 去掉查询串（保留 hash）：`…/search/{id}?enter_type=x` → `…/search/{id}` */
function stripQuery(url: string): string {
  try {
    const u = new URL(url);
    if (!u.search) return '';
    u.search = '';
    return u.href;
  } catch {
    return '';
  }
}

/** 页面状态：会话 id + 消息区指纹（内容是否真的换过来了靠它） */
interface PageState {
  convId: string | null;
  sig: string;
  count: number;
}

async function readPageState(tabId: number): Promise<PageState | null> {
  try {
    const s = await csRpc<{ convId?: string | null; sig?: string; count?: number }>(
      tabId,
      'cs.pageState',
      undefined,
      { timeoutMs: 8_000 },
    );
    return { convId: s?.convId ?? null, sig: s?.sig ?? '', count: s?.count ?? 0 };
  } catch {
    return null;
  }
}

/** 标签页当前停在的会话 id（拿不到就是 null：可能是新建对话/首页/未注入） */
async function pageConvId(tabId: number): Promise<string | null> {
  return (await readPageState(tabId))?.convId ?? null;
}

/**
 * 等「消息区真的换成目标会话」。
 *
 * 只核对 URL 是不够的：SPA 切会话时地址栏先落地，消息区还在渲染上一条，
 * 这时候去采集就是「文件名是 B、正文是 A」—— 用户看到的现象是「批量导出的
 * 内容不对/张冠李戴」，而进度条一切正常。
 *
 * @param staleSig 切换前那一屏的指纹。非空时必须等它变化；为空（本来就站在
 *                 目标会话上）只要求「有消息」。
 * @returns ok 换过来了；stale 地址对了但内容没变；wrong 压根没到目标会话
 */
/**
 * 「换过来了吗」的判据（纯函数，便于单测）。
 *
 * ok    = 地址是目标会话，且消息区有内容、内容与切换前不同
 * stale = 地址是目标会话，但消息区还是切换前那一屏（SPA 只换了 URL）
 * wrong = 压根没到目标会话
 */
export function convSwitchVerdict(
  want: string,
  state: { convId: string | null; sig: string; count: number } | null,
  staleSig: string,
): 'ok' | 'stale' | 'wrong' {
  if (!state || state.convId !== want) return 'wrong';
  if (state.count <= 0) return 'stale';
  if (staleSig && state.sig === staleSig) return 'stale';
  return 'ok';
}

async function waitConvSwitched(
  tabId: number,
  want: string,
  staleSig: string,
  budgetMs = 9_000,
): Promise<'ok' | 'stale' | 'wrong'> {
  const deadline = Date.now() + budgetMs;
  let last: PageState | null = null;
  for (;;) {
    last = await readPageState(tabId);
    if (convSwitchVerdict(want, last, staleSig) === 'ok') return 'ok';
    if (Date.now() >= deadline) break;
    // 250ms 一次：切会话通常 300~600ms 就完成，400ms 的轮询平均白等 200ms，
    // 几百条会话累起来就是一两分钟
    await sleep(150);
  }
  return last?.convId === want ? 'stale' : 'wrong';
}

/**
 * 采集期间的「页面还活着吗」看门狗。
 *
 * cs.parse 刻意不限时（长对话要翻几分钟），代价是页面崩溃 / 内容脚本被卸载时
 * 这个请求可能永远不返回 —— 批量任务就停在某一条上不动了，用户看到的是「卡住」。
 * 这里隔一会儿 ping 一次，连续几次没回应就判定页面失联，主动中断这一条。
 */
function startLivenessWatch(tabId: number, onDead: () => void): () => void {
  let stopped = false;
  let miss = 0;
  const timer = setInterval(() => {
    if (stopped) return;
    void csRpc(tabId, 'cs.ping', undefined, { timeoutMs: 6_000 })
      .then(() => {
        miss = 0;
      })
      .catch(() => {
        miss += 1;
        if (!stopped && miss >= 3) {
          stopped = true;
          onDead();
        }
      });
  }, 12_000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/** 把「可能永远不返回的采集请求」和「页面失联判定」赛跑 */
function raceLiveness<T>(tabId: number, work: Promise<T>): Promise<T> {
  let stop = () => undefined as void;
  const dead = new Promise<never>((_, reject) => {
    stop = startLivenessWatch(tabId, () => {
      // 先叫停内容脚本里的翻屏，再让这条会话失败：否则它还占着这个标签页
      void cancelActiveCapture({ tabId }).catch(() => undefined);
      reject(new KeeperError('E_CONV_TIMEOUT', '页面长时间无响应（可能已崩溃或跳走），已跳过这一条'));
    });
  });
  return Promise.race([work, dead]).finally(() => stop());
}

/** 连续多少条打不开就判定「侧边栏点击已失效」：暂停任务，别把整份清单跑成全失败 */
const OPEN_FAIL_STREAK_LIMIT = 4;
/** 连续多少条采不到消息（页面没渲染/未登录/验证页）就暂停 */
const EMPTY_STREAK_LIMIT = 3;

/**
 * 单条会话的总预算。
 *
 * 翻屏解析刻意**不设**内部超时（长对话要几百屏），但那是「一条」的预算，
 * 不能变成「整批」的预算：某一条页面卡住时，以前整批就永远停在那里，
 * 用户看到的就是「前面还能导，到后面就一直不动了」。
 */
const PER_CONV_DEADLINE_MS = 5 * 60_000;

/**
 * 会话之间的等待。
 *
 * 老默认 800ms × 几百条 = 十几分钟纯等待；现在默认 300ms，下限 120ms
 * （再快容易触发风控）。用户主动调大时原样尊重。
 */
function convGap(intervalMs: number, spentMs = 0): number {
  /**
   * 间隔是「相邻两次请求的最小间隔」，不是「每条额外罚站」。
   *
   * 以前一律 `sleep(intervalMs)`：一条会话本身已经花了 1~3 秒（打开 + 翻屏），
   * 再固定睡 300ms 就是白加的 20% 时间；一千条会话 = 5 分钟纯等待。现在只补足
   * 差额 —— 本条耗时已经超过间隔就立刻进下一条。
   */
  const target = Math.max(120, Math.min(3_000, Math.round(intervalMs || 0)));
  return Math.max(0, target - Math.max(0, spentMs));
}

async function withConvDeadline<T>(
  tabId: number,
  work: Promise<T>,
  deadlineMs = PER_CONV_DEADLINE_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          // 先把内容脚本里的翻屏停掉，再抛错：否则它会继续占着这个标签页
          void cancelActiveCapture({ tabId }).catch(() => undefined);
          reject(
            new KeeperError(
              'E_CONV_TIMEOUT',
              `这条会话超过 ${Math.max(1, Math.round(deadlineMs / 60_000))} 分钟仍未结束，已跳过`,
            ),
          );
        }, deadlineMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 「这个新时间比库里更可信吗」的统一口径。
 *
 * 只改两种：原来的值就是采集那天（当时到处都读不到时间）；或者新时间更晚
 * （这条对话后来又聊过）。同一天只允许把「日期」升级成「日期 + 时分」。
 */
function shouldUpdateDate(curRaw: string, capturedAt: string, nextRaw: string): boolean {
  const cur = (curRaw ?? '').slice(0, 10);
  const next = (nextRaw ?? '').slice(0, 10);
  if (!next) return false;
  if (next === cur) return nextRaw.length > (curRaw ?? '').length;
  const wasFallback = Boolean(capturedAt) && cur === capturedAt.slice(0, 10);
  return wasFallback || next > cur;
}

/**
 * 用清单里的行时间，算出「库里哪些已抓对话的日期需要修正」。
 *
 * 只改两种：
 *  1. 原来的值就是采集那天（当时消息区和侧边栏都没给出时间，只能写成抓取日）；
 *  2. 清单里的日期比库里新（这条对话后来又聊过）。
 * 其它情况一律不动 —— 免得把已经对的值改坏（例如行上的「昨天」被解析错）。
 *
 * 第三种是「同一天、但清单给了时分」：顺手把精度提上去（排序和文件名都能到分钟）。
 */
export function dateFixesFromList(
  known: Map<string, { id: string; lastMessageAt: string; capturedAt: string }>,
  stubs: ConvStub[],
): Array<{ id: string; lastMessageAt: string }> {
  const out: Array<{ id: string; lastMessageAt: string }> = [];
  for (const stub of stubs) {
    const when = stub.lastMessageAt;
    if (!when) continue;
    const entry = known.get(stub.remoteId);
    if (!entry?.id) continue;
    if (!shouldUpdateDate(entry.lastMessageAt, entry.capturedAt, when)) continue;
    out.push({ id: entry.id, lastMessageAt: when });
  }
  return out;
}

/** 标题归一（只用于会话列表按标题回退匹配） */
function titleKey(raw: string): string {
  return (raw ?? '')
    .replace(/[…\.·\s]+$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * 用页面接口响应里的「会话最后更新时间」修正已抓对话。
 *
 * 这是侧边栏/消息区都没有时间时（DeepSeek 就是）唯一能批量拿到日期的来源：
 * 页面自己请求会话列表时，那份 JSON 里每条会话都带 `updated_at`。
 * 先按 remoteId 精确匹配，再退回标题 —— 后者的风险是同名会话，所以只在
 * 「按 remoteId 找不到」时使用，并且同一标题出现多条时不猜。
 */
export function dateFixesFromSessions(
  known: Map<string, { id: string; title?: string; lastMessageAt: string; capturedAt: string }>,
  sessions: Array<{ id?: string; title?: string; at: string }>,
): Array<{ id: string; lastMessageAt: string }> {
  const byTitle = new Map<string, { id: string; lastMessageAt: string; capturedAt: string }>();
  const dupTitle = new Set<string>();
  for (const e of known.values()) {
    const key = e.title ? titleKey(e.title) : '';
    if (!key) continue;
    if (byTitle.has(key)) dupTitle.add(key);
    else byTitle.set(key, e);
  }

  const out: Array<{ id: string; lastMessageAt: string }> = [];
  const seen = new Set<string>();
  for (const s of sessions) {
    const at = s.at;
    if (!at) continue;
    let entry = s.id ? known.get(s.id) : undefined;
    if (!entry && s.title) {
      const key = titleKey(s.title);
      if (key && !dupTitle.has(key)) entry = byTitle.get(key);
    }
    if (!entry || seen.has(entry.id)) continue;
    if (!shouldUpdateDate(entry.lastMessageAt, entry.capturedAt, at)) continue;
    seen.add(entry.id);
    out.push({ id: entry.id, lastMessageAt: at });
  }
  return out;
}

/** 两份修正合并：同一个 id 只留一条，精度更高的（字符串更长）优先 */
export function mergeDateFixes(
  a: Array<{ id: string; lastMessageAt: string }>,
  b: Array<{ id: string; lastMessageAt: string }>,
): Array<{ id: string; lastMessageAt: string }> {
  const map = new Map<string, string>();
  for (const f of [...a, ...b]) {
    const prev = map.get(f.id);
    if (!prev || f.lastMessageAt.length > prev.length) map.set(f.id, f.lastMessageAt);
  }
  return [...map.entries()].map(([id, lastMessageAt]) => ({ id, lastMessageAt }));
}

/**
 * 从当前侧边栏现取一条会话的最新 URL。
 *
 * 会话清单是批量开始时快照的，跑到后面侧边栏可能已经改版/重排；
 * 而清单里没有 `url` 的条目（div + onClick 的侧边栏）只能靠点击打开，
 * 点不开就彻底没有办法了。这里用一次 `cs.list` 换一个新鲜的 URL。
 */
async function freshUrlFor(tabId: number, stub: ConvStub): Promise<string | null> {
  try {
    const res = await csRpc<{ items: ConvStub[] }>(
      tabId,
      'cs.list',
      // 这里只要「某一条的 URL」：滚前几屏基本就能命中，别陪着把上千条滚完
      { max: 500, scrollBudgetMs: 12_000 },
      { timeoutMs: 30_000 },
    );
    const norm = (s: string) => (s ?? '').replace(/\s+/g, '').toLowerCase();
    const hit =
      res.items.find((i) => i.remoteId === stub.remoteId) ??
      res.items.find((i) => norm(i.title) === norm(stub.title));
    return hit?.url ?? null;
  } catch {
    return null;
  }
}

/**
 * 在标签页里打开某条会话，并**核对真的站在那条会话上**。
 *
 * 批量采集最致命的失败模式不是「打不开」，而是「以为打开了」：
 * 页面还停在新建对话（或上一条会话）却照常往下采，于是每条都存成同一份内容。
 * 所以这里把「点击 → 核对 → 导航兜底 → 再核对」收成一个动作，主循环和重试共用。
 */
async function openStubOnTab(tabId: number, stub: ConvStub): Promise<void> {
  const want = urlConvIdOfStub(stub);
  let opened = false;
  /** 适配器给的「为什么没打开」：失败列表里带着它，下一轮不用靠猜 */
  let reason: string | undefined;

  /**
   * 切换前那一屏的指纹。
   *
   * 打开下一条会话后，光比 URL 不够：SPA 的地址栏先变、消息区后变，
   * 中间这几百毫秒采下去就是「B 的文件里装着 A 的内容」。这里记下当前内容，
   * 打开之后要求它必须变化 —— 内容没变就说明还在渲染上一条，得继续等。
   */
  const before = want ? await readPageState(tabId) : null;
  /** 本来就站在目标会话上（批量从当前页开始）：内容不用变，只要确实有消息 */
  const alreadyThere = Boolean(before && before.convId === want && before.count > 0);
  const staleSig = alreadyThere ? '' : (before?.sig ?? '');
  /** 这一趟是不是已经整页导航过：导航过的页面不用再为「内容没换」重载第二次 */
  let navigated = false;

  try {
    // 超时要比适配器内部的点击预算宽：cs.open 会「先点标题、再点行」，
    // 最多花十几秒。卡太紧会超时进 catch，被当成「整页跳转成功」，
    // 然后在原页面（常常是新建对话）上采集。
    const res = await csRpc<{ ok: boolean; ready: boolean; convId: string | null; reason?: string }>(
      tabId,
      'cs.open',
      { stub },
      { timeoutMs: 26_000 },
    );
    opened = Boolean(res?.ok);
    reason = res?.reason;
    // 「打开了」不等于「打开了这条」：点偏到新建对话/别的会话时 URL 一样会变
    if (opened && want && res.convId && res.convId !== want) opened = false;
    // 反过来：适配器说没打开，但页面已经站在目标会话上了（点完刚好跳转、或本来就是这一条）
    if (!opened && want && res.convId === want) opened = true;
    // 打开了但消息区还没渲染完：多等一会儿，不然会把上一条的内容当成这条
    if (opened && res.ready === false) await sleep(600);
  } catch {
    // 点击可能触发了整页跳转（CS 被销毁，响应丢失）—— 也可能只是超时。
    // 只看「CS 还活着」会把超时误判成成功，所以必须核对会话 id。
    const alive = await waitTabReady(tabId, 8_000);
    opened = alive && (!want || (await pageConvId(tabId)) === want);
  }

  /**
   * 没有任何会话链接的站点（ima / MiniMax 这类「div + onClick」侧边栏）：
   * 点不开就彻底没有第二条路，所以这里多给一次机会。
   * 侧边栏是虚拟列表，滚动/重渲染后行会被换掉，第一次点空很常见。
   */
  if (!opened && !stub.url) {
    await sleep(220);
    try {
      const retry = await csRpc<{
        ok: boolean;
        ready: boolean;
        convId: string | null;
        reason?: string;
      }>(tabId, 'cs.open', { stub }, { timeoutMs: 12_000 });
      opened = Boolean(retry?.ok);
      if (retry?.reason) reason = retry.reason;
      if (opened && want && retry.convId && retry.convId !== want) opened = false;
      if (opened && retry.ready === false) await sleep(450);
    } catch {
      /* 还是不行：下面按「打不开」处理 */
    }
  }

  if (!opened) {
    // SPA 侧边栏可能不响应合成 click：有 URL 就直接导航过去，比点更可靠。
    // 清单里没有 url（div + onClick 的侧边栏）时，现取一次——否则跑到后面
    // 侧边栏重排、行找不到了，这一整段就全是「无法打开会话」。
    let url = stub.url;
    if (!url) url = (await freshUrlFor(tabId, stub)) ?? undefined;
    if (!url) {
      throw new KeeperError(
        'E_CONV_MISMATCH',
        want
          ? '未能打开目标会话（可能停在新建对话页）'
          : `无法打开会话${reason ? `（${reason}）` : ''}`,
      );
    }
    await navigateTabTo(tabId, url);
    navigated = true;
    /**
     * 导航过去了但 URL 里读不到目标 id：站点的会话地址形状不止一种。
     * 文心一言的会话页既可能是 `/search/{id}?enter_type=sidebar_dialog`，
     * 也可能只认裸路径（带上 `enter_type` 时它反而把页面导回新建对话）。
     * 去掉查询串再试一次，比直接判「打不开」划算 —— 代价只有一次 700ms 的加载。
     */
    if (want && (await pageConvId(tabId)) !== want) {
      const bare = stripQuery(url);
      if (bare && bare !== url) {
        await navigateTabTo(tabId, bare);
        navigated = true;
      }
    }
  }

  if (want) {
    // SPA 的路由是异步落地的：点击/导航之后 URL 可能晚一两拍才变成目标会话地址，
    // 立刻核对会把「其实打开了」判成失败（文心就是这种）。
    // 这里连「消息区内容」一起核对：地址对了、内容还是上一条，等于没打开。
    let verdict = await waitConvSwitched(tabId, want, staleSig, 6_000);

    if (verdict === 'stale' && !alreadyThere && !navigated) {
      /**
       * 地址已经是目标会话，但消息区还停在上一屏（客户端路由只换了 URL）。
       * 再等下去它也可能永远不刷新（某些 SPA 切会话失败就是这个状态），
       * 直接硬导航一次强制重建 —— 代价是一两秒，换来内容是这一条的。
       */
      const url = stub.url ?? (await freshUrlFor(tabId, stub)) ?? undefined;
      if (url) {
        await navigateTabTo(tabId, url);
        navigated = true;
        verdict = await waitConvSwitched(tabId, want, staleSig, 10_000);
      }
    }

    if (verdict === 'wrong') {
      const now = (await readPageState(tabId))?.convId ?? null;
      throw new KeeperError(
        'E_CONV_MISMATCH',
        now
          ? `打开到了别的会话（期望 ${want}，实际 ${now}）`
          : '未能打开目标会话（可能停在新建对话页）',
      );
    }
    if (verdict === 'stale') {
      const now = await readPageState(tabId);
      throw new KeeperError(
        'E_CONV_MISMATCH',
        now && now.count > 0
          ? '页面已切到目标会话，但消息区仍是上一条的内容'
          : '页面已切到目标会话，但没读到任何消息（可能还在加载，或这条会话是空的）',
      );
    }
  }
}

function emitProgress(job: CaptureJob): void {
  publish('capture', 'evt.capture.progress', {
    jobId: job.jobId,
    done: job.done,
    total: job.total,
    currentSite: job.currentSite ?? job.sites[0] ?? 'deepseek',
    currentTitle: job.currentConvTitle ?? '',
    failed: job.failed.length,
  });
}

/**
 * 一个 worker 该不该停。
 *
 * 暂停也让 worker 直接退出（不是原地等）—— 以前 `waitWhilePaused` 是 `while(paused) sleep`，
 * worker 会一直占着标签页/窗口：任务其实还挂在运行表里，新任务开不进来，
 * 而用户点「继续」时那条阻塞的队伍早就跟着页面状态一起烂掉了。
 * 现在暂停 → 整个任务收尾 → 主标签页 park 起来 → 「继续」重建 runner 复用同一个页面。
 */
function halted(flags: RunnerFlags): boolean {
  return flags.cancelled || flags.paused;
}

/* ───────────────────── 并发采集（多标签页） ───────────────────── */

/**
 * 会话清单一次最多取多少条。
 *
 * 以前这里传的是「每日上限」（默认 500），于是全量采集实际被截断在 500 条。
 * 上限取消后清单不再按条数截断；5000 只是给超大账号留的硬顶
 * （上千条的账号很常见，2000 会在「刚好两千多」时悄悄少一截）。
 */
const LIST_MAX = 5_000;

/**
 * 会话清单的滚动预算。
 *
 * 清单是「滚到历史最底部」才完整：一屏十几行，上千条会话就是六七十屏，还要等
 * 若干次「加载更多」的分页请求。以前这里 30 秒超时 + 适配器滚 6 屏，结果就是
 * 用户库里上千条会话、清单里只有一百多条。给到 3 分钟，慢站点也够用。
 */
const LIST_SCROLL_BUDGET_MS = 180_000;

/** 后台标签页采不全几次就判定「这个站点后台不渲染」，回退串行 */
const HIDDEN_MISS_LIMIT = 2;

/** 后台标签页单条会话的等待上限：超过就退回主标签页，别在节流里死等 */
const BACKGROUND_DEADLINE_MS = 90_000;

/**
 * 打开会话后留给消息区的一小拍。
 *
 * 真正的一致性靠 `openStubOnTab` 里的「地址 + 内容指纹」核对，这里只是让渲染
 * 再走一帧。以前是 250ms，每条白等 130ms，几百条就是几十秒。
 */
const CONV_SETTLE_MS = 60;

/**
 * 这一轮开几个 worker、要不要给它们独立窗口（纯函数，便于单测）。
 *
 * 独立窗口是「真的并行」的前提：同窗口的后台标签页是隐藏的，虚拟列表不渲染、
 * 计时器被节流 —— 于是采不全 → 回退串行，用户看到的就是「多线程没同时跑」。
 */
export function planSlots(p: {
  concurrency: number;
  total: number;
  urlCount: number;
  parallelWindows: boolean;
}): { extras: number; isolate: boolean } {
  const want = Math.max(1, Math.min(8, Math.round(p.concurrency || 1)));
  const isolate = Boolean(p.parallelWindows);
  // 没链接的条目只能考侧边栏点击：独立窗口是可见的、点得动；同窗口后台标签页不行
  const usable = isolate ? Math.max(0, p.total) : Math.max(0, p.urlCount);
  // 每条 worker 至少分到 2 条才值得开（开一次要加载整页）
  const extras = Math.max(0, Math.min(want - 1, Math.floor(usable / 2)));
  return { extras, isolate: isolate && extras > 0 };
}


/**
 * 增量发现用的滚动预算：跑完一轮再列一次清单，只给一分钟。
 *
 * 巨量账号的侧边栏是分页加载的，第一次列清单常常只拿到一部分；跑完一轮后，
 * 后面的分页往往已经被前一轮滚动「预热」过，补列一次很快就能拿到剩下的。
 */
const DELTA_SCROLL_BUDGET_MS = 60_000;

/**
 * 这一站要抓哪些会话（返回清单下标）。
 *
 * - `known` 为 null（重新抓取）→ 全部要抓；
 * - `known` 有值（同步 / 继续采集）→ 跳过库里已完整抓过的，只补「没有的」和
 *   「上次只抓了半截的」。按 remoteId 对照，而不是按清单位置 —— 清单顺序变了
 *   也不会重抓一片。
 */
export function planSiteWork(
  stubs: ConvStub[],
  known: Map<string, { messageCount: number; partial: boolean }> | null,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < stubs.length; i++) {
    const stub = stubs[i]!;
    if (known) {
      const hit = known.get(stub.remoteId);
      // 抓过且不是残缺 → 跳过；残缺的（上次只翻到一半）要重抓
      if (hit && !hit.partial && hit.messageCount > 0) continue;
    }
    out.push(i);
  }
  return out;
}

/**
 * 会话队列。
 *
 * 并发采集的核心是「领任务」：每个标签页跑一个 worker，谁空下来就领下一条，
 * 不做预先切分 —— 长会话（翻屏几分钟）和短会话混在一起时，预分配会让某个
 * worker 早早跑完干等着。领取是同步操作（JS 单线程），不需要加锁。
 *
 * `onlyUrl` 给**后台标签页**用：它们没法可靠地点侧边栏（隐藏标签里虚拟列表
 * 不渲染，找不到行），只能按 URL 直达；没有直达链接的条目留给主标签页。
 */
export interface SiteQueue {
  pending: number[];
  claim(onlyUrl: boolean, stubs: ConvStub[]): number | null;
  /** 先挑有直达链接的；一条都没有就领任一条（独立窗口的 worker 也能点侧边栏） */
  claimPreferUrl(stubs: ConvStub[]): number | null;
  remaining(): number[];
}

/** 供单测：并发标签页的领取规则 */
export function makeQueue(indices: number[]): SiteQueue {
  const pending = [...indices];
  const take = (i: number): number => pending.splice(i, 1)[0]!;
  return {
    pending,
    claim(onlyUrl, stubs) {
      for (let i = 0; i < pending.length; i++) {
        const ci = pending[i]!;
        if (onlyUrl && !stubs[ci]?.url) continue;
        return take(i);
      }
      return null;
    },
    claimPreferUrl(stubs) {
      for (let i = 0; i < pending.length; i++) {
        if (stubs[pending[i]!]?.url) return take(i);
      }
      // 都没有链接（div + onClick 的侧边栏）：可见窗口里照样点得动
      return pending.length ? take(0) : null;
    },
    remaining() {
      return [...pending];
    },
  };
}

/** 一个站点这一轮的共享状态：worker 之间靠它领任务、记完成、串行写检查点 */
interface SiteRun {
  jobId: string;
  site: SiteKey;
  stubs: ConvStub[];
  queue: SiteQueue;
  /** 续跑起点：convIndex 只在这个下标之后才有意义 */
  startCi: number;
  completed: Set<number>;
  /** 后台标签页采到「残缺」的会话：站点末尾用主标签页补一遍 */
  retry: number[];
  /** 后台标签页连续采不全的次数（≥ HIDDEN_MISS_LIMIT 判定后台不渲染） */
  hiddenMiss: number;
  parallelOk: boolean;
  /** 检查点是 read-modify-write：并发 worker 必须串行写，否则 done 会丢 */
  lock: Promise<unknown>;
}

/** 检查点写入串行化：两个 worker 同时「读-改-写」会丢计数/丢失败项 */
function withJobLock<T>(run: SiteRun, fn: () => Promise<T>): Promise<T> {
  const next = run.lock.then(fn, fn);
  run.lock = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * 已「连续完成」到的位置。
 *
 * 并发下完成顺序是乱的，直接存「最后一条的下标」会让续跑跳过中间漏掉的会话。
 * 取最小的未完成下标：一旦哪条失败/没跑，续跑就停在那里，不会静默漏数据。
 */
export function contiguousPrefix(startCi: number, completed: Set<number>): number {
  let i = startCi;
  while (completed.has(i)) i++;
  return i;
}

function contiguousDone(run: SiteRun): number {
  return contiguousPrefix(run.startCi, run.completed);
}

async function bumpDone(run: SiteRun): Promise<void> {
  await withJobLock(run, async () => {
    const job = await jobRepo.get(run.jobId);
    if (!job) return;
    await saveCheckpoint(run.jobId, { done: job.done + 1, convIndex: contiguousDone(run) });
  });
}

async function recordFailed(run: SiteRun, item: CaptureJob['failed'][number]): Promise<void> {
  await withJobLock(run, async () => {
    const job = await jobRepo.get(run.jobId);
    if (!job) return;
    await saveCheckpoint(run.jobId, { failed: [...job.failed, item], convIndex: contiguousDone(run) });
  });
}

/** 任意检查点字段的并发安全写法（同一把锁，避免 read-modify-write 互相覆盖） */
async function patchLocked(run: SiteRun, patch: Partial<CaptureJob>): Promise<void> {
  await withJobLock(run, async () => {
    await saveCheckpoint(run.jobId, patch);
  });
}

/** 暂停整个任务（并发下多个 worker 会同时看到，重复写同一个状态无害） */
async function pauseFor(
  run: SiteRun,
  flags: RunnerFlags,
  message: string,
  cause?: unknown,
): Promise<void> {
  await patchLocked(run, { status: 'paused', message });
  flags.paused = true;
  if (cause) publish('capture', 'evt.capture.error', { jobId: run.jobId, error: toApiError(cause) });
}

/** 后台标签页又采不全一次：连续两次就关掉并发，剩下的交给主标签页串行跑 */
function markHiddenMiss(run: SiteRun): void {
  run.hiddenMiss += 1;
  if (run.hiddenMiss < HIDDEN_MISS_LIMIT || !run.parallelOk) return;
  run.parallelOk = false;
  void patchLocked(run, {
    message: `${run.site}：后台标签页采不全（隐藏标签不渲染），已自动改为单标签串行`,
  }).catch(() => undefined);
}

/**
 * 后台标签页打开会话：只能按 URL 直达。
 *
 * 侧边栏点击在隐藏标签里不可靠（虚拟列表不渲染，找不到行），URL 直达天然绕开
 * 这件事。拿不到链接的条目根本不会分给后台标签（见 SiteQueue.claim），
 * 所以「没有链接」不该走到这里 —— 真走到了就交给主标签页。
 */
async function openStubDirect(tabId: number, stub: ConvStub): Promise<void> {
  const url = stub.url;
  if (!url) throw new KeeperError('E_CONV_MISMATCH', '这条会话没有直达链接，改由主标签页处理');
  const want = urlConvIdOfStub(stub);

  const before = await readPageState(tabId);
  const alreadyThere = Boolean(want && before?.convId === want && before.count > 0);
  // 已经在目标会话上就别再整页重载：省一次 1~3 秒的加载
  if (!alreadyThere) await navigateTabTo(tabId, url);
  if (!want) return; // URL 里读不出 id 的站点：导航过去就采，内容对不对由采集侧判定

  const staleSig = alreadyThere ? '' : (before?.sig ?? '');
  const verdict = await waitConvSwitched(tabId, want, staleSig, 10_000);
  if (verdict === 'ok') return;

  const now = await readPageState(tabId);
  throw new KeeperError(
    'E_CONV_MISMATCH',
    verdict === 'wrong'
      ? now?.convId
        ? `打开到了别的会话（期望 ${want}，实际 ${now.convId}）`
        : '未能打开目标会话（可能停在新建对话页）'
      : now && now.count > 0
        ? '页面已切到目标会话，但消息区仍是上一条的内容'
        : '页面已切到目标会话，但没读到任何消息（可能还在加载，或这条会话是空的）',
  );
}

/**
 * 一个 worker：领一条 → 打开 → 采集 → 记账，直到队列空。
 *
 * 两种 worker：
 *  - primary：本任务的主标签页，走「点击侧边栏 + 核对」，能吃下所有条目；
 *  - 并发 worker：`isolate` 为真时它在一个**可见的独立窗口**里（渲染/计时器和
 *    前台一样，可以正常点侧边栏，也能按 URL 直达）；否则是同窗口的后台标签页，
 *    只能按 URL 直达，而且对「采不全 / 打不开」零容忍 —— 这类结果不计成功、
 *    也不记失败，直接退回来交给主标签页补采。
 */
async function runWorker(p: {
  run: SiteRun;
  tabId: number;
  primary: boolean;
  /**
   * 这个 worker 是不是在独立窗口里（可见标签页）。
   * 可见 → 能点侧边栏、渲染完整；隐藏 → 只能 URL 直达，采不全要回退。
   */
  isolate?: boolean;
  flags: RunnerFlags;
  settings: Settings;
}): Promise<void> {
  const { run, tabId, primary, flags, settings } = p;
  const isolate = Boolean(p.isolate);
  let openFailStreak = 0;
  let emptyStreak = 0;
  /** 这个标签页上一条真正采到的会话（每个标签页各自维护） */
  let prevConvId: string | null = null;

  for (;;) {
    if (halted(flags)) return;
    // 只有「隐藏在后台标签页里」的 worker 受 parallelOk 影响；独立窗口是可见的，不受牵连
    if (!primary && !isolate && !run.parallelOk) return;

    // 独立窗口里的 worker 能点侧边栏，所以优先挑有直达链接的、没有就点开；
    // 隐藏标签只能 URL 直达
    const ci = primary
      ? run.queue.claim(false, run.stubs)
      : isolate
        ? run.queue.claimPreferUrl(run.stubs)
        : run.queue.claim(true, run.stubs);
    if (ci === null) return;
    const stub = run.stubs[ci];
    if (!stub) {
      run.completed.add(ci);
      continue;
    }
    /** 本条开始时间：间隔只补差额，不再额外罚站（见 convGap） */
    const convT0 = Date.now();

    // 也要加锁：saveCheckpoint 是 read-modify-write，这里不排队的话
    // 会拿旧的 done 覆盖掉别的 worker 刚写进去的计数
    await patchLocked(run, { currentConvTitle: stub.title }).catch(() => null);
    const snapshot = await jobRepo.get(run.jobId);
    if (snapshot) emitProgress({ ...snapshot, currentSite: run.site, currentConvTitle: stub.title });

    try {
      // 「打开 + 采集」整体限时：单条卡死不能把整批拖停
      const captured = await withConvDeadline(
        tabId,
        (async () => {
          // 可见（主标签页 / 独立窗口）都能点侧边栏；只有隐藏标签必须 URL 直达
          if (primary || isolate) await openStubOnTab(tabId, stub);
          else await openStubDirect(tabId, stub);
          await sleep(CONV_SETTLE_MS);
          // 翻屏不设超时，但要能在「页面已经失联」时及时收手
          return await raceLiveness(
            tabId,
            captureActive({
              tabId,
              exportNow: true,
              // 侧边栏行上读到的时间：消息区没有时间戳时当 lastMessageAt 用
              ...(stub.lastMessageAt ? { lastMessageAt: stub.lastMessageAt } : {}),
            }),
          );
        })(),
        // 隐藏标签页的计时器会被浏览器节流（隐藏 5 分钟后可能慢到 1 分钟一跳），
        // 长会话在这里等下去没有意义：超时就退回主标签页补采
        primary || isolate ? PER_CONV_DEADLINE_MS : BACKGROUND_DEADLINE_MS,
      );
      if (prevConvId && captured.convId === prevConvId) {
        throw new KeeperError('E_CONV_MISMATCH', '页面没有切换，采到的还是上一条会话');
      }
      prevConvId = captured.convId;

      /**
       * 后台标签页的「够不够全」判断。
       *
       * 隐藏标签不跑渲染，虚拟列表可能只挂了几条 —— 采到的内容标着 partial。
       * 这种结果不算成功（否则库里会多出一条截断记录），退回主标签页重采；
       * 连续两次就把并发关掉，别把整批时间浪费在重采上。
       * 独立窗口里的 worker 是可见的：partial 只说明这一条没采全，补采但不降级并发。
       */
      if (!primary && captured.partial) {
        if (!isolate) markHiddenMiss(run);
        // 不写进 completed：这一条**还没采到**。写进去会让「连续完成到哪」越过它，
        // 任务一旦在这中间暂停，续跑就会跳过这条（漏数据）
        run.retry.push(ci);
      } else {
        openFailStreak = 0;
        emptyStreak = 0;
        // 曾经采全过就清掉「后台不渲染」的怀疑：偶尔一条残缺不算这个站点的问题
        run.hiddenMiss = 0;
        run.completed.add(ci);
        await bumpDone(run);
      }
    } catch (e) {
      if (isRiskControlError(e)) {
        await pauseFor(run, flags, RISK_CONTROL_HINT, e);
        // 本任务其它 worker 可能正在翻屏：一起叫停，别让它们继续打站点
        // （只掐本任务的标签页：别的任务在采别的站点，不该被牵连）
        await cancelActiveCapture({ tabIds: [...flags.tabs] }).catch(() => undefined);
        return;
      }
      const err = toApiError(e);
      // 用户点取消时正在翻的那一页会以 E_CANCELLED 结束：这是预期行为，不算失败项
      if (flags.cancelled || err.code === 'E_CANCELLED') return;
      const code: ErrorCode = err.code;

      const deferred =
        !primary && (code === 'E_PARSE_EMPTY' || code === 'E_CONV_MISMATCH' || code === 'E_CONV_TIMEOUT');

      if (deferred) {
        /**
         * 并发 worker 的这类失败先不当真，交回主标签页补采，在那里失败才算真失败。
         *
         * 两种 worker 都可能「打开失败/采到空」：隐藏标签是渲染问题，独立窗口则是
         * 侧边栏行没找到、页面还没进到目标会话。直接记失败会让一份清单里冒出几十条
         * 「打不开」，而用主标签页再试一次往往就成了。
         * 只有隐藏标签把这次失败算作「后台不渲染」的证据（连续两次就回退串行）。
         */
        if (!isolate) markHiddenMiss(run);
        // 同上：不算完成，只排队补采
        run.retry.push(ci);
      } else {
        run.completed.add(ci);
        await recordFailed(run, {
          site: run.site,
          remoteId: stub.remoteId,
          title: stub.title,
          code,
          // 存下 url：重试时能直接导航，不用再赌一次侧边栏点击
          ...(stub.url ? { url: stub.url } : {}),
          // 具体原因也存下来：只显示 E_XXX 时「打不开」到底是点飞了还是停在新对话
          // 完全看不出来，下一轮只能靠猜
          ...(err.message ? { message: err.message } : {}),
        });
      }

      // 「连续失败」只在主标签页上判定：后台标签页的失败多半是渲染问题，
      // 一两条就暂停整批反而是误伤
      if (primary) {
        // 连续采不到消息：多半是页面停在验证页/登录墙，或渲染太慢。
        // 继续跑只会把剩下几十条全标成失败。
        if (code === 'E_PARSE_EMPTY') {
          emptyStreak++;
          if (emptyStreak >= EMPTY_STREAK_LIMIT) {
            await pauseFor(
              run,
              flags,
              `连续 ${EMPTY_STREAK_LIMIT} 条没采到消息，已暂停：页面可能是登录/验证页，或站点渲染太慢。请在页面上确认能正常看到对话后点「继续」。`,
              e,
            );
            return;
          }
        } else {
          emptyStreak = 0;
        }

        /**
         * 连续打不开：侧边栏点击失效/改版时立刻停下来并给出可执行的提示，
         * 而不是让用户等几十条无效的重试。
         *
         * **超时不算「打不开」**：E_CONV_TIMEOUT 是「这条会话太长，翻屏没在 5 分钟
         * 内翻完」，跟侧边栏改版无关。以前它也被计进连败，长会话多的站点（元宝 /
         * 千问 / 豆包）连着三条就到上限，整批直接暂停 —— 用户看到的就是
         * 「抓了一会儿就停在那儿不动了」。
         */
        if (code === 'E_CONV_MISMATCH' || code === 'E_ADAPTER_MISSING') {
          openFailStreak++;
          if (openFailStreak >= OPEN_FAIL_STREAK_LIMIT) {
            await pauseFor(
              run,
              flags,
              '连续多条会话打不开（侧边栏可能改版或未展开），已暂停。点「重试失败」会改用会话链接直达。',
              e,
            );
            return;
          }
        } else {
          openFailStreak = 0;
        }
      }
    }

    // 会话间的最小间隔：只补足差额，不做固定罚站
    await sleep(convGap(settings.capture.intervalMs, Date.now() - convT0));
  }
}

/**
 * 跑一个站点：主标签页 + N 个并发 worker，最后串行收尾。
 *
 * 并发槽位数量取 `capture.concurrency - 1`（见 planSlots）；开独立窗口时它们
 * 是可见的，能正常渲染、正常点侧边栏 —— 这才是「多线程同时跑」。
 */
async function runSite(p: {
  run: SiteRun;
  primaryTab: number;
  extraTabs: number[];
  isolate: boolean;
  flags: RunnerFlags;
  settings: Settings;
}): Promise<boolean> {
  const { run, primaryTab, extraTabs, isolate, flags, settings } = p;

  await Promise.all(
    [
      runWorker({ run, tabId: primaryTab, primary: true, flags, settings }),
      ...extraTabs.map((tabId) => runWorker({ run, tabId, primary: false, isolate, flags, settings })),
    ].map((w) => w.catch(() => undefined)),
  );

  // 暂停/取消：剩下的留给用户点「继续」，别在这儿硬跑。
  // 返回值要**当场**取：用户完全可能在这之后立刻点「继续」，那时 flags 已经
  // 不是暂停态了；按实时标志判断会让这一站剩下的会话被当成「跑完了」跳过。
  const stopped = halted(flags);
  if (stopped) return true;

  /**
   * 串行收尾。
   *
   * 两件事必须在这一步做：
   *  - 后台标签页采到的「残缺」结果要重采一遍（它们没计入成功）；
   *  - 后台标签页没领到的条目（并发被关掉、或者压根没有直达链接）要跑完。
   * 都在主标签页上串行执行，采到的才算数。
   */
  const retry = [...new Set(run.retry)];
  if (retry.length) {
    // 让「进度快满了却还在跑」有据可查：并发 worker 没采全的条目在这里补，
    // 这段时间进度条看着几乎不动，不写一行说明就像卡住了。
    await patchLocked(run, {
      message: `${run.site}：补采 ${retry.length} 条（并发没采全，改用主标签页重采）`,
    }).catch(() => undefined);
    for (const ci of retry) run.completed.delete(ci);
    run.queue.pending.unshift(...retry);
  }
  if (run.queue.pending.length) {
    await runWorker({ run, tabId: primaryTab, primary: true, flags, settings });
  }
  return halted(flags);
}

async function runLoop(jobId: string, flags: RunnerFlags): Promise<void> {
  const settings = await getSettings();
  let job = await jobRepo.get(jobId);
  if (!job) return;

  const convStubsBySite = new Map<SiteKey, ConvStub[]>();
  /** 最近一次 cs.list 的排障信息（只用于失败原因里的一句话） */
  let lastListDebug: { chatAnchors: number } | null = null;
  /** 本次任务里「日期被修正过」的已抓对话：收尾时按新日期重命名文件 */
  const repairedConvIds: string[] = [];

  let stopKeepAlive: (() => void) | null = null;
  let stopStallWatch: (() => void) | null = null;
  try {
    // 整个任务算一个导出批次：每条会话都重读全部落盘状态 + 重写整个索引
    // 的固定开销，会随着库变大把批量拖到「后面几乎不动」
    beginExportBatch();
    stopKeepAlive = startKeepAlive();
    stopStallWatch = startStallWatch(jobId, flags);
    for (let si = job.siteIndex; si < job.sites.length; si++) {
      const site = job.sites[si];
      if (!site) continue;
      // 已下线站点（旧任务续跑）与本地问答直接跳过：没有适配器，点开也只会失败
      if (!isCaptureSite(site)) continue;
      job = (await jobRepo.get(jobId))!;
      if (halted(flags)) break;

      const row = await siteRepo.get(site);
      if (row && !row.enabled) continue;

      let tabId: number;
      try {
        tabId = await ensureSiteTab(site, flags, settings);
      } catch (e) {
        job.failed.push({ site, remoteId: '', title: '打开站点失败', code: toApiError(e).code });
        await saveCheckpoint(jobId, { siteIndex: si + 1, convIndex: 0, failed: job.failed });
        continue;
      }

      /**
       * 页面接口里的会话时间要在「列清单」之前读：
       * 探针没装时这里会刷新一次标签页，刷新会打乱侧边栏，放在列清单之后
       * 就等于把刚枚举好的清单作废了。
       */
      const siteTimes = await readSiteTimes(tabId, flags);
      if (halted(flags)) break;

      // 会话清单
      let stubs = convStubsBySite.get(site);
      if (!stubs) {        // SPA 站点（千问这类 React 应用）侧边栏是异步渲染的，刚打开页面时列表还是空的，
        // 一次取不到就重试，别直接判「0 条」。
        let listed: { items: ConvStub[]; hasMore: boolean; debug?: { chatAnchors: number } } = {
          items: [],
          hasMore: false,
        };
        for (let attempt = 0; attempt < 8; attempt++) {
          try {
            // 列清单也要能被「取消/暂停」中断：它要滚几分钟，以前连 cs.abort 都不会发，
            // 用户点了取消只能干等它自己滚完（就是「取消停不下来」）
            listed = await withCancelableTab(tabId, () =>
              csRpc<{ items: ConvStub[]; hasMore: boolean; debug?: { chatAnchors: number } }>(
                tabId,
                'cs.list',
                // 不再拿「每日上限」截断清单：全量就是全部（LIST_MAX 只是硬顶）。
                // scrollBudgetMs 必须一起给：清单靠「一直滚到底」才完整，不给预算
                // 就会被适配器的默认值（也是 3 分钟）兜住，但 RPC 超时如果只有 30 秒，
                // 滚动还没结束请求就先超时了 —— 上层看到的是「列表为空」。
                { max: LIST_MAX, scrollBudgetMs: LIST_SCROLL_BUDGET_MS },
                { timeoutMs: LIST_SCROLL_BUDGET_MS + 60_000 },
              ),
            );
          } catch {
            listed = { items: [], hasMore: false };
            // 请求本身失败（超时 / 内容脚本没注入）时别再重试：每次重试又要等一个
            // 完整的滚动预算，8 次就是半小时，而结果不会变。空列表才是「还没渲染完」，
            // 那种情况才值得重试。
            break;
          }
          if (listed.items.length) break;
          await sleep(1_200);
        }
        stubs = listed.items;
        lastListDebug = listed.debug ?? null;
        convStubsBySite.set(site, stubs);
        /**
         * 清单没滚到底时提示一句。
         *
         * 这是「只抓到一百多条」最容易骗过人的地方：任务照常跑完、进度条走满，
         * 只是 total 本身就小了。把「可能还有更早的没加载」写在任务消息里，
         * 用户一眼能看出是全量了还是被截断了。
         */
        if (listed.hasMore && stubs.length) {
          await saveCheckpoint(jobId, {
            message: `${site}：识别到 ${stubs.length} 条会话（更早的可能还没加载出来）`,
          }).catch(() => undefined);
        }
      }

      // 列清单被「取消/暂停」中断：这不是站点的问题，别记成失败项，直接收工序
      if (flags.cancelled || flags.paused) break;

      // 列表为空是最常见的「批量抓取失效」：必须落到 failed 里，否则界面只显示 0/0 静默完成。
      // 失败原因里带上「页面会话链接数」：0 个说明站点没渲染侧边栏/没链接，
      // 有链接却 0 条说明是我们的识别漏了 —— 两种情况修的地方完全不同。
      if (!stubs.length) {
        const anchors = lastListDebug?.chatAnchors;
        const hint =
          anchors === undefined
            ? '侧边栏可能改版或未展开'
            : anchors > 0
              ? `页面有 ${anchors} 个会话链接但没认出来`
              : '页面里没有会话链接（侧边栏未展开或未渲染）';
        const fails = (await jobRepo.get(jobId))!.failed;
        await saveCheckpoint(jobId, {
          failed: [
            ...fails,
            { site, remoteId: '', title: `未解析到会话列表（${hint}）`, code: 'E_PARSE_EMPTY' },
          ],
          siteIndex: si + 1,
          convIndex: 0,
        });
        continue;
      }

      /**
       * 这一站要抓哪些。
       *
       * 以前续跑只靠 `convIndex` 这个数字：清单顺序一变、或者中途有几条没采到，
       * 数字就和「实际抓到哪」对不上 —— 用户点「继续」，看到的是一大片早就抓过的
       * 会话又被重抓一遍（每条都要打开 + 翻屏，非常慢）。
       * 现在按 remoteId 对照库里有没有：
       *  - sync（同步）/ 继续采集：跳过已有的（上次只抓了半截的仍然重抓）；
       *  - recapture（重新抓取）：清单里每一条都抓。
       */
      const skipCaptured = Boolean(job.skipCaptured) || job.strategy === 'sync';
      const known = skipCaptured ? await convRepo.listRemoteIndex(site) : null;
      /**
       * 从页面接口响应里读会话时间。
       *
       * 侧边栏只到「昨天」、消息区什么都没有时，这份数据是唯一的日期来源：
       * 页面加载会话列表时自己请求过一份带 `updated_at` 的 JSON，批量任务顺手
       * 把它们对到库里的会话上 —— 一条 sync 就能把上千条老记录的日期改正，
       * 不用逐条点开。
       */
      let sessionFixes: Array<{ id: string; lastMessageAt: string }> = [];
      if (siteTimes?.sessions?.length) {
        const index = known ?? (await convRepo.listRemoteIndex(site));
        sessionFixes = dateFixesFromSessions(index, siteTimes.sessions);
      }
      /**
       * 顺手修正已抓对话的日期。
       *
       * 清单里每条都带着侧边栏上的时间。库里那批「当时只能写成采集那天」的记录
       * （消息区没有时间戳、侧边栏也没读到日期）不修正的话，本地文档按消息时间
       * 排序永远全挤在抓取日、导出的文件名也全是那天 —— 而重新抓取上千条要跑很久。
       * 这里直接按清单里的日期改正，一次同步就修完。
       */
      const dateFixes = mergeDateFixes(
        known?.size ? dateFixesFromList(known, stubs) : [],
        sessionFixes,
      );
      const fixedDates = dateFixes.length
        ? await convRepo.patchLastMessageAtMany(dateFixes).catch(() => 0)
        : 0;
      if (fixedDates > 0) {
        repairedConvIds.push(...dateFixes.slice(0, 200).map((f) => f.id));
        broadcast('evt.db.changed', { stores: ['conversations'] });
      }
      const work = planSiteWork(stubs, known);
      const skipped = stubs.length - work.length;
      if (skipped > 0 || fixedDates > 0) {
        const seg = [`${site}：清单 ${stubs.length} 条`];
        if (skipped > 0) seg.push(`已抓过 ${skipped} 条（跳过）`);
        seg.push(`本次抓 ${work.length} 条`);
        if (fixedDates > 0) seg.push(`修正 ${fixedDates} 条已抓对话的日期`);
        await saveCheckpoint(jobId, { message: seg.join('，') }).catch(() => undefined);
      }

      // 总量按「真正要抓的条数」算：跳过的不该算进分母，否则进度条永远差一截
      const total = Math.max(job.done + work.length, job.total - skipped, 0);
      await saveCheckpoint(jobId, {
        currentSite: site,
        total,
        totalEstimated: true,
        siteIndex: si,
        convIndex: work[0] ?? 0,
      });

      if (!work.length) {
        // 这一站全是最新的：不用开标签页
        await saveCheckpoint(jobId, { siteIndex: si + 1, convIndex: 0 });
        continue;
      }

      // 并发度：主标签页 + 若干 worker（独立窗口，可见、会渲染）
      const urlCount = work.filter((i) => stubs[i]?.url).length;
      const plan = planSlots({
        concurrency: settings.capture.concurrency,
        total: work.length,
        urlCount,
        parallelWindows: settings.capture.parallelWindows !== false,
      });
      const extraTabs: number[] = [];
      // 窗口数有全局上限（多个任务叠加时不让桌面被窗口铺满）：超了就退回后台标签页
      const isolate = plan.isolate && workerWindowCount() < MAX_WORKER_WINDOWS;
      for (let i = 0; i < plan.extras; i++) {
        const extra = await ensureWorkerSlot(site, flags, isolate);
        if (extra !== null) extraTabs.push(extra);
      }
      if (extraTabs.length) {
        // 让用户一眼看到「并发到底开起来没有」：以前只有一个标签页在动，
        // 完全看不出是并行没生效还是本来就串行
        await saveCheckpoint(jobId, {
          message: `${site}：${extraTabs.length + 1} 路并行（${isolate ? '独立窗口' : '后台标签页'}）`,
        }).catch(() => undefined);
      }

      const run: SiteRun = {
        jobId,
        site,
        stubs,
        queue: makeQueue(work),
        startCi: work[0]!,
        completed: new Set<number>(),
        retry: [],
        hiddenMiss: 0,
        parallelOk: true,
        lock: Promise.resolve(),
      };

      /**
       * 增量发现：巨量账号的侧边栏是分页加载的，第一次列清单往往只拿到一部分
       * （「上千条只识别出三百条」）。跑完一轮再列一次（短预算），把后来才加载出来的
       * 补进来继续抓 —— 比一次性把滚动预算拉到十分钟更省时间，也更准。
       */
      const seenIds = new Set(stubs.map((s) => s.remoteId));
      const delta = async (): Promise<ConvStub[]> => {
        try {
          const listed = await withCancelableTab(tabId, () =>
            csRpc<{ items: ConvStub[] }>(
              tabId,
              'cs.list',
              { max: LIST_MAX, scrollBudgetMs: DELTA_SCROLL_BUDGET_MS },
              { timeoutMs: DELTA_SCROLL_BUDGET_MS + 30_000 },
            ),
          );
          return listed.items.filter((s) => !seenIds.has(s.remoteId) && !known?.has(s.remoteId));
        } catch {
          return [];
        }
      };

      try {
        for (let round = 0; round < 2; round++) {
          if (halted(flags)) break;
          if (round > 0) {
            // 条数太少时不值得再滚一遍（开一次要几十秒）
            if (work.length < 20) break;
            const found = await delta();
            if (!found.length) break;
            const start = stubs.length;
            stubs.push(...found);
            for (const s of found) seenIds.add(s.remoteId);
            run.queue.pending.push(...found.map((_, k) => start + k));
            const cur = await jobRepo.get(jobId);
            await saveCheckpoint(jobId, {
              total: Math.max(cur?.total ?? 0, (cur?.done ?? 0) + found.length),
              message: `${site}：又发现 ${found.length} 条更早的会话，继续抓`,
            }).catch(() => undefined);
          }
          const stopped = await runSite({
            run,
            primaryTab: tabId,
            extraTabs,
            isolate,
            flags,
            settings,
          });
          // 用 runSite 当场返回的结果，而不是回看 flags：这中间用户可能已经点了
          // 「继续」，此时 flags.paused 是 false，但这一轮确实是被打断的 ——
          // 接着往下走就会把这一站剩下的会话当成「跑完了」跳过。
          if (stopped) break;
        }
      } finally {
        // worker 槽位用完就关：留着会继续占内存，也会让下次选标签页选错
        for (const t of extraTabs) await closeSlot(t, flags);
      }

      if (halted(flags)) break;
      await saveCheckpoint(jobId, { siteIndex: si + 1, convIndex: 0, currentConvTitle: '' });
    }

    const final = await jobRepo.get(jobId);
    if (!final) return;

    if (flags.cancelled) {
      await saveCheckpoint(jobId, { status: 'cancelled' });
      publish('capture', 'evt.capture.done', { jobId, status: 'cancelled', done: final.done, failed: final.failed.length });
    } else if (flags.paused) {
      await saveCheckpoint(jobId, { status: 'paused' });
    } else {
      /**
       * 收尾报一句「平均多少秒一条」。
       *
       * 提速改动（整段直读 / 去掉固定间隔 / 多标签并行）到底有没有生效，不该靠
       * 感觉判断：跑完直接看这个数字，比进度条有用。
       */
      const spentMs = Date.now() - new Date(final.startedAt).getTime();
      const avg = final.done > 0 ? spentMs / 1000 / final.done : 0;
      const doneMsg =
        final.done > 0
          ? `完成 ${final.done} 条，平均 ${avg.toFixed(2)} 秒/条`
          : final.strategy === 'sync'
            ? '没有新会话：库里都已是最新'
            : '';
      await saveCheckpoint(jobId, { status: 'completed', message: doneMsg });
      publish('capture', 'evt.capture.done', { jobId, status: 'completed', done: final.done, failed: final.failed.length });
    }
  } catch (e) {
    await saveCheckpoint(jobId, { status: 'paused', message: toApiError(e).message });
    publish('capture', 'evt.capture.error', { jobId, error: toApiError(e) });
  } finally {
    const willPark = flags.paused && !flags.cancelled;
    /**
     * 暂停时**先**把标签页停放好，再摘运行表。
     *
     * 反过来会有个几秒的空窗（endExportBatch / 补导出都很慢）：用户这时点「继续」，
     * `resumeJob` 看到运行表已经空了就重建 runner，而停放表里还没有东西 ——
     * 于是又新开一套窗口，原来那一页反而闲置。先停放，续跑就能拿到同一页。
     */
    if (willPark) await parkJobResources(flags);

    /**
     * 收尾顺序很关键：**先摘运行表，再做慢操作**。
     *
     * 以前是先 endExportBatch（大库要重写整个索引，可能几秒）→ 关窗口 → 摘表。
     * 这段时间里任务在库里已经是 completed，但 `capture.job.active` 还会把它返回
     * 给界面，界面于是渲染出一条「批量抓取中 · 300/300」的行；而界面一看到终态
     * 就停止轮询，这条幽灵行再也不会自己消失 —— 用户看到的就是
     * 「都显示全部抓完了，抓取却一直不结束」。
     */
    runners.delete(jobId);
    stopKeepAlive?.();
    stopStallWatch?.();

    // 兜底：不管走哪条路径（提前 return、异常被吞、续跑中途退出），
    // 都不该把任务留在 running/queued —— 那会让界面永远转圈，只能手动取消。
    const leftover = await jobRepo.get(jobId).catch(() => null);
    if (leftover && isLiveJobStatus(leftover.status)) {
      await saveCheckpoint(jobId, {
        status: flags.cancelled ? 'cancelled' : flags.paused ? 'paused' : 'completed',
      }).catch(() => undefined);
    }

    // 索引攒到这里一次写完（含暂停/取消：已采到的会话必须留在索引里）
    await endExportBatch().catch(() => undefined);
    // 停止/暂停/完成都补一次导出：别让「已经抓到的」只活在数据库里
    if (settings.capture.saveOnStop !== false) await saveCapturedSoFar(jobId);
    /**
     * 日期被修正过的老会话：文件名也要跟着改。
     *
     * 它们的内容没变（hash 一样），导出时本来会被跳过、磁盘上留着旧日期的名字。
     * 这里按「路径已过期」重导一遍：exportOne 会写到新名字并删掉旧文件。
     */
    if (repairedConvIds.length) {
      await exportConversations(repairedConvIds.slice(0, 200)).catch(() => undefined);
    }

    /**
     * 暂停 ≠ 结束：主标签页已经在上面停放好了（willPark），这里只处理另外两条路：
     * 取消/完成/出错时把资源全部还回去。
     */
    if (!willPark) {
      releaseParked(jobId);
      await releaseJobResources(flags);
    }
  }
}

/**
 * 收尾前把「抓到了但还没落盘」的会话补导出（`capture.saveOnStop`，默认开）。
 *
 * 每条会话采完都会尝试导出，但导出可能因为目录未授权、临时错误而失败；
 * 用户一按停止，这些记录就只留在库里、文件没有 —— 看起来像「跑了几小时全丢了」。
 * 这里按「本任务开始之后入库的会话」对一遍 exportState，缺的一次补上。
 */
async function saveCapturedSoFar(jobId: string): Promise<void> {
  const job = await jobRepo.get(jobId);
  if (!job) return;
  try {
    const since = await convRepo.listCapturedSince(job.startedAt);
    const mine = since.filter((c) => job.sites.includes(c.site));
    if (!mine.length) return;
    const states = await stateRepo.listExportStates();
    const exported = new Set(states.map((s) => s.convId));
    // 一次最多补 200 条：停止要快，剩下的留给下次导出
    const todo = mine.filter((c) => !exported.has(c.id)).slice(0, 200).map((c) => c.id);
    if (todo.length) await exportConversations(todo);
  } catch {
    /* 补导出失败不影响任务状态：库里已经有记录，下次导出会带上 */
  }
}

/**
 * 任务收尾：关掉它自己开的窗口、释放标签页归属。
 *
 * 只关「本任务开的窗口」：用户自己开着的站点标签页不动（批量采集复用了它，
 * 关掉等于把用户正在看的页面弄没了）。不清理的话，下一个任务会看到一个
 * 被占用着的标签页，永远只敢自己再开一个，多任务并行就退化回串行。
 */
async function releaseJobResources(flags: RunnerFlags): Promise<void> {
  for (const windowId of [...flags.windows]) {
    flags.windows.delete(windowId);
    await browser.windows.remove(windowId).catch(() => undefined);
    void setWorkerWindow(windowId, false);
  }
  for (const tabId of [...flags.tabs]) releaseTab(flags, tabId);
  flags.siteTabs.clear();
}

/* ──────────────────────── 暂停时的资源「停放」 ──────────────────────── */

/**
 * jobId → 暂停时留下的主标签页。
 *
 * 暂停时把工作窗口全关掉（它们是可抛弃的），但**主标签页留着**：
 * 用户在暂停时往往正看着那一页，续跑就该在同一页上接着抓。以前暂停会连主标签页
 * 的归属一起释放，再点「继续」时 `ensureSiteTab` 找不到它（或它被别的任务抢走），
 * 于是另开一套窗口 —— 用户看到的就是「原来那页不动了，换成三个新窗口在跑」。
 */
const parkedTabs = new Map<string, { at: number; tabs: Map<SiteKey, number> }>();

/** 停放多久还没人续跑就释放（不能一个暂停任务永久占着一个标签页） */
const PARKED_TTL_MS = 30 * 60_000;

/** 暂停收尾：关掉 worker 窗口，主标签页原地收起来（归属保留，防止被别的任务抢） */
async function parkJobResources(flags: RunnerFlags): Promise<void> {
  const keep = new Map<SiteKey, number>();
  for (const [site, tabId] of flags.siteTabs) {
    if (!(await tabAlive(tabId))) continue;
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) continue;
    // 我们自己开的采集窗口：整窗关掉更干净，续跑时再开一个一样的
    if (tab.windowId !== undefined && flags.windows.has(tab.windowId)) continue;
    keep.set(site, tabId);
  }

  for (const windowId of [...flags.windows]) {
    flags.windows.delete(windowId);
    await browser.windows.remove(windowId).catch(() => undefined);
    void setWorkerWindow(windowId, false);
  }

  const kept = new Set(keep.values());
  for (const tabId of [...flags.tabs]) {
    // 保留的那几张继续挂在 tabOwners 上（同一 jobId 续跑时直接认领），其余释放
    if (!kept.has(tabId)) releaseTab(flags, tabId);
  }
  flags.siteTabs.clear();

  if (keep.size) parkedTabs.set(flags.jobId, { at: Date.now(), tabs: keep });
}

/** 取回暂停时停放的主标签页（顺带清掉过期条目） */
function takeParked(jobId: string): Map<SiteKey, number> {
  cleanupParked();
  const hit = parkedTabs.get(jobId);
  if (!hit) return new Map();
  parkedTabs.delete(jobId);
  return hit.tabs;
}

/** 取消/过期：把停放着的标签页归还给「自由」状态 */
function releaseParked(jobId: string): void {
  const hit = parkedTabs.get(jobId);
  if (!hit) return;
  parkedTabs.delete(jobId);
  for (const tabId of hit.tabs.values()) {
    if (tabOwners.get(tabId) === jobId) tabOwners.delete(tabId);
  }
}

function cleanupParked(): void {
  const now = Date.now();
  for (const [jobId, hit] of [...parkedTabs]) {
    if (now - hit.at >= PARKED_TTL_MS) releaseParked(jobId);
  }
}

/**
 * 全部归还。
 *
 * 新任务启动时调一次：暂停留下的标签页只对「继续那个任务」有意义。用户改主意
 * 直接点「重新抓取」时，让它去接管原来那一页，比再多开一个同名标签页合理。
 */
function releaseAllParked(): void {
  for (const jobId of [...parkedTabs.keys()]) releaseParked(jobId);
}

/* ──────────────────────────── 对外 API ──────────────────────────── */

/** 任务数到上限时的统一报错文案（说清楚「现在有几个、怎么腾位置」） */
function assertJobRoom(): void {
  // 过期的停放记录先清掉：一个半小时前暂停的任务不该还占着标签页
  cleanupParked();
  if (runners.size < MAX_PARALLEL_JOBS) return;
  throw new KeeperError(
    'E_BUSY',
    `已有 ${runners.size} 个采集任务在跑（最多 ${MAX_PARALLEL_JOBS} 个），请先暂停或取消一个`,
  );
}

/** 注册一个运行中的任务：先把标签页归属/窗口登记建好，再交给 runLoop */
function attachRunner(jobId: string, preferred?: { site: SiteKey; tabId: number }): RunnerFlags {
  const flags = newRunner(jobId);
  /**
   * 暂停时停放的主标签页：先认领回来，`ensureSiteTab` 就会直接用它 ——
   * 「继续」是在原来那一页上接着抓，而不是另开一套窗口。
   */
  const parked = takeParked(jobId);
  for (const [site, tabId] of parked) {
    claimTab(flags, tabId);
    flags.siteTabs.set(site, tabId);
  }
  if (preferred) {
    claimTab(flags, preferred.tabId);
    flags.siteTabs.set(preferred.site, preferred.tabId);
    if (preferredTabs.get(preferred.site) === preferred.tabId) preferredTabs.delete(preferred.site);
  }
  runners.set(jobId, flags);
  return flags;
}

export async function startJob(p: {
  scope: 'sites' | 'all';
  sites?: SiteKey[];
  mode: 'full' | 'since';
  sinceDays?: number;
  /**
   * `recapture` = 重新抓取（清单里每条都重抓）；`sync` = 同步抓取（只抓新的）。
   * 不传按 `recapture` 处理，和老调用方保持一致。
   */
  strategy?: 'recapture' | 'sync';
  /** 「进入页面获取数据」已经为用户打开的那个标签页：直接归本任务所有 */
  preferredTab?: number;
}): Promise<{ jobId: string }> {
  assertJobRoom();
  // 新任务不继承别的（暂停中）任务停放的标签页：让 `ensureSiteTab` 正常去接管
  // 用户原来那一页，而不是因为它被旧任务占着又开一个同名标签页
  releaseAllParked();

  const settings = await getSettings();
  const strategy = p.strategy ?? 'recapture';
  let sites: SiteKey[];
  if (p.scope === 'all') {
    const rows = await siteRepo.list();
    sites = rows.filter((r) => r.enabled).map((r) => r.key);
  } else {
    // 只允许现行可采集站点：下架站点与「本地问答」都不该进任务
    sites = (p.sites?.length ? p.sites : [...SITE_KEYS]).filter((s) => isCaptureSite(s));
  }
  if (!sites.length) throw new KeeperError('E_INVALID_ARG', '没有可采集的站点');

  const jobId = uuid();
  await createCheckpoint({
    jobId,
    status: 'queued',
    scope: p.scope,
    sites,
    mode: p.mode,
    strategy,
    // 同步抓取：库里已有的直接跳过
    skipCaptured: strategy === 'sync',
    ...(p.sinceDays !== undefined ? { sinceDays: p.sinceDays } : {}),
    siteIndex: 0,
    convIndex: 0,
    done: 0,
    total: 0,
    totalEstimated: true,
    failed: [],
  });

  const flags = attachRunner(
    jobId,
    p.preferredTab !== undefined ? { site: sites[0]!, tabId: p.preferredTab } : undefined,
  );
  await saveCheckpoint(jobId, { status: 'running' });

  // 不 await：任务在 SW 生命周期内后台跑，进度走 Port
  void runLoop(jobId, flags).catch(() => undefined);

  return { jobId };
}

export async function pauseJob(jobId: string): Promise<CaptureJobState> {
  const flags = runners.get(jobId);
  if (flags) flags.paused = true;
  /**
   * 暂停也要马上生效。
   *
   * 以前只把标志位置上：正在翻的那一页会翻完，正在滚的清单会滚完 —— 清单预算
   * 最长 8 分钟，用户看到的就是「点暂停没反应」。这里顺手把本任务标签页上的
   * 解析/列清单一起中断，下一次「继续」会从检查点接着来（跳过已入库的）。
   */
  if (flags) await cancelActiveCapture({ tabIds: [...flags.tabs] }).catch(() => undefined);
  const job = await saveCheckpoint(jobId, { status: 'paused' });
  if (!job) throw new KeeperError('E_NOT_FOUND', '任务不存在');
  return job;
}

export async function resumeJob(jobId: string): Promise<CaptureJobState> {
  const job = await jobRepo.get(jobId);
  if (!job) throw new KeeperError('E_NOT_FOUND', '任务不存在');

  const running = runners.get(jobId);
  if (running) {
    /**
     * 暂停现在是「整条流水线收尾 + 把主标签页停放起来」，所以点「继续」时这个
     * runner 多半正在收尾。这里不能只是把 `paused` 清掉 —— 收尾路径已经决定
     * 这一轮到此为止，清掉标志只会让「剩下的会话」被当成跑完而跳过。
     * 等它把标签页停放好，再从检查点重新起跑（startCi 会接着上次的位置）。
     */
    for (let i = 0; i < 40 && runners.has(jobId); i++) await sleep(150);
    if (runners.has(jobId)) {
      throw new KeeperError('E_BUSY', '任务正在收尾，请稍等一秒再点「继续」');
    }
  }

  // SW 已重启 / 任务暂停后资源已释放：从检查点重新起跑
  assertJobRoom();
  const flags = attachRunner(jobId);
  /**
   * 「继续」= 接着刚才的往下抓，不是从头再抓一遍。
   *
   * 光靠 convIndex 不够：清单顺序会变、中途失败的条目不计入连续完成，
   * 续跑经常把已抓过的几百条重跑一遍（每条都要打开 + 翻屏）。这里把
   * skipCaptured 持久化到检查点，续跑时按 remoteId 对照库里已有的记录跳过。
   */
  await saveCheckpoint(jobId, { status: 'running', message: '', skipCaptured: true });
  void runLoop(jobId, flags).catch(() => undefined);
  return (await jobRepo.get(jobId))!;
}

/** 自动续跑的次数上限：SW 反复被打断时不要把浏览器拖进无限重启 */
const AUTO_RESUME_MAX = 3;

/**
 * SW 被回收后自动把「被中断」的任务接着跑。
 *
 * MV3 的 Service Worker 随时可能被回收（内存压力、扩展更新、系统休眠），
 * 而一次批量导出要跑几十分钟。以前的做法是继续弹通知让用户手点「继续」，
 * 到电脑前一看任务已经停在半路 —— 这就是「批量导出很容易断开」。
 *
 * 只续跑**被中断**的任务（调用方从 recoverInterrupted 里拿），用户主动暂停的
 * 不在其列；同一任务最多自动拉起 3 次，超过就交回给用户。
 * 允许多个被中断的任务各起一个 runner（受 MAX_PARALLEL_JOBS 约束）。
 */
export async function autoResumeInterrupted(jobId: string): Promise<boolean> {
  if (runners.has(jobId)) return false;
  if (runners.size >= MAX_PARALLEL_JOBS) return false;
  const job = await jobRepo.get(jobId);
  if (!job || job.status !== 'paused') return false;
  const used = job.autoResumeCount ?? 0;
  if (used >= AUTO_RESUME_MAX) return false;

  await saveCheckpoint(jobId, { autoResumeCount: used + 1, message: '' });
  const flags = attachRunner(jobId);
  // 自动续跑同样是「接着抓」，跳过已经入库的
  await saveCheckpoint(jobId, { status: 'running', skipCaptured: true });
  void runLoop(jobId, flags).catch(() => undefined);
  return true;
}

export async function cancelJob(jobId: string): Promise<CaptureJobState> {
  const flags = runners.get(jobId);
  if (flags) flags.cancelled = true;
  // 暂停时停放的主标签页也要归位：取消之后它不该再被这个任务占着
  releaseParked(jobId);
  // 循环只在「会话之间」检查 cancelled，正在翻屏的那一页会跑到翻完为止；
  // 所以这里顺手把页面里的解析也中断掉，点取消就真的立刻停。
  // 只掐本任务的标签页 —— 别的任务在采别的站点，不该被连带停掉。
  await cancelActiveCapture({ tabIds: flags ? [...flags.tabs] : [] }).catch(() => undefined);
  const job = await saveCheckpoint(jobId, { status: 'cancelled' });
  if (!job) throw new KeeperError('E_NOT_FOUND', '任务不存在');
  return job;
}

export async function jobStatus(jobId?: string): Promise<CaptureJobState | null> {
  if (jobId) return jobRepo.get(jobId);
  const first = currentJobId();
  if (first) return jobRepo.get(first);
  return jobRepo.latest();
}

/** 正在跑的所有任务（UI 用它同时展示多个任务） */
export async function activeJobs(): Promise<CaptureJobState[]> {
  const ids = runningJobIds();
  if (!ids.length) return [];
  const items = await Promise.all(ids.map((id) => jobRepo.get(id)));
  // 只返回还没结束的：收尾阶段（落盘索引 / 关窗口）里 runners 还留着刚完成的任务，
  // 直接返回会让界面多出一条永不消失的「抓取中」
  return items.filter((j): j is CaptureJobState => j !== null && isLiveJobStatus(j.status));
}

/** 重试失败项：新建一个任务，只处理 failed 列表 */
export async function retryFailed(jobId: string): Promise<{ jobId: string }> {
  const job = await jobRepo.get(jobId);
  if (!job) throw new KeeperError('E_NOT_FOUND', '任务不存在');
  assertJobRoom();

  const failed = job.failed.filter((f) => f.remoteId);
  const newJobId = uuid();
  await createCheckpoint({
    jobId: newJobId,
    status: 'running',
    scope: 'sites',
    sites: [...new Set(failed.map((f) => f.site))],
    mode: 'full',
    siteIndex: 0,
    convIndex: 0,
    done: 0,
    total: failed.length,
    totalEstimated: false,
    failed: [],
    ...(job.message ? { message: job.message } : {}),
  });

  const flags = attachRunner(newJobId);

  void (async () => {
    const settings = await getSettings();
    const stopKeepAlive = startKeepAlive();
    try {
      beginExportBatch();
      for (const item of failed) {
        if (halted(flags)) break;
        let tabId: number;
        try {
          tabId = await ensureSiteTab(item.site, flags, settings);
        } catch (e) {
          const cur = (await jobRepo.get(newJobId))!;
          await saveCheckpoint(newJobId, {
            failed: [...cur.failed, { ...item, code: toApiError(e).code }],
          });
          continue;
        }
        const retryT0 = Date.now();
        try {
          // 重试项大多本来就带着 url：直接导航，比再赌一次侧边栏点击可靠也更快
          const stub: ConvStub = {
            remoteId: item.remoteId,
            title: item.title,
            ...(item.url ? { url: item.url } : {}),
          };
          await withConvDeadline(
            tabId,
            (async () => {
              if (stub.url) await openStubDirect(tabId, stub);
              else await openStubOnTab(tabId, stub);
              await captureActive({ tabId, exportNow: true });
            })(),
          );
          const cur = (await jobRepo.get(newJobId))!;
          await saveCheckpoint(newJobId, { done: cur.done + 1 });
        } catch (e) {
          const cur = (await jobRepo.get(newJobId))!;
          await saveCheckpoint(newJobId, {
            failed: [...cur.failed, { ...item, code: toApiError(e).code }],
          });
        }
        await sleep(convGap(settings.capture.intervalMs, Date.now() - retryT0));
      }
      await saveCheckpoint(newJobId, { status: flags.cancelled ? 'cancelled' : 'completed' });
    } catch (e) {
      await saveCheckpoint(newJobId, { status: 'paused', message: toApiError(e).message }).catch(
        () => undefined,
      );
    } finally {
      // 和 runLoop 同序：先停放（暂停时）→ 再摘运行表 → 最后做落盘这些慢操作
      const willPark = flags.paused && !flags.cancelled;
      if (willPark) await parkJobResources(flags);
      runners.delete(newJobId);
      stopKeepAlive();
      const leftover = await jobRepo.get(newJobId).catch(() => null);
      if (leftover && isLiveJobStatus(leftover.status)) {
        await saveCheckpoint(newJobId, {
          status: flags.cancelled ? 'cancelled' : flags.paused ? 'paused' : 'completed',
        }).catch(() => undefined);
      }
      await endExportBatch().catch(() => undefined);
      if (!willPark) {
        releaseParked(newJobId);
        await releaseJobResources(flags);
      }
    }
  })();

  return { jobId: newJobId };
}

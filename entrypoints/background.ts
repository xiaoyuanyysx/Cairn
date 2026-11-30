/**
 * Background 入口：装配 bus / scheduler / 首启初始化
 *
 * 只做三件事：注册 handler、初始化数据、恢复中断任务。
 * 业务逻辑全部在 utils/services/，便于 Vitest 覆盖。
 */
import { browser } from 'wxt/browser';
import { markBackgroundContext, withTx } from '@/utils/db/tx';
import { DB_VERSION, STORE_NAMES } from '@/utils/db/schema';
import { KeeperError } from '@/utils/shared/errors';
import { siteHomeUrl, SITE_TABLE } from '@/utils/shared/constants';
import type { Settings } from '@/utils/shared/types';
import { isoNow, isHostMatch, todayStr } from '@/utils/shared/util';
import { installServer, register } from '@/utils/messaging/server';
import { broadcast, installPortHub } from '@/utils/messaging/ports';
import {
  getSettings,
  invalidateSettingsCache,
  listMaskedProviders,
  maskProvider,
  patchSettings,
  publicSettings,
  removeApiKey,
  resetSettings,
  setApiKey,
} from '@/utils/settings/store';
import { ensureSeeded, list as listSiteRows } from '@/utils/db/repos/sites';
import { ensureDefault } from '@/utils/db/repos/schemes';
import { captureActive, cancelActiveCapture } from '@/utils/services/capture/captureService';
import {
  activeJobs,
  autoResumeInterrupted,
  cancelJob,
  closeOrphanWorkerWindows,
  isTabBusy,
  MAX_PARALLEL_JOBS,
  jobStatus,
  pauseJob,
  preferTabForSite,
  resumeJob,
  retryFailed,
  startJob,
} from '@/utils/services/capture/jobRunner';
import { recoverInterrupted } from '@/utils/services/capture/checkpoint';
import { recentCaptureLogs } from '@/utils/db/repos/logs';
import {
  listSites,
  probeAccount,
  resetSiteHealth,
  setSiteEnabled,
} from '@/utils/services/sites/sitesService';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as attRepo from '@/utils/db/repos/attachments';
import * as assignRepo from '@/utils/db/repos/assignments';
import * as stateRepo from '@/utils/db/repos/exportState';
import * as actionRepo from '@/utils/db/repos/actionItems';
import * as cacheRepo from '@/utils/db/repos/derivedCache';
import * as askLogRepo from '@/utils/db/repos/askLog';
import { list as listAiJobs } from '@/utils/db/repos/aiJobs';
import {
  activateScheme,
  categoryImpact,
  createCategory,
  createScheme,
  deleteCategory,
  deleteScheme,
  listCategories,
  listSchemes,
  reorderCategories,
  updateCategory,
  updateScheme,
} from '@/utils/services/classify/schemeService';
import { bulkApply, setAssignment, unlockAssignment } from '@/utils/services/classify/assignment';
import {
  bindDirectory,
  dirStatus,
  exportConversations,
  migrateFiles,
  pendingConversations,
  rebuildManifest,
  refreshFrontMatter,
  syncDirectory,
  unbindDirectory,
} from '@/utils/services/export/exportService';
import {
  contentStats,
  healthStats,
  overviewStats,
  rebuildStats,
  todayStats,
  trendsStats,
  usageStats,
} from '@/utils/services/stats/statsService';
import { auditDocuments, clearKeepMarks, invalidateDocReport, keepDocs } from '@/utils/services/docs/docAudit';
import { deleteConversations } from '@/utils/services/library/convDelete';
import {
  askWithRag,
  getSuggestedCategories,
  judge,
  startActionItemsJob,
  startSuggestCategoriesJob,
  startSummaryJob,
} from '@/utils/services/ai/aiService';
import {
  aiJobStatus,
  cancelAiJob,
  pauseAiJob,
  resumeAiJob,
  retryBatch,
  startClassifyJob,
} from '@/utils/services/classify/job';
import { aiRouter } from '@/utils/services/ai/client';
import { capabilities, diagnostics, reloadAdapters } from '@/utils/services/system/systemService';
import { collectProbes } from '@/utils/services/system/probeService';
import { clearAiCache } from '@/utils/ai/cache';
import { createFsChannel } from '@/utils/fs';

/* ──────────────────────────── 初始化 ──────────────────────────── */

const INTERRUPT_NOTICE_KEY = 'aick:interruptNotice';
/** 中断提示每天最多弹 3 次：SW 会反复重启，不限次就等于每次开浏览器都被打扰 */
const INTERRUPT_NOTICE_DAILY_LIMIT = 3;

interface InterruptNoticeRecord {
  day: string;
  count: number;
}

/**
 * 「有 N 个采集任务被中断」的小窗通知。
 *
 * 只在**本次真的从 running 掉回 paused** 时才提示（见 recoverInterrupted 的返回值），
 * 而且按自然日限 3 次 —— 用户主动暂停的任务不该在每次启动时被当成「被中断」。
 */
async function notifyInterrupted(count: number): Promise<void> {
  if (count <= 0) return;
  const day = todayStr();
  let used = 0;
  try {
    const stored = await browser.storage.local.get(INTERRUPT_NOTICE_KEY);
    const rec = stored?.[INTERRUPT_NOTICE_KEY] as InterruptNoticeRecord | undefined;
    if (rec && rec.day === day && typeof rec.count === 'number') used = rec.count;
  } catch {
    /* 读不到就按 0 次算，最多多弹几次 */
  }
  if (used >= INTERRUPT_NOTICE_DAILY_LIMIT) return;
  try {
    await browser.storage.local.set({
      [INTERRUPT_NOTICE_KEY]: { day, count: used + 1 } satisfies InterruptNoticeRecord,
    });
  } catch {
    /* 写不进也不影响提示本身 */
  }
  try {
    await browser.notifications.create({
      type: 'basic',
      iconUrl: browser.runtime.getURL('/icon/128.png'),
      title: 'AI 对话沉淀助手',
      message: `有 ${count} 个采集任务被中断，可在看板「站点管理」继续。`,
    });
  } catch {
    /* 通知权限可能未授予 */
  }
}

async function bootstrap(): Promise<void> {
  markBackgroundContext();
  // 上一次 SW 被回收时来不及关的采集窗口：先清掉，别让桌面越攒越多
  await closeOrphanWorkerWindows();
  await ensureSeeded();
  const scheme = await ensureDefault();
  const settings = await getSettings();
  if (!settings.classify.activeSchemeId) {
    await patchSettings({ classify: { activeSchemeId: scheme.id } });
  }

  // 只有「这次启动才被打断」的任务才算数；本来就 paused 的不再打扰
  const recovery = await recoverInterrupted();
  if (recovery.interrupted.length) {
    /**
     * 先尝试**自动续跑**。
     *
     * MV3 的 SW 随时会被回收（内存压力 / 系统休眠 / 扩展更新），而一次批量导出
     * 要跑几十分钟。以前这里只弹一条通知让用户回来点「继续」，人不在电脑前
     * 任务就停在那儿 —— 用户看到的就是「批量导出很容易断开」。
     * 被中断的任务直接从检查点接着跑（最多同时拉起 MAX_PARALLEL_JOBS 个），
     * 超过次数上限（或用户主动暂停）的才提示。
     */
    const ordered = [...recovery.interrupted].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    let resumed = 0;
    for (const j of ordered) {
      if (resumed >= MAX_PARALLEL_JOBS) break;
      if (await autoResumeInterrupted(j.jobId).catch(() => false)) resumed += 1;
    }
    const left = recovery.interrupted.length - resumed;
    if (left > 0) await notifyInterrupted(left);
  }
}

/* ──────────────────────────── handler 注册 ──────────────────────────── */

function registerAll(): void {
  /* system */
  register('system.ping', 'any', () => ({ pong: true as const, swTime: Date.now() }));
  register('system.capabilities', 'any', () => capabilities());
  register('system.diagnostics', 'any', () => diagnostics());
  register('system.reloadAdapters', 'any', () => reloadAdapters());
  register('debug.probe', 'any', (p) => collectProbes(p));

  /* capture */
  register('capture.active', 'any', (p, sender) => {
    const tabId = p?.tabId ?? sender?.tabId;
    // 这个标签页正被某个批量任务占着（它在翻屏/切会话）：再插一次单页采集
    // 两条流程会互相抢页面，谁都采不对。等任务结束或换一个标签页即可。
    if (typeof tabId === 'number' && isTabBusy(tabId)) {
      throw new KeeperError('E_BUSY', '这个标签页正在跑批量采集，请换一个页面或等任务结束');
    }
    return captureActive(p, sender);
  });
  register('capture.cancelActive', 'any', (p) => cancelActiveCapture(p ?? {}));
  register('capture.autoTick', 'any', async (p, sender) => {
    const settings = await getSettings();
    if (!settings.capture.autoSync) return { accepted: false };
    if (!sender.tabId) return { accepted: false };
    // 任务自己的标签页不做自动同步：它可能正在切会话，采到的会是别的对话
    if (isTabBusy(sender.tabId)) return { accepted: false };
    const result = await captureActive({ tabId: sender.tabId, exportNow: true }).catch(() => null);
    void p;
    return { accepted: Boolean(result) };
  });
  register('capture.job.start', 'any', (p) => startJob(p));
  register('capture.job.pause', 'any', (p) => pauseJob(p.jobId));
  register('capture.job.resume', 'any', (p) => resumeJob(p.jobId));
  register('capture.job.cancel', 'any', (p) => cancelJob(p.jobId));
  register('capture.job.status', 'any', (p) => jobStatus(p?.jobId));
  register('capture.job.active', 'any', () => activeJobs());
  register('capture.job.retryFailed', 'any', (p) => retryFailed(p.jobId));
  register('capture.log.recent', 'any', async (p) => ({
    items: await recentCaptureLogs(p?.limit ?? 50, p?.site),
  }));

  /* sites */
  register('sites.list', 'any', (p) => listSites(p?.sort));
  register('sites.account.probe', 'any', (p) => probeAccount(p.site));
  register('sites.health.reset', 'any', (p) => resetSiteHealth(p.site));
  register('sites.enabled.set', 'any', (p) => setSiteEnabled(p.site, p.enabled));
  register('sites.batchExport', 'any', async (p) => {
    // 「进入页面获取数据」：先真正打开站点页，任务复用这个标签页跑。
    // 不再因为「已有任务在跑」直接拒绝 —— 不同站点/不同批次可以同时采集，
    // 每个任务独占自己的标签页（见 jobRunner 的 tabOwners）。
    // 开标签页之前先看还有没有位置：否则到 startJob 才报错，会留下一个孤儿标签页。
    if ((await activeJobs()).length >= MAX_PARALLEL_JOBS) {
      throw new KeeperError('E_BUSY', `已有 ${MAX_PARALLEL_JOBS} 个采集任务在跑，请先暂停或取消一个`);
    }
    const tab = await browser.tabs.create({ url: siteHomeUrl(p.site) ?? 'about:blank', active: true }).catch(() => null);
    // 登记给任务用：不加这一步，runLoop 可能又开一个新标签页（旧的那个留在后台，
    // 后台标签不渲染，侧边栏就认不出来）
    if (tab?.id !== undefined) preferTabForSite(p.site, tab.id);
    const { jobId } = await startJob({
      scope: 'sites',
      sites: [p.site],
      mode: p.mode ?? 'full',
      sinceDays: p.sinceDays ?? 30,
      strategy: p.strategy ?? 'sync',
      ...(tab?.id !== undefined ? { preferredTab: tab.id } : {}),
    });
    return { jobId, tabId: tab?.id ?? null };
  });

  /* conv */
  register('conv.list', 'any', (p) => convRepo.list(p));
  register('conv.get', 'any', async (p) => {
    const conv = await convRepo.get(p.id);
    if (!conv) throw new KeeperError('E_NOT_FOUND', '会话不存在');
    const scheme = await ensureDefault();
    const [messages, attachments, assignment, exportState] = await Promise.all([
      p.withMessages ? msgRepo.listByConv(p.id) : Promise.resolve([]),
      p.withMessages ? attRepo.listByConv(p.id) : Promise.resolve([]),
      assignRepo.get(scheme.id, p.id),
      stateRepo.getExportState(p.id),
    ]);
    return { conv, messages, attachments, assignment, exportState };
  });
  register('conv.delete', 'any', (p) => deleteConversations(p.ids, p.deleteFiles));
  register('conv.markSourceDeleted', 'any', async (p) => ({
    updated: await convRepo.markSourceDeleted(p.ids),
  }));

  /* scheme / category / assign */
  register('scheme.list', 'any', () => listSchemes());
  register('scheme.create', 'any', (p) => createScheme(p));
  register('scheme.update', 'any', (p) => updateScheme(p));
  register('scheme.activate', 'any', (p) => activateScheme(p.id));
  register('scheme.delete', 'any', (p) => deleteScheme(p));
  register('category.list', 'any', (p) => listCategories(p.schemeId));
  register('category.create', 'any', (p) => createCategory(p));
  register('category.update', 'any', (p) => updateCategory(p));
  register('category.reorder', 'any', (p) => reorderCategories(p));
  register('category.delete', 'any', (p) => deleteCategory(p.id));
  register('category.impact', 'any', (p) => categoryImpact(p.id));
  register('assign.set', 'any', (p) => setAssignment(p));
  register('assign.unlock', 'any', (p) => unlockAssignment(p));
  register('assign.bulkApply', 'any', (p) => bulkApply(p));

  /* export */
  register('export.dir.bind', 'userGesture', (p) =>
    bindDirectory(p).then(() => ({ bound: true as const })),
  );
  register('export.dir.status', 'any', () => dirStatus());
  register('export.dir.unbind', 'userGesture', async () => {
    await unbindDirectory();
    return { bound: false as const };
  });
  register('export.conv', 'any', (p) => exportConversations(p.convIds, { force: p.force }));
  register('export.pending', 'any', (p) => pendingConversations(p?.limit ?? 50));
  register('export.refreshFrontMatter', 'any', (p) => refreshFrontMatter(p.convIds));
  register('export.rebuildManifest', 'any', () => rebuildManifest());
  register('export.sync', 'any', (p) => syncDirectory(p ?? {}));
  register('export.migrateFiles', 'any', (p) => migrateFiles(p));

  /* stats */
  register('stats.today', 'any', () => todayStats());
  register('stats.overview', 'any', () => overviewStats());
  register('stats.usage', 'any', (p) => usageStats(p?.heatmapMetric ?? 'messages'));
  register('stats.content', 'any', (p) => contentStats(p.schemeId, p.rebuildKeywords));
  register('stats.trends', 'any', (p) => trendsStats(p.metric, p.range));
  register('stats.health', 'any', () => healthStats());
  register('stats.rebuild', 'any', (p) => rebuildStats(p?.scope ?? 'daily'));

  /* docs */
  register('docs.audit', 'any', (p) => auditDocuments(p ?? {}));
  register('docs.resolve', 'any', async (p) => {
    if (p.action === 'keep') {
      const kept = await keepDocs(p.ids);
      return { deleted: 0, kept, fileErrors: 0 };
    }
    if (p.action === 'unkeep') {
      const cleared = await clearKeepMarks();
      return { deleted: 0, kept: cleared, fileErrors: 0 };
    }
    const { deleted, fileErrors } = await deleteConversations(p.ids, true);
    // 删完必须重算：否则缓存里还挂着已经不在库里的 id
    await invalidateDocReport();
    return { deleted, kept: 0, fileErrors };
  });

  /* ai */
  register('ai.provider.list', 'any', async () => ({ items: await listMaskedProviders() }));
  register('ai.provider.upsert', 'userGesture', async (p) => {
    const settings = await getSettings();
    const provider = {
      ...p.provider,
      // hasKey 是「读的时候现算」的派生字段，不落库（见 publicSettings）
      hasKey: false,
      createdAt: settings.ai.providers.find((x) => x.id === p.provider.id)?.createdAt ?? isoNow(),
    };
    const others = settings.ai.providers.filter((x) => x.id !== provider.id);
    await patchSettings({ ai: { providers: [...others, provider] } });
    if (p.apiKey) await setApiKey(provider.id, p.apiKey);
    const next = await getSettings();
    const saved = next.ai.providers.find((x) => x.id === provider.id);
    if (!saved) throw new KeeperError('E_INTERNAL', '保存 Provider 失败');
    return maskProvider(saved);
  });
  register('ai.provider.remove', 'userGesture', async (p) => {
    const settings = await getSettings();
    await patchSettings({ ai: { providers: settings.ai.providers.filter((x) => x.id !== p.id) } });
    await removeApiKey(p.id);
    return { removed: true as const };
  });
  register('ai.provider.test', 'any', async (p) => {
    const res = await aiRouter.test(p.providerId, p.modelId);
    return {
      ok: res.ok,
      latencyMs: res.latencyMs,
      model: res.model,
      ...(res.error
        ? { error: { code: 'E_AI_UNAVAILABLE' as const, message: res.error.message.slice(0, 60), retryable: true } }
        : {}),
    };
  });
  register('ai.model.setDefault', 'any', async (p) => {
    const patch = p.cheap ? { cheapModelId: p.modelRef } : { defaultModelId: p.modelRef };
    const s = await patchSettings({ ai: patch });
    return (await publicSettings(s.settings)).ai;
  });
  register('ai.job.start', 'any', (p) => {
    if (p.type === 'classify') return startClassifyJob(p);
    if (p.type === 'summary') return startSummaryJob(p.convIds);
    if (p.type === 'actionItems') return startActionItemsJob(p.convIds);
    return startSuggestCategoriesJob(p.schemeId, p.sampleSize);
  });
  register('ai.job.pause', 'any', (p) => pauseAiJob(p.jobId));
  register('ai.job.resume', 'any', (p) => resumeAiJob(p.jobId));
  register('ai.job.cancel', 'any', (p) => cancelAiJob(p.jobId));
  register('ai.job.status', 'any', (p) => aiJobStatus(p?.jobId));
  register('ai.job.list', 'any', (p) => listAiJobs(p));
  register('ai.suggest.list', 'any', async (p) => ({
    items: (await getSuggestedCategories(p.schemeId)) ?? [],
  }));
  register('ai.job.retryBatch', 'any', (p) => retryBatch(p.jobId, p.batchIndex));
  register('ai.actionItems.list', 'any', async (p) => {
    const page = await actionRepo.list(p);
    const convs = await convRepo.listByIds([...new Set(page.items.map((i) => i.convId))]);
    const titleMap = new Map(convs.map((c) => [c.id, c.title]));
    return { ...page, items: page.items.map((i) => ({ ...i, convTitle: titleMap.get(i.convId) })) };
  });
  register('ai.actionItems.update', 'any', async (p) => {
    const item = await actionRepo.updateStatus(p.id, p.status);
    await broadcast('evt.db.changed', { stores: ['actionItems'] });
    return item;
  });
  register('intent.judge', 'any', (p) => judge(p.query));
  register('ai.ask', 'any', (p) => askWithRag(p.query, { allowOverride: p.allowOverride }));
  register('ai.ask.history', 'any', async (p) => {
    const [items, total] = await Promise.all([askLogRepo.recent(p.limit ?? 20), askLogRepo.count()]);
    return { items, total };
  });
  register('ai.ask.remove', 'any', async (p) => ({ removed: await askLogRepo.remove(p.id) }));
  register('ai.ask.clear', 'any', async () => ({ removed: await askLogRepo.clear() }));

  /* settings / storage */
  // 统一出口：所有回给 UI 的 Settings 都必须带上 hasKey / apiKeyMask。
  // 只返回 getSettings() 的原始结构时，providers 里恒为 hasKey:false，
  // 于是「Key 明明配好、也测通了」却一直显示「未配置 Key」。
  register('settings.get', 'any', async () => publicSettings(await getSettings()));
  register('settings.patch', 'any', async (p) => {
    const { settings, changedKeys } = await patchSettings(p as Partial<Settings>);
    if (changedKeys.length) await broadcast('evt.settings.changed', { keys: changedKeys });
    return publicSettings(settings);
  });
  register('settings.reset', 'any', async (p) => {
    const s = await resetSettings(p.scope);
    await broadcast('evt.settings.changed', {
      keys: ['capture', 'classify', 'ai', 'intent', 'ui'],
    });
    return publicSettings(s);
  });
  register('storage.estimate', 'any', async () => (await healthStats()).storage);
  register('storage.clearCache', 'any', async (p) => {
    let freed = 0;
    if (p.what === 'keywords' || p.what === 'all') {
      freed += (await cacheRepo.removeByKind('keywords')) * 400;
    }
    if (p.what === 'aiCache' || p.what === 'all') {
      freed += (await clearAiCache()) * 400;
    }
    if (p.what === 'exported' || p.what === 'all') {
      const states = await stateRepo.listExportStates();
      await stateRepo.deleteExportState(states.map((s) => s.convId));
    }
    if (p.what === 'all') freed += await cacheRepo.approxBytes();
    await broadcast('evt.db.changed', { stores: ['exportState'] });
    return { freedBytes: freed };
  });
  register('db.backup', 'userGesture', async (p) => {
    const settings = await getSettings();
    const fs = await createFsChannel(settings.directory);
    const convs = await convRepo.listAll();
    const payload: Record<string, unknown> = {
      version: DB_VERSION,
      generatedAt: isoNow(),
      conversations: convs,
      sites: await listSiteRows(),
      schemes: await listSchemes(),
    };
    if (p.includeMessages) {
      const messages: Record<string, unknown[]> = {};
      for (const c of convs) messages[c.id] = await msgRepo.listByConv(c.id);
      payload.messages = messages;
    }
    const content = JSON.stringify(payload);
    const path = `_backup/aick-backup-${isoNow().replace(/[:.]/g, '-')}.json`;
    const { bytes } = await fs.write(path, content);
    return { filePath: path, bytes, conversations: convs.length };
  });
  register('db.wipe', 'userGesture', async (p) => {
    if (p.confirm !== 'DELETE') throw new KeeperError('E_INVALID_ARG', '需要输入 DELETE 才能清空');
    const states = await stateRepo.listExportStates();
    await withTx(STORE_NAMES, 'readwrite', async (ctx) => {
      for (const name of STORE_NAMES) {
        if (name === 'dirHandles') continue; // 目录授权保留，避免用户重新选择
        ctx.store(name).clear();
      }
    });
    await ensureSeeded();
    await ensureDefault();
    await broadcast('evt.db.changed', {
      stores: [
        'conversations',
        'messages',
        'assignments',
        'categories',
        'schemes',
        'sites',
        'exportState',
        'actionItems',
      ],
    });
    return { wiped: true as const, filesKept: states.length };
  });
}

/* ──────────────────────────── 生命周期 ──────────────────────────── */

/** 站点 URL 是否在支持范围内（不下发请求，只看 host） */
function isSupportedUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return Object.values(SITE_TABLE).some((meta) => meta.hosts.some((h) => isHostMatch(url, h)));
  } catch {
    return false;
  }
}

function openDashboardTab(): void {
  void browser.tabs
    .create({ url: browser.runtime.getURL('/dashboard.html#/overview') })
    .catch(() => undefined);
}

interface SidePanelApi {
  sidePanel?: { open: (o: { tabId?: number; windowId?: number }) => Promise<void> };
  sidebarAction?: { open: () => Promise<void> };
}

/**
 * 当前浏览器是否具备「原生侧边栏」：
 * Chrome/Edge 有 sidePanel.open，Firefox 有 sidebarAction.open。
 * 只有都不具备时才退回页内小窗（这是页内小窗存在的唯一理由）。
 */
function hasSidePanel(): boolean {
  const api = browser as unknown as SidePanelApi;
  if (typeof api.sidebarAction?.open === 'function') return true;
  return typeof api.sidePanel?.open === 'function';
}

/**
 * 打开扩展原生侧边栏：Chrome/Edge 用 sidePanel.open，Firefox 用 sidebarAction.open。
 *
 * 这两个 API 都要求「用户手势」，content script 里没有权限，只能由后台替它调；
 * 手势跨消息传递有可能丢失（Chrome 版本差异），所以这里返回布尔值，
 * 让页面侧在失败时退回页内小窗，而不是点了没反应。
 */
async function openSidePanelFrom(sender: { tab?: { id?: number; windowId?: number } }): Promise<boolean> {
  const api = browser as unknown as SidePanelApi;
  try {
    if (api.sidebarAction?.open) {
      await api.sidebarAction.open();
      return true;
    }
    if (!api.sidePanel?.open) return false;
    const tabId = sender?.tab?.id;
    const windowId = sender?.tab?.windowId;
    if (typeof tabId === 'number') {
      try {
        await api.sidePanel.open({ tabId });
        return true;
      } catch {
        /* Chrome < 116 不接受 tabId，退回 windowId */
      }
    }
    await api.sidePanel.open(windowId !== undefined ? { windowId } : {});
    return true;
  } catch {
    return false;
  }
}

/**
 * 兜底注入：扩展重载/更新前就打开的标签页不会自动拿到 content script，
 * 这类页面里既没有小窗也没有采集桥，表现就是「进页面什么都没发生」。
 */
async function ensureInjected(tabId: number): Promise<void> {
  const scripting = (browser as unknown as {
    scripting?: { executeScript: (o: unknown) => Promise<unknown> };
  }).scripting;
  if (!scripting?.executeScript) return;
  try {
    const probe = (await scripting.executeScript({
      target: { tabId },
      func: () => Boolean((window as unknown as { __aickFloat?: number }).__aickFloat),
    })) as { result?: unknown }[] | undefined;
    if (probe?.[0]?.result) return;
    await scripting.executeScript({
      target: { tabId },
      files: ['content-scripts/content.js', 'content-scripts/floating.js'],
    });
  } catch {
    /* 页面不可注入（chrome:// / about: / 商店页）时忽略 */
  }
}

async function ensureInjectedInAllTabs(): Promise<void> {
  const tabs = await browser.tabs.query({}).catch(() => []);
  for (const t of tabs) {
    if (typeof t.id !== 'number' || !isSupportedUrl(t.url)) continue;
    await ensureInjected(t.id);
  }
}

export default defineBackground(() => {
  void bootstrap()
    .then(() => ensureInjectedInAllTabs())
    .catch((e) => console.error('[aick] bootstrap failed', e));
  installServer();
  installPortHub();
  registerAll();

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes['aick:settings']) return;
    invalidateSettingsCache();
    void broadcast('evt.settings.changed', { keys: ['ai'] });
  });

  browser.runtime.onInstalled.addListener(async (details) => {
    if (details.reason === 'install') {
      // 不再单开引导页：保存位置与 AI 都在看板设置里，首装直接进看板，
      // 概览页会在未绑定目录时给出提示条。
      openDashboardTab();
    }
    try {
      const sidePanel = (browser as unknown as {
        sidePanel?: { setPanelBehavior: (o: { openPanelOnActionClick: boolean }) => Promise<void> };
      }).sidePanel;
      // 默认不打开侧边栏：点图标改为在页面内弹出小窗（见 action.onClicked）
      await sidePanel?.setPanelBehavior({ openPanelOnActionClick: false });
    } catch {
      /* Firefox 无 sidePanel */
    }
    await ensureInjectedInAllTabs();
  });

  // 页面加载完成后确认 content script 在位（覆盖「扩展重载后旧页面」的情况）
  browser.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status !== 'complete') return;
    if (!isSupportedUrl(tab?.url)) return;
    void ensureInjected(tabId);
  });

  // 图标点击：支持站点 → 原生侧边栏（点图标本身就是手势，成功率最高）；
  // 侧边栏不可用才退回页内小窗；非站点页面 → 看板
  interface ClickApi {
    onClicked: {
      addListener: (cb: (tab: { id?: number; url?: string; windowId?: number }) => void) => void;
    };
  }
  const actionApi =
    (browser as unknown as { action?: ClickApi }).action ??
    (browser as unknown as { browserAction?: ClickApi }).browserAction;
  actionApi?.onClicked.addListener(async (tab) => {
    const tabId = tab?.id;
    if (isSupportedUrl(tab?.url) && typeof tabId === 'number') {
      await ensureInjected(tabId);
      if (hasSidePanel()) {
        if (await openSidePanelFrom({ tab: { id: tabId, windowId: tab?.windowId } })) return;
      }
      try {
        await browser.tabs.sendMessage(tabId, { type: 'aick:toggle-popup' });
        return;
      } catch {
        /* 页面不可注入时落到看板 */
      }
    }
    openDashboardTab();
  });

  // 小窗 / 悬浮球的兜底入口：content script 打不开扩展页，由后台开标签页或侧边栏
  browser.runtime.onMessage.addListener((message, sender) => {
    const data = message as { type?: string } | null;
    if (data?.type === 'aick:open-dashboard') {
      openDashboardTab();
      return Promise.resolve({ ok: true });
    }
    if (data?.type === 'aick:open-sidepanel') {
      const supported = hasSidePanel();
      if (!supported) return Promise.resolve({ ok: false, supported: false });
      return openSidePanelFrom(sender).then((ok) => ({ ok, supported: true }));
    }
    // 页面脚本据此决定「要不要弹页内小窗」：只有没有侧边栏时才弹
    if (data?.type === 'aick:sidepanel-support') {
      return Promise.resolve({ supported: hasSidePanel() });
    }
    return undefined;
  });
});

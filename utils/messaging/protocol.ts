/**
 * L1 · 消息协议（INTERFACES §3.1–§3.5）
 *
 * 本文件是 method 名、请求/响应形状的唯一真源。
 * 新增方法只改这里 + messaging/server.ts 注册表，UI 立刻获得类型。
 */
import type {
  ApiError,
  AskRecord,
  Category,
  DeepPartial,
  ExportChannel,
  Page,
  PageQuery,
  ProviderConfig,
  Scheme,
  Settings,
} from '@/utils/shared/types';
import type {
  AccountProbeResult,
  ActionItemFilter,
  ActionItemRow,
  AiJob,
  AiJobListFilter,
  AiJobStartParams,
  AiJobStatus,
  AskResult,
  BackupResult,
  CaptureJobState,
  CaptureLog,
  CaptureResult,
  Capabilities,
  ContentStats,
  ConvFilter,
  ConvGetResult,
  ConversationSummary,
  DiagnosticsBundle,
  DirStatus,
  DocIssueReport,
  DocIssueResolveResult,
  ExportBatchResult,
  HealthStats,
  IntentResult,
  OverviewStats,
  ProbeBundle,
  ProviderTestResult,
  SiteKey,
  SiteRow,
  SitesListResult,
  StorageEstimate,
  SyncResult,
  TodayStats,
  TrendStats,
  UsageStats,
} from '@/utils/shared/api-types';

export const PROTOCOL_VERSION = 1 as const;

export interface Envelope<T = unknown> {
  v: 1;
  kind: 'req' | 'res' | 'evt';
  /** req/res 配对；evt 为 '' */
  id: string;
  method: string;
  payload?: T;
  error?: ApiError;
  ts: number;
}

/** 事件负载表（Port 与全局广播共用） */
export interface EventMap {
  'evt.capture.progress': {
    jobId: string;
    done: number;
    total: number;
    currentSite: SiteKey;
    currentTitle: string;
    failed: number;
  };
  'evt.capture.done': { jobId: string; status: CaptureJobState['status']; done: number; failed: number };
  'evt.capture.error': { jobId: string; error: ApiError };
  'evt.ai.progress': {
    jobId: string;
    type: AiJob['type'];
    done: number;
    total: number;
    tokensIn: number;
    tokensOut: number;
    costEst: number;
  };
  'evt.ai.done': {
    jobId: string;
    status: AiJobStatus;
    done: number;
    costEst: number;
    failedBatches: number[];
  };
  'evt.ai.error': { jobId: string; error: ApiError };
  'evt.export.progress': { done: number; total: number; currentTitle: string };
  'evt.export.done': ExportBatchResult;
  'evt.db.changed': {
    stores: (
      | 'conversations'
      | 'messages'
      | 'assignments'
      | 'categories'
      | 'schemes'
      | 'sites'
      | 'exportState'
      | 'actionItems'
    )[];
  };
  'evt.settings.changed': { keys: (keyof Settings)[] };
  'evt.health.changed': { site: SiteKey; health: SiteRow['health'] };
  'evt.dir.permission': { permission: 'granted' | 'prompt' | 'denied' };
}

export type EventName = keyof EventMap;

/** BG ↔ CS 的方法表（INTERFACES §5.1） */
export interface CsMethodMap {
  'cs.ping': { req: void; res: { alive: true; site: SiteKey; adapterVersion: number } };
  'cs.detectAccount': { req: void; res: ReturnType<() => import('@/utils/shared/types').Account | null> };
  'cs.readiness': {
    req: { timeoutMs?: number };
    res: { ready: boolean; partial: boolean; elapsedMs: number };
  };
  'cs.parse': { req: { mode: 'current' }; res: import('@/utils/adapters/types').RawConversation };
  'cs.list': {
    req: {
      max?: number;
      /** 滚动加载列表的预算（全量清单给足，只要一条 URL 时给短的） */
      scrollBudgetMs?: number;
    };
    res: {
      items: import('@/utils/adapters/types').ConvStub[];
      hasMore: boolean;
      /** 排障用：页面里「像会话链接」的锚点数（0 条时会写进失败原因） */
      debug?: { chatAnchors: number };
    };
  };
  'cs.open': {
    req: { stub: import('@/utils/adapters/types').ConvStub };
    res: {
      ok: boolean;
      ready: boolean;
      /** 打开后页面实际落在的会话 id（点飞了会与期望值不同） */
      convId?: string | null;
      /** 没打开时的原因（「点了 3 个位置页面都没有切换」这类） */
      reason?: string;
    };
  };
  /**
   * 页面状态。
   *
   * `sig` / `count` 是**消息区指纹**：批量采集打开下一条会话后，光看 URL 不够 ——
   * SPA 的路由往往先落地、消息区还在渲染上一条，照这样采下去就会「文件名是 B、
   * 内容是 A」。后台用「指纹变了没有」来判断内容是否真的换过来了。
   */
  'cs.pageState': {
    req: void;
    res: { site: SiteKey; convId: string | null; streaming: boolean; sig: string; count: number };
  };
  'cs.probe': { req: void; res: import('@/utils/shared/api-types').PageProbe };
  /**
   * 页面接口里读到的会话时间（MAIN world 探针转发）。
   *
   * `sessions` 是整个侧边栏会话列表的「最后更新时间」；批量任务用它修正老记录。
   * 站点没有任何带时间的响应时返回空数组，不影响原有流程。
   */
  'cs.times': {
    req: void;
    res: {
      /** MAIN world 探针是否已注入（false = 标签页在扩展更新前就打开了） */
      alive: boolean;
      maxMessageAt?: string;
      sessions: Array<{ id?: string; title?: string; at: string }>;
    };
  };
  /** 中断正在进行的解析（翻屏不设超时，需要一个能叫停的入口） */
  'cs.abort': { req: void; res: { ok: boolean } };
}

export interface MethodMap {
  /* system */
  'system.ping': { req: void; res: { pong: true; swTime: number } };
  'system.capabilities': { req: void; res: Capabilities };
  'system.diagnostics': {
    req: { include?: ('logs' | 'db' | 'ai' | 'settings')[] };
    res: DiagnosticsBundle;
  };
  'system.reloadAdapters': { req: void; res: { reloaded: number } };
  /** 排障：把当前打开的站点页面解析成一份快照（用户导出后发给我们） */
  'debug.probe': { req: { site?: SiteKey }; res: ProbeBundle };

  /* capture */
  'capture.active': { req: { tabId?: number; exportNow?: boolean }; res: CaptureResult };
  /** 叫停正在跑的采集（翻屏不设超时，页面上可能翻很久） */
  'capture.cancelActive': { req: { tabId?: number }; res: { ok: boolean } };
  'capture.autoTick': {
    req: { trigger: string; convId?: string; ts: number };
    res: { accepted: boolean };
  };
  'capture.job.start': {
    req: {
      scope: 'sites' | 'all';
      sites?: SiteKey[];
      mode: 'full' | 'since';
      sinceDays?: number;
      /** recapture = 重新抓取（全部重来）；sync = 同步（只抓库里没有的） */
      strategy?: 'recapture' | 'sync';
    };
    res: { jobId: string };
  };
  'capture.job.pause': { req: { jobId: string }; res: CaptureJobState };
  'capture.job.resume': { req: { jobId: string }; res: CaptureJobState };
  'capture.job.cancel': { req: { jobId: string }; res: CaptureJobState };
  'capture.job.status': { req: { jobId?: string }; res: CaptureJobState | null };
  /** 正在跑的**全部**任务：多任务并行后 UI 不能再只看「最新那一个」 */
  'capture.job.active': { req: undefined; res: CaptureJobState[] };
  'capture.job.retryFailed': { req: { jobId: string }; res: { jobId: string } };
  'capture.log.recent': {
    req: { limit?: number; site?: SiteKey };
    res: { items: CaptureLog[] };
  };

  /* sites */
  'sites.list': { req: { sort?: 'fixed' | 'recent' }; res: SitesListResult };
  'sites.account.probe': { req: { site: SiteKey }; res: AccountProbeResult };
  'sites.health.reset': { req: { site: SiteKey }; res: SiteRow };
  'sites.enabled.set': { req: { site: SiteKey; enabled: boolean }; res: SiteRow };
  /** 批量导出：打开站点页面并启动该站点的采集任务 */
  'sites.batchExport': {
    req: {
      site: SiteKey;
      mode?: 'full' | 'since';
      sinceDays?: number;
      strategy?: 'recapture' | 'sync';
    };
    res: { jobId: string; tabId: number | null };
  };

  /* conv */
  'conv.list': { req: PageQuery<ConvFilter>; res: Page<ConversationSummary> };
  'conv.get': { req: { id: string; withMessages: boolean }; res: ConvGetResult };
  'conv.delete': { req: { ids: string[]; deleteFiles: boolean }; res: { deleted: number; fileErrors: number } };
  'conv.markSourceDeleted': { req: { ids: string[] }; res: { updated: number } };

  /* scheme */
  'scheme.list': { req: void; res: { items: Scheme[]; activeId: string } };
  'scheme.create': {
    req: { name: string; fromSchemeId?: string; copyAssignments?: boolean };
    res: Scheme;
  };
  'scheme.update': { req: { id: string; name?: string; allowMulti?: boolean }; res: Scheme };
  'scheme.activate': { req: { id: string }; res: { activeId: string } };
  'scheme.delete': { req: { id: string; confirm: true }; res: { deleted: true } };

  /* category */
  'category.list': { req: { schemeId: string }; res: { items: Category[] } };
  'category.create': {
    req: { schemeId: string; name: string; note?: string; color?: string };
    res: Category;
  };
  'category.update': { req: { id: string; name?: string; note?: string; color?: string }; res: Category };
  'category.reorder': { req: { schemeId: string; orderedIds: string[] }; res: { items: Category[] } };
  'category.delete': { req: { id: string }; res: { affected: number } };
  'category.impact': {
    req: { id: string };
    res: { affected: number; samples: { convId: string; title: string }[] };
  };

  /* assign */
  'assign.set': {
    req: {
      schemeId: string;
      convIds: string[];
      categoryIds: string[];
      mode: 'replace' | 'add' | 'remove';
    };
    res: { updated: number; locked: number };
  };
  'assign.unlock': { req: { schemeId: string; convIds: string[] }; res: { updated: number } };
  'assign.bulkApply': {
    req: { schemeId: string; fromCategoryId: string; toCategoryIds: string[] };
    res: { updated: number };
  };

  /* export */
  'export.dir.bind': {
    req: { handleKey: string; displayPath: string; channel: ExportChannel; subdir?: string };
    res: { bound: true };
  };
  'export.dir.status': { req: void; res: DirStatus };
  'export.dir.unbind': { req: void; res: { bound: false } };
  'export.conv': { req: { convIds: string[]; force?: boolean }; res: ExportBatchResult };
  'export.pending': {
    req: { limit?: number };
    res: { items: ConversationSummary[]; total: number };
  };
  'export.refreshFrontMatter': { req: { convIds: string[] }; res: { updated: number } };
  'export.rebuildManifest': { req: void; res: { total: number; bytes: number } };
  'export.sync': { req: { assumeGranted?: boolean }; res: SyncResult };
  'export.migrateFiles': {
    req: { handleKey: string; displayPath: string };
    res: { jobId: string };
  };

  /* stats */
  'stats.today': { req: void; res: TodayStats };
  'stats.overview': { req: void; res: OverviewStats };
  'stats.usage': { req: { heatmapMetric?: 'messages' | 'conversations' }; res: UsageStats };
  'stats.content': { req: { schemeId: string; rebuildKeywords?: boolean }; res: ContentStats };
  'stats.trends': {
    req: { metric: 'messages' | 'conversations' | 'chars'; range: 30 | 90 | 365 };
    res: TrendStats;
  };
  'stats.health': { req: void; res: HealthStats };
  'stats.rebuild': { req: { scope?: 'daily' | 'all' }; res: { rebuilt: number; durationMs: number } };

  /* docs：文档体检（残缺 / 重复） */
  'docs.audit': { req: { threshold?: number; refresh?: boolean }; res: DocIssueReport };
  'docs.resolve': {
    req: { ids: string[]; action: 'delete' | 'keep' | 'unkeep' };
    res: DocIssueResolveResult;
  };

  /* ai */
  'ai.provider.list': { req: void; res: { items: ProviderConfig[] } };
  'ai.provider.upsert': {
    req: {
      provider: Omit<ProviderConfig, 'hasKey' | 'apiKeyMask' | 'createdAt'>;
      apiKey?: string;
    };
    res: ProviderConfig;
  };
  'ai.provider.remove': { req: { id: string }; res: { removed: true } };
  'ai.provider.test': {
    req: { providerId: string; modelId: string };
    res: ProviderTestResult;
  };
  'ai.model.setDefault': { req: { modelRef: string; cheap?: boolean }; res: Settings['ai'] };
  'ai.job.start': { req: AiJobStartParams; res: { jobId: string } };
  'ai.job.pause': { req: { jobId: string }; res: AiJob };
  'ai.job.resume': { req: { jobId: string }; res: AiJob };
  'ai.job.cancel': { req: { jobId: string }; res: AiJob };
  'ai.job.status': { req: { jobId?: string }; res: AiJob | null };
  'ai.job.list': { req: PageQuery<AiJobListFilter>; res: Page<AiJob> };
  'ai.job.retryBatch': { req: { jobId: string; batchIndex: number }; res: { jobId: string } };
  /** 上一次「分类建议」的结果（按方案缓存，没跑过就是空数组） */
  'ai.suggest.list': { req: { schemeId: string }; res: { items: { name: string; note?: string }[] } };
  'ai.actionItems.list': { req: PageQuery<ActionItemFilter>; res: Page<ActionItemRow> };
  'ai.actionItems.update': {
    req: { id: string; status: ActionItemRow['status'] };
    res: ActionItemRow;
  };
  'intent.judge': { req: { query: string }; res: IntentResult };
  'ai.ask': {
    req: { query: string; allowOverride?: boolean; intentOverride?: AiJob['type'] };
    res: AskResult;
  };
  /** 插件内提问记录（最近 N 条，createdAt 倒序） */
  'ai.ask.history': { req: { limit?: number }; res: { items: AskRecord[]; total: number } };
  /** 只从提问记录里移除；对话库里那条会话保留（可能已分类/导出） */
  'ai.ask.remove': { req: { id: string }; res: { removed: boolean } };
  'ai.ask.clear': { req: void; res: { removed: number } };

  /* settings / storage */
  'settings.get': { req: void; res: Settings };
  'settings.patch': { req: DeepPartial<Settings>; res: Settings };
  'settings.reset': {
    req: { scope: 'all' | 'capture' | 'classify' | 'ai' | 'intent' | 'ui' };
    res: Settings;
  };
  'storage.estimate': { req: void; res: StorageEstimate };
  'storage.clearCache': {
    req: { what: 'keywords' | 'aiCache' | 'exported' | 'all' };
    res: { freedBytes: number };
  };
  'db.backup': {
    req: { includeMessages?: boolean };
    res: BackupResult;
  };
  'db.wipe': { req: { confirm: 'DELETE' }; res: { wiped: true; filesKept: number } };
}

export type Method = keyof MethodMap;
export type CsMethod = keyof CsMethodMap;

export const METHOD_NAMES: Method[] = [
  'system.ping',
  'system.capabilities',
  'system.diagnostics',
  'system.reloadAdapters',
  'debug.probe',
  'capture.active',
  'capture.cancelActive',
  'capture.autoTick',
  'capture.job.start',
  'capture.job.pause',
  'capture.job.resume',
  'capture.job.cancel',
  'capture.job.status',
  'capture.job.active',
  'capture.job.retryFailed',
  'capture.log.recent',
  'sites.list',
  'sites.account.probe',
  'sites.health.reset',
  'sites.enabled.set',
  'sites.batchExport',
  'conv.list',
  'conv.get',
  'conv.delete',
  'conv.markSourceDeleted',
  'scheme.list',
  'scheme.create',
  'scheme.update',
  'scheme.activate',
  'scheme.delete',
  'category.list',
  'category.create',
  'category.update',
  'category.reorder',
  'category.delete',
  'category.impact',
  'assign.set',
  'assign.unlock',
  'assign.bulkApply',
  'export.dir.bind',
  'export.dir.status',
  'export.dir.unbind',
  'export.conv',
  'export.pending',
  'export.refreshFrontMatter',
  'export.rebuildManifest',
  'export.sync',
  'export.migrateFiles',
  'stats.today',
  'stats.overview',
  'stats.usage',
  'stats.content',
  'stats.trends',
  'stats.health',
  'stats.rebuild',
  'docs.audit',
  'docs.resolve',
  'ai.provider.list',
  'ai.provider.upsert',
  'ai.provider.remove',
  'ai.provider.test',
  'ai.model.setDefault',
  'ai.job.start',
  'ai.job.pause',
  'ai.job.resume',
  'ai.job.cancel',
  'ai.job.status',
  'ai.job.list',
  'ai.job.retryBatch',
  'ai.suggest.list',
  'ai.actionItems.list',
  'ai.actionItems.update',
  'intent.judge',
  'ai.ask',
  'ai.ask.history',
  'ai.ask.remove',
  'ai.ask.clear',
  'settings.get',
  'settings.patch',
  'settings.reset',
  'storage.estimate',
  'storage.clearCache',
  'db.backup',
  'db.wipe',
];

/** handler 需要的上下文能力，由 guards.ts 统一校验（ARCHITECTURE §6.1） */
export type Needs = 'any' | 'tab' | 'userGesture';

export interface SenderInfo {
  tabId?: number;
  tabUrl?: string;
  frameId?: number;
  /** 是否来自扩展页面（sidepanel/dashboard/options） */
  fromExtensionPage: boolean;
  documentId?: string;
}

export function makeEnvelope<T>(kind: Envelope['kind'], method: string, payload?: T): Envelope<T> {
  return {
    v: PROTOCOL_VERSION,
    kind,
    id: kind === 'evt' ? '' : crypto.randomUUID(),
    method,
    ...(payload !== undefined ? { payload } : {}),
    ts: Date.now(),
  };
}

export function makeEvent<N extends EventName>(name: N, payload: EventMap[N]): Envelope<EventMap[N]> {
  return {
    v: PROTOCOL_VERSION,
    kind: 'evt',
    id: '',
    method: name,
    payload,
    ts: Date.now(),
  };
}

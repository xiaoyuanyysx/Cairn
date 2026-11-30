/**
 * L0 · 全局领域类型（唯一真源）
 *
 * 与 docs/INTERFACES.md §2 逐字对齐。本文件不得 import 任何上层模块，
 * 也不得使用 browser / DOM 专属 API —— 它要能在 Vitest 里裸跑。
 */

/* ──────────────────────────── §1.2 站点标识 ──────────────────────────── */

export const SITE_KEYS = [
  'deepseek',
  'doubao',
  'kimi',
  'qianwen',
  'yuanbao',
  'wenxin',
  'chatglm',
  'xinghuo',
  'minimax',
  'ima',
  'chatgpt',
  /**
   * 本地问答（不是可采集站点）。
   *
   * 插件内「问我已沉淀的对话」的每一次问答都会被沉淀成一条会话，
   * 需要一个 site 才能进 conversations 表 —— 分类、导出、检索、统计全都能复用。
   * 它没有域名、没有账号探测，也永远不出现在站点管理/批量采集里，
   * 判断口径统一走 `isCaptureSite()`。
   */
  'local',
] as const;

export type SiteKey = (typeof SITE_KEYS)[number];

/* ──────────────────────────── §1.4 错误模型 ──────────────────────────── */

export type ErrorCode =
  // 通用
  | 'E_INVALID_ARG'
  | 'E_NOT_FOUND'
  | 'E_BUSY'
  | 'E_CANCELLED'
  | 'E_READONLY_CONTEXT'
  | 'E_METHOD_NOT_FOUND'
  | 'E_INTERNAL'
  // 站点与采集
  | 'E_NO_ACTIVE_TAB'
  | 'E_UNSUPPORTED_SITE'
  | 'E_ADAPTER_MISSING'
  | 'E_NOT_LOGGED_IN'
  | 'E_NETWORK_UNREACHABLE'
  | 'E_PARSE_EMPTY'
  | 'E_CONV_MISMATCH'
  | 'E_CONV_TIMEOUT'
  | 'E_READINESS_TIMEOUT'
  | 'E_SITE_DISABLED'
  | 'E_RISK_CONTROL'
  // 落盘
  | 'E_PERMISSION_DENIED'
  | 'E_QUOTA_EXCEEDED'
  | 'E_IO_FAILED'
  | 'E_UNSUPPORTED_BROWSER'
  | 'E_DIR_NOT_BOUND'
  // 数据
  | 'E_DB_FAILED'
  | 'E_SCHEMA_MIGRATION_FAILED'
  | 'E_DUPLICATE_KEY'
  // AI
  | 'E_AI_NOT_CONFIGURED'
  | 'E_AI_AUTH'
  | 'E_AI_RATE_LIMIT'
  | 'E_AI_UNAVAILABLE'
  | 'E_AI_TIMEOUT'
  | 'E_AI_BAD_JSON'
  | 'E_AI_BUDGET_EXCEEDED'
  | 'E_AI_CONTENT_FILTER'
  // 意图
  | 'E_INTENT_BLOCKED';

export interface ApiError {
  code: ErrorCode;
  /** 面向用户的中文短句，≤60 字 */
  message: string;
  /** 仅供诊断面板，禁止直接渲染 */
  detail?: unknown;
  retryable: boolean;
}

/* ──────────────────────────── §1.5 分页 ──────────────────────────── */

export interface PageQuery<TFilter> {
  filter?: TFilter;
  /** 上页返回的 nextCursor，原样回传 */
  cursor?: string | null;
  /** 默认 50，最大 200 */
  limit?: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

/* ──────────────────────────── §2.1 会话与消息 ──────────────────────────── */

export interface Conversation {
  id: string;
  site: SiteKey;
  accountId: string;
  remoteId: string;
  remoteIdUncertain?: boolean;
  title: string;
  url: string;
  model?: string;
  createdAt?: string;
  lastMessageAt: string;
  messageCount: number;
  charCount: number;
  contentHash: string;
  sourceDeleted: boolean;
  partial: boolean;
  /** 结构化解析失败、退化为页面文本快照（照常入库，但只有正文文本） */
  snapshot?: boolean;
  /** 结构化解析失败，但结构自愈按「同级块」切成了多轮（角色可能是猜的） */
  recovered?: boolean;
  accountUncertain?: boolean;
  adapterVersion: number;
  capturedAt: string;
  updatedAt: string;
}

export type MessageRole = 'user' | 'assistant';

export interface Message {
  /** `${convId}:${order}` */
  id: string;
  convId: string;
  /** 0 起，按时间顺序 */
  order: number;
  role: MessageRole;
  content: string;
  thinking?: string;
  createdAt?: string;
  charCount: number;
}

export interface Attachment {
  id: string;
  convId: string;
  messageId: string;
  name: string;
  mime: string;
  size?: number;
  sourceUrl?: string;
}

/** 列表 / 小窗用的轻量结构，不含消息正文 */
export interface ConversationSummary {
  id: string;
  site: SiteKey;
  accountId: string;
  title: string;
  lastMessageAt: string;
  messageCount: number;
  charCount: number;
  sourceDeleted: boolean;
  categories: CategoryRef[];
  locked: boolean;
  exported: boolean;
}

/* ──────────────────────────── §2.2 账号与站点 ──────────────────────────── */

export interface Account {
  /** `${site}:${hash12(site + displayName + avatarHash)}` */
  id: string;
  site: SiteKey;
  displayName: string;
  avatarUrl?: string;
  isLoggedIn: boolean;
  /**
   * 登录态确认过，但页面上没找到任何可信昵称 —— `displayName` 是占位名「未知账号」。
   * 界面显示成「已登录（昵称未识别）」，且不计入「识别到账号」。
   */
  nameUncertain?: boolean;
  detectedAt: string;
  lastSeenAt: string;
}

export type SiteHealth = 'normal' | 'warning' | 'disabled';

export interface SiteRow {
  key: SiteKey;
  name: string;
  url: string;
  enabled: boolean;
  adapterVersion: number;
  lastCaptureAt: string | null;
  successCount: number;
  failCount: number;
  consecutiveEmpty: number;
  health: SiteHealth;
  /** 最近活跃优先 */
  accounts: Account[];
}

/* ──────────────────────────── §2.3 分类 ──────────────────────────── */

export interface Scheme {
  id: string;
  name: string;
  isActive: boolean;
  allowMulti: boolean;
  promptVersion: number;
  createdAt: string;
}

export interface Category {
  id: string;
  schemeId: string;
  /** 方案内唯一 */
  name: string;
  /** 详情：≤200 字，写清「收什么 / 不收什么」，原样进 classify prompt */
  note?: string;
  /** '#RRGGBB' */
  color: string;
  order: number;
}

export interface CategoryRef {
  /** 空字符串代表「未分配」虚拟词条 */
  id: string;
  name: string;
  color: string;
}

export type AssignmentSource = 'ai' | 'manual';

export interface Assignment {
  /** `${schemeId}:${convId}` */
  id: string;
  schemeId: string;
  convId: string;
  /** [] = 未分配 */
  categoryIds: string[];
  source: AssignmentSource;
  /** source === 'manual' 恒为 true */
  locked: boolean;
  /** 0–1，仅 source === 'ai' */
  confidence?: number;
  assignedAt: string;
}

export const UNASSIGNED: CategoryRef = { id: '', name: '未分配', color: '#9CA3AF' };

/* ──────────────────────────── §2.4 导出、统计、任务 ──────────────────────────── */

export type ExportChannel = 'fsa' | 'downloads';

export interface ExportState {
  /** 主键 */
  convId: string;
  exportedHash: string;
  exportedAt: string;
  /** 相对用户目录，如 'DeepSeek/2025-11-20_xxx_a1b2c3.md' */
  filePath: string;
  channel: ExportChannel;
}

export interface DailyStat {
  /** 主键之一 'YYYY-MM-DD' */
  date: string;
  /** 主键之一 */
  site: SiteKey;
  convCount: number;
  msgCount: number;
  charCount: number;
}

export type AiJobType = 'classify' | 'summary' | 'actionItems' | 'ask' | 'suggestCategories';
export type AiJobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

export interface AiJob {
  id: string;
  type: AiJobType;
  status: AiJobStatus;
  /** provider id */
  provider: string;
  model: string;
  batchSize: number;
  /** 待处理条数（会话数或批数，按 type 定义） */
  total: number;
  done: number;
  tokensIn: number;
  tokensOut: number;
  /** 人民币元，4 位小数 */
  costEst: number;
  error?: ApiError;
  startedAt: string;
  finishedAt?: string;
}

export interface ActionItem {
  id: string;
  convId: string;
  text: string;
  /** 原文中的时间线索，不做日期解析 */
  dueHint?: string;
  status: 'open' | 'done' | 'ignored';
  extractedAt: string;
}

export type IntentVerdict = 'doc_task' | 'generic_qa' | 'unknown';

export interface IntentLog {
  id: string;
  /** sha256(query) 前 16 位，不存原文 */
  queryHash: string;
  /** 仅在设置开启「保留原始提问」时存 */
  query?: string;
  verdict: IntentVerdict;
  /** 用户是否点了「仍然发送」 */
  allowed: boolean;
  createdAt: string;
}

export interface CaptureLog {
  id: string;
  site: SiteKey;
  convId?: string;
  result: 'success' | 'empty' | 'error' | 'skipped' | 'partial';
  durationMs: number;
  adapterVersion: number;
  errorCode?: ErrorCode;
  at: string;
}

/**
 * 插件内 AI 提问的一条记录（AI 沉淀页「提问记录」）。
 *
 * 与对话库里的那条会话是「同一份内容的两面」：`convId` 指向
 * `site: 'local'` 的会话，可以被分类 / 导出 / 检索；这张表只保留
 * 「问题—回答—引用—花费」这份便于回看的快照。
 */
export interface AskRecord {
  /** 等于当次 ai.ask 的 jobId —— 一次提问只有一个 job，天然幂等 */
  id: string;
  query: string;
  answer: string;
  citations: { convId: string; title: string; site: SiteKey; snippet: string }[];
  intentVerdict: IntentVerdict;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costEst: number;
  retrieved: number;
  retrieveSource: 'index' | 'title' | 'none';
  /** 对应的本地会话（site = 'local'） */
  convId: string;
  createdAt: string;
}

/* ──────────────────────────── §2.5 设置 ──────────────────────────── */

export interface ProviderConfig {
  /** 'openai-deepseek' 等，稳定不变 */
  id: string;
  kind: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  label: string;
  /** 不含 /chat/completions */
  baseUrl: string;
  /** 只读 */
  hasKey: boolean;
  /** 只读，如 'sk-…a1b2'；写入时忽略 */
  apiKeyMask?: string;
  models: ModelRef[];
  createdAt: string;
}

export interface ModelRef {
  id: string;
  label: string;
  /** 元/百万 token；缺省走内置价格表 */
  pricing?: { in: number; out: number };
}

export interface Settings {
  /** 2 = 会话间隔默认值从 800ms 收到 300ms（见 settings/store 的迁移） */
  schemaVersion: 1 | 2 | 3 | 4;
  directory: {
    /** dirHandles 主键；downloads 通道为空串 */
    handleKey: string;
    /** 'D:/AI归档' 或 '下载/AI对话数据' */
    displayPath: string;
    channel: ExportChannel;
    /** downloads 通道子目录，默认 'AI对话数据' */
    subdir: string;
  };
  capture: {
    /** 默认 false */
    autoSync: boolean;
    /** 默认 300，范围 120–3000 */
    intervalMs: number;
    /** 默认 1，范围 0–3 */
    retry: number;
    /** 默认 3，范围 2–10 */
    failThreshold: number;
    /**
     * 全量采集的并发 worker 数，默认 4，范围 1–8。
     *
     * 1 = 纯串行（老行为）；>1 时除了主标签页，另开 worker 各跑一份。
     * worker 默认在**独立窗口**里跑（见 parallelWindows）—— 同窗口的后台标签页
     * 是隐藏的，虚拟列表不渲染、计时器被节流，采不全就会回退串行。
     */
    concurrency: number;
    /**
     * 并发 worker 是否各开一个独立窗口（默认 true）。
     *
     * Chrome 里同一个窗口只有一个标签页 `visible`：隐藏标签页的 `setTimeout`
     * 被压到 ≥1 秒，站点虚拟列表也常常不渲染。以前用同窗口后台标签页做并发，
     * 结果两条采不全就自动回退串行，用户看到的就是「多线程根本没同时跑」。
     * 关掉它就退回「同窗口后台标签页」（省窗口，但只有部分站点能并起来）。
     */
    parallelWindows: boolean;
    /**
     * 停止（取消/暂停）时把已经抓到的会话落盘，默认 true。
     *
     * 关掉它只跳过「收尾补导出」这一步：库里已经有记录，但还没写成文件的那几条
     * 会留在 pendingExport 里等下回导出。默认开着，避免「跑了两小时，一按停止全没了」。
     */
    saveOnStop: boolean;
  };
  classify: {
    activeSchemeId: string;
    /** 默认 false */
    allowAiOverwriteManual: boolean;
    /** 默认 10，范围 8–12 */
    batchSize: number;
  };
  ai: {
    providers: ProviderConfig[];
    /** `${providerId}/${modelId}` */
    defaultModelId: string;
    cheapModelId: string;
    /** 元 */
    budgetDaily?: number;
    budgetMonthly?: number;
    /** 默认 45000 */
    timeoutMs: number;
  };
  intent: {
    /** 默认 true */
    enabled: boolean;
    /** 默认 false（需配置本地 Ollama） */
    level1: boolean;
    /** 用户加入白名单的短语，命中直接放行 */
    allowList: string[];
  };
  ui: {
    siteSort: 'fixed' | 'recent';
    /** 默认 50 */
    pageSize: number;
    /** 默认 true：进入支持的 AI 站点时自动弹出小窗 */
    autoPopup: boolean;
    /** 默认 true：小窗被关闭后，页面右侧保留悬浮球，点击可再次打开 */
    floatingLauncher: boolean;
  };
  privacy: {
    /** 默认 false */
    keepIntentQuery: boolean;
  };
}

/* ──────────────────────────── 补充表（INTERFACES §4.2 标注的 4 张） ──────────────────────────── */

export interface DirHandleRecord {
  key: string;
  /** 仅 Chrome/Edge 有值；Firefox 只存 displayPath */
  handle?: unknown;
  displayPath: string;
  channel: ExportChannel;
  boundAt: string;
}

export interface CaptureJob {
  jobId: string;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  scope: 'sites' | 'all';
  sites: SiteKey[];
  mode: 'full' | 'since';
  sinceDays?: number;
  /**
   * 抓取方式：
   *  - `recapture`（重新抓取）：清单里每一条都重抓一遍，覆盖旧记录；
   *  - `sync`（同步抓取）：只抓库里还没有的（以及上次只抓了半截的），
   *    已有会话直接跳过，不动旧数据。
   *
   * 老任务没有这个字段：按 `recapture` 处理（保持原行为）。
   */
  strategy?: 'recapture' | 'sync';
  /**
   * 跳过库里已抓过的会话。
   *
   * `sync` 任务天然为真；**继续采集**时也会置真 —— 不管原任务是什么方式，
   * 用户点「继续」的意思都是「接着刚才的往下抓」，不是把已经抓过的再重抓一遍。
   */
  skipCaptured?: boolean;
  /** 站点索引 + 会话索引构成断点 */
  siteIndex: number;
  convIndex: number;
  currentSite?: SiteKey;
  currentConvTitle?: string;
  done: number;
  total: number;
  totalEstimated: boolean;
  failed: {
    site: SiteKey;
    remoteId: string;
    title: string;
    code: ErrorCode;
    url?: string;
    /** 具体原因（「打开到了别的会话（期望…实际…）」这类）：看板上直接显示，比错误码有用 */
    message?: string;
  }[];
  startedAt: string;
  updatedAt: string;
  message?: string;
  /**
   * 被 Service Worker 回收后「自动续跑」的次数。
   * 只对**被中断**的任务累加（用户主动暂停不算），到上限就不再自动拉起，
   * 免得一个必然失败的任务把浏览器反复唤醒。
   */
  autoResumeCount?: number;
}

export interface SearchTerm {
  /** 主键之一 */
  term: string;
  /** 主键之一 */
  convId: string;
  weight: number;
}

export interface DerivedCacheEntry<T = unknown> {
  key: string;
  kind: string;
  value: T;
  builtAt: string;
  version: number;
}

/* ──────────────────────────── 工具型泛型 ──────────────────────────── */

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer _U>
    ? T[K]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export type StoreName =
  | 'conversations'
  | 'messages'
  | 'attachments'
  | 'accounts'
  | 'sites'
  | 'schemes'
  | 'categories'
  | 'assignments'
  | 'exportState'
  | 'dailyStats'
  | 'aiJobs'
  | 'actionItems'
  | 'intentLog'
  | 'captureLog'
  | 'dirHandles'
  | 'captureJobs'
  | 'searchTerms'
  | 'derivedCache'
  | 'askLog';

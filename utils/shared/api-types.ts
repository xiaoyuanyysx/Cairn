/**
 * L0 · 消息协议的载荷类型（INTERFACES §3.3 / §6）
 * 与领域类型分离，避免 services 与 messaging 互相 import。
 */
import type {
  Account,
  ActionItem,
  AiJob,
  AiJobStatus,
  AiJobType,
  ApiError,
  Assignment,
  AssignmentSource,
  Attachment,
  CaptureJob,
  CaptureLog,
  CategoryRef,
  Conversation,
  ConversationSummary,
  ErrorCode,
  ExportChannel,
  ExportState,
  IntentVerdict,
  Message,
  Settings,
  SiteHealth,
  SiteKey,
  SiteRow,
} from './types';

export type {
  Account,
  ActionItem,
  AiJob,
  AiJobStatus,
  AiJobType,
  Assignment,
  Attachment,
  CaptureJob,
  CaptureLog,
  CategoryRef,
  Conversation,
  ConversationSummary,
  ErrorCode,
  IntentVerdict,
  Message,
  Settings,
  SiteHealth,
  SiteKey,
  SiteRow,
};

/* ──────────────────────────── system ──────────────────────────── */

export interface Capabilities {
  browser: 'chrome' | 'firefox' | 'edge' | 'unknown';
  sidePanel: boolean;
  fileSystemAccess: boolean;
  /** 仅 chrome/edge 且 window.showDirectoryPicker 存在 */
  directoryPicker: boolean;
  downloadsFallback: boolean;
  /** 当前生效的落盘通道 */
  channel: ExportChannel;
  unlimitedStorage: boolean;
}

export interface DiagnosticsBundle {
  generatedAt: string;
  protocolVersion: 1;
  dbVersion: number;
  appVersion: string;
  capabilities: Capabilities;
  adapters: { site: SiteKey; version: number; imported: boolean }[];
  captureLogs: CaptureLog[];
  aiJobs: AiJob[];
  storage: HealthStats['storage'];
  settings: Settings;
}

/* ──────────────────────────── page probe（站点 DOM 快照，排障用） ──────────────────────────── */

export interface PageProbeTurn {
  role: string;
  len: number;
  head: string;
  thinkingLen?: number;
  attachments?: number;
}

export interface PageProbeRow {
  id: string | null;
  title: string;
  href: string;
  active: boolean;
  /** 严格判定下的选中态（`active` 是宽松判定，两者打架说明「高亮挂在行内层」） */
  activeStrict?: boolean;
  /** 现在点得动吗（零尺寸 / pointer-events:none 说明历史抽屉是收起的） */
  clickable?: boolean;
}

/**
 * 「往上翻一屏能不能翻出新消息」的实测结果。
 *
 * 只看「DOM 里有几条」分不清两种完全不同的情况：
 *  - 会话本来就短；
 *  - 消息是**按需挂载**的，靠上的那几轮压根不在 DOM 里。
 * 探针把滚动位置临时拉到顶再数一次，`after > before` 就说明「必须靠翻屏」，
 * 采集端要是没翻，导出就一定缺前半段。
 */
export interface PageProbeScroll {
  cls: string;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  /** 翻到顶之前 / 之后的消息节点数 */
  before: number;
  after: number;
  /** 滚动位置被站点拉回去了（贴底渲染的站点会这样） */
  bounced?: boolean;
}

export interface PageProbeScroller {
  tag: string;
  cls: string;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  children: number;
}

/**
 * 「这次消息是怎么认出来的」——把打分自愈 / 文案锚点的决策过程暴露出来，
 * 否则这两个机制在正常采集里是完全隐形的，用户只能看到「结果不对」。
 */
export interface PageProbeInsight {
  /** 消息节点来源：配置选择器 / 结构自愈 / 一个都没找到 */
  resolvedBy: 'selector' | 'auto' | 'none';
  /** 配置组的「像不像消息」得分（0–100；≥58 直接信任第一组） */
  selectorScore: number;
  /** 结构自愈找到的最佳组：得分和块数 */
  autoScore?: number;
  autoNodes?: number;
  /** 文案锚点定位到的思考块数量与命中文案 */
  thinkingAnchors: number;
  thinkingLabels: string[];
}

/**
 * 「扩展眼里的这一页」——用于回答「为什么抓不全」：
 * 命中了几条消息、解析出几轮、侧边栏认出哪些会话、页面上有哪些 data-* 标记。
 */
export interface PageProbe {
  generatedAt: string;
  site: SiteKey;
  adapterVersion: number;
  url: string;
  docTitle: string;
  parsedTitle: string | null;
  remoteId: string | null;
  remoteIdSource: string | null;
  /** 每个消息选择器单独计数（第一个非 0 的即实际生效的） */
  messageHits: { selector: string; count: number }[];
  chosenSelector: string | null;
  /** 首条消息节点的 tag/class/data-* 摘要 */
  samples: {
    tag: string;
    cls: string;
    attrs: string;
    textLen: number;
    /** 前几层子节点的 tag/class/data-* 轮廓：确认「问/答在不在同一个节点里」 */
    outline?: string[];
  }[];
  turns: {
    count: number;
    chars: number;
    lastMessageAt?: string;
    virtualScroll: boolean;
    list: PageProbeTurn[];
  };
  sidebar: {
    count: number;
    /** 页面里「像会话链接」的锚点数（与 count 对照可判断是没链接还是没认出） */
    chatAnchors?: number;
    activeTitle: string | null;
    rows: PageProbeRow[];
    /**
     * 结构兜底「看到但没采用」的候选行组。
     *
     * 侧边栏认出 0 条时，这里能直接看出到底是「没有这样的节点」，
     * 还是「有、但被打分挡掉了」（比如全部判成导航词）。
     */
    candidates?: { parent: string; count: number; score: number; titles: string[] }[];
  };
  /** 正文里识别到的文件卡片（千问 office_card 这类）：卡片上带 data-message-id 时最容易误判 */
  fileCards: {
    count: number;
    names: string[];
    /** AI 生成的结果卡（归助手） */
    result?: number;
    /** 用户上传的附件（归用户） */
    upload?: number;
  };
  /** 去重/去嵌套后真正拿到的消息节点数 */
  resolvedCount: number;
  /** 页面里出现的 data-* 属性及次数（找新站点结构的入口） */
  dataAttrs: { name: string; count: number }[];
  scrollers: PageProbeScroller[];
  doc: { elements: number; textLength: number };
  /** 解析决策（打分自愈 / 文案锚点）的实际结果 */
  insight?: PageProbeInsight;
  /**
   * 页面框架诊断：站点是不是把内容放进了 iframe / shadow DOM。
   * 这两种情况下 content script 用普通 querySelector 永远查不到消息，
   * 表现为「未解析到消息 + 未解析到会话列表」，光看选择器命中数是看不出来的。
   */
  frames?: { src: string; sameOrigin: boolean; elements: number }[];
  shadowHosts?: number;
  /** 页面里「可能被当成标题」的文本（含它是否位于侧边栏/导航里） */
  titleCandidates?: { text: string; tag: string; cls: string; chrome: boolean }[];
  /** 结构自愈给出的前几个候选消息组（含被分数挡掉的那些） */
  groups?: { parent: string; count: number; score: number; heads: string[] }[];
  /** 「翻到顶能不能翻出新消息」的实测（消息按需挂载时才有值） */
  scrollProbe?: PageProbeScroll;
}

/** 一次排障导出的全部页面快照 */
export interface ProbeBundle {
  generatedAt: string;
  appVersion: string;
  probeVersion: 1;
  pages: PageProbe[];
  /** 没打开页面的站点不给快照，只说明原因 */
  skipped: { site: SiteKey; reason: string }[];
}

/* ──────────────────────────── capture ──────────────────────────── */

export interface CaptureResult {
  convId: string;
  site: SiteKey;
  title: string;
  messageCount: number;
  charCount: number;
  partial: boolean;
  /** false = 新建，true = 覆盖已有 */
  updated: boolean;
  exported: boolean;
  /** hash 未变，未写文件 */
  skipped: boolean;
  skipReason?: 'unchanged' | 'no-directory' | 'permission-denied' | 'quota';
  filePath?: string;
  /**
   * 这次是降级解析出来的（站点结构对不上适配器）：
   * `recovered` = 结构自愈按同级块切分（多轮，角色可能是猜的）
   * `snapshot`  = 只剩整页文本
   */
  degraded?: 'recovered' | 'snapshot';
  durationMs: number;
}

export type CaptureJobState = CaptureJob;
export type CaptureJobStatus = CaptureJob['status'];

export type AutoSyncTrigger = 'pagehide' | 'visibility-hidden' | 'spa-route-change';

/* ──────────────────────────── conv ──────────────────────────── */

export interface ConvFilter {
  schemeId?: string;
  site?: SiteKey[];
  accountId?: string;
  /** '' = 未分配 */
  categoryId?: string;
  locked?: boolean;
  source?: AssignmentSource;
  /** 标题模糊匹配（走 searchTerms） */
  keyword?: string;
  dateFrom?: string;
  dateTo?: string;
  sourceDeleted?: boolean;
  /** true = 只看已落盘（index 里有 exportState）；false = 只看未落盘 */
  exported?: boolean;
  sort?: 'lastMessageAt' | 'charCount' | 'capturedAt';
  order?: 'asc' | 'desc';
}

export interface ConvGetResult {
  conv: Conversation;
  messages: Message[];
  attachments: Attachment[];
  assignment: Assignment | null;
  /** 落盘记录：有则说明索引里有对应文件（是否真在磁盘由 export.sync 核对） */
  exportState?: ExportState | null;
}

/* ──────────────────────────── export ──────────────────────────── */

export interface ExportBatchResult {
  total: number;
  written: number;
  skipped: number;
  failed: { convId: string; code: ErrorCode }[];
  manifestUpdated: boolean;
}

export type PermissionState = 'granted' | 'prompt' | 'denied';

export interface DirStatus {
  bound: boolean;
  channel: ExportChannel;
  displayPath: string;
  permission: PermissionState;
}

/**
 * 磁盘 ↔ 索引 同步结果。
 * 索引 = IndexedDB 的 exportState；磁盘 = 保存目录里的 .md。
 */
export interface SyncResult {
  /** downloads 通道拿不到目录句柄，无法核对磁盘 */
  supported: boolean;
  permission: PermissionState;
  /** 索引里的落盘记录数 */
  checked: number;
  /** 扫描到的 .md 文件数 */
  scanned: number;
  /** 索引有、磁盘没有 → 已重置为「待落盘」 */
  missing: number;
  /** 文件被用户挪到别的子目录 → 索引已改指向新路径 */
  relocated: number;
  /** 文件名不符合当前命名规则（标题/时间变了）→ 已按新名字重写 */
  renamed: number;
  /** 磁盘有、索引没有，且能匹配回会话 → 已重新登记 */
  adopted: number;
  /** 磁盘有、库里没有，但已按文件把会话**重建**回库（换电脑 / 清过数据时的恢复） */
  imported: number;
  /** 看起来像我们导出的文件，但重建失败（front matter 残缺 / 正文无消息） */
  importFailed: number;
  /** 磁盘有但既不能匹配也不能重建（用户自己的笔记 / 超出单次上限的文件） */
  orphaned: number;
  /** 最多 10 个未匹配文件，便于用户自查 */
  orphanFiles: string[];
}

/* ──────────────────────────── stats ──────────────────────────── */

export interface DeltaMetric {
  value: number;
  prev: number;
  /** null = 上期为 0，UI 显示 '—' */
  pct: number | null;
}

export interface TodayStats {
  date: string;
  conv: DeltaMetric;
  msg: DeltaMetric;
  chars: DeltaMetric;
  /** Math.round(chars.value / 1.5) */
  tokenEst: number;
  pending: {
    /** 当前方案未分配会话数 */
    unassigned: number;
    healthWarnings: number;
  };
}

export interface OverviewStats {
  convTotal: number;
  msgTotal: number;
  charTotal: number;
  tokenEst: number;
  sitesCovered: number;
  /** 当前支持的站点数（SITE_TABLE 的条目数，不再写死） */
  sitesTotal: number;
  firstCapturedAt: string | null;
  keptDays: number;
  weekConv: DeltaMetric;
  weekChars: DeltaMetric;
}

export interface UsageStats {
  /** Top 5，按会话数降序 */
  platformShare: { site: SiteKey; count: number; pct: number }[];
  /** Top 5 之外的合并项（UI 图例显示「其他」） */
  other: { count: number; pct: number } | null;
  heatmap: {
    metric: 'messages' | 'conversations';
    /** [7][24]，0=周一…6=周日 */
    matrix: number[][];
    max: number;
  };
  avgTurnsPerConv: number;
  avgCharsPerConv: number;
  medianCharsPerConv: number;
}

export interface ContentStats {
  categories: {
    id: string;
    name: string;
    color: string;
    count: number;
    pct: number;
    overSplit: boolean;
  }[];
  keywords: { term: string; weight: number; count: number }[];
  keywordsSource: 'cache' | 'rebuilt';
  depthByCategory: { id: string; name: string; avgTurns: number }[];
  /** 各平台平均答案长度：按会话 site 聚合，name 是平台展示名 */
  answerLenBySite: { site: string; name: string; avgChars: number; count: number }[];
}

/* ──────────────────────────── 文档体检（残缺 / 重复） ──────────────────────────── */

/**
 * 一篇 md 文档 = 一条会话（落盘时 1:1 对应）。
 * 体检只看内容本身，不看分类：残缺与重复都会让「知识库」变得不可检索。
 */
export interface DocIssueDoc {
  id: string;
  title: string;
  site: SiteKey;
  charCount: number;
  messageCount: number;
  lastMessageAt: string;
  /** 是否已落盘（有 exportState 记录） */
  exported: boolean;
  filePath?: string;
  /** 重复组内角色：母（内容更全）/ 子（被包含）/ 重复（同内容） */
  role?: '母' | '子' | '重复';
  /** 为什么被标出来 */
  reason: string;
}

export interface DocDuplicateGroup {
  key: string;
  kind: 'identical' | 'sameTitle' | 'parentChild';
  label: string;
  items: DocIssueDoc[];
}

export interface DocIssueReport {
  /** 残缺判定阈值（字数） */
  threshold: number;
  /** 参与体检的文档数（已扣掉用户选择保留的） */
  scanned: number;
  analyzedAt: string;
  /** true = 直接返回了缓存结果 */
  cached: boolean;
  incomplete: DocIssueDoc[];
  duplicateGroups: DocDuplicateGroup[];
  incompleteCount: number;
  /** 重复文档去重后的篇数 */
  duplicateCount: number;
  /** 用户此前选择「保留」的篇数 */
  keptCount: number;
}

export interface DocIssueResolveResult {
  deleted: number;
  kept: number;
  fileErrors: number;
}

export interface TrendStats {
  metric: 'messages' | 'conversations' | 'chars';
  range: 30 | 90 | 365;
  series: { date: string; value: number }[];
  bySite: { site: SiteKey; points: { date: string; value: number }[] }[];
}

export interface HealthStats {
  sites: SiteRow[];
  alerts: {
    site: SiteKey;
    consecutiveEmpty: number;
    lastSuccessAt: string | null;
    adapterVersion: number;
    hint: string;
  }[];
  storage: {
    usageBytes: number;
    quotaBytes: number;
    pct: number;
    /** 估算 */
    breakdown: { messages: number; indexes: number; cache: number };
  };
}

/* ──────────────────────────── sites ──────────────────────────── */

export interface SitesListResult {
  items: SiteRow[];
}

export interface AccountProbeResult {
  accounts: Account[];
  loggedIn: boolean;
}

/* ──────────────────────────── ai ──────────────────────────── */

export type AiJobStartParams =
  | { type: 'classify'; schemeId: string; scope: 'all' | 'unassigned'; batchSize?: number }
  | { type: 'summary'; convIds: string[] }
  | { type: 'actionItems'; convIds: string[] }
  | { type: 'suggestCategories'; schemeId: string; sampleSize?: number };

export interface IntentResult {
  verdict: IntentVerdict;
  /** 作出判定的层级 */
  level: 0 | 1 | 2;
  /** true = 未发起任何网络请求 */
  blocked: boolean;
  signals: {
    docReference: boolean;
    actionVerb: boolean;
    timeScope: boolean;
    taskCommand?: string;
    allowListHit?: boolean;
  };
  suggestedTask?: AiJobType;
  /** 便于诊断，不直接展示给用户 */
  reason: string;
}

export interface AskResult {
  answer: string;
  citations: { convId: string; title: string; site: SiteKey; snippet: string }[];
  intent: IntentResult;
  tokensIn: number;
  tokensOut: number;
  costEst: number;
  jobId: string;
  /** 实际带进提示词的会话数：0 表示没检索到资料（模型只会答「暂无资料」） */
  retrieved: number;
  /** 召回通道：index = 倒排索引，title = 标题兜底，none = 没命中 */
  retrieveSource: 'index' | 'title' | 'none';
  /** 库里会话总数：>0 而 retrieved=0，通常是索引没建 */
  totalConversations: number;
}

export interface AiJobListFilter {
  type?: AiJobType;
  status?: AiJobStatus;
}

export interface ActionItemFilter {
  status?: ActionItem['status'];
}

export interface ActionItemRow extends ActionItem {
  convTitle?: string;
}

/* ──────────────────────────── settings / storage ──────────────────────────── */

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  error?: ApiError;
}

export interface StorageEstimate {
  usageBytes: number;
  quotaBytes: number;
  pct: number;
  breakdown: { messages: number; indexes: number; cache: number };
}

export interface BackupResult {
  filePath: string;
  bytes: number;
  conversations: number;
}

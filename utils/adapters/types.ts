/**
 * L2 · 适配器契约（INTERFACES §5.2–§5.3）
 */
import type { Account, MessageRole, SiteKey } from '@/utils/shared/types';

export interface AdapterContext {
  doc: Document;
  url: URL;
  signal: AbortSignal;
  log(level: 'debug' | 'warn' | 'error', msg: string, detail?: unknown): void;
  sleep(ms: number): Promise<void>;
  waitFor(predicate: () => boolean, opts: { timeoutMs: number; intervalMs?: number }): Promise<boolean>;
}

export interface ReadinessOptions {
  /** 默认 500 */
  stableMs?: number;
  /** 默认 15000 */
  timeoutMs?: number;
}

export interface ReadinessResult {
  /** false = 超时，按快照采集 */
  ready: boolean;
  partial: boolean;
  elapsedMs: number;
  reason?: 'stable' | 'timeout' | 'aborted';
}

export interface ConvStub {
  remoteId: string;
  title: string;
  lastMessageAt?: string;
  url?: string;
  pinned?: boolean;
  /**
   * 在会话清单里的位置（0 起）。
   *
   * 有的站点（文心一言的侧边栏版）行上既没有 id 也没有链接，只能点：
   * 标题被站点改写（重命名 / 加未读角标）时按标题就找不到行了，
   * 这时候按位置点第 N 行是最后一条退路。
   */
  ordinal?: number;
}

/**
 * 「打开会话」的结果。
 *
 * 只返回 true/false 时，失败原因全靠猜：侧边栏收起（点不动）、点在死副本上、
 * 点了站点没反应，三种失败下一轮要改的地方完全不同，所以把原因带出来。
 */
export type OpenOutcome = { ok: boolean; reason?: string };

export interface RawAttachment {
  name: string;
  mime?: string;
  sourceUrl?: string;
  size?: number;
}

export interface RawTurn {
  role: MessageRole;
  /** 已做基本清洗（去按钮文案、去「复制」等） */
  content: string;
  thinking?: string;
  createdAt?: string;
  attachments?: RawAttachment[];
}

export interface RawConversation {
  remoteId: string;
  remoteIdSource: 'url' | 'dom' | 'fallback';
  title: string;
  url: string;
  model?: string;
  createdAt?: string;
  lastMessageAt?: string;
  turns: RawTurn[];
  accountHint?: { displayName: string; avatarUrl?: string };
  partial?: boolean;
  /**
   * 结构化解析失败、退化成「页面文本快照」的结果。
   * 只有一轮 assistant 消息、内容是整页正文，不含角色区分/思考/附件。
   */
  snapshot?: boolean;
  /**
   * 结构化解析失败，但**结构自愈**按「一组同级块」把页面切成了多轮。
   * 角色可能是按交替猜的，附件/思考基本没有 —— 比 snapshot 好一个档次，
   * 但也不是正常适配器的产出，所以同样要留痕。
   */
  recovered?: boolean;
}

export interface SiteAdapter {
  readonly id: SiteKey;
  readonly version: number;
  readonly displayName: string;
  /** 含新旧域名，用于 match */
  readonly hosts: string[];

  match(url: URL): boolean;
  detectAccount(ctx: AdapterContext): Promise<Account | null>;
  readiness(ctx: AdapterContext, opts?: ReadinessOptions): Promise<ReadinessResult>;
  parseConversation(ctx: AdapterContext): Promise<RawConversation | null>;

  listConversations?(
    ctx: AdapterContext,
    opts: {
      max: number;
      /**
       * 滚动加载列表的时间预算。
       *
       * 全量清单要一直滚到「历史最底部」，上千条会话就是几十屏 + 若干次分页请求，
       * 30 秒根本不够（不够就会被上层当成「列表为空」）。但「只想要一条的 URL」
       * 这类调用又不该陪着滚十几秒，所以预算由调用方给。
       */
      scrollBudgetMs?: number;
    },
  ): Promise<{ items: ConvStub[]; hasMore: boolean }>;
  openConversation?(ctx: AdapterContext, stub: ConvStub): Promise<boolean | OpenOutcome>;
  /**
   * 从 URL 里抽会话 id（与适配器内部判定同一套规则）。
   * 上层用它核对「批量采集打开后是否真的落在目标会话上」。
   */
  convIdFromUrl?(url: URL): string | null;
  /**
   * 消息区指纹（条数 + 首尾文本片段）。
   *
   * 批量采集切会话时用来确认「消息区真的换成目标会话了」：只核对 URL 会被
   * SPA 的异步渲染骗过去 —— 地址已经是 B，DOM 里还是 A，于是 B 的文件里存着
   * A 的内容。指纹在切换完成前后必然不同，比 URL 可信。
   */
  pageSignature?(ctx: AdapterContext): { sig: string; count: number };
  /** 排障用：当前页面的解析快照（选择器命中数 / 解析出的轮数 / 侧边栏条目） */
  probe?(ctx: AdapterContext): Promise<import('@/utils/shared/api-types').PageProbe>;
}

/** 适配器可选：把 URL 里的会话 ID 抽出来 */
export type RemoteIdExtractor = (url: URL) => string | null;
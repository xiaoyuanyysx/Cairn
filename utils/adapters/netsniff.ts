/**
 * 从页面自己的接口响应里读「最后一条消息的时间」。
 *
 * 为什么需要这一层：侧边栏和消息区**都不一定有时间**。DeepSeek 的侧边栏只有标题、
 * 消息区连悬停都不显示时间，于是 `lastMessageAt` 只能落到「采集时间」—— 本地文档
 * 里全部挤在抓取那天，导出的 md 文件名也永远是抓取日。
 *
 * 但页面渲染这些消息时，自己请求过一份带时间戳的 JSON（`inserted_at` /
 * `create_time` / `updated_at`）。MAIN world 的小脚本把它拆出来、只把「最晚时间 +
 * 会话列表」这两样小数据转发过来，这里负责解析、校验和暂存。
 *
 * 三个刻意的保守设计：
 *  1. 只认「长得像消息」的对象（有 role 且有 content），会话列表、公告、配置里的
 *     `updated_at` 不会被当成消息时间；
 *  2. 时间必须在 2015 年之后、明天之前，id 撞上来的数字不算；
 *  3. 结果按 `href` 归属：SPA 换了会话就作废，避免拿上一条会话的时间去命名这一条。
 */

const MIN_MS = Date.UTC(2015, 0, 1);
const FUTURE_SLACK_MS = 2 * 86_400_000;
/** 单个响应体最多看这么大：再大的多半是附件/图片列表，不值得解析 */
export const SNIFF_MAX_BYTES = 8 * 1024 * 1024;

/** 消息对象上的时间字段（按优先级） */
const MESSAGE_TIME_KEYS = [
  'inserted_at',
  'insertedAt',
  'insert_time',
  'insertTime',
  'create_time',
  'createTime',
  'created_at',
  'createdAt',
  'send_time',
  'sendTime',
  'sent_at',
  'sentAt',
  'msg_time',
  'msgTime',
  'message_time',
  'messageTime',
  'timestamp',
  'time',
  'date',
  'updated_at',
  'updatedAt',
  'update_time',
  'updateTime',
];

/** 会话列表项上的时间字段：updated 优先（那就是「最后对话时间」） */
const SESSION_TIME_KEYS = [
  'updated_at',
  'updatedAt',
  'update_time',
  'updateTime',
  'last_message_time',
  'lastMessageTime',
  'last_message_at',
  'lastMessageAt',
  'mtime',
  'modified_at',
  'modifiedAt',
  'create_time',
  'createTime',
  'created_at',
  'createdAt',
];

const ROLE_KEYS = ['role', 'sender', 'sender_type', 'senderType', 'author_role', 'authorRole'];
const CONTENT_KEYS = ['content', 'text', 'message', 'parts', 'blocks', 'segments', 'contents'];
const ID_KEYS = [
  'id',
  'session_id',
  'sessionId',
  'conversation_id',
  'conversationId',
  'chat_session_id',
  'chatSessionId',
  'chat_id',
  'chatId',
  'uuid',
];
const TITLE_KEYS = ['title', 'name', 'subject', 'session_title', 'sessionTitle', 'conversation_title'];

const ROLE_VALUE = /^(user|assistant|ai|bot|human|system|model|tool|function|client|server)$/i;

export interface SniffedSession {
  id?: string;
  title?: string;
  /** ISO 时间 */
  at: string;
}

export interface SniffSummary {
  /** 这一份响应里最晚的一条消息时间（毫秒） */
  messageMax?: number;
  sessions: Array<{ id?: string; title?: string; at: number }>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 各种时间写法 → 毫秒。
 *
 * 同一个字段在不同站点是「秒」「毫秒」「ISO 字符串」「`YYYY-MM-DD HH:mm:ss`」，
 * 全都要认：只认一种的话，换一个站点就又退回采集时间了。
 */
export function timeMsOf(value: unknown, now = Date.now()): number | undefined {
  let ms: number | undefined;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    // 13 位 → 毫秒；10 位（含小数）→ 秒
    ms = value > 1e11 ? value : value * 1000;
  } else if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return undefined;
    if (/^\d{13}$/.test(s)) ms = Number(s);
    else if (/^\d{10}(\.\d+)?$/.test(s)) ms = Math.round(Number(s) * 1000);
    else {
      const t = Date.parse(s.includes('T') ? s : s.replace(' ', 'T'));
      if (Number.isFinite(t)) ms = t;
    }
  } else {
    return undefined;
  }

  if (ms === undefined || !Number.isFinite(ms)) return undefined;
  if (ms < MIN_MS || ms > now + FUTURE_SLACK_MS) return undefined;
  return ms;
}

/** 「像消息」：有角色 + 有内容。只认其中一个都会把配置/统计对象误当成消息 */
function looksLikeMessage(o: Record<string, unknown>): boolean {
  const roleOk = ROLE_KEYS.some((k) => typeof o[k] === 'string' && ROLE_VALUE.test(o[k] as string));
  if (!roleOk) return false;
  return CONTENT_KEYS.some((k) => {
    const v = o[k];
    if (typeof v === 'string') return v.trim().length > 0;
    return Boolean(v) && typeof v === 'object';
  });
}

function pickNumberString(o: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'string') {
      const s = v.trim();
      if (s.length >= 4 && s.length <= 80 && !s.includes('\n')) return s;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      return String(v);
    }
  }
  return undefined;
}

function pickTitle(o: Record<string, unknown>): string | undefined {
  for (const k of TITLE_KEYS) {
    const v = o[k];
    if (typeof v === 'string') {
      const s = v.replace(/\s+/g, ' ').trim();
      if (s.length >= 1 && s.length <= 200) return s;
    }
  }
  return undefined;
}

function messageTime(o: Record<string, unknown>, now: number): number | undefined {
  for (const k of MESSAGE_TIME_KEYS) {
    const ms = timeMsOf(o[k], now);
    if (ms) return ms;
  }
  return undefined;
}

function sessionTime(o: Record<string, unknown>, now: number): number | undefined {
  for (const k of SESSION_TIME_KEYS) {
    const ms = timeMsOf(o[k], now);
    if (ms) return ms;
  }
  return undefined;
}

/** 遍历 JSON 里所有对象（限制深度与节点数：接口响应可能很大） */
function walkObjects(root: unknown, visit: (o: Record<string, unknown>) => void): void {
  let budget = 24_000;
  const stack: Array<{ node: unknown; depth: number }> = [{ node: root, depth: 0 }];
  while (stack.length && budget > 0) {
    const { node, depth } = stack.pop()!;
    if (depth > 9) continue;
    if (Array.isArray(node)) {
      // 只取前 600 项：会话列表再长也没必要全扫
      for (let i = node.length - 1; i >= 0 && i < 600; i--) {
        stack.push({ node: node[i], depth: depth + 1 });
        if (--budget <= 0) break;
      }
      continue;
    }
    if (!isRecord(node)) continue;
    budget--;
    visit(node);
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') stack.push({ node: v, depth: depth + 1 });
    }
  }
}

/**
 * 解析一份接口响应，抽出「最晚消息时间」与「会话列表时间」。
 *
 * 纯函数：不读写任何全局状态，便于单测（也保证 MAIN / ISOLATED 两个打包副本行为一致）。
 */
export function extractSniff(payload: unknown, now = Date.now()): SniffSummary {
  let messageMax: number | undefined;
  const sessions = new Map<string, { id?: string; title?: string; at: number }>();

  walkObjects(payload, (o) => {
    if (looksLikeMessage(o)) {
      const ms = messageTime(o, now);
      if (ms && (!messageMax || ms > messageMax)) messageMax = ms;
      return;
    }

    // 会话列表项：标题 + id + 时间。没有标题的一律不认（账号信息、配置项都没有 title）
    const title = pickTitle(o);
    if (!title) return;
    const at = sessionTime(o, now);
    if (!at) return;
    const id = pickNumberString(o, ID_KEYS);
    const key = id ?? `t:${normalizeKey(title)}`;
    const prev = sessions.get(key);
    if (!prev || at > prev.at) sessions.set(key, { ...(id ? { id } : {}), title, at });
  });

  return { ...(messageMax ? { messageMax } : {}), sessions: [...sessions.values()] };
}

/** 标题归一（只用于「在会话列表里找同名会话」） */
export function normalizeKey(raw: string): string {
  return (raw ?? '')
    .replace(/[…\.·\s]+$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/* ───────────────────────── 当前页的暂存 ───────────────────────── */

interface SniffState {
  href: string;
  messageMax: number;
  sessions: Map<string, { id?: string; title?: string; at: number }>;
}

const state: SniffState = { href: '', messageMax: 0, sessions: new Map() };

function resetFor(href: string): void {
  if (state.href === href) return;
  state.href = href;
  state.messageMax = 0;
  state.sessions.clear();
}

/**
 * 接收 MAIN world 转发过来的摘要。
 *
 * `href` 是响应**到达那一刻**的地址：SPA 切了会话之后，旧会话的响应即使晚到，
 * 也不会被算到新会话头上。
 */
export function applySniff(href: string, summary: Partial<SniffSummary> | null | undefined): void {
  if (!href || !summary) return;
  resetFor(href);

  const messageMax = timeMsOf(summary.messageMax);
  if (messageMax && messageMax > state.messageMax) state.messageMax = messageMax;

  for (const s of summary.sessions ?? []) {
    const at = timeMsOf(s.at);
    if (!at) continue;
    const id = s.id?.trim() || undefined;
    const title = s.title?.replace(/\s+/g, ' ').trim() || undefined;
    if (!id && !title) continue;
    const key = id ?? `t:${normalizeKey(title!)}`;
    const prev = state.sessions.get(key);
    if (!prev || at > prev.at) {
      state.sessions.set(key, { ...(id ? { id } : {}), ...(title ? { title } : {}), at });
    }
  }

  // 超大账号的会话列表很长：只留最近的 1200 条，避免常驻内存涨到几十 MB
  if (state.sessions.size > 1200) {
    const keep = [...state.sessions.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, 1200);
    state.sessions = new Map(keep);
  }
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

/** 当前页这份响应对应的「最晚一条消息时间」 */
export function sniffedMessageTime(href: string): string | undefined {
  if (state.href !== href || !state.messageMax) return undefined;
  return isoOf(state.messageMax);
}

/** 当前页读到的会话列表（remoteId / 标题 → 最后更新时间） */
export function sniffedSessions(href: string): SniffedSession[] {
  if (state.href !== href) return [];
  return [...state.sessions.values()].map((s) => ({
    ...(s.id ? { id: s.id } : {}),
    ...(s.title ? { title: s.title } : {}),
    at: isoOf(s.at),
  }));
}

/**
 * 按「当前会话」取值：先按 remoteId（最准），再按标题。
 *
 * 会话列表响应里往往同时带着**别的**会话的时间，所以这里必须锁定这一条，
 * 不能像消息响应那样直接取最大值。
 */
export function sniffedTimeFor(
  href: string,
  opts: { remoteId?: string; title?: string } = {},
): string | undefined {
  if (state.href !== href) return undefined;
  const id = opts.remoteId?.trim();
  if (id) {
    const hit = state.sessions.get(id);
    if (hit) return isoOf(hit.at);
  }
  const key = opts.title ? `t:${normalizeKey(opts.title)}` : '';
  if (!key) return undefined;
  const direct = state.sessions.get(key);
  if (direct) return isoOf(direct.at);
  // 会话项已经有 id 时是按 id 存的：按标题兜底要扫一遍值。
  // 同名会话有多条时不猜（宁可不改，也别把 A 的时间写到 B 上）。
  const want = normalizeKey(opts.title ?? '');
  let hit: { at: number } | undefined;
  for (const s of state.sessions.values()) {
    if (!s.title || normalizeKey(s.title) !== want) continue;
    if (hit) return undefined;
    hit = s;
  }
  return hit ? isoOf(hit.at) : undefined;
}

/** 测试用：清空暂存 */
export function __resetSniffState(): void {
  state.href = '';
  state.messageMax = 0;
  state.sessions.clear();
}

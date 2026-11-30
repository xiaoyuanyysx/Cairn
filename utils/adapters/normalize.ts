/**
 * L2 · 归一化器：RawConversation → { Conversation, Message[], Attachment[] }
 * 纯函数（除 hash 计算需要 WebCrypto），不做任何 IO。
 */
import type { Attachment, Conversation, Message, SiteKey } from '@/utils/shared/types';
import { isoNow, normalizeTitle, uuid } from '@/utils/shared/util';
import { sha256Hex } from '@/utils/shared/util';
import type { RawConversation } from './types';

export interface NormalizeInput {
  raw: RawConversation;
  site: SiteKey;
  accountId: string;
  accountUncertain?: boolean;
  adapterVersion: number;
  /** 复采时传入已有会话，用于保持 id 与 sourceDeleted 判定 */
  existing?: Conversation | null;
  /**
   * 已有会话的旧消息。只在「本次条数变少」时才需要传：
   * 用来区分「原站真的删了消息」和「这次采得更干净（去重/修 bug 后条数下降）」。
   */
  previous?: Pick<Message, 'role' | 'content'>[] | null;
  capturedAt?: string;
  /** readiness 结果与 Raw.partial 取或 */
  partial: boolean;
}

export interface NormalizeOutput {
  conv: Conversation;
  messages: Message[];
  attachments: Attachment[];
}

/** contentHash 规范化输入（INTERFACES §2.6）。charCount / messageCount 不参与。 */
export async function computeContentHash(
  title: string,
  model: string | undefined,
  messages: Pick<Message, 'role' | 'content' | 'thinking'>[],
): Promise<string> {
  const turns = await Promise.all(
    messages.map(async (m) => ({
      r: m.role,
      c: await sha256Hex(m.content ?? ''),
      t: m.thinking ? await sha256Hex(m.thinking) : '',
    })),
  );
  const canonical = { v: 1, title, model: model ?? '', turns };
  return sha256Hex(JSON.stringify(canonical));
}

/**
 * 会话的「最后对话时间」。
 *
 * 优先级：最后一条消息的时间戳 → 解析层给的值（侧边栏行上的日期）→ 上一次记录的
 * 值 → 采集时间。
 *
 * 第三档很关键：绝大多数站点的消息区根本不渲染时间戳（DeepSeek 就是），以前直接
 * 落到「采集时间」，于是 `标题_2026-11-28_20-30.md` 里写的永远是导出那一天，
 * 每次重抓还会整体改名。沿用旧记录的日期，至少它能代表「第一次抓到的那天之后
 * 就没再动过」——比假装是今天聊的诚实。
 */
function pickLastMessageAt(raw: RawConversation, capturedAt: string, fallback?: string): string {
  for (let i = raw.turns.length - 1; i >= 0; i--) {
    const t = raw.turns[i];
    if (t?.createdAt) return t.createdAt;
  }
  const fromRow = raw.lastMessageAt;
  // 行上常常只给到日期，而旧记录里可能存着同一天带时分的值：不要越抓越粗
  if (fromRow && fallback && /^\d{4}-\d{2}-\d{2}$/.test(fromRow)) {
    if (fallback.startsWith(fromRow) && fallback.length > fromRow.length) return fallback;
  }
  return fromRow ?? fallback ?? capturedAt;
}

/**
 * 条数变少时，判断「新采的还是同一个会话」。
 *
 * 消息数下降不只发生在「用户删了某轮」：修去重逻辑后，原来重复的条目会变少，
 * 一次采集从 90 条掉回 40 条。这种情况不能标 `sourceDeleted`（列表会出现
 * 一排「原站已删」的假徽章）。只要新内容的末尾还能在旧记录里找到对应，
 * 就认为会话还在。
 */
function stillSameConversation(
  prev: Pick<Message, 'content'>[] | null | undefined,
  next: Message[],
): boolean {
  if (!prev?.length || !next.length) return false;
  const heads = new Set(prev.map((m) => (m.content ?? '').trim().slice(0, 120)).filter(Boolean));
  if (!heads.size) return true; // 旧记录里没有可比内容，倾向「没删」
  return next
    .slice(-3)
    .some((m) => heads.has((m.content ?? '').trim().slice(0, 120)));
}

export async function normalizeConversation(input: NormalizeInput): Promise<NormalizeOutput> {
  const capturedAt = input.capturedAt ?? isoNow();
  const convId = input.existing?.id ?? uuid();
  const raw = input.raw;

  const messages: Message[] = raw.turns.map((t, i) => ({
    id: `${convId}:${i}`,
    convId,
    order: i,
    role: t.role,
    content: t.content ?? '',
    ...(t.thinking ? { thinking: t.thinking } : {}),
    ...(t.createdAt ? { createdAt: t.createdAt } : {}),
    charCount: (t.content ?? '').length + (t.thinking?.length ?? 0),
  }));

  const attachments: Attachment[] = [];
  raw.turns.forEach((t, i) => {
    for (const a of t.attachments ?? []) {
      attachments.push({
        id: uuid(),
        convId,
        messageId: `${convId}:${i}`,
        name: a.name || '未命名附件',
        mime: a.mime || 'application/octet-stream',
        ...(a.size !== undefined ? { size: a.size } : {}),
        ...(a.sourceUrl ? { sourceUrl: a.sourceUrl } : {}),
      });
    }
  });

  const charCount = messages.reduce((n, m) => n + m.charCount, 0);
  const title = normalizeTitle(raw.title);
  const contentHash = await computeContentHash(title, raw.model, messages);
  const lastMessageAt = pickLastMessageAt(raw, capturedAt, input.existing?.lastMessageAt);

  // 条数下降要分两种情况：原站真删了消息 vs 这次采得更干净（去重后条数变少）。
  // 旧记录本身就不完整（partial）时也不该标「原站已删」。
  const shrunk = Boolean(input.existing && messages.length < input.existing.messageCount);
  const sourceDeleted = Boolean(
    input.existing &&
      (input.existing.sourceDeleted ||
        (shrunk && !input.existing.partial && !stillSameConversation(input.previous, messages))),
  );

  const conv: Conversation = {
    id: convId,
    site: input.site,
    accountId: input.accountId,
    remoteId: raw.remoteId,
    ...(raw.remoteIdSource === 'fallback' ? { remoteIdUncertain: true } : {}),
    title,
    url: raw.url,
    ...(raw.model ? { model: raw.model } : {}),
    // 复采时 DOM 常拿不到创建时间，用已有记录兜底，避免字段被冲掉
    ...(raw.createdAt
      ? { createdAt: raw.createdAt }
      : input.existing?.createdAt
        ? { createdAt: input.existing.createdAt }
        : {}),
    lastMessageAt,
    messageCount: messages.length,
    charCount,
    contentHash,
    sourceDeleted,
    partial: input.partial || Boolean(raw.partial),
    ...(raw.snapshot ? { snapshot: true } : {}),
    ...(raw.recovered ? { recovered: true } : {}),
    ...(input.accountUncertain ? { accountUncertain: true } : {}),
    adapterVersion: input.adapterVersion,
    capturedAt: input.existing?.capturedAt ?? capturedAt,
    updatedAt: capturedAt,
  };

  return { conv, messages, attachments };
}

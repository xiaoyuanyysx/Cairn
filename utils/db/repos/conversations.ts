/**
 * L1 · conversations repo（只读方法可被 UI 直连，ADR-01）
 */
import { KeeperError } from '@/utils/shared/errors';
import { LIMITS } from '@/utils/shared/constants';
import type {
  Assignment,
  CategoryRef,
  Conversation,
  ConversationSummary,
  Page,
  PageQuery,
  SiteKey,
} from '@/utils/shared/types';
import { UNASSIGNED } from '@/utils/shared/types';
import type { ConvFilter } from '@/utils/shared/api-types';
import { clamp, decodeCursor, encodeCursor } from '@/utils/shared/util';
import { cursorRange, getAll, getAllKeys, reqAsPromise } from '../idb';
import { readTx, writeTx, type TxContext } from '../tx';

const SORT_INDEX: Record<NonNullable<ConvFilter['sort']>, string> = {
  lastMessageAt: 'byLastMessageAt',
  charCount: 'byCharCount',
  capturedAt: 'byCapturedAt',
};

const SORT_FIELD: Record<NonNullable<ConvFilter['sort']>, keyof Conversation> = {
  lastMessageAt: 'lastMessageAt',
  charCount: 'charCount',
  capturedAt: 'capturedAt',
};

function cmp(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

async function activeSchemeId(ctx: TxContext): Promise<string | null> {
  const schemes = await getAll<{ id: string; isActive: boolean }>(ctx.store('schemes'));
  return schemes.find((s) => s.isActive)?.id ?? schemes[0]?.id ?? null;
}

/** 收集 keyword 命中的 convId（走 searchTerms 倒排索引） */
async function keywordConvIds(ctx: TxContext, keyword: string): Promise<Set<string>> {
  const tokens = keyword
    .toLowerCase()
    .split(/[\s,，、]+/)
    .filter(Boolean);
  const out = new Set<string>();
  if (!tokens.length) return out;
  const store = ctx.store('searchTerms');
  const index = store.index('byTerm');
  const lists = await Promise.all(
    tokens.map((t) => getAllKeys(index, IDBKeyRange.only(t)).catch(() => [])),
  );
  // 主键是 [term, convId]，取 key[1]
  for (const keys of lists) {
    for (const k of keys) {
      if (Array.isArray(k) && k.length >= 2) out.add(String(k[1]));
    }
  }
  if (out.size === 0) {
    // 兜底：标题子串匹配（索引未建立时）
    const all = await getAll<Conversation>(ctx.store('conversations'));
    const kw = keyword.toLowerCase();
    for (const c of all) if (c.title.toLowerCase().includes(kw)) out.add(c.id);
  }
  return out;
}

/** 依据 assignments 过滤出候选 convId（categoryId / locked / source） */
async function assignmentConvIds(
  ctx: TxContext,
  schemeId: string,
  filter: ConvFilter,
): Promise<Set<string> | null> {
  if (filter.categoryId === undefined && filter.locked === undefined && filter.source === undefined) {
    return null;
  }
  const all = await getAll<Assignment>(ctx.store('assignments').index('bySchemeConv'), IDBKeyRange.bound([schemeId, ''], [schemeId, '\uffff']));
  const out = new Set<string>();
  for (const a of all) {
    if (filter.categoryId !== undefined) {
      const hit =
        filter.categoryId === '' ? a.categoryIds.length === 0 : a.categoryIds.includes(filter.categoryId);
      if (!hit) continue;
    }
    if (filter.locked !== undefined && a.locked !== filter.locked) continue;
    if (filter.source !== undefined && a.source !== filter.source) continue;
    out.add(a.convId);
  }
  return out;
}

function matchSimple(c: Conversation, filter: ConvFilter): boolean {
  if (filter.site?.length && !filter.site.includes(c.site)) return false;
  if (filter.accountId && c.accountId !== filter.accountId) return false;
  if (filter.sourceDeleted !== undefined && c.sourceDeleted !== filter.sourceDeleted) return false;
  const day = c.lastMessageAt.slice(0, 10);
  if (filter.dateFrom && day < filter.dateFrom) return false;
  if (filter.dateTo && day > filter.dateTo) return false;
  return true;
}

export async function get(id: string): Promise<Conversation | null> {
  return readTx(['conversations'], async (ctx) => {
    const c = await reqAsPromise<Conversation | undefined>(ctx.store('conversations').get(id));
    return c ?? null;
  });
}

export async function findByRemote(
  site: SiteKey,
  accountId: string,
  remoteId: string,
): Promise<Conversation | null> {
  return readTx(['conversations'], async (ctx) => {
    const idx = ctx.store('conversations').index('bySiteAccountRemote');
    const c = await reqAsPromise<Conversation | undefined>(idx.get([site, accountId, remoteId]));
    return c ?? null;
  });
}

export async function put(conv: Conversation): Promise<void> {
  await writeTx(['conversations'], async (ctx) => {
    await reqAsPromise(ctx.store('conversations').put(conv));
  });
}

export async function putMany(convs: Conversation[]): Promise<void> {
  await writeTx(['conversations'], async (ctx) => {
    const store = ctx.store('conversations');
    for (const c of convs) store.put(c);
  });
}

export async function deleteMany(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  return writeTx(['conversations'], async (ctx) => {
    const store = ctx.store('conversations');
    let n = 0;
    for (const id of ids) {
      const exists = await reqAsPromise<IDBValidKey | undefined>(store.getKey(id));
      if (exists !== undefined) n++;
      store.delete(id);
    }
    return n;
  });
}

export async function countAll(): Promise<number> {
  return readTx(['conversations'], (ctx) => reqAsPromise(ctx.store('conversations').count()));
}

export async function earliestCapturedAt(): Promise<string | null> {
  return readTx(['conversations'], async (ctx) => {
    const idx = ctx.store('conversations').index('byCapturedAt');
    const first = await reqAsPromise<Conversation | undefined>(idx.get(IDBKeyRange.lowerBound('')));
    return first?.capturedAt ?? null;
  });
}

export async function listAll(): Promise<Conversation[]> {
  return readTx(['conversations'], (ctx) => getAll<Conversation>(ctx.store('conversations')));
}

export async function listByIds(ids: string[]): Promise<Conversation[]> {
  if (!ids.length) return [];
  return readTx(['conversations'], async (ctx) => {
    const store = ctx.store('conversations');
    const out: Conversation[] = [];
    for (const id of ids) {
      const c = await reqAsPromise<Conversation | undefined>(store.get(id));
      if (c) out.push(c);
    }
    return out;
  });
}

export async function listBySite(site: SiteKey): Promise<Conversation[]> {
  return readTx(['conversations'], (ctx) =>
    getAll<Conversation>(ctx.store('conversations').index('bySite'), IDBKeyRange.only(site)),
  );
}

/**
 * 这个站点已经抓过哪些会话（remoteId → 是否残缺）。
 *
 * 「同步抓取」和「继续采集」都靠它跳过已抓过的条目：清单里上千条，
 * 靠 convIndex 数字续跑一旦清单顺序变了/少了几条就会重抓一大片；
 * 按 remoteId 对照库里有没有，才是真正的「从断处接着来」。
 */
export interface RemoteIndexEntry {
  id: string;
  title: string;
  messageCount: number;
  partial: boolean;
  lastMessageAt: string;
  capturedAt: string;
}

export async function listRemoteIndex(site: SiteKey): Promise<Map<string, RemoteIndexEntry>> {
  const row = await readTx(['conversations'], (ctx) =>
    getAll<Conversation>(ctx.store('conversations').index('bySite'), IDBKeyRange.only(site)),
  );
  const out = new Map<string, RemoteIndexEntry>();
  for (const c of row) {
    out.set(c.remoteId, {
      id: c.id,
      title: c.title,
      messageCount: c.messageCount,
      partial: Boolean(c.partial),
      lastMessageAt: c.lastMessageAt,
      capturedAt: c.capturedAt,
    });
  }
  return out;
}

/**
 * 批量修正「最后对话时间」。
 *
 * 早期抓下来的对话很多只能把 `lastMessageAt` 写成「采集那天」（消息区和侧边栏
 * 都没给出时间）。清单里每条都带着侧边栏上的真实日期，用它把库改正即可 ——
 * 不用把上千条对话重新点开一遍，本地文档的「按消息时间」排序、导出的文件名
 * 立刻就对了。
 */
export async function patchLastMessageAtMany(
  updates: Array<{ id: string; lastMessageAt: string }>,
): Promise<number> {
  if (!updates.length) return 0;
  return writeTx(['conversations'], async (ctx) => {
    const store = ctx.store('conversations');
    let n = 0;
    for (const u of updates) {
      const c = await reqAsPromise<Conversation | undefined>(store.get(u.id));
      if (!c || c.lastMessageAt === u.lastMessageAt) continue;
      store.put({ ...c, lastMessageAt: u.lastMessageAt });
      n++;
    }
    return n;
  });
}

/** 某个时间点之后入库的会话（任务收尾时补导出用） */
export async function listCapturedSince(iso: string): Promise<Conversation[]> {
  return readTx(['conversations'], (ctx) =>
    getAll<Conversation>(
      ctx.store('conversations').index('byCapturedAt'),
      IDBKeyRange.lowerBound(iso),
    ),
  );
}

/**
 * 会话列表（联查 assignments / categories / exportState 得到分类与导出态）。
 * 分页为游标分页，`cursor` 不透明（INTERFACES §1.5）。
 */
export async function list(q: PageQuery<ConvFilter> = {}): Promise<Page<ConversationSummary>> {
  const filter = q.filter ?? {};
  const limit = clamp(q.limit ?? LIMITS.PAGE_SIZE, 1, LIMITS.MAX_PAGE_SIZE);
  const sort = filter.sort ?? 'lastMessageAt';
  const desc = (filter.order ?? 'desc') === 'desc';

  // 第一步：解析依赖 assignment / 倒排索引的过滤条件
  const prereq = await readTx(
    ['conversations', 'assignments', 'searchTerms', 'schemes'],
    async (ctx) => {
      const schemeId = filter.schemeId ?? (await activeSchemeId(ctx));
      const assignmentIds = schemeId ? await assignmentConvIds(ctx, schemeId, filter) : null;
      const keywordIds = filter.keyword ? await keywordConvIds(ctx, filter.keyword) : null;
      return { schemeId, assignmentIds, keywordIds };
    },
  );

  const cursorPair = q.cursor ? decodeCursor(q.cursor) : null;

  // 第二步：游标扫描会话
  const collected = await readTx(['conversations', 'exportState'], async (ctx) => {
    // 「已落盘 / 未落盘」过滤：先把 exportState 主键读成集合，避免每行查一次
    const exportedIds =
      filter.exported === undefined
        ? null
        : new Set(
            (await reqAsPromise<IDBValidKey[]>(ctx.store('exportState').getAllKeys())).map(String),
          );
    const index = ctx.store('conversations').index(SORT_INDEX[sort]);
    const field = SORT_FIELD[sort];
    const direction: IDBCursorDirection = desc ? 'prev' : 'next';
    const out: Conversation[] = [];
    let passedCursor = !cursorPair;

    await cursorRange<Conversation>(index, null, direction, (conv) => {
      const key = conv[field] as unknown as string | number;
      if (!passedCursor && cursorPair) {
        const c = cmp(key, cursorPair[0]);
        const beforeOrAt = desc ? c < 0 || (c === 0 && conv.id < cursorPair[1]) : c > 0 || (c === 0 && conv.id > cursorPair[1]);
        if (!beforeOrAt) return;
        passedCursor = true;
      }
      if (prereq.assignmentIds && !prereq.assignmentIds.has(conv.id)) return;
      if (prereq.keywordIds && !prereq.keywordIds.has(conv.id)) return;
      if (exportedIds && exportedIds.has(conv.id) !== filter.exported) return;
      if (!matchSimple(conv, filter)) return;
      out.push(conv);
      if (out.length >= limit + 1) return false;
    });

    return out;
  });

  const hasMore = collected.length > limit;
  const pageItems = hasMore ? collected.slice(0, limit) : collected;

  // 第三步：补充分类与导出态
  const schemeId = prereq.schemeId;
  const extra = await readTx(['assignments', 'categories', 'exportState'], async (ctx) => {
    const assignMap = new Map<string, Assignment>();
    const exported = new Set<string>();
    if (schemeId) {
      const idx = ctx.store('assignments').index('bySchemeConv');
      for (const c of pageItems) {
        const a = await reqAsPromise<Assignment | undefined>(idx.get([schemeId, c.id]));
        if (a) assignMap.set(c.id, a);
      }
    }
    for (const c of pageItems) {
      const s = await reqAsPromise<{ convId: string } | undefined>(ctx.store('exportState').get(c.id));
      if (s) exported.add(c.id);
    }
    const cats = schemeId
      ? await getAll<{ id: string; schemeId: string; name: string; color: string }>(
          ctx.store('categories').index('bySchemeOrder'),
          IDBKeyRange.bound([schemeId, -Infinity], [schemeId, Infinity]),
        )
      : [];
    return { assignMap, exported, cats };
  });

  const catMap = new Map(extra.cats.map((c) => [c.id, { id: c.id, name: c.name, color: c.color }]));

  const items: ConversationSummary[] = pageItems.map((c) => {
    const a = extra.assignMap.get(c.id);
    const categories: CategoryRef[] =
      a && a.categoryIds.length
        ? a.categoryIds.map((id) => catMap.get(id)).filter((x): x is CategoryRef => Boolean(x))
        : [UNASSIGNED];
    return {
      id: c.id,
      site: c.site,
      accountId: c.accountId,
      title: c.title,
      lastMessageAt: c.lastMessageAt,
      messageCount: c.messageCount,
      charCount: c.charCount,
      sourceDeleted: c.sourceDeleted,
      categories,
      locked: a?.locked ?? false,
      exported: extra.exported.has(c.id),
    };
  });

  const last = pageItems[pageItems.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor(last[SORT_FIELD[sort]] as unknown as string | number, last.id) : null;

  return { items, nextCursor };
}

/** 当前方案下未分配会话数（小窗待处理卡片） */
export async function countUnassigned(schemeId: string): Promise<number> {
  return readTx(['conversations', 'assignments'], async (ctx) => {
    const total = await reqAsPromise<number>(ctx.store('conversations').count());
    const idx = ctx.store('assignments').index('bySchemeConv');
    const all = await getAll<Assignment>(idx, IDBKeyRange.bound([schemeId, ''], [schemeId, '\uffff']));
    const assigned = all.filter((a) => a.categoryIds.length > 0).length;
    return Math.max(0, total - assigned);
  });
}

/** 标记「原站已删除」（I7：消息数下降时不删本地记录） */
export async function markSourceDeleted(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  return writeTx(['conversations'], async (ctx) => {
    const store = ctx.store('conversations');
    let n = 0;
    for (const id of ids) {
      const c = await reqAsPromise<Conversation | undefined>(store.get(id));
      if (!c) continue;
      if (!c.sourceDeleted) {
        store.put({ ...c, sourceDeleted: true, updatedAt: new Date().toISOString() });
        n++;
      }
    }
    return n;
  });
}

export function assertConvExists(c: Conversation | null, id: string): Conversation {
  if (!c) throw new KeeperError('E_NOT_FOUND', `会话不存在：${id}`);
  return c;
}

/**
 * L1 · dailyStats repo（物化统计，ADR-06）
 */
import type { Conversation, DailyStat, SiteKey } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function get(date: string, site: SiteKey): Promise<DailyStat | null> {
  return readTx(['dailyStats'], async (ctx) => {
    const s = await reqAsPromise<DailyStat | undefined>(ctx.store('dailyStats').get([date, site]));
    return s ?? null;
  });
}

/** 增量修正：只对新增会话记 conv，对更新会话记 delta（调用方负责算 delta） */
export async function incr(
  date: string,
  site: SiteKey,
  delta: Partial<Pick<DailyStat, 'convCount' | 'msgCount' | 'charCount'>>,
): Promise<DailyStat> {
  return writeTx(['dailyStats'], async (ctx) => {
    const store = ctx.store('dailyStats');
    const prev =
      (await reqAsPromise<DailyStat | undefined>(store.get([date, site]))) ?? {
        date,
        site,
        convCount: 0,
        msgCount: 0,
        charCount: 0,
      };
    const next: DailyStat = {
      ...prev,
      convCount: Math.max(0, prev.convCount + (delta.convCount ?? 0)),
      msgCount: Math.max(0, prev.msgCount + (delta.msgCount ?? 0)),
      charCount: Math.max(0, prev.charCount + (delta.charCount ?? 0)),
    };
    store.put(next);
    return next;
  });
}

export async function range(from: string, to: string, sites?: SiteKey[]): Promise<DailyStat[]> {
  return readTx(['dailyStats'], async (ctx) => {
    const rows = await reqAsPromise<DailyStat[]>(
      ctx.store('dailyStats').index('byDate').getAll(IDBKeyRange.bound(from, to)),
    );
    if (!sites?.length) return rows;
    const set = new Set(sites);
    return rows.filter((r) => set.has(r.site));
  });
}

export async function listAll(): Promise<DailyStat[]> {
  return readTx(['dailyStats'], (ctx) => reqAsPromise<DailyStat[]>(ctx.store('dailyStats').getAll()));
}

export async function clear(): Promise<void> {
  await writeTx(['dailyStats'], async (ctx) => {
    await reqAsPromise(ctx.store('dailyStats').clear());
  });
}

export async function replaceAll(rows: DailyStat[]): Promise<void> {
  await writeTx(['dailyStats'], async (ctx) => {
    const store = ctx.store('dailyStats');
    await reqAsPromise(store.clear());
    for (const r of rows) store.put(r);
  });
}

/** 用 conversations 全量重算（stats.rebuild 兜底） */
export async function rebuildAll(): Promise<number> {
  const convs = await readTx(['conversations'], (ctx) =>
    reqAsPromise<Conversation[]>(ctx.store('conversations').getAll()),
  );
  const agg = new Map<string, DailyStat>();
  for (const c of convs) {
    const date = c.capturedAt.slice(0, 10);
    const key = `${date}|${c.site}`;
    const row =
      agg.get(key) ?? { date, site: c.site, convCount: 0, msgCount: 0, charCount: 0 };
    row.convCount += 1;
    row.msgCount += c.messageCount;
    row.charCount += c.charCount;
    agg.set(key, row);
  }
  const rows = [...agg.values()];
  await replaceAll(rows);
  return rows.length;
}

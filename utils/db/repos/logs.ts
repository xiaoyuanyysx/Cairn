/**
 * L1 · 日志 repo（captureLog / intentLog）
 * 只存元数据，不存会话正文（ARCHITECTURE §10）。
 */
import type { CaptureLog, IntentLog, SiteKey } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

/* ── captureLog ── */

export async function addCaptureLog(log: CaptureLog): Promise<void> {
  await writeTx(['captureLog'], async (ctx) => {
    await reqAsPromise(ctx.store('captureLog').put(log));
  });
}

export async function recentCaptureLogs(limit = 50, site?: SiteKey): Promise<CaptureLog[]> {
  return readTx(['captureLog'], async (ctx) => {
    const all = site
      ? await reqAsPromise<CaptureLog[]>(
          ctx.store('captureLog').index('bySiteAt').getAll(
            IDBKeyRange.bound([site, ''], [site, '\uffff']),
          ),
        )
      : await reqAsPromise<CaptureLog[]>(ctx.store('captureLog').getAll());
    return all.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
  });
}

/** 单站某时间之后的采集次数（统计/排障用；每日上限已取消） */
export async function countCapturesSince(site: SiteKey, sinceIso: string): Promise<number> {
  return readTx(['captureLog'], async (ctx) => {
    const all = await reqAsPromise<CaptureLog[]>(
      ctx.store('captureLog').index('bySiteAt').getAll(
        IDBKeyRange.bound([site, sinceIso], [site, '\uffff']),
      ),
    );
    return all.filter((l) => l.result === 'success' || l.result === 'partial').length;
  });
}

export async function pruneCaptureLogs(keep = 500): Promise<number> {
  return writeTx(['captureLog'], async (ctx) => {
    const store = ctx.store('captureLog');
    const all = await reqAsPromise<CaptureLog[]>(store.getAll());
    if (all.length <= keep) return 0;
    const sorted = all.sort((a, b) => b.at.localeCompare(a.at));
    const drop = sorted.slice(keep);
    for (const l of drop) store.delete(l.id);
    return drop.length;
  });
}

/* ── intentLog ── */

export async function addIntentLog(log: IntentLog): Promise<void> {
  await writeTx(['intentLog'], async (ctx) => {
    await reqAsPromise(ctx.store('intentLog').put(log));
  });
}

export async function recentIntentLogs(limit = 50): Promise<IntentLog[]> {
  return readTx(['intentLog'], async (ctx) => {
    const all = await reqAsPromise<IntentLog[]>(ctx.store('intentLog').getAll());
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  });
}

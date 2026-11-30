/**
 * L1 · aiJobs repo（成本记账）
 */
import type { AiJob, AiJobStatus, AiJobType, Page, PageQuery } from '@/utils/shared/types';
import { clamp, encodeCursor, decodeCursor } from '@/utils/shared/util';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function get(id: string): Promise<AiJob | null> {
  return readTx(['aiJobs'], async (ctx) => {
    const j = await reqAsPromise<AiJob | undefined>(ctx.store('aiJobs').get(id));
    return j ?? null;
  });
}

export async function put(job: AiJob): Promise<void> {
  await writeTx(['aiJobs'], async (ctx) => {
    await reqAsPromise(ctx.store('aiJobs').put(job));
  });
}

export async function patch(id: string, delta: Partial<AiJob>): Promise<AiJob> {
  return writeTx(['aiJobs'], async (ctx) => {
    const store = ctx.store('aiJobs');
    const prev = await reqAsPromise<AiJob | undefined>(store.get(id));
    if (!prev) throw new Error(`aiJob not found: ${id}`);
    const next = { ...prev, ...delta };
    store.put(next);
    return next;
  });
}

export async function recent(limit = 20): Promise<AiJob[]> {
  return readTx(['aiJobs'], async (ctx) => {
    const all = await reqAsPromise<AiJob[]>(ctx.store('aiJobs').index('byStartedAt').getAll());
    return all.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit);
  });
}

export async function latestByStatus(status: AiJobStatus): Promise<AiJob | null> {
  return readTx(['aiJobs'], async (ctx) => {
    const items = await reqAsPromise<AiJob[]>(
      ctx.store('aiJobs').index('byStatus').getAll(IDBKeyRange.only(status)),
    );
    return items.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
  });
}

export async function list(
  q: PageQuery<{ type?: AiJobType; status?: AiJobStatus }> = {},
): Promise<Page<AiJob>> {
  const limit = clamp(q.limit ?? 50, 1, 200);
  const all = await readTx(['aiJobs'], (ctx) => reqAsPromise<AiJob[]>(ctx.store('aiJobs').getAll()));
  let rows = all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  if (q.filter?.type) rows = rows.filter((j) => j.type === q.filter!.type);
  if (q.filter?.status) rows = rows.filter((j) => j.status === q.filter!.status);
  if (q.cursor) {
    const [k, id] = decodeCursor(q.cursor);
    const idx = rows.findIndex((j) => j.startedAt === k && j.id === id);
    if (idx >= 0) rows = rows.slice(idx + 1);
  }
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(last.startedAt, last.id) : null,
    total: rows.length,
  };
}

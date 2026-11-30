/**
 * L1 · captureJobs repo（断点续采检查点，SW 重启后可恢复）
 */
import type { CaptureJob } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

export async function get(jobId: string): Promise<CaptureJob | null> {
  return readTx(['captureJobs'], async (ctx) => {
    const j = await reqAsPromise<CaptureJob | undefined>(ctx.store('captureJobs').get(jobId));
    return j ?? null;
  });
}

export async function put(job: CaptureJob): Promise<void> {
  await writeTx(['captureJobs'], async (ctx) => {
    await reqAsPromise(ctx.store('captureJobs').put(job));
  });
}

export async function patch(jobId: string, delta: Partial<CaptureJob>): Promise<CaptureJob | null> {
  return writeTx(['captureJobs'], async (ctx) => {
    const store = ctx.store('captureJobs');
    const prev = await reqAsPromise<CaptureJob | undefined>(store.get(jobId));
    if (!prev) return null;
    const next = { ...prev, ...delta };
    store.put(next);
    return next;
  });
}

export async function latest(): Promise<CaptureJob | null> {
  return readTx(['captureJobs'], async (ctx) => {
    const all = await reqAsPromise<CaptureJob[]>(ctx.store('captureJobs').getAll());
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  });
}

/** BG 启动时：running/paused 一律置 paused 并提示「任务已中断，可继续」 */
export async function findInterrupted(): Promise<CaptureJob[]> {
  return readTx(['captureJobs'], async (ctx) => {
    const pending = await reqAsPromise<CaptureJob[]>(
      ctx.store('captureJobs').index('byStatus').getAll(IDBKeyRange.only('running')),
    );
    const paused = await reqAsPromise<CaptureJob[]>(
      ctx.store('captureJobs').index('byStatus').getAll(IDBKeyRange.only('paused')),
    );
    return [...pending, ...paused];
  });
}

export async function listAll(): Promise<CaptureJob[]> {
  return readTx(['captureJobs'], (ctx) => reqAsPromise<CaptureJob[]>(ctx.store('captureJobs').getAll()));
}

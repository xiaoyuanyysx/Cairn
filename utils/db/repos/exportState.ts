/**
 * L1 · exportState / dirHandles repo
 * 落盘状态与 FSA 句柄（ADR-03：句柄只能由 Dashboard/Options 写入）
 */
import type { DirHandleRecord, ExportState } from '@/utils/shared/types';
import { reqAsPromise } from '../idb';
import { readTx, writeTx } from '../tx';

/* ── exportState ── */

export async function getExportState(convId: string): Promise<ExportState | null> {
  return readTx(['exportState'], async (ctx) => {
    const s = await reqAsPromise<ExportState | undefined>(ctx.store('exportState').get(convId));
    return s ?? null;
  });
}

export async function putExportState(state: ExportState): Promise<void> {
  await writeTx(['exportState'], async (ctx) => {
    await reqAsPromise(ctx.store('exportState').put(state));
  });
}

export async function deleteExportState(convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  return writeTx(['exportState'], async (ctx) => {
    const store = ctx.store('exportState');
    let n = 0;
    for (const id of convIds) {
      const k = await reqAsPromise<IDBValidKey | undefined>(store.getKey(id));
      if (k !== undefined) n++;
      store.delete(id);
    }
    return n;
  });
}

export async function listExportStates(): Promise<ExportState[]> {
  return readTx(['exportState'], (ctx) =>
    reqAsPromise<ExportState[]>(ctx.store('exportState').getAll()),
  );
}

/** 有会话无 exportState 的会话 id（补导出队列） */
export async function listPendingIds(limit = 200): Promise<{ ids: string[]; total: number }> {
  return readTx(['conversations', 'exportState'], async (ctx) => {
    const convKeys = await reqAsPromise<IDBValidKey[]>(
      ctx.store('conversations').index('byLastMessageAt').getAllKeys(),
    );
    const exported = await reqAsPromise<IDBValidKey[]>(ctx.store('exportState').getAllKeys());
    const exportedSet = new Set(exported.map(String));
    const pending: string[] = [];
    for (let i = convKeys.length - 1; i >= 0; i--) {
      const id = String(convKeys[i]);
      if (!exportedSet.has(id)) pending.push(id);
    }
    return { ids: pending.slice(0, limit), total: pending.length };
  });
}

/* ── dirHandles ── */

export async function getDirHandle(key: string): Promise<DirHandleRecord | null> {
  return readTx(['dirHandles'], async (ctx) => {
    const r = await reqAsPromise<DirHandleRecord | undefined>(ctx.store('dirHandles').get(key));
    return r ?? null;
  });
}

export async function putDirHandle(record: DirHandleRecord): Promise<void> {
  await writeTx(['dirHandles'], async (ctx) => {
    await reqAsPromise(ctx.store('dirHandles').put(record));
  });
}

export async function removeDirHandle(key: string): Promise<void> {
  await writeTx(['dirHandles'], async (ctx) => {
    await reqAsPromise(ctx.store('dirHandles').delete(key));
  });
}

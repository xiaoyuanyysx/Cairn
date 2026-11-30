/**
 * L1 · 事务帮助器（INTERFACES §4.3）
 *
 * ADR-01：只有 Background 允许 readwrite。BG 在启动时显式声明身份，
 * 比「探测 window 是否存在」可靠（MV2 后台页同样有 window）。
 */
import { KeeperError } from '@/utils/shared/errors';
import type { StoreName } from '@/utils/shared/types';
import { openDb } from './open';
import { txDone } from './idb';

export interface TxContext {
  tx: IDBTransaction;
  store: (name: StoreName) => IDBObjectStore;
}

let backgroundContext = false;

/** BG 入口与测试里调用；UI 页面永不调用 */
export function markBackgroundContext(): void {
  backgroundContext = true;
}

export function isBackgroundContext(): boolean {
  return backgroundContext;
}

/** 仅测试用 */
export function resetContextForTests(writable = true): void {
  backgroundContext = writable;
}

export async function withTx<T>(
  stores: StoreName[],
  mode: 'readonly' | 'readwrite',
  fn: (ctx: TxContext) => Promise<T>,
): Promise<T> {
  if (mode === 'readwrite' && !backgroundContext) {
    throw new KeeperError('E_READONLY_CONTEXT', '当前页面只能读取数据');
  }
  const db = await openDb();
  let tx: IDBTransaction;
  try {
    tx = db.transaction(stores, mode);
  } catch (e) {
    throw new KeeperError('E_DB_FAILED', '数据库事务创建失败', e);
  }

  const ctx: TxContext = {
    tx,
    store: (name) => tx.objectStore(name),
  };

  try {
    const result = await fn(ctx);
    if (mode === 'readwrite') {
      // 等事务真正提交，保证「写成功」语义
      await txDone(tx);
    }
    return result;
  } catch (e) {
    try {
      tx.abort();
    } catch {
      /* 已结束 */
    }
    throw e;
  }
}

export function readTx<T>(stores: StoreName[], fn: (ctx: TxContext) => Promise<T>): Promise<T> {
  return withTx(stores, 'readonly', fn);
}

export function writeTx<T>(stores: StoreName[], fn: (ctx: TxContext) => Promise<T>): Promise<T> {
  return withTx(stores, 'readwrite', fn);
}

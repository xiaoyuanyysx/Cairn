/**
 * L1 · 单例 openDB + 升级钩子（ARCHITECTURE §6.2）
 *
 * 升级策略：SCHEMA 全量建表（幂等）→ 再按 migrations 顺序执行。
 * 升级失败不删除旧库，抛 E_SCHEMA_MIGRATION_FAILED 由 UI 提示导出备份。
 */
import { KeeperError } from '@/utils/shared/errors';
import { DB_NAME, DB_VERSION, STORES, STORE_NAMES } from './schema';
import { migrations } from './migrations';

let dbPromise: Promise<IDBDatabase> | null = null;

function createStores(db: IDBDatabase, tx: IDBTransaction): void {
  for (const name of STORE_NAMES) {
    const def = STORES[name];
    if (db.objectStoreNames.contains(name)) continue;
    const store = db.createObjectStore(name, { keyPath: def.keyPath });
    for (const idx of def.indexes) {
      store.createIndex(idx.name, idx.keyPath, {
        unique: idx.unique ?? false,
        multiEntry: idx.multiEntry ?? false,
      });
    }
  }
  void tx;
}

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      reject(new KeeperError('E_DB_FAILED', '无法打开本地数据库', e));
      return;
    }

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction!;
      const oldVersion = event.oldVersion;
      try {
        // v0 → v1：全量建表
        if (oldVersion < 1) createStores(db, tx);
        // vN → vN+1：逐版本 migrate
        for (let v = Math.max(oldVersion + 1, 2); v <= DB_VERSION; v++) {
          migrations[v]?.(db, tx, oldVersion);
        }
      } catch (e) {
        tx.abort();
        reject(new KeeperError('E_SCHEMA_MIGRATION_FAILED', '数据库升级失败，请先导出备份', e));
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () =>
      reject(new KeeperError('E_DB_FAILED', '打开本地数据库失败', request.error));
    request.onblocked = () => {
      // 有旧标签页未关闭；不 reject，等它关闭后继续
      console.warn('[aick] IDB upgrade blocked by another tab');
    };
  });

  return dbPromise;
}

export async function getDb(): Promise<IDBDatabase> {
  return openDb();
}

export async function closeDb(): Promise<void> {
  if (!dbPromise) return;
  const db = await dbPromise.catch(() => null);
  db?.close();
  dbPromise = null;
}

/** 测试/诊断用：读取 schema 实际版本 */
export async function actualDbVersion(): Promise<number> {
  const db = await openDb();
  return db.version;
}

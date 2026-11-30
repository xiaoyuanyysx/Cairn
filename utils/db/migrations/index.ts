/**
 * L1 · 迁移表（INTERFACES §4.5）
 * 规则：只能新增，不得修改历史版本函数。
 */
import { DB_VERSION } from '../schema';

export type MigrationFn = (db: IDBDatabase, tx: IDBTransaction, oldVersion: number) => void;

export const migrations: Record<number, MigrationFn> = {
  // v1 由 schema.ts 全量建表；后续版本在此追加
  /**
   * v2：新增 askLog（插件内 AI 提问记录）。
   *
   * createStores 只在 oldVersion < 1 时跑，老库升级拿不到新表，
   * 所以新 store 必须在这里显式建，索引名与 schema.ts 保持一致。
   */
  2: (db) => {
    if (db.objectStoreNames.contains('askLog')) return;
    const store = db.createObjectStore('askLog', { keyPath: 'id' });
    store.createIndex('byCreatedAt', 'createdAt', { unique: false });
  },
};

export const LATEST_VERSION = DB_VERSION;

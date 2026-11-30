/**
 * L1 · IndexedDB 低层帮助器
 * 只暴露 Promise 化的原子操作，不暴露 IDBRequest。
 */
export function reqAsPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IDB request failed'));
  });
}

export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IDB transaction aborted'));
  });
}

type Source = IDBObjectStore | IDBIndex;

export function getAll<T>(source: Source, query?: IDBValidKey | IDBKeyRange | null, count?: number): Promise<T[]> {
  return reqAsPromise(source.getAll(query ?? null, count) as IDBRequest<T[]>);
}

export function getAllKeys(source: Source, query?: IDBValidKey | IDBKeyRange | null): Promise<IDBValidKey[]> {
  return reqAsPromise(source.getAllKeys(query ?? undefined));
}

export function count(source: Source, query?: IDBValidKey | IDBKeyRange | null): Promise<number> {
  return reqAsPromise(source.count(query ?? undefined));
}

/** 遍历游标；fn 返回 false 时提前停止 */
export function cursorWalk<T>(
  source: Source,
  direction: IDBCursorDirection,
  fn: (value: T, key: IDBValidKey, cursor: IDBCursorWithValue) => boolean | void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = source.openCursor(null, direction);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve();
      let keep = true;
      try {
        keep = fn(cursor.value as T, cursor.primaryKey, cursor) !== false;
      } catch (e) {
        reject(e);
        return;
      }
      if (!keep) return resolve();
      cursor.continue();
    };
  });
}

/** 带范围/方向的游标遍历 */
export function cursorRange<T>(
  source: Source,
  range: IDBKeyRange | null,
  direction: IDBCursorDirection,
  fn: (value: T, key: IDBValidKey) => boolean | void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = source.openCursor(range, direction);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve();
      let keep = true;
      try {
        keep = fn(cursor.value as T, cursor.primaryKey) !== false;
      } catch (e) {
        reject(e);
        return;
      }
      if (!keep) return resolve();
      cursor.continue();
    };
  });
}

/** 按索引批量删除，返回删除条数 */
export async function deleteByIndex(store: IDBObjectStore, indexName: string, key: IDBValidKey): Promise<number> {
  const idx = store.index(indexName);
  const keys = await getAllKeys(idx, key);
  for (const k of keys) store.delete(k);
  return keys.length;
}

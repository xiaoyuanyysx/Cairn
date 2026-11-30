/**
 * ADR-03 的唯一例外：目录句柄的落库必须在 Dashboard / Options 里做。
 *
 * FileSystemDirectoryHandle 走 runtime.sendMessage 会被 JSON 序列化掉（变成 {}），
 * 所以句柄不能像其它数据那样交给 Background 写。这里只允许 UI 直写 `dirHandles`
 * 一个 store，其余 store 仍然遵守 ADR-01「单写者」。
 */
import { openDb } from '@/utils/db/open';
import type { DirHandleRecord } from '@/utils/shared/types';
import { isoNow, uuid } from '@/utils/shared/util';
import { KeeperError } from '@/utils/shared/errors';

export interface PickedHandleRef {
  handleKey: string;
  displayPath: string;
}

/**
 * 把用户刚选的目录句柄写进 IndexedDB，返回可传给 `export.dir.bind` 的引用。
 * 浏览器不暴露绝对路径，displayPath 用目录名（这本身就是隐私友好的选择）。
 */
export async function persistPickedHandle(handle: FileSystemDirectoryHandle): Promise<PickedHandleRef> {
  const handleKey = `fsa:${handle.name}:${uuid().slice(0, 8)}`;
  const record: DirHandleRecord = {
    key: handleKey,
    handle,
    displayPath: handle.name,
    channel: 'fsa',
    boundAt: isoNow(),
  };

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['dirHandles'], 'readwrite');
      tx.objectStore('dirHandles').put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (e) {
    // 写的是 IndexedDB 不是文件，别报成「写入文件失败」，否则用户完全对不上
    throw new KeeperError('E_DB_FAILED', '目录句柄保存失败，请重试', e);
  }

  return { handleKey, displayPath: handle.name };
}

/** 句柄的读权限是否还在（Chromium 的 queryPermission 不弹窗） */
export async function handlePermission(handle: FileSystemDirectoryHandle): Promise<'granted' | 'prompt' | 'denied'> {
  const fn = (handle as unknown as {
    queryPermission?: (d: { mode: string }) => Promise<'granted' | 'prompt' | 'denied'>;
  }).queryPermission;
  if (!fn) return 'prompt';
  try {
    return await fn.call(handle, { mode: 'readwrite' });
  } catch {
    return 'prompt';
  }
}

/** 重新弹授权（必须在用户手势内） */
export async function requestHandlePermission(
  handle: FileSystemDirectoryHandle,
): Promise<'granted' | 'prompt' | 'denied'> {
  const fn = (handle as unknown as {
    requestPermission?: (d: { mode: string }) => Promise<'granted' | 'prompt' | 'denied'>;
  }).requestPermission;
  if (!fn) return 'prompt';
  try {
    return await fn.call(handle, { mode: 'readwrite' });
  } catch {
    // 跨域 iframe（页面内小窗）里 FSA 会被策略拦掉，这不是用户拒绝，
    // 报成 denied 会给出错误提示，统一回 prompt，由界面引导去侧边栏授权。
    return 'prompt';
  }
}

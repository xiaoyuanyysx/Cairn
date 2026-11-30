/**
 * L1 · File System Access 通道（Chrome / Edge）
 *
 * ADR-03：句柄只能由 Dashboard/Options 的 showDirectoryPicker 创建并写入 dirHandles；
 * 本文件只负责「拿已存在的句柄干活」，永不创建句柄。
 * ADR-07：createWritable({keepExistingData:false}) + close() 即替换语义。
 */
import { KeeperError } from '@/utils/shared/errors';
import type { FsChannel, FsEntry, FsWriteResult } from './types';
import { mapIoError, splitPath } from './atomic';

type DirHandle = FileSystemDirectoryHandle;

interface FsaOptions {
  handle: DirHandle;
  displayPath: string;
}

async function dirOf(root: DirHandle, dirs: string[], create: boolean): Promise<DirHandle> {
  let cur = root;
  for (const d of dirs) {
    cur = await cur.getDirectoryHandle(d, { create });
  }
  return cur;
}

export class FsaChannel implements FsChannel {
  readonly kind = 'fsa' as const;
  readonly canVerify = true;
  private readonly root: DirHandle;
  private readonly path: string;

  constructor(opts: FsaOptions) {
    this.root = opts.handle;
    this.path = opts.displayPath;
  }

  displayPath(): string {
    return this.path;
  }

  async isAvailable(): Promise<boolean> {
    return typeof this.root?.getFileHandle === 'function';
  }

  async permission(): Promise<'granted' | 'prompt' | 'denied'> {
    try {
      const h = this.root as unknown as {
        queryPermission?: (o: { mode: 'readwrite' }) => Promise<PermissionState>;
      };
      if (!h.queryPermission) return 'granted';
      const state = await h.queryPermission({ mode: 'readwrite' });
      return state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'prompt';
    } catch {
      return 'prompt';
    }
  }

  private async requirePermission(): Promise<void> {
    const p = await this.permission();
    if (p !== 'granted') {
      throw new KeeperError('E_PERMISSION_DENIED', '目录权限已失效，请重新授权');
    }
  }

  async write(relPath: string, content: string): Promise<FsWriteResult> {
    await this.requirePermission();
    const { dirs, file } = splitPath(relPath);
    try {
      const dir = await dirOf(this.root, dirs, true);
      const fh = await dir.getFileHandle(file, { create: true });
      const writable = await fh.createWritable({ keepExistingData: false });
      await writable.write(content);
      await writable.close();
      return { bytes: new TextEncoder().encode(content).byteLength };
    } catch (e) {
      throw mapIoError(e);
    }
  }

  async read(relPath: string): Promise<string> {
    const { dirs, file } = splitPath(relPath);
    try {
      const dir = await dirOf(this.root, dirs, false);
      const fh = await dir.getFileHandle(file);
      const f = await fh.getFile();
      return await f.text();
    } catch (e) {
      if ((e as { name?: string })?.name === 'NotFoundError') {
        throw new KeeperError('E_NOT_FOUND', `文件不存在：${relPath}`);
      }
      throw mapIoError(e);
    }
  }

  async exists(relPath: string): Promise<boolean> {
    const { dirs, file } = splitPath(relPath);
    try {
      const dir = await dirOf(this.root, dirs, false);
      await dir.getFileHandle(file);
      return true;
    } catch (e) {
      // 只有「确实不存在」才返回 false；权限/IO 异常必须抛出，
      // 否则调用方会把「读不到」当成「被删了」，进而误删落盘记录。
      if ((e as { name?: string })?.name === 'NotFoundError') return false;
      throw mapIoError(e);
    }
  }

  async remove(relPath: string): Promise<void> {
    await this.requirePermission();
    const { dirs, file } = splitPath(relPath);
    try {
      const dir = await dirOf(this.root, dirs, false);
      await dir.removeEntry(file);
    } catch (e) {
      if ((e as { name?: string })?.name === 'NotFoundError') return;
      throw mapIoError(e);
    }
  }

  async list(dirRelPath: string): Promise<FsEntry[]> {
    const dirs = dirRelPath ? splitPath(dirRelPath).dirs.concat(splitPath(dirRelPath).file) : [];
    try {
      const dir = await dirOf(this.root, dirs, false);
      const out: FsEntry[] = [];
      // @ts-expect-error async iterator 在 lib.dom 的旧版本里未声明
      for await (const [name, handle] of dir.entries()) {
        out.push({ name: String(name), kind: handle.kind });
      }
      return out;
    } catch (e) {
      if ((e as { name?: string })?.name === 'NotFoundError') return [];
      throw mapIoError(e);
    }
  }
}

export function createFsaChannel(handle: DirHandle, displayPath: string): FsaChannel {
  return new FsaChannel({ handle, displayPath });
}

/** 判断当前文档上下文是否可以弹出目录选择器（只能在 Dashboard/Options 调） */
export function canPickDirectory(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

/** 必须在用户手势内调用 */
export async function pickDirectory(): Promise<DirHandle> {
  if (!canPickDirectory()) {
    throw new KeeperError('E_UNSUPPORTED_BROWSER', '当前浏览器不支持指定目录，将使用下载目录');
  }
  const picker = (window as unknown as {
    showDirectoryPicker: (o?: { mode?: 'read' | 'readwrite' }) => Promise<DirHandle>;
  }).showDirectoryPicker;
  return picker({ mode: 'readwrite' });
}

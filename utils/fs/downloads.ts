/**
 * L1 · Downloads 通道（Firefox 与不支持 FSA 的环境）
 *
 * 原子性：Chrome / Firefox 下载器自身先写临时文件（.crdownload / .part）再改名，
 * 因此 downloads 通道天然满足 ADR-07「不出现半截文件」，无需额外 rename。
 */
import { browser } from 'wxt/browser';
import type { FsChannel, FsEntry, FsWriteResult } from './types';
import { joinPath, mapIoError, utf8ToBase64 } from './atomic';
import { KeeperError } from '@/utils/shared/errors';

function mimeOf(path: string): string {
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.md')) return 'text/markdown';
  return 'application/octet-stream';
}

export class DownloadsChannel implements FsChannel {
  readonly kind = 'downloads' as const;
  /** 下载 API 无路径定位能力，exists() 恒 false，不能用来判「文件被删」 */
  readonly canVerify = false;
  private readonly subdir: string;
  private readonly path: string;

  constructor(subdir: string, displayPath: string) {
    this.subdir = subdir.replace(/^\/+|\/+$/g, '') || 'AI对话数据';
    this.path = displayPath || `下载/${this.subdir}`;
  }

  displayPath(): string {
    return this.path;
  }

  async isAvailable(): Promise<boolean> {
    return Boolean(browser.downloads?.download);
  }

  async permission(): Promise<'granted' | 'prompt' | 'denied'> {
    // downloads 无目录权限概念
    return 'granted';
  }

  async write(relPath: string, content: string): Promise<FsWriteResult> {
    try {
      const filename = joinPath(this.subdir, relPath);
      const dataUrl = `data:${mimeOf(relPath)};base64,${utf8ToBase64(content)}`;
      const id = await browser.downloads.download({
        url: dataUrl,
        filename,
        conflictAction: 'overwrite',
        saveAs: false,
      });
      if (typeof id !== 'number' || id < 0) throw new KeeperError('E_IO_FAILED', '下载任务创建失败');
      return { bytes: new TextEncoder().encode(content).byteLength };
    } catch (e) {
      throw mapIoError(e);
    }
  }

  async read(relPath: string): Promise<string> {
    throw new KeeperError(
      'E_UNSUPPORTED_BROWSER',
      '下载通道无法回读文件，请用「本地文档」页打开目录后阅读',
      { relPath },
    );
  }

  async exists(): Promise<boolean> {
    // downloads API 不提供存在性查询；一律返回 false，由 exportState 承担幂等
    return false;
  }

  async remove(relPath: string): Promise<void> {
    // 无路径定位能力，交由用户在下载目录自行管理
    void relPath;
  }

  async list(): Promise<FsEntry[]> {
    return [];
  }
}

export function createDownloadsChannel(subdir: string, displayPath = ''): DownloadsChannel {
  return new DownloadsChannel(subdir, displayPath);
}

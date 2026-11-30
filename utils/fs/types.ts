/**
 * L1 · FsChannel 契约（INTERFACES §6.1）
 * fs 层不认识 Conversation，只接受 { path, content }。
 */
import type { ExportChannel } from '@/utils/shared/types';

export interface FsWriteResult {
  bytes: number;
}

export interface FsEntry {
  name: string;
  kind: 'file' | 'directory';
}

export interface FsChannel {
  readonly kind: ExportChannel;
  /**
   * exists() 是否可信。
   * downloads 通道拿不到下载目录句柄，exists() 恒为 false — 不能用它判断文件是否被删，
   * 否则每次采集都会重复下载（破坏 contentHash 幂等）。
   */
  readonly canVerify: boolean;
  isAvailable(): Promise<boolean>;
  permission(): Promise<'granted' | 'prompt' | 'denied'>;
  /** 写入即替换；实现内部保证原子性（ADR-07） */
  write(relPath: string, content: string): Promise<FsWriteResult>;
  read(relPath: string): Promise<string>;
  exists(relPath: string): Promise<boolean>;
  remove(relPath: string): Promise<void>;
  list(dirRelPath: string): Promise<FsEntry[]>;
  /** 展示用根路径 */
  displayPath(): string;
}

export interface FsChannelFactory {
  create(cfg: {
    handleKey: string;
    displayPath: string;
    channel: ExportChannel;
    subdir: string;
  }): Promise<FsChannel>;
}

/**
 * L1 · FsChannel 工厂：按 settings.directory 选择实现
 */
import { KeeperError } from '@/utils/shared/errors';
import type { ExportChannel } from '@/utils/shared/types';
import { getDirHandle } from '@/utils/db/repos/exportState';
import type { FsChannel } from './types';
import { createFsaChannel } from './fsa';
import { createDownloadsChannel } from './downloads';

export * from './types';
export { canPickDirectory, pickDirectory } from './fsa';
export { assertSafeRelPath } from './atomic';

export interface FsConfig {
  handleKey: string;
  displayPath: string;
  channel: ExportChannel;
  subdir: string;
}

export async function createFsChannel(cfg: FsConfig): Promise<FsChannel> {
  if (cfg.channel === 'fsa') {
    if (!cfg.handleKey) throw new KeeperError('E_DIR_NOT_BOUND', '尚未选择保存目录');
    const rec = await getDirHandle(cfg.handleKey);
    if (!rec?.handle) throw new KeeperError('E_DIR_NOT_BOUND', '目录句柄已失效，请重新授权');
    return createFsaChannel(rec.handle as never, cfg.displayPath || rec.displayPath);
  }
  return createDownloadsChannel(cfg.subdir, cfg.displayPath);
}

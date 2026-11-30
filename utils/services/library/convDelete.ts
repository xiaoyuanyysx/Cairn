/**
 * L3 · 删除会话（库内记录 + 尽力删除磁盘 md）
 *
 * 被两处复用：`conv.delete`（文档库的批量删除）与 `docs.resolve`（文档体检的批删），
 * 放在一起是为了保证两条入口删的东西完全一致 —— 只删库不删文件会留下一堆孤儿 md。
 */
import { getSettings } from '@/utils/settings/store';
import { broadcast } from '@/utils/messaging/ports';
import { createFsChannel } from '@/utils/fs';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as attRepo from '@/utils/db/repos/attachments';
import * as assignRepo from '@/utils/db/repos/assignments';
import * as stateRepo from '@/utils/db/repos/exportState';
import * as searchRepo from '@/utils/db/repos/searchTerms';
import * as actionRepo from '@/utils/db/repos/actionItems';
import * as askRepo from '@/utils/db/repos/askLog';

export interface DeleteDocsResult {
  deleted: number;
  fileErrors: number;
}

/**
 * @param deleteFiles 是否同时删除磁盘上对应的 md。未绑定目录 / 权限失效时只删库，
 *                    文件错误数照实返回，由 UI 决定要不要提示。
 */
export async function deleteConversations(
  ids: string[],
  deleteFiles: boolean,
): Promise<DeleteDocsResult> {
  const unique = [...new Set(ids)].filter(Boolean);
  if (!unique.length) return { deleted: 0, fileErrors: 0 };

  let fileErrors = 0;
  if (deleteFiles) {
    const settings = await getSettings();
    try {
      const fs = await createFsChannel(settings.directory);
      for (const id of unique) {
        const st = await stateRepo.getExportState(id);
        if (!st?.filePath) continue;
        try {
          await fs.remove(st.filePath);
        } catch {
          fileErrors++;
        }
      }
    } catch {
      /* 未绑定目录时只删库 */
    }
  }

  const deleted = await convRepo.deleteMany(unique);
  await Promise.all([
    msgRepo.deleteByConv(unique),
    attRepo.deleteByConv(unique),
    assignRepo.deleteByConv(unique),
    stateRepo.deleteExportState(unique),
    searchRepo.deleteByConv(unique),
    actionRepo.deleteByConv(unique),
    // 本地问答文档被删了，指向它的「提问记录」也要消失，否则点开是空链接
    askRepo.removeByConv(unique),
  ]);
  await broadcast('evt.db.changed', { stores: ['conversations', 'messages', 'assignments'] });
  return { deleted, fileErrors };
}

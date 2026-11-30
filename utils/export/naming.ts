/**
 * L2 · 文件命名（INTERFACES §8.1）
 */
import type { Conversation } from '@/utils/shared/types';
import { SITE_TABLE } from '@/utils/shared/constants';
import { dateTimeMinute, sanitizeFileName, toDateOnly } from '@/utils/shared/util';

export function sanitizeTitle(raw: string, maxLen: number): string {
  return sanitizeFileName(raw, maxLen);
}

export function siteFolderName(site: Conversation['site']): string {
  return SITE_TABLE[site]?.folder ?? site;
}

/**
 * 最后对话时间 → `2025-11-20 10-30`（文件名里不能有冒号）。
 *
 * 只有日期（侧边栏一般只给「昨天 / 11月20日」）时文件名就只带日期：
 * 拿 `new Date('2025-11-20')` 去格式化会按 UTC 解析，东八区会变成 08:00，
 * 文件名里凭空多出一个并不存在的时间。
 */
function fileStamp(conv: Conversation): string {
  const raw = conv.lastMessageAt || conv.capturedAt;
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const text = dateTimeMinute(raw);
  return text ? text.replace(/:/g, '-').replace(' ', '_') : '';
}

/**
 * `${标题}_${yyyy-mm-dd}_${hh-mm}.md`
 *
 * 用「对话标题 + 最后对话时间」做文件名：时间精确到分钟，同一标题多次会话也不会互相覆盖；
 * remoteId 不再进文件名（太丑且对用户无意义），冲突时由 withConflictSuffix 兜底。
 */
export function buildFileName(conv: Conversation): string {
  const title = sanitizeTitle(conv.title, 40);
  const stamp = fileStamp(conv) || toDateOnly(conv.capturedAt) || '0000-00-00';
  return `${title}_${stamp}.md`.replace(/\s+/g, ' ').trim();
}

/** 相对用户目录的路径：`DeepSeek/标题_2025-11-20_10-30.md` */
export function convRelPath(conv: Conversation): string {
  return `${siteFolderName(conv.site)}/${buildFileName(conv)}`;
}

/** 文件名冲突（极罕见）时追加 -2 / -3 */
export function withConflictSuffix(relPath: string, n: number): string {
  if (n <= 1) return relPath;
  return relPath.replace(/\.md$/, `-${n}.md`);
}

export const INDEX_DIR = '_index';
export const MANIFEST_FILE = `${INDEX_DIR}/manifest.json`;
export const ACCOUNTS_FILE = `${INDEX_DIR}/accounts.json`;

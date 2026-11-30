/**
 * L3 · 文档体检（内容分析页的「残缺 / 重复」卡片）
 *
 * 口径：
 *  - 一篇 md 文档 = 一条会话（`exportState.filePath` 是它落盘后的位置）。
 *  - 残缺：正文字数 ≤ 100。这种文档基本只剩标题和一句开场白，留在库里只会污染检索。
 *  - 重复：三种来源，按优先级只归入第一组，避免同一篇被列两次
 *      1. `identical`  内容哈希一致（同一条对话被采了两次 / 换了账号）
 *      2. `sameTitle`  同站点 + 归一化标题一致（去掉「（1）」「- 副本」这类后缀）
 *      3. `parentChild` 标题是前缀，且短的那篇的消息是长的那篇的前缀（同一对话被拆成两篇）
 *
 * 「保留」是用户的显式决定，写进 derivedCache（`docReview:<convId>`），
 * 之后体检直接跳过这些文档 —— 否则用户每刷新一次就要重新面对同一批提示。
 */
import type { Conversation, SiteKey } from '@/utils/shared/types';
import type { DocDuplicateGroup, DocIssueDoc, DocIssueReport } from '@/utils/shared/api-types';
import { isoNow } from '@/utils/shared/util';
import * as convRepo from '@/utils/db/repos/conversations';
import * as msgRepo from '@/utils/db/repos/messages';
import * as stateRepo from '@/utils/db/repos/exportState';
import * as cacheRepo from '@/utils/db/repos/derivedCache';

/** 残缺阈值：字数不超过这个值就算「只剩壳」 */
export const INCOMPLETE_CHARS = 100;

const REPORT_KEY = 'docIssues';
const REPORT_KIND = 'docIssues';
const REPORT_VERSION = 1;
const REPORT_TTL_MS = 5 * 60_000;
const REVIEW_KIND = 'docReview';

/** 母子关系最多做多少次「消息前缀」实校验（超出后剩下的候选按不确定处理，不误报） */
const PAIR_VERIFY_BUDGET = 60;
/** 同站点内每个标题只和后面 6 个候选比一次，避免 O(n²) */
const PAIR_NEIGHBOR_WINDOW = 6;

function reviewKey(convId: string): string {
  return `${REVIEW_KIND}:${convId}`;
}

/**
 * 标题归一化：大小写、空白、结尾的「（1）/ - 副本 / 复制 / 续」都去掉。
 * 只用于比较，不改变展示用的原标题。
 */
export function normalizeDocTitle(title: string): string {
  return (title ?? '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（(]\s*\d+\s*[)）]$/g, '')
    .replace(/(?:[-–—]\s*)?(?:副本|复制|拷贝|copy|续写|续篇|续)$/gi, '')
    .replace(/[·•.,，。:：;；!！?？'"“”‘’\\/|_\-[\]【】()（）~]+/g, '');
}

/** 正文归一化：只比前 240 字，避免超长回答把比对拖慢 */
function normalizeText(text: string): string {
  return (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

/**
 * 「新对话」「未命名」这类通用标题在库里到处都是，
 * 光按标题判重会把几百条不相干的会话凑成一组，必须排除。
 */
const GENERIC_TITLES = new Set([
  '新对话',
  '新的对话',
  '新建对话',
  '新聊天',
  '未命名',
  '未命名对话',
  '无标题',
  'untitled',
  'newchat',
  'hello',
  '你好',
]);

export async function keptDocIds(): Promise<Set<string>> {
  const rows = await cacheRepo.listByKind(REVIEW_KIND);
  const out = new Set<string>();
  for (const r of rows) {
    const v = r.value as { status?: string } | null;
    if (v?.status === 'kept') out.add(String(r.key).slice(REVIEW_KIND.length + 1));
  }
  return out;
}

/** 用户选择「保留」：不删任何东西，只是以后体检不再报它 */
export async function keepDocs(ids: string[]): Promise<number> {
  const unique = [...new Set(ids)].filter(Boolean);
  for (const id of unique) {
    await cacheRepo.put(reviewKey(id), REVIEW_KIND, { status: 'kept', at: isoNow() }, 1);
  }
  await cacheRepo.remove(REPORT_KEY);
  return unique.length;
}

/** 文档被删 / 被保留后，下一次进页面必须重新算 */
export async function invalidateDocReport(): Promise<void> {
  await cacheRepo.remove(REPORT_KEY);
}

/**
 * 清掉所有「保留」决定：误点保留后能把文档放回体检范围。
 * 返回被清掉的篇数。
 */
export async function clearKeepMarks(): Promise<number> {
  const cleared = await cacheRepo.removeByKind(REVIEW_KIND);
  await invalidateDocReport();
  return cleared;
}

function toDoc(
  conv: Conversation,
  filePath: string | undefined,
  reason: string,
  role?: DocIssueDoc['role'],
): DocIssueDoc {
  return {
    id: conv.id,
    title: conv.title || '(无标题)',
    site: conv.site,
    charCount: conv.charCount,
    messageCount: conv.messageCount,
    lastMessageAt: conv.lastMessageAt,
    exported: Boolean(filePath),
    ...(filePath ? { filePath } : {}),
    ...(role ? { role } : {}),
    reason,
  };
}

/** 短的那篇的消息序列是不是长的那篇的前缀（角色 + 前 240 字都比） */
async function isContentPrefix(shortId: string, longId: string): Promise<boolean> {
  const [shortMsgs, longMsgs] = await Promise.all([
    msgRepo.listByConv(shortId),
    msgRepo.listByConv(longId),
  ]);
  if (!shortMsgs.length || shortMsgs.length > longMsgs.length) return false;
  const n = Math.min(3, shortMsgs.length);
  for (let i = 0; i < n; i++) {
    const a = shortMsgs[i]!;
    const b = longMsgs[i]!;
    if (!b || a.role !== b.role) return false;
    if (normalizeText(a.content) !== normalizeText(b.content)) return false;
  }
  return true;
}

function byCharCountDesc(a: Conversation, b: Conversation): number {
  return b.charCount - a.charCount;
}

export async function auditDocuments(
  opts: { threshold?: number; refresh?: boolean } = {},
): Promise<DocIssueReport> {
  const threshold = Math.max(0, Math.min(10_000, Math.round(opts.threshold ?? INCOMPLETE_CHARS)));

  if (!opts.refresh) {
    const hit = await cacheRepo.getFresh<DocIssueReport>(REPORT_KEY, REPORT_VERSION, REPORT_TTL_MS);
    if (hit && hit.threshold === threshold) return { ...hit, cached: true };
  }

  const [convs, states, kept] = await Promise.all([
    convRepo.listAll(),
    stateRepo.listExportStates(),
    keptDocIds(),
  ]);
  const pathById = new Map(states.map((s) => [s.convId, s.filePath]));
  const scoped = convs.filter((c) => !kept.has(c.id));

  // ── 残缺 ──
  const incomplete = scoped
    .filter((c) => c.charCount <= threshold)
    .sort((a, b) => a.charCount - b.charCount || b.lastMessageAt.localeCompare(a.lastMessageAt))
    .map((c) =>
      toDoc(c, pathById.get(c.id), `仅 ${c.charCount} 字（阈值 ${threshold}）`),
    );

  // ── 重复 ──
  const groups: DocDuplicateGroup[] = [];
  /** 已经进过某一组的文档：一组只报一次，避免同一篇被列三遍 */
  const grouped = new Set<string>();

  const byHash = new Map<string, Conversation[]>();
  for (const c of scoped) {
    if (!c.contentHash) continue;
    const list = byHash.get(c.contentHash) ?? [];
    list.push(c);
    byHash.set(c.contentHash, list);
  }
  for (const [hash, list] of byHash) {
    if (list.length < 2) continue;
    const ordered = [...list].sort(byCharCountDesc);
    groups.push({
      key: `hash:${hash.slice(0, 12)}`,
      kind: 'identical',
      label: `内容完全一致 · ${ordered.length} 篇（留 1 篇就够）`,
      items: ordered.map((c, i) =>
        toDoc(c, pathById.get(c.id), '与其他文档内容完全一致', i === 0 ? '母' : '重复'),
      ),
    });
    ordered.forEach((c) => grouped.add(c.id));
  }

  const byTitle = new Map<string, Conversation[]>();
  for (const c of scoped) {
    if (grouped.has(c.id)) continue;
    const norm = normalizeDocTitle(c.title);
    if (norm.length < 2 || GENERIC_TITLES.has(norm)) continue;
    const key = `${c.site}:${norm}`;
    const list = byTitle.get(key) ?? [];
    list.push(c);
    byTitle.set(key, list);
  }

  /** 首条提问文本：标题撞车时用它确认「真的是同一段对话」 */
  const firstTextCache = new Map<string, string>();
  async function firstTextOf(convId: string): Promise<string> {
    const hit = firstTextCache.get(convId);
    if (hit !== undefined) return hit;
    const msg = await msgRepo.firstUserMessage(convId);
    const text = normalizeText(msg?.content ?? '');
    firstTextCache.set(convId, text);
    return text;
  }

  for (const [key, list] of byTitle) {
    if (list.length < 2) continue;
    // 只按标题判重会把「同名但内容完全不同」的会话也标成重复（例如两篇都叫某模板标题），
    // 所以要求首条提问一致
    const texts = await Promise.all(list.map((c) => firstTextOf(c.id)));
    const head = texts[0];
    if (!head || texts.some((t) => !t || t !== head)) continue;
    const ordered = [...list].sort(byCharCountDesc);
    groups.push({
      key: `title:${key}`,
      kind: 'sameTitle',
      label: `标题与首问都相同 · ${ordered.length} 篇（同一对话的多个副本）`,
      items: ordered.map((c, i) =>
        toDoc(c, pathById.get(c.id), '与其他文档标题、首问都相同', i === 0 ? '母' : '重复'),
      ),
    });
    ordered.forEach((c) => grouped.add(c.id));
  }

  // 母子：同站点 + 标题前缀 → 再用消息前缀实校验
  const bySite = new Map<SiteKey, Conversation[]>();
  for (const c of scoped) {
    if (grouped.has(c.id)) continue;
    const norm = normalizeDocTitle(c.title);
    if (norm.length < 6 || GENERIC_TITLES.has(norm)) continue;
    const list = bySite.get(c.site) ?? [];
    list.push(c);
    bySite.set(c.site, list);
  }

  let budget = PAIR_VERIFY_BUDGET;
  for (const list of bySite.values()) {
    const sorted = [...list].sort((a, b) =>
      normalizeDocTitle(a.title).localeCompare(normalizeDocTitle(b.title)),
    );
    for (let i = 0; i < sorted.length && budget > 0; i++) {
      const parentTitle = sorted[i]!;
      if (grouped.has(parentTitle.id)) continue;
      const normA = normalizeDocTitle(parentTitle.title);
      for (let j = i + 1; j < sorted.length && j <= i + PAIR_NEIGHBOR_WINDOW && budget > 0; j++) {
        const other = sorted[j]!;
        if (grouped.has(other.id)) continue;
        const normB = normalizeDocTitle(other.title);
        if (normB === normA || !normB.startsWith(normA)) continue;

        const short = parentTitle.charCount <= other.charCount ? parentTitle : other;
        const long = short === parentTitle ? other : parentTitle;
        if (short.charCount >= long.charCount) continue;

        budget--;
        if (!(await isContentPrefix(short.id, long.id))) continue;

        groups.push({
          key: `pc:${short.id}:${long.id}`,
          kind: 'parentChild',
          label: '母子文档：一篇的内容被另一篇完整包含',
          items: [
            toDoc(long, pathById.get(long.id), '内容包含另一篇（母）', '母'),
            toDoc(short, pathById.get(short.id), '内容被另一篇包含（子）', '子'),
          ],
        });
        grouped.add(short.id);
        grouped.add(long.id);
      }
    }
  }

  // 重复组按「篇数多的在前」排列，方便先处理大块
  groups.sort((a, b) => b.items.length - a.items.length);

  const report: DocIssueReport = {
    threshold,
    scanned: scoped.length,
    analyzedAt: isoNow(),
    cached: false,
    incomplete,
    duplicateGroups: groups,
    incompleteCount: incomplete.length,
    duplicateCount: grouped.size,
    keptCount: kept.size,
  };

  await cacheRepo.put(REPORT_KEY, REPORT_KIND, report, REPORT_VERSION);
  return report;
}

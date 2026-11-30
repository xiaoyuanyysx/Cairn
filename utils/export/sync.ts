/**
 * L2 · 磁盘 ↔ 索引 同步所需的纯工具
 *
 * 「本地文档库」列的是 IndexedDB 里的会话，磁盘上的是 Markdown 文件；
 * 两边会漂移（用户手删文件、换目录、改名、删库保文件……）。
 * 这里只放可单测的纯逻辑：扫目录、解析 front matter。
 */
import type { FsChannel } from '@/utils/fs/types';
import { INDEX_DIR } from './naming';

export interface FrontMatterInfo {
  site?: string;
  remoteId?: string;
  title?: string;
  /** 以下字段只在「从磁盘恢复库」时用得上：换电脑后 IndexedDB 是空的，文件是唯一真相 */
  siteName?: string;
  account?: string;
  url?: string;
  model?: string;
  createdAt?: string;
  lastMessageAt?: string;
  messageCount?: number;
  charCount?: number;
  adapterVersion?: number;
  snapshot?: boolean;
  recovered?: boolean;
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  return v;
}

/** 只认我们写出的那几行；解析失败一律返回空对象，不抛错 */
export function parseFrontMatter(text: string): FrontMatterInfo {
  return pickCore(parseFrontMatterFull(text));
}

/**
 * 完整版 front matter 解析。
 *
 * 同步核对只需要 site / remote_id，但「换电脑后用旧文件夹恢复库」要把整条会话
 * 重建出来 —— 那时候文件是唯一真相，标题、账号、模型、时间、条数都得读到。
 */
export function parseFrontMatterFull(text: string): FrontMatterInfo {
  if (!text.startsWith('---')) return {};
  const end = text.indexOf('\n---', 3);
  if (end < 0) return {};
  const block = text.slice(3, end);
  const out: FrontMatterInfo = {};
  for (const line of block.split(/\r?\n/)) {
    const m = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const value = unquote(m[2] ?? '');
    if (key === 'site') out.site = value;
    else if (key === 'remote_id') out.remoteId = value;
    else if (key === 'title') out.title = value;
    else if (key === 'site_name') out.siteName = value;
    else if (key === 'account') out.account = value;
    else if (key === 'url') out.url = value;
    else if (key === 'model') out.model = value;
    else if (key === 'created_at') out.createdAt = value;
    else if (key === 'last_message_at') out.lastMessageAt = value;
    else if (key === 'message_count') out.messageCount = toInt(value);
    else if (key === 'char_count') out.charCount = toInt(value);
    else if (key === 'adapter_version') out.adapterVersion = toInt(value);
    else if (key === 'snapshot') out.snapshot = value === 'true';
    else if (key === 'recovered') out.recovered = value === 'true';
  }
  return out;
}

/** 同步核对只关心这三项：保持旧接口的返回形状，避免调用方被新字段干扰 */
function pickCore(info: FrontMatterInfo): FrontMatterInfo {
  const out: FrontMatterInfo = {};
  if (info.site !== undefined) out.site = info.site;
  if (info.remoteId !== undefined) out.remoteId = info.remoteId;
  if (info.title !== undefined) out.title = info.title;
  return out;
}

function toInt(raw: string): number | undefined {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : undefined;
}

/** `site:remoteId` — 跨账号的唯一键（remoteId 在站内唯一） */
export function remoteKey(site: string, remoteId: string): string {
  return `${site}:${remoteId}`;
}

/* ──────────────────── 从 Markdown 文件还原会话 ──────────────────── */

export interface ParsedTurn {
  role: 'user' | 'assistant';
  content: string;
  createdAt?: string;
}

/** `### Q1 · 2026-11-25 14:07` */
const Q_HEADER = /^###\s*Q\d+(?:\s*·\s*(.+))?$/;
/** 单独一行的加粗小标题：`**我**` / `**DeepSeek R1**` / `**附件**` */
const ROLE_LINE = /^\*\*([^*]{1,24})\*\*$/;

/** `2026-11-25 14:07` → ISO；解析不出来就当没有时间 */
function parseWhen(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = /(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(raw.trim());
  if (!m) return undefined;
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    m[4] ? Number(m[4]) : 0,
    m[5] ? Number(m[5]) : 0,
  );
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** 写文件时把内容里的 `---` 转义成了 `\-\-\-`，读回来要还原 */
function unescapeSeparators(text: string): string {
  return text
    .split('\n')
    .map((l) => (l.trim() === '\\-\\-\\-' ? '---' : l))
    .join('\n');
}

/** 去掉标题 / 平台摘要 / 快照横幅这类「不是消息正文」的行 */
function isDocHeaderLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (/^#\s+/.test(t)) return true;
  if (/^>\s*\*\*平台\*\*/.test(t)) return true;
  if (/^>\s*⚠️/.test(t)) return true;
  return false;
}

function cleanSection(lines: string[]): string {
  const kept = lines.map((l) => (l.trim() === '---' ? '' : l));
  return unescapeSeparators(kept.join('\n')).replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 把导出的 Markdown 正文还原成消息序列。
 *
 * 格式（见 renderMarkdown）：
 *   ### Q1 · 时间 / **我** / 提问 / **DeepSeek R1** / 回答 / --- / ### Q2 …
 *
 * 站点/版本差异只影响「助手那一行的名字」，所以这里不写死任何一个站点名：
 * 凡是「单独一行的加粗短标题」都当作角色分界，连续同角色则合并（回答里
 * 自带 `**注意**` 小标题时不会被拆成两条）。
 */
export function parseConversationBody(text: string): ParsedTurn[] {
  const bodyStart = text.startsWith('---') ? text.indexOf('\n---', 3) : -1;
  const body = bodyStart >= 0 ? text.slice(bodyStart + 4) : text;
  const lines = body.split(/\r?\n/);

  const firstQ = lines.findIndex((l) => Q_HEADER.test(l.trim()));
  const segments: ParsedTurn[] = [];

  if (firstQ < 0) {
    // 没有问答结构（页面文本快照 / 老版本文件）：整段作为一条助手消息，
    // 至少内容不丢 —— 比「恢复后一片空白」强
    const content = cleanSection(lines.filter((l) => !isDocHeaderLine(l)));
    return content ? [{ role: 'assistant', content }] : [];
  }

  type Draft = { role: 'user' | 'assistant'; buf: string[] };
  let current: Draft | null = null;
  /** 当前这一轮的提问时间（`### Q1 · 2026-11-25 14:07`），同一轮里的问和答共用 */
  let turnWhen: string | undefined;
  const flush = () => {
    if (!current) return;
    const content = cleanSection(current.buf);
    if (content) {
      segments.push({
        role: current.role,
        content,
        ...(turnWhen ? { createdAt: turnWhen } : {}),
      });
    }
    current = null;
  };

  for (let i = firstQ; i < lines.length; i++) {
    const line = lines[i]!;
    const q = Q_HEADER.exec(line.trim());
    if (q) {
      flush();
      // 轮次标题只说明「这里换了一轮」，角色由下面的 `**我**` 决定
      turnWhen = parseWhen(q[1]);
      current = { role: 'user', buf: [] };
      continue;
    }
    const role = ROLE_LINE.exec(line.trim());
    if (role) {
      const name = role[1]!.trim();
      if (name !== '附件') {
        const nextRole: 'user' | 'assistant' = name === '我' || name === '你' ? 'user' : 'assistant';
        flush();
        current = { role: nextRole, buf: [] };
        continue;
      }
    }
    current?.buf.push(line);
  }
  flush();

  // 连续同角色合并：条数比真实消息少一点没关系，别把一句回答拆成十几条
  const merged: ParsedTurn[] = [];
  for (const seg of segments) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === seg.role) {
      prev.content = `${prev.content}\n\n${seg.content}`.trim();
      if (!prev.createdAt && seg.createdAt) prev.createdAt = seg.createdAt;
      continue;
    }
    merged.push({ ...seg });
  }
  return merged;
}

export interface WalkOptions {
  dir?: string;
  maxFiles?: number;
  maxDepth?: number;
}

/**
 * 递归收集根目录下的 .md 文件（相对路径，正斜杠）。
 * 跳过 `_index`（manifest/accounts）与点目录；失败的分支直接忽略，避免整次同步失败。
 */
export async function walkMarkdownFiles(
  fs: FsChannel,
  opts: WalkOptions = {},
): Promise<string[]> {
  const maxFiles = opts.maxFiles ?? 5000;
  const maxDepth = opts.maxDepth ?? 4;
  const out: string[] = [];

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (out.length >= maxFiles || depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.list(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= maxFiles) return;
      const p = dir ? `${dir}/${e.name}` : e.name;
      if (e.kind === 'directory') {
        if (e.name === INDEX_DIR || e.name.startsWith('.')) continue;
        await walk(p, depth + 1);
      } else if (/\.md$/i.test(e.name)) {
        out.push(p);
      }
    }
  };

  await walk(opts.dir ?? '', 0);
  return out;
}

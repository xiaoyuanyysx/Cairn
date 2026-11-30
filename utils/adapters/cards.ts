/**
 * L2 · 文件卡片识别（站点无关）
 *
 * 千问/豆包这类站点会把「生成的文件」渲染成卡片：卡片本身带
 * `data-message-id`（与所属助手消息同 id）、`data-card-type="office_card"`、
 * `data-qianwen-card` 等标记。卡片里没有可读正文，只有文件名 + 大小，
 * 于是两种坏结果：
 *   1. 卡片被当成「消息容器」→ 整段助手正文丢失；
 *   2. 卡片被当成两条消息（同一个 data-message-id）→ 互相覆盖。
 *
 * 这里把「卡片 → 文件信息」的提取单独收口，dom.ts（正文占位）与
 * heuristic.ts（附件列表）共用，避免两处规则漂移。
 */
import { withExtension } from './naming';

/**
 * 卡片来源：
 *  - `result`：AI 生成的结果（千问 office_card 这类），属于**助手**；
 *  - `upload`：用户上传的附件，属于**用户**。
 *
 * 必须分清，否则「AI 生成的文件」会按 DOM 位置被算到用户那条消息下面。
 */
export type FileCardKind = 'result' | 'upload';

export interface FileCardInfo {
  /** 展示用文件名（尽量带扩展名） */
  name: string;
  mime?: string;
  size?: number;
  /** 卡片副标题（"创建于 11-20 14:28・5KB"），只用于诊断 */
  meta?: string;
  /** 默认按 upload 处理（保守：宁可少算助手，也不把用户附件吞掉） */
  kind: FileCardKind;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  py: 'text/x-python',
  js: 'text/javascript',
  ts: 'text/typescript',
  html: 'text/html',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** 卡片外框选择器（顺序 = 由最可信到最宽松） */
export const FILE_CARD_SELECTORS = [
  '[data-qianwen-card]',
  '[data-card-type]',
  '[data-file-name]',
  '[class*="office-card"]',
  '[class*="officeCard"]',
  '[class*="file-card"]',
  '[class*="fileCard"]',
  '[class*="file_item"]',
  '[class*="attachment-card"]',
  '[class*="attach-card"]',
];

const TITLE_SELECTORS = [
  '[data-file-name]',
  '[class*="fileName"]',
  '[class*="file-name"]',
  // Kimi：`.file-card-info-name`（既不是 fileName 也不是 name-*，老规则会退回读
  // 图标 img 的 alt="docx"，最后整份附件就叫「docx」）
  '[class*="info-name"]',
  '[class*="title-"]',
  '[class*="title_"]',
  '[class*="name-"]',
  '[title]',
  'a[download]',
];

const DESC_SELECTORS = ['[class*="desc"]', '[class*="subtitle"]', '[class*="meta"]', '[class*="size"]'];

/** 卡片上单独显示格式的那个小标签（Kimi 的 `.file-ext` 写着 DOCX） */
const EXT_SELECTORS = ['[class*="file-ext"]', '[class*="fileExt"]', '[class*="ext-name"]'];

/** 伪 mime：卡片类型标记，不是真的 Content-Type */
const FAKE_MIME = /^(office_card|result_card|card|office)$/i;

function textOfEl(el: Element | null | undefined): string {
  if (!el) return '';
  const raw = (el as HTMLElement).textContent ?? '';
  return raw.replace(/\s+/g, ' ').trim();
}

function firstMatch(root: ParentNode, selectors: string[]): Element | null {
  for (const sel of selectors) {
    try {
      const el = root.querySelector(sel);
      if (el) return el;
    } catch {
      /* 无效选择器忽略 */
    }
  }
  return null;
}

function classNameOf(el: Element): string {
  const c = (el as HTMLElement).className;
  return typeof c === 'string' ? c : '';
}

/** 是不是「文件/结果卡片」这类内容块（不是消息容器） */
export function isFileCard(el: Element | null | undefined): boolean {
  if (!el || el.nodeType !== 1) return false;
  if (el.hasAttribute('data-qianwen-card')) return true;
  if (el.hasAttribute('data-card-type')) return true;
  if (el.getAttribute('data-c') === 'result_card') return true;
  if (el.hasAttribute('data-file-name')) return true;
  return /(office|file|attach)[-_]?card/i.test(classNameOf(el));
}

/**
 * 是否「AI 生成的结果卡片」。
 *
 * 只认站点明确的结果型标记（千问的 `data-qianwen-card` / `data-card-type` /
 * `data-c="result_card"`），**不认** `[class*="file-card"]`——那既可能是用户
 * 上传的附件，也可能只是普通文件展示。宁可判成 upload，也不要把用户的东西
 * 挪到助手下面。
 */
export function isResultCard(el: Element | null | undefined): boolean {
  if (!el || el.nodeType !== 1) return false;
  if (el.hasAttribute('data-qianwen-card')) return true;
  if (el.hasAttribute('data-card-type')) return true;
  if (el.getAttribute('data-c') === 'result_card') return true;
  return /(office|result)[-_]?card/i.test(classNameOf(el));
}

function parseSize(s: string): number | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)\b/i.exec(s);
  if (!m) return undefined;
  const unit = (m[2] ?? 'B').toUpperCase();
  const mult: Record<string, number> = { B: 1, KB: 1024, MB: 1024 * 1024, GB: 1024 * 1024 * 1024 };
  return Math.round(Number(m[1]) * (mult[unit] ?? 1));
}

function parseExtra(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val;
    return out;
  } catch {
    return {};
  }
}

function mimeByName(name: string): string | undefined {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext];
}

/** 可信的扩展名（卡片上的 format 字段偶尔是 pyc/office_card 这类内部值，不能直接当后缀） */
const KNOWN_EXT = /^(txt|md|markdown|py|js|ts|tsx|jsx|json|csv|pdf|doc|docx|xls|xlsx|ppt|pptx|html|htm|css|java|go|rs|sql|sh|zip|png|jpg|jpeg|gif|svg|yaml|yml|xml)$/i;

/** 从一张卡片里读文件信息；读不出名字就返回 null（交给图片/链接兜底） */
export function fileCardOf(card: Element): FileCardInfo | null {
  const extra = parseExtra(card.getAttribute('data-exposure-extra'));
  const title = textOfEl(firstMatch(card, TITLE_SELECTORS)) || card.getAttribute('data-file-name') || '';
  const desc = textOfEl(firstMatch(card, DESC_SELECTORS));

  let name = title;
  if (!name) {
    // 只信任「有意义的 alt」，logo/icon 这类装饰图不算附件
    const alt = card.querySelector('img[alt]')?.getAttribute('alt')?.trim() ?? '';
    if (alt && !/^(logo|icon|avatar|image|图片|图标)$/i.test(alt)) name = alt;
  }
  if (!name || name.length > 160) return null;

  // 卡片上的 format（py / txt / docx）补进文件名，导出的 md 里能看出文件类型；
  // 只认常见扩展名，避免出现 xxx.pyc / xxx.office_card 这种内部值
  const fmtRaw = extra.format || extra.ext || textOfEl(firstMatch(card, EXT_SELECTORS));
  const fmt = fmtRaw.toLowerCase().replace(/^\./, '');
  if (!/\.[A-Za-z0-9]{1,5}$/.test(name) && KNOWN_EXT.test(fmt)) {
    name = `${name}.${fmt}`;
  }

  const mimeRaw = (extra.mime_type || '').toLowerCase();
  const mime = mimeRaw && !FAKE_MIME.test(mimeRaw) ? mimeRaw : mimeByName(name);
  const size = parseSize(desc) ?? parseSize(textOfEl(card));

  return {
    name,
    ...(mime ? { mime } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(desc ? { meta: desc } : {}),
    kind: isResultCard(card) ? 'result' : 'upload',
  };
}

export interface FileCardEntry {
  info: FileCardInfo;
  /** 卡片节点：调用方要按 DOM 顺序排附件时用 */
  node: Element;
}

/**
 * 在一段正文里找出所有文件卡片（同名同大小视为同一张，避免嵌套重复计数）。
 * `kind` 传了就只返回这一类；`accept` 用于按 DOM 位置等额外条件筛选。
 */
export function findFileCardEntries(
  root: ParentNode,
  limit = 8,
  kind?: FileCardKind,
  accept?: (el: Element) => boolean,
): FileCardEntry[] {
  const els: Element[] = [];
  const seen = new Set<Element>();
  for (const sel of FILE_CARD_SELECTORS) {
    let found: Element[] = [];
    try {
      found = Array.from(root.querySelectorAll(sel));
    } catch {
      continue;
    }
    for (const el of found) {
      if (seen.has(el)) continue;
      seen.add(el);
      els.push(el);
    }
  }
  if (!els.length) return [];

  // 卡片内部还常有一层同名类（office-card-optimized / file-card-body）：
  // 只保留最外层，否则同一张卡会被数两次
  const top = els.filter((el) => !els.some((other) => other !== el && other.contains(el)));

  const out: FileCardEntry[] = [];
  const keys = new Set<string>();
  for (const el of top) {
    if (out.length >= limit) break;
    if (accept && !accept(el)) continue;
    const info = fileCardOf(el);
    if (!info) continue;
    if (kind && info.kind !== kind) continue;
    const key = `${info.name}|${info.size ?? ''}`;
    if (keys.has(key)) continue;
    keys.add(key);
    out.push({ info, node: el });
  }
  return out;
}

export function findFileCards(
  root: ParentNode,
  limit = 8,
  kind?: FileCardKind,
  accept?: (el: Element) => boolean,
): FileCardInfo[] {
  return findFileCardEntries(root, limit, kind, accept).map((e) => e.info);
}

/**
 * 卡片 → 正文占位（避免文件名/时间被拼成一段糊在正文里）。
 *
 * 名字一定带出来：卡片上有 `data-file-name` / `.file-card-info-name` 时就是真文件名，
 * 只有图标 alt（`docx`）这种读不到名字的情况，才退化成「（资料）」。
 */
export function fileCardPlaceholder(info: FileCardInfo): string {
  const size = info.size ? `（${humanSize(info.size)}）` : '';
  const name = withExtension(info.name, info.mime);
  if (!name || /^(docx?|pdf|xlsx?|pptx?|txt|csv|md|zip|py|js|ts|json|html)$/i.test(name)) {
    return `[资料]${size}`;
  }
  return `[资料] ${name}${size}`;
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

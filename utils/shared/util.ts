/**
 * L0 · 纯工具函数（hash / 时间 / 文本）
 * 不依赖任何 browser / DOM API，可在 Vitest 里裸跑。
 */
import { KeeperError } from './errors';

/* ──────────────────────────── hash ──────────────────────────── */

const encoder = new TextEncoder();

export async function sha256Hex(input: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new KeeperError('E_INTERNAL', '当前环境不支持 WebCrypto');
  const digest = await subtle.digest('SHA-256', encoder.encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 取 sha256 前 n 位，用于短 ID */
export async function shortHash(input: string, n = 12): Promise<string> {
  return (await sha256Hex(input)).slice(0, n);
}

/**
 * 同步短哈希（FNV-1a 两轮混合 → base36）。
 *
 * 存在的唯一理由：DOM 遍历里「同步循环」需要给一行算个临时 key（侧边栏兜底 id、
 * 内容指纹），而 `shortHash` 是 async 的 —— 在同步代码里直接拼接会得到
 * `[object Promise]`：所有行都变成同一个 key，被去重成一条。
 * 这里不追求密码学强度，只要求「同输入同输出、不同输入几乎不同」。
 */
export function quickHash(input: string, n = 10): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(36)}${b.toString(36)}`.padEnd(n, '0').slice(0, n);
}

export function uuid(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID().toLowerCase();
  // 兜底：仅用于极老环境，格式仍满足 uuid v4
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ──────────────────────────── 时间 ──────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');

/** ISO 8601 带本地时区偏移，如 2025-11-20T14:02:11+08:00 */
export function isoNow(d: Date = new Date()): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

export function ymd(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayStr(): string {
  return ymd(new Date());
}

/** 'YYYY-MM-DD' → 本地 0 点 */
export function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1);
}

export function addDays(date: string | Date, delta: number): Date {
  const d = typeof date === 'string' ? parseYmd(date) : new Date(date.getTime());
  d.setDate(d.getDate() + delta);
  return d;
}

export function addDaysStr(date: string, delta: number): string {
  return ymd(addDays(date, delta));
}

/** 本周一 00:00 */
export function weekStart(base: Date = new Date()): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const day = d.getDay(); // 0=周日
  const diff = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - diff);
  return d;
}

export function daysBetween(from: string, to: string): number {
  const a = parseYmd(from).getTime();
  const b = parseYmd(to).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** 含首尾的日期序列 */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  const n = daysBetween(from, to);
  for (let i = 0; i <= n; i++) out.push(addDaysStr(from, i));
  return out;
}

/** 6 位时间比较用的 HH:mm */
export function hhmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 导出正文用 'YYYY-MM-DD HH:mm' */
export function dateTimeMinute(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${ymd(d)} ${hhmm(iso)}`;
}

export function toDateOnly(iso: string | undefined): string {
  if (!iso) return '';
  // 已经是 `YYYY-MM-DD`（侧边栏只给到日期）：原样返回。
  // 交给 `new Date()` 会按 UTC 零点解析，西半球时区会整体掉一天。
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : ymd(d);
}

/* ──────────────────────────── 文本 ──────────────────────────── */

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
// eslint-disable-next-line no-control-regex
const ILLEGAL_FILENAME_RE = /[\\/:*?"<>|\u0000-\u001F]/g;

export function stripControl(s: string): string {
  return s.replace(CONTROL_RE, '');
}

export function charCount(s: string | undefined): number {
  return s ? [...s].length : 0;
}

/** 按 grapheme 截断，不切断 emoji */
export function truncateGrapheme(s: string, max: number, ellipsis = '…'): string {
  if (max <= 0) return '';
  const seg = graphemes(s);
  if (seg.length <= max) return s;
  return seg.slice(0, max).join('') + ellipsis;
}

export function graphemes(s: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter;
  if (Seg) {
    try {
      const seg = new Seg('zh', { granularity: 'grapheme' });
      return [...seg.segment(s)].map((x) => x.segment);
    } catch {
      /* 降级 */
    }
  }
  return Array.from(s);
}

/** 标题规范化：去控制字符、空白合一、空则 '未命名会话' */
export function normalizeTitle(raw: string | undefined, maxLen = 200): string {
  const cleaned = stripControl(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '未命名会话';
  return cleaned.length > maxLen ? truncateGrapheme(cleaned, maxLen) : cleaned;
}

/** 文件名净化（§8.1）；与 title 展示字段分离 */
export function sanitizeFileName(raw: string, maxLen: number): string {
  let s = stripControl(raw || '')
    .replace(ILLEGAL_FILENAME_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > maxLen) s = truncateGrapheme(s, maxLen, '');
  s = s.replace(/[.\s]+$/g, '');
  return s || '未命名会话';
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ──────────────────────────── 数值 / 杂项 ──────────────────────────── */

export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export const round1 = (n: number) => Math.round(n * 10) / 10;
export const round4 = (n: number) => Math.round(n * 10000) / 10000;

export function pct(part: number, total: number): number {
  if (!total) return 0;
  return round1((part / total) * 100);
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const arr = [...values].sort((a, b) => a - b);
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid]! : (arr[mid - 1]! + arr[mid]!) / 2;
}

export function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

export function tokenEstimate(chars: number): number {
  return Math.round(chars / 1.5);
}

/** 环比：上期为 0 时返回 null（UI 显示 '—'） */
export function deltaPct(value: number, prev: number): number | null {
  if (!prev) return null;
  return round1(((value - prev) / prev) * 100);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const wrapped = (...a: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...a);
    }, ms);
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  wrapped.flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      (fn as (...a: unknown[]) => void)();
    }
  };
  return wrapped;
}

/** 域名精确匹配（支持 *.example.com 通配） */
export function isHostMatch(url: URL, pattern: string): boolean {
  const host = url.hostname.toLowerCase();
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) {
    const base = p.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }
  return host === p;
}

/** 游标编解码：对外不透明 */
export function encodeCursor(sortKey: string | number, id: string): string {
  return btoa(unescape(encodeURIComponent(JSON.stringify([sortKey, id]))));
}

export function decodeCursor(cursor: string): [string | number, string] {
  try {
    const [k, id] = JSON.parse(decodeURIComponent(escape(atob(cursor))));
    return [k, String(id)];
  } catch {
    throw new KeeperError('E_INVALID_ARG', '分页游标无效');
  }
}

export function groupBy<T, K extends string>(items: T[], key: (t: T) => K): Record<K, T[]> {
  const out = {} as Record<K, T[]>;
  for (const it of items) {
    const k = key(it);
    (out[k] ||= []).push(it);
  }
  return out;
}

/** 今日所在自然周与上一周（周一 00:00 起） */
export function weekRanges(base = new Date()) {
  const start = weekStart(base);
  const prevStart = addDays(start, -7);
  return {
    thisStart: ymd(start),
    thisEnd: ymd(addDays(start, 6)),
    prevStart: ymd(prevStart),
    prevEnd: ymd(addDays(prevStart, 6)),
  };
}

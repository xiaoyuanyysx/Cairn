/**
 * 附件命名 —— 图片 / 文件在导出的 md 里到底叫什么。
 *
 * 线上表现：用户发了一张截图或一份文档，导出的正文里只有一行「[图片]」，
 * 附件区写着「图片1」，看不出那是什么、什么格式。回看时等于没有。
 *
 * 命名优先级（越靠前越可信）：
 *   1. `alt`（站点把文件名写在 alt 上的情况不少）
 *   2. URL 查询串里的文件名（Kimi：`?filename=屏幕截图.png`）
 *   3. URL 路径最后一段（必须是「像文件名」的，纯哈希/CAS 路径不算）
 *   4. 拿不到 → 用中文占位「资料 / 图片」，由调用方决定是否加括号
 *
 * 扩展名同理：名字自带就保留；否则按 mime 补；再不行按 URL 后缀补。
 */

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html',
  'application/json': 'json',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'video/mp4': 'mp4',
  'audio/mpeg': 'mp3',
};

/** alt 上常见的是「说明文字」而不是文件名，这些当没有 */
const USELESS_ALT =
  /^(image|img|picture|photo|thumbnail|avatar|icon|logo|emoji|file|document|attachment|preview|图片|图像|截图|图标|头像|附件|文件|资料|照片|预览图)$/i;

/**
 * 路径段像不像文件名。
 *
 * 只按「长度 > 3」判断会把 `/obj/`、`/gen/`、`/files/` 这类路径类型词当成文件名
 * （导出的附件叫「obj」）。规则：带扩展名一定算；无扩展名时要求不像哈希、
 * 也不像纯小写类型词。
 */
function looksLikeFileName(seg: string): boolean {
  if (!seg) return false;
  if (/\.[A-Za-z0-9]{1,5}$/.test(seg)) return true;
  if (seg.length < 2) return false;
  if (/^[0-9a-f]{16,}$/i.test(seg)) return false;
  if (/^\d{6,}$/.test(seg)) return false;
  if (/^[A-Za-z0-9_-]{24,}$/.test(seg)) return false;
  // obj / gen / files / download / image 这类路径类型词
  if (/^[a-z]{1,10}$/.test(seg)) return false;
  return true;
}

export function extOfName(name: string): string {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec((name ?? '').trim());
  return m ? m[1]!.toLowerCase() : '';
}

function extOfMime(mime?: string): string {
  const key = (mime ?? '').toLowerCase().split(';')[0]!.trim();
  return EXT_BY_MIME[key] ?? '';
}

/** 只留一个像文件名的片段：去路径、去控制字符、去 CDN 的处理参数、压长度 */
function tidy(name: string): string {
  return name
    // 图片 CDN 的派生参数：`abc.jpeg~tplv-cthumb_dwm3.png` 的真名是 `abc.jpeg`
    .replace(/~tplv[^/?#]*$/i, '')
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f<>:"|?*]/g, '')
    // 查询串里 `+` 是空格；有的站点写成 `%2B`，解出来还是加号，统一成空格
    .replace(/\+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * URL 上的文件名：查询串优先（Kimi 这种 CDN 把真名放 `?filename=`），
 * 其次路径末段；`blob:` / `data:` 一律视为没有。
 */
export function nameFromSrc(src: string): string {
  const raw = (src ?? '').trim();
  if (!raw || /^(blob|data|javascript):/i.test(raw)) return '';
  let url: URL;
  try {
    url = new URL(raw, typeof location !== 'undefined' ? location.href : 'https://x.invalid/');
  } catch {
    return '';
  }
  for (const key of ['filename', 'file_name', 'filename0', 'name', 'download']) {
    const v = url.searchParams.get(key);
    if (!v) continue;
    const clean = tidy(v);
    if (clean && !USELESS_ALT.test(clean)) return clean;
  }
  const segs = url.pathname.split('/').filter(Boolean);
  // 末尾几段里挑第一个「像文件名」的（有的是 /files/<hash>/<name>.png）
  for (let i = segs.length - 1; i >= Math.max(0, segs.length - 3); i--) {
    let seg: string;
    try {
      seg = decodeURIComponent(segs[i]!);
    } catch {
      seg = segs[i]!;
    }
    seg = tidy(seg);
    if (!looksLikeFileName(seg)) continue;
    if (seg.length < 3) continue;
    return seg;
  }
  return '';
}

export interface AttachmentNameInput {
  /** 元素上的 alt / title */
  alt?: string;
  /** 资源地址 */
  src?: string;
  /** 已知 MIME */
  mime?: string;
  /** 拿不到真名时的中文占位：图片用「图片」，文档用「资料」 */
  fallback?: '资料' | '图片';
  /** 占位时的序号（「资料2」） */
  index?: number;
}

export interface AttachmentName {
  /** 展示用名字，可能带扩展名 */
  name: string;
  /** 名字是占位（拿不到真实文件名） */
  guessed: boolean;
}

/**
 * 解析附件展示名。
 *
 * `guessed: true` 时 `name` 是「资料 / 图片」，调用方在正文里应该写成
 * 「（资料）」而不是假装知道文件名。
 */
export function resolveAttachmentName(input: AttachmentNameInput): AttachmentName {
  const fallback = input.fallback ?? '资料';
  const mimeExt = extOfMime(input.mime);
  const isImage = /^image\//i.test(input.mime ?? '');

  const alt = tidy(input.alt ?? '');
  let name = '';
  if (alt && !USELESS_ALT.test(alt) && alt.length >= 2) name = alt;
  if (!name) name = nameFromSrc(input.src ?? '');

  if (!name) {
    const idx = input.index && input.index > 1 ? String(input.index) : '';
    const ext = mimeExt || (isImage ? 'png' : '');
    return { name: `${fallback}${idx}${ext ? `.${ext}` : ''}`, guessed: true };
  }

  if (!extOfName(name)) {
    const ext = mimeExt || extOfName(nameFromSrc(input.src ?? ''));
    if (ext) name = `${name}.${ext}`;
  }
  return { name, guessed: false };
}

/** 给已有名字补扩展名（mime 优先，其次 URL） */
export function withExtension(name: string, mime?: string, src?: string): string {
  const clean = tidy(name);
  if (!clean) return clean;
  if (extOfName(clean)) return clean;
  const ext = extOfMime(mime) || extOfName(nameFromSrc(src ?? ''));
  return ext ? `${clean}.${ext}` : clean;
}

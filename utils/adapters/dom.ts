/**
 * L2 · DOM 帮助器（纯函数 + 轻量等待，无 IO）
 * 选择器多套并列：依次尝试直到命中（PRD 13 风险表要求）。
 */
import { fileCardOf, fileCardPlaceholder, isFileCard } from './cards';
import { resolveAttachmentName } from './naming';
import { detectLoggedIn, pickAccountName, pickAvatarUrl } from './identity';

export function qs<T extends Element = Element>(
  root: ParentNode,
  selectors: string | string[],
): T | null {
  const list = Array.isArray(selectors) ? selectors : [selectors];
  for (const sel of list) {
    try {
      const el = root.querySelector(sel);
      if (el) return el as T;
    } catch {
      /* 无效选择器忽略 */
    }
  }
  return null;
}

export function qsAll(root: ParentNode, selectors: string | string[]): Element[] {
  const list = Array.isArray(selectors) ? selectors : [selectors];
  for (const sel of list) {
    try {
      const els = Array.from(root.querySelectorAll(sel));
      if (els.length) return els;
    } catch {
      /* ignore */
    }
  }
  return [];
}

export function textOf(el: Element | null | undefined): string {
  if (!el) return '';
  const t = (el as HTMLElement).innerText ?? el.textContent ?? '';
  return t.replace(/\r\n/g, '\n').trim();
}

export function attrOf(el: Element | null | undefined, name: string): string | undefined {
  return el?.getAttribute(name) ?? undefined;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

export function waitFor(
  predicate: () => boolean,
  opts: { timeoutMs: number; intervalMs?: number; signal?: AbortSignal },
): Promise<boolean> {
  const interval = opts.intervalMs ?? 200;
  const started = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (opts.signal?.aborted) return resolve(false);
      let ok = false;
      try {
        ok = predicate();
      } catch {
        ok = false;
      }
      if (ok) return resolve(true);
      if (Date.now() - started >= opts.timeoutMs) return resolve(false);
      setTimeout(tick, interval);
    };
    tick();
  });
}

/* ──────────────────────────── 流式 / 登录态探测 ──────────────────────────── */

const STOP_SELECTORS = [
  '[data-testid="stop-button"]',
  'button[aria-label*="停止"]',
  'button[aria-label*="Stop"]',
  'button[aria-label*="stop generating"]',
  '[class*="stop-btn"]',
  '[class*="stopButton"]',
];

export function isStreaming(doc: Document): boolean {
  if (qs(doc, STOP_SELECTORS)) return true;
  if (doc.querySelector('[aria-busy="true"]')) return true;
  if (doc.querySelector('[data-is-streaming="true"]')) return true;
  return false;
}

const AVATAR_SELECTORS = [
  'img[class*="avatar"]',
  '[class*="avatar"] img',
  '[data-testid*="avatar"] img',
  'button[class*="user"] img',
];

/**
 * 登录态 / 昵称：具体规则在 `identity.ts`（多站点共用一套判定，
 * 注释里写了「已登录却显示未识别」的几个坑）。
 */
export function guessLoggedIn(doc: Document): boolean {
  return detectLoggedIn(doc);
}

export function guessDisplayName(doc: Document): string | null {
  return pickAccountName(doc);
}

export function guessAvatarUrl(doc: Document): string | undefined {
  return pickAvatarUrl(doc) ?? (qs<HTMLImageElement>(doc, AVATAR_SELECTORS)?.src || undefined);
}

/* ──────────────────────────── 正文提取 ──────────────────────────── */

const STRIP_SELECTORS = [
  'button',
  'svg',
  'script',
  'style',
  'noscript',
  '[aria-label*="复制"]',
  '[aria-label*="Copy"]',
  '[class*="copy-btn"]',
  '[class*="action-bar"]',
  '[class*="toolbar"]',
];

/** 代码块的行号栏（千问/豆包用 react-syntax-highlighter 渲染，行号是独立 span） */
const LINE_NO_SELECTORS = [
  '.linenumber',
  '[class*="linenumber"]',
  '[class*="line-number"]',
  '[class*="lineNumber"]',
  '[data-line-number]',
];

/** 取代码正文：必须剔掉行号，否则导出的代码每行前面都会粘一个数字 */
function codeTextOf(pre: Element): string {
  const clone = pre.cloneNode(true) as HTMLElement;
  for (const sel of LINE_NO_SELECTORS) {
    try {
      clone.querySelectorAll(sel).forEach((n) => n.remove());
    } catch {
      /* 无效选择器忽略 */
    }
  }
  return clone.textContent ?? '';
}

/** 代码块工具栏文案（"文本"/"python"/"复制"…）：只含这类词时不值得进正文 */
const CODE_LABEL_ONLY =
  /^[\s·|/]*(文本|代码|纯文本|code|text|plain\s?text|shell|bash|zsh|sh|python|py|javascript|js|typescript|ts|json|yaml|xml|html|css|scss|sql|java|go|rust|c\+\+|c#|php|ruby|markdown|md)?[\s·|/]*$/i;

/**
 * 图片的「身份」：同一张图在页面上常有多份渲染（缩略图 / 原图 / 不同 CDN 尺寸），
 * URL 的查询串和 `~tplv-xxx` 处理参数会不同，但资源路径一样。
 */
export function imageIdentity(src: string): string {
  const noQuery = (src.split(/[?#]/)[0] ?? '').trim();
  return noQuery.split('~tplv')[0] ?? noQuery;
}

/**
 * 连续两张同一身份的图片只留一张。
 *
 * 豆包这类站点把一张图渲染成「picture 里的缩略图 + 绝对定位覆盖的原图」，
 * 直接输出会在导出的 md 里变成同一张图连着出现两遍。
 */
function dedupeConsecutiveImages(text: string): string {
  if (!text) return text;
  const out: string[] = [];
  let lastImage = '';
  for (const line of text.split('\n')) {
    const t = line.trim();
    const m = /^!\[[^\]]*\]\(([^)\s]+)\)$/.exec(t);
    if (m) {
      const id = imageIdentity(m[1]!);
      if (id && id === lastImage) continue;
      lastImage = id;
      out.push(line);
      continue;
    }
    // 中间隔了文字，就不算「同一张图连渲染两次」
    if (t) lastImage = '';
    out.push(line);
  }
  return out.join('\n');
}

/**
 * DOM → 近似 Markdown 文本。
 * 只做结构保真（段落/标题/列表/代码块），不做完整 Markdown 解析。
 */
export function domToText(el: Element | null | undefined): string {
  if (!el) return '';
  const clone = el.cloneNode(true) as HTMLElement;
  for (const sel of STRIP_SELECTORS) {
    clone.querySelectorAll(sel).forEach((n) => n.remove());
  }
  const out: string[] = [];
  walk(clone, out);
  const collapsed = out
    .join('')
    // 顺序很重要：先削掉行尾空白，再把连续空行压成一行。
    // 反过来做的话，`\n    \n    \n` 这种「带缩进的行」不会被 \n{3,} 认成空行，
    // 于是图片/代码块周围会留十几行空白（豆包的深层 div 嵌套尤其明显）。
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  // 去重会整行删掉一张图，前后空行要再压一次
  return dedupeConsecutiveImages(collapsed)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 剔掉正文开头的「角色标题」。
 *
 * ChatGPT 2026-11 的每条消息都带一个读屏标题（`<h4>你说：</h4>` / `<h4>ChatGPT 说：</h4>`），
 * 转成 markdown 就是正文第一行 `#### 你说：`。消息容器拿对了之后，这行只剩噪音。
 */
const ROLE_HEADING =
  /^#{1,6}\s*(?:你|您|用户|提问|我|user|human|you|assistant|chatgpt|ai|助手|模型|bot|回答|question)\s*(?:说|said|问|wrote|replied|回复)?\s*[:：]?$/i;

export function stripRoleHeading(text: string): string {
  if (!text || text[0] !== '#') return text;
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;
  if (i < lines.length && ROLE_HEADING.test(lines[i]!.trim())) {
    lines.splice(i, 1);
    return lines.join('\n').trim();
  }
  return text;
}

/**
 * 先剔掉指定容器（思考过程、引用块…）再转正文。
 *
 * 站点常把「深度思考」渲染成和正文同一种 markdown 容器，直接 `domToText`
 * 会把思考过程当成回答。放在这里而不是 `STRIP_SELECTORS`，是因为剔除规则
 * 必须按站点配置，不能全站生效。
 *
 * `nodes` 用于剔除「已经拿到的具体元素」（文案锚点定位出来的思考块）：
 * 这类容器没有稳定选择器，只能按元素剔除。克隆前后用「子节点序号路径」对齐，
 * 不去改页面上的真实 DOM。
 */
export function domToTextExcluding(
  el: Element | null | undefined,
  exclude: string[] | undefined,
  nodes?: Element[] | undefined,
): string {
  if (!el) return '';
  const paths = (nodes ?? [])
    .map((n) => childPath(el, n))
    .filter((p): p is number[] => p !== null);
  // 要剔除的容器就是正文本身：整段不要
  if (paths.some((p) => p.length === 0)) return '';
  if (!exclude?.length && !paths.length) return domToText(el);

  const clone = el.cloneNode(true) as HTMLElement;
  for (const sel of exclude ?? []) {
    try {
      // 自身就是思考容器：整段不要
      if (clone.matches(sel)) return '';
      clone.querySelectorAll(sel).forEach((n) => n.remove());
    } catch {
      /* 无效选择器忽略 */
    }
  }
  // 先全部定位再删：删除会改变兄弟序号，边删边找会错位
  const targets = paths.map((p) => descend(clone, p)).filter((n): n is Element => Boolean(n));
  for (const t of targets) t.remove();
  return domToText(clone);
}

/** 元素在祖先里的「子节点序号路径」（只看元素子节点）；不在祖先内返回 null */
export function childPath(root: Element, node: Element): number[] | null {
  if (root === node) return [];
  const path: number[] = [];
  let cur: Element | null = node;
  while (cur && cur !== root) {
    const parent: Element | null = cur.parentElement;
    if (!parent) return null;
    path.unshift(Array.prototype.indexOf.call(parent.children, cur));
    cur = parent;
  }
  return cur === root ? path : null;
}

export function descend(root: Element, path: number[]): Element | null {
  let cur: Element | null = root;
  for (const i of path) {
    cur = (cur.children[i] as Element | undefined) ?? null;
    if (!cur) return null;
  }
  return cur;
}

function walk(node: Node, out: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = node.textContent ?? '';
    if (t) out.push(t.replace(/\u00a0/g, ' '));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  // 隐藏渲染的副本（豆包把标题/正文再复制一份给读屏器，标 aria-hidden + visibility:hidden）。
  // innerText 会自动忽略这类节点，但这里是按 textContent 遍历的，不手动跳过就会
  // 把同一段文字读两遍 —— 导出成「后半段答案又重复了一次」。
  if (isHiddenNode(el)) return;

  // 图片必须留个位置：以前 img 整棵跳过，用户只发一张图时正文就是空的，
  // 导出成「我：（空）」，完全看不出这里有东西（所有站点都会这样）
  if (tag === 'img') {
    out.push(imagePlaceholder(el));
    return;
  }

  // 文件卡片（千问 office_card 这类）里只有文件名 + 大小 + 下载按钮，
  // 直接按结构输出会拼成「题目2_selenium_txt创建于 11-20 14:28・5KB」这种糊在一起的怪文本
  if (isFileCard(el)) {
    const info = fileCardOf(el);
    if (info) {
      out.push(`\n${fileCardPlaceholder(info)}\n`);
      return;
    }
  }

  if (tag === 'br') {
    out.push('\n');
    return;
  }
  if (tag === 'pre') {
    const code = codeTextOf(el);
    const lang = el.querySelector('code')?.className?.match(/language-([\w+#-]+)/)?.[1] ?? '';
    out.push(`\n\`\`\`${lang}\n${code.replace(/\n$/, '')}\n\`\`\`\n`);
    return;
  }
  if (tag === 'code' && el.closest('pre') === null) {
    out.push('`' + (el.textContent ?? '') + '`');
    return;
  }
  if (/^h[1-6]$/.test(tag)) {
    out.push(`\n${'#'.repeat(Number(tag[1]))} ${textOf(el)}\n`);
    return;
  }
  if (tag === 'li') {
    out.push(`\n- ${textOf(el)}`);
    return;
  }

  // 代码块外层的「工具栏容器」：整层除了一个 pre 就只剩「文本/复制/编辑」这些标签，
  // 命中就只输出代码，避免正文里凭空多出一行「文本」。
  if (!isMarkdownBox(el)) {
    const pres = el.querySelectorAll('pre');
    if (pres.length === 1) {
      const preEl = pres[0]!;
      const own = (el.textContent ?? '').replace(preEl.textContent ?? '', '').trim();
      if (!own || CODE_LABEL_ONLY.test(own)) {
        walk(preEl, out);
        return;
      }
    }
  }

  const block = ['p', 'div', 'section', 'article', 'tr', 'ul', 'ol', 'blockquote', 'table'].includes(tag);
  if (block) out.push('\n');
  for (const child of Array.from(el.childNodes)) walk(child, out);
  if (block) out.push('\n');
}

/** 正文容器（markdown 主体）：不能当成「代码块工具栏」整层吞掉 */
function isMarkdownBox(el: Element): boolean {
  const cls = typeof el.className === 'string' ? el.className : '';
  return /markdown|prose|md-body/i.test(cls) || el.hasAttribute('data-markdown');
}

/**
 * 视觉上不显示的节点。
 *
 * 只看「写得死」的两种：`hidden` 属性和 inline 的 display:none / visibility:hidden。
 * 不碰 aria-hidden 单独出现的情况 —— 有些站点把整个消息区标成 aria-hidden，
 * 一律跳过会把正文清空。
 */
function isHiddenNode(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true;
  const style = (el.getAttribute('style') ?? '').replace(/\s+/g, '').toLowerCase();
  if (!style) return false;
  return /display:none/.test(style) || /visibility:hidden/.test(style);
}

/** 头像 / 表情 / 站点图标 / 公式渲染图：不是用户附件，正文里也不该出现 */
const DECORATIVE_IMG = /avatar|emoji|icon|logo|favicon|katex|mathjax|latex|spinner|loading|skeleton|qrcode|qr-code/i;

export function isDecorativeImage(img: Element): boolean {
  const cls = typeof img.className === 'string' ? img.className : '';
  const alt = img.getAttribute('alt') ?? '';
  const src = img.getAttribute('src') ?? img.getAttribute('data-src') ?? '';
  if (DECORATIVE_IMG.test(`${cls} ${alt} ${src}`)) return true;
  // 懒加载占位图（豆包/react-image 都这么干）：先挂一张 data:image/svg 的空白占位，
  // 真图随后补上。把它当附件会导出一堆打不开的坏链接，正文里还会多一行「[图片]」
  if (/^data:image\/svg/i.test(src)) return true;
  // 显式写了小尺寸的图标（不要用 naturalWidth：懒加载时是 0，会误判）
  const w = Number(img.getAttribute('width') ?? '');
  const h = Number(img.getAttribute('height') ?? '');
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= 24 && h <= 24;
}

/**
 * 图片 → 正文占位。
 *
 * 能直接打开的（http/https，排除 svg 图标）写成 markdown 图片，导出的 md 里肉眼可见；
 * `blob:` / `data:` 这类导出后必然失效的链接只留文字占位，避免文件里挂一堆坏图。
 */
export function imagePlaceholder(img: Element): string {
  if (isDecorativeImage(img)) return '';
  const src = (img.getAttribute('src') ?? img.getAttribute('data-src') ?? '').trim();
  const alt =
    (img.getAttribute('alt') ?? '').trim() ||
    (img.getAttribute('title') ?? '').trim() ||
    (img.getAttribute('data-filename') ?? '').trim();
  // 名字尽量取真的（扩展名一起带出来）：`![屏幕截图 163549.png](...)` 一眼能认出是什么；
  // 拿不到就写「资料」，别让读者对着一行空白/坏图猜。
  const { name, guessed } = resolveAttachmentName({
    alt,
    src,
    mime: 'image/png',
    fallback: '资料',
  });
  if (/^https?:\/\//i.test(src) && !/\.svg(\?|#|$)/i.test(src)) {
    return `\n![${name}](${src})\n`;
  }
  // 导出后打不开的图（blob:/data:）：留中文占位，有真名就带上
  return `\n（资料${guessed ? '' : `：${name}`}）\n`;
}

/** 从消息节点里取「思考过程」容器文本 */
export function thinkingOf(el: Element, selectors: string[]): string | undefined {
  const box = qs(el, selectors);
  if (!box) return undefined;
  const t = domToText(box);
  return t || undefined;
}

export function countElements(root: ParentNode, selectors: string | string[]): number {
  return qsAll(root, selectors).length;
}

/**
 * 消息区指纹：用于判断「点了侧边栏后到底换没换会话」。
 * 有些 SPA（千问 PC、豆包）切会话不改 URL，只能比内容。
 */
export function contentSignature(root: ParentNode, selectors: string | string[]): string {
  const nodes = qsAll(root, selectors);
  if (!nodes.length) return '';
  const head = textOf(nodes[0]).slice(0, 60);
  const tail = textOf(nodes[nodes.length - 1]).slice(0, 60);
  return `${nodes.length}#${head}#${tail}`;
}

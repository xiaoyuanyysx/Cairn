/**
 * L1.5 · 结构自愈（站点无关，零配置）
 *
 * 为什么需要这一层：
 * `heuristic.resolveMessageNodes` 的打分只在「配置里的选择器有命中」时才有对象可打。
 * 站点一改版（class 哈希化、组件库整体替换），一个选择器都不命中 → 打分没有输入 →
 * 直接掉到「整页文本快照」，导出的是「侧边栏目录 + 导航 + 正文」一锅汤。
 *
 * 所以这里换一个问法：不问「哪个 class 是消息」，问「页面上哪一组**同级节点**看起来像一段段对话」。
 * 依据的是与 class 无关的不变量：
 *  - 一组 ≥2 个**结构相似**的兄弟节点（消息列表天然如此）
 *  - 每个节点里有段落/列表/代码块（正文特征）
 *  - 有一部分节点能判出角色（属性/class 语义/用户头像）
 *  - 每个节点长度在合理区间，整体不像「整页容器」也不像「目录」
 *  - 组内节点不是清一色链接（那一组是导航/历史列表）
 *
 * 只做「候选打分 + 取最高分」，不写任何站点 class；侧边栏靠语义标签和几何宽度排除，
 * 命中不了就返回 null，让上层保留原来的报错，不做更坏的猜测。
 */
import type { MessageRole } from '@/utils/shared/types';
import { attrOf, childPath, descend, domToText, domToTextExcluding, stripRoleHeading, textOf } from './dom';
import { findThinkingAnchors } from './anchors';
import type { RawTurn } from './types';

/** 角色属性：各家命名不一，但都是 data-* 上的枚举值 */
const ROLE_ATTRS = [
  'data-message-role',
  'data-message-author-role',
  'data-author-role',
  'data-role',
  'data-sender',
  'data-from',
  'data-speaker',
  'data-chat-role',
  'data-conversation-role',
  'data-message-type',
];

/** class / data-* 上的角色语义（带 token 边界，别让 message 里的 me 命中） */
const USER_HINT = /(^|[\s_-])(user|human|send|sent|sender|self|question|prompt|query)([\s_-]|$)/i;
const ASSISTANT_HINT =
  /(assistant|bot|receive|received|answer|response|reply|(^|[\s_-])(ai|model|gpt|claude|agent)([\s_-]|$))/i;

/** 语义骨架：这些标签/role 一定是页面框架，不是对话内容 */
const CHROME_TAGS = new Set(['NAV', 'ASIDE', 'HEADER', 'FOOTER']);
const CHROME_ROLES = new Set([
  'navigation',
  'complementary',
  'banner',
  'contentinfo',
  'search',
  'menu',
  'menubar',
  'toolbar',
  'tablist',
]);

/** 侧边栏/工具条的命名线索：只用来**扣分**，不做硬排除（哈希 class 站点可能什么都没有） */
const CHROME_HINT =
  /(^|[\s_-])(sidebar|side-bar|side_nav|sidenav|side-nav|aside|drawer|navbar|nav-bar|navigation|menu|toc|breadcrumb|toolbar|tabbar|tab-bar|session-list|thread-list|history-list|history_list)([\s_-]|$)/i;

/** 一次解析最多看这么多元素：超大页面（几千节点）不能把采集拖死 */
const MAX_VISITED = 900;
/** 候选组最少/最多节点数 */
const MIN_NODES = 2;
const MAX_NODES = 120;
/** 组得分低于它就认为「这页找不到对话结构」，返回 null 交给上层报错/整页快照 */
export const MIN_GROUP_SCORE = 45;

/** 文本级标签：一组裸 `<p>` / `<li>` 更像「长回答里的段落」，不是「一条条消息」 */
const TEXTY_TAGS = new Set(['P', 'SPAN', 'LI', 'A', 'CODE', 'PRE', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'STRONG', 'EM']);

/**
 * 永远不是对话内容的标签。
 *
 * MiniMax 的 `/connect-mobile` 页面把 Next.js 的 runtime 内联在 `<script>` 里，
 * 结构自愈扫到 `body` 的 35 个子节点（全是 script）给了 47 分 —— 于是整段
 * `self.__next_f.push(...)` 被当成 32 条「消息」导出。script/style 里的文本
 * 从来不是用户看到的字，直接不参与任何分组。
 */
const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'LINK',
  'META',
  'TITLE',
  'HEAD',
  'IFRAME',
  'OBJECT',
  'CANVAS',
  'MAP',
  'AREA',
  'BASE',
]);

/** 框架注入的序列化脚本正文（Next/Nuxt/RSC）——真对话里不会出现这些标记 */
const SCRIPTISH_TEXT = /(self\.__next_[fs]|__NEXT_DATA__|__NUXT__|__INITIAL_STATE__|\{"@context"\s*:)/;

/**
 * 组内成员自己就把侧边栏/导航包进来了 → 这组是布局容器（`[侧边栏, 正文]`），
 * 不是消息列表。ima 的 `_expandableSidebarPanel` 有 2 个这样的子节点，得分 71，
 * 压过了真正的消息组（62）—— 用户看到的就是「把侧边栏整段当成了对话」。
 */
const CHROME_INSIDE =
  'nav,aside,header,footer,[role="navigation"],[role="complementary"],[role="banner"],[role="contentinfo"],[class*="sidebar" i],[class*="side-bar" i],[class*="sidenav" i],[class*="side-panel" i],[class*="nav-bar" i],[class*="navbar" i],[class*="history-list" i],[class*="session-list" i],[class*="conversation-list" i]';

function spansChrome(nodes: Element[]): boolean {
  return nodes.some((n) => {
    try {
      return Boolean(n.querySelector(CHROME_INSIDE));
    } catch {
      return false;
    }
  });
}

function classNameOf(el: Element): string {
  const cls = el.className;
  return typeof cls === 'string' ? cls : '';
}

/** 文档顺序（展开轮次后要按页面上的先后排回来） */
function documentOrder(a: Element, b: Element): number {
  if (a === b) return 0;
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

function isHidden(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.hasAttribute('hidden')) return true;
  if ((attrOf(el, 'aria-hidden') ?? '').toLowerCase() === 'true') return true;
  const style = (el.getAttribute('style') ?? '').replace(/\s+/g, '').toLowerCase();
  if (style.includes('display:none') || style.includes('visibility:hidden')) return true;
  /**
   * 真浏览器里再用几何判一次：ChatGPT 的「在对话内搜索」结果面板是常驻 DOM 的，
   * 关闭时只是 `display:none`（或高度为 0），里面的 26 个 unit 带
   * `data-conversation-role` —— 不排掉就会把搜索结果当成消息导出。
   * jsdom 没有布局信息（documentElement 也拿不到矩形），此时整段跳过。
   */
  return hiddenByLayout(el);
}

/**
 * 「没有盒子」到底是隐藏，还是被 `content-visibility` 跳过？
 *
 * 长会话站点会用 `content-visibility: auto` 跳过屏外子树 —— 那些元素同样
 * `getClientRects() === []`，但它们是**真实内容**，不能过滤掉（否则长对话
 * 只会剩下当前一屏）。判据：最近一个有盒子的祖先是不是 content-visibility 容器。
 */
function hiddenByLayout(el: Element): boolean {
  if (!hasLayout(el.ownerDocument)) return false;
  try {
    if (el.getClientRects().length) return false;
  } catch {
    return false;
  }
  let p: Element | null = el.parentElement;
  for (let i = 0; i < 12 && p; i++, p = p.parentElement) {
    let hasBox = false;
    try {
      hasBox = p.getClientRects().length > 0;
    } catch {
      hasBox = false;
    }
    if (!hasBox) continue;
    try {
      const cv = getComputedStyle(p).contentVisibility;
      if (cv === 'auto' || cv === 'hidden') return false;
    } catch {
      /* 老内核没有 contentVisibility */
    }
    return true;
  }
  return true;
}

/** 页面是否真有布局信息（jsdom / 隐藏标签页为 false）——结果按文档缓存 */
const layoutCache = new WeakMap<Document, boolean>();
function hasLayout(doc: Document | null): boolean {
  if (!doc) return false;
  const hit = layoutCache.get(doc);
  if (hit !== undefined) return hit;
  let ok = false;
  try {
    ok = (doc.documentElement?.getClientRects().length ?? 0) > 0;
  } catch {
    ok = false;
  }
  layoutCache.set(doc, ok);
  return ok;
}

/** 对外：这个元素现在是否「看不见」（脚本标签 / hidden / display:none / 零尺寸） */
export function isInvisible(el: Element): boolean {
  return isHidden(el);
}

function isChromeTag(el: Element): boolean {
  if (CHROME_TAGS.has(el.tagName)) return true;
  const role = (attrOf(el, 'role') ?? '').toLowerCase();
  return CHROME_ROLES.has(role);
}

/** 一段文本像不像「目录项」：本身就是链接，或只有一个链接和极短文字 */
function isLinkLike(el: Element): boolean {
  if (el.tagName === 'A') return true;
  const text = textOf(el);
  if (text.length > 60) return false;
  const links = el.querySelectorAll('a[href]');
  if (!links.length) return false;
  // 链接文字占了这一段的大半 → 是导航项，不是对话
  const linked = Array.from(links).reduce((n, a) => n + textOf(a).length, 0);
  return linked >= text.length * 0.6;
}

function hasMarkdownShape(el: Element): boolean {
  return Boolean(el.querySelector('p,li,pre,blockquote,h1,h2,h3,h4,ol,ul,table'));
}

/**
 * 角色提示：从「角色的读屏标签」上升到消息容器时，角色不在容器自己身上。
 *
 * ChatGPT 2026-11 的 DOM 是 `<div><h4 data-conversation-role="user">你说：</h4><正文/></div>`：
 * 命中 `[data-conversation-role]` 的是那个 1×1 的读屏标题，正文是它的**兄弟**。
 * 把标签换成容器之后，容器本身没有角色属性，角色只能在这里记一笔。
 */
const ROLE_HINTS = new WeakMap<Element, MessageRole>();

export function setRoleHint(el: Element, role: MessageRole): void {
  ROLE_HINTS.set(el, role);
}

/** 之前由 `expandRoleLabels` 记下的角色（没有就是 null） */
export function hintedRoleOf(el: Element): MessageRole | null {
  return ROLE_HINTS.get(el) ?? null;
}

/** 角色推断：只要「有证据」的，判不出返回 null（交给调用方按交替兜底） */
export function guessRole(el: Element): MessageRole | null {
  const hinted = ROLE_HINTS.get(el);
  if (hinted) return hinted;
  const fromAttr = roleFromAttrs(el);
  if (fromAttr) return fromAttr;

  if (el.querySelector('[class*="user-avatar"],[class*="userAvatar"],[class*="avatar-user"]')) return 'user';

  // 往上找几层：多数站点的角色语义挂在包裹层而不在消息体上
  let p: Element | null = el;
  for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
    const tokens = `${classNameOf(p)} ${attrOf(p, 'data-testid') ?? ''} ${attrOf(p, 'data-type') ?? ''}`;
    if (USER_HINT.test(tokens)) return 'user';
    if (ASSISTANT_HINT.test(tokens)) return 'assistant';
  }
  return null;
}

function roleFromAttrs(el: Element): MessageRole | null {
  let p: Element | null = el;
  for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
    for (const name of ROLE_ATTRS) {
      const v = (attrOf(p, name) ?? '').toLowerCase();
      if (!v) continue;
      if (v === 'user' || v === 'human' || v === 'question') return 'user';
      if (v === 'assistant' || v === 'ai' || v === 'bot' || v === 'model' || v === 'answer') return 'assistant';
    }
  }
  return null;
}

/** 元素**自己**身上带的角色属性（不看祖先） */
function ownRoleAttr(el: Element): { name: string; role: MessageRole } | null {
  for (const name of ROLE_ATTRS) {
    const raw = (attrOf(el, name) ?? '').toLowerCase();
    if (!raw) continue;
    if (raw === 'user' || raw === 'human' || raw === 'question') return { name, role: 'user' };
    if (raw === 'assistant' || raw === 'ai' || raw === 'bot' || raw === 'model' || raw === 'answer') {
      return { name, role: 'assistant' };
    }
  }
  return null;
}

/**
 * 读屏用的「角色标签」文案：`你说：` / `ChatGPT 说：` / `You said:`，或干脆只有一个
 * `User` / `Assistant`。只做整串匹配 —— 用户真的发一句「你好」「我」不会被当成标签
 * （代词单独出现太容易撞上真实消息，所以裸词里不收「我/你」）。
 */
const ROLE_LABEL_WORD = /^(?:user|human|you|assistant|chatgpt|ai|bot|model|助手|用户|提问|回答|question)$/i;
const ROLE_LABEL_SAY =
  /^(?:你|您|用户|我|user|human|you|assistant|chatgpt|ai|助手|模型|bot|回答|question)\s*(?:说|said|问|wrote|replied|回复)\s*[:：]?$/i;

/** 这个元素是「角色的读屏标签」而不是一条消息（ChatGPT 的 sr-only h4） */
function isRoleLabelNode(el: Element): boolean {
  if (!ownRoleAttr(el)) return false;
  const text = textOf(el);
  if (!text || text.length > 24) return false;
  if (hasMarkdownShape(el)) return false;
  if (ROLE_LABEL_SAY.test(text) || ROLE_LABEL_WORD.test(text)) return true;
  return /^H[1-6]$/.test(el.tagName) && text.length <= 10;
}

/** 操作栏文案：夹在正文兄弟里的「复制 / 重试」不能当成消息内容 */
const TOOLBAR_TEXT = /^(?:复制|分享|重试|重新生成|赞|踩|编辑|删除|copy|share|retry|regenerate|edit|delete|good response|bad response)$/i;

/** 任意角色属性选择器（一次查出「这里还夹着别的消息标签」） */
const ANY_ROLE_SELECTOR = ROLE_ATTRS.map((a) => `[${a}]`).join(',');

/**
 * 标签后面的「正文兄弟」。
 *
 * 有的布局是「一个父容器里装好几条消息」，每条都是 `[标签, 正文]` 两个兄弟 ——
 * 这时往上爬会立刻撞到「父容器里有多个标签」而停在标签本身，
 * 导出的正文就只剩「#### 你说：」。这里取标签之后、下一个标签之前的那些块。
 *
 * 过滤掉操作栏（「复制 / 重试」）和空白块；返回多个时由 `mergeAdjacent`
 * 按同角色合并成一条，不会丢内容。
 */
function bodyAfterLabel(label: Element): Element[] {
  const parent = label.parentElement;
  if (!parent) return [];
  const kids = Array.from(parent.children);
  const at = kids.indexOf(label);
  if (at < 0) return [];
  const out: Element[] = [];
  for (let i = at + 1; i < kids.length; i++) {
    const k = kids[i]!;
    if (ownRoleAttr(k)) break;
    // 兄弟块里还包着角色标签 → 那已经是另一条消息了，别整块吞进来
    try {
      if (k.querySelector(ANY_ROLE_SELECTOR)) break;
    } catch {
      break;
    }
    if (isHidden(k)) continue;
    const t = textOf(k);
    if (t.length < 2) continue;
    if (t.length <= 6 && TOOLBAR_TEXT.test(t.replace(/\s+/g, ''))) continue;
    out.push(k);
  }
  return out;
}

/**
 * 命中「角色标签」时，换成它所在的那条消息容器。
 *
 * ChatGPT 2026-11 把消息壳换成了读屏标题：`[data-conversation-role]` 命中 20 个
 * `<h4 class="sr-only">你说：</h4>`，正文在它的兄弟节点里。直接按标签读，导出的
 * 就是「#### 你说：你」这种一行半的东西（快照 turns = 2 条 / 31 字，而页面
 * 正文有 40 万字）。
 *
 * 上升判据只看结构，不看 class：
 *  - 父容器里**只有这一个**角色标签（再多一个就说明已经跨到别的消息/整个列表了）
 *  - 父容器文本确实更长（正文在兄弟节点里）
 *  - 不爬进带输入框的外壳（消息 + 输入区）
 *
 * 普通站点不受影响：真消息节点的父容器（消息列表）里有多个角色标签，一步都不爬。
 */
export function expandRoleLabels(nodes: Element[]): Element[] {
  const out: Element[] = [];
  for (const node of nodes) {
    const label = isRoleLabelNode(node) ? ownRoleAttr(node) : null;
    if (!label) {
      out.push(node);
      continue;
    }
    let cur: Element = node;
    /** 已经按「标签 + 正文兄弟」拆出过节点（不再往上爬） */
    let split = false;
    for (let i = 0; i < 6; i++) {
      const parent: Element | null = cur.parentElement;
      if (!parent) break;
      if (parent === parent.ownerDocument?.body || parent === parent.ownerDocument?.documentElement) break;
      // 侧栏/导航/页脚里的标签不是消息；header 例外 —— 有的站点把读屏标题包在
      // 消息的 <header> 里，正文在 header 外面
      if (parent.tagName === 'NAV' || parent.tagName === 'ASIDE' || parent.tagName === 'FOOTER') break;
      let labeled: Element[] = [];
      try {
        labeled = Array.from(parent.querySelectorAll(`[${label.name}]`));
      } catch {
        break;
      }
      if (labeled.length !== 1) {
        /**
         * 父容器里有多个标签：说明这一层已经装了**好几条**消息，不能再往上爬。
         * 但正文可能就在标签旁边的兄弟节点里 —— 按兄弟取一次。
         */
        if (cur === node) {
          const bodies = bodyAfterLabel(node);
          if (bodies.length) {
            for (const b of bodies) setRoleHint(b, label.role);
            out.push(...bodies);
            split = true;
          }
        }
        break;
      }
      // 消息 + 输入框的外壳：爬上去会把「发消息」占位符也当成正文
      if (parent.querySelector('textarea,[contenteditable="true"],[role="textbox"]')) break;
      if (textOf(parent).length < textOf(cur).length + 8) break;
      cur = parent;
    }
    if (split) continue;
    if (cur !== node) setRoleHint(cur, label.role);
    out.push(cur);
  }
  // 两个标签理论上不会落到同一个容器（判据要求「只有一个标签」），去重兜底
  return out.filter((n, i) => out.indexOf(n) === i);
}

/**
 * 消息容器**里面**只有一个角色标签时，把那个角色记到容器上。
 *
 * 自愈常常直接选到「消息列表的孩子们」（比读屏标题那层分高），容器的 class 上
 * 没有任何角色线索，角色就只剩「按顺序交替猜」。而容器里恰好有一个
 * `data-conversation-role` —— 那就是这条消息的角色，白拿的证据不能丢。
 *
 * 只在「里面只有一个标签」时动手：容器里有两个以上说明它不是单条消息。
 */
export function liftRoleHints(nodes: Element[]): Element[] {
  for (const node of nodes) {
    if (ownRoleAttr(node) || ROLE_HINTS.get(node)) continue;
    for (const name of ROLE_ATTRS) {
      let labels: Element[] = [];
      try {
        labels = Array.from(node.querySelectorAll(`[${name}]`));
      } catch {
        labels = [];
      }
      if (!labels.length) continue;
      if (labels.length === 1) {
        const role = ownRoleAttr(labels[0]!);
        if (role) setRoleHint(node, role.role);
      }
      break;
    }
  }
  return nodes;
}

/** 节点的「形状签名」：标签 + 直接子元素标签序列。同组件渲染出的消息签名词一致 */
function shapeOf(el: Element): string {
  const kids = Array.from(el.children)
    .slice(0, 6)
    .map((c) => c.tagName)
    .join(',');
  return `${el.tagName}|${kids}`;
}

/** 一组节点的结构相似度（0–1）：最大签名占比 */
function shapeSimilarity(nodes: Element[]): number {
  if (nodes.length < 2) return 0;
  const counts = new Map<string, number>();
  for (const el of nodes) {
    const key = shapeOf(el);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let max = 0;
  for (const n of counts.values()) if (n > max) max = n;
  return max / nodes.length;
}

/** 几何：窄且靠左 → 侧边栏。没有布局信息（jsdom / 隐藏）时不判 */
function tooNarrow(el: Element): boolean {
  if (typeof window === 'undefined') return false;
  let rect: DOMRect | undefined;
  try {
    rect = el.getBoundingClientRect?.();
  } catch {
    return false;
  }
  if (!rect || !rect.width || !rect.height) return false;
  const vw = window.innerWidth || 0;
  if (!vw) return false;
  return rect.width < vw * 0.34 && rect.left <= vw * 0.34;
}

export interface GroupCandidate {
  parent: Element;
  nodes: Element[];
  score: number;
}

/**
 * 给一组候选节点打分（0–100）。
 * 权重与 `heuristic.scoreCandidateGroup` 同源，但这里没有站点配置，
 * 所以把「结构相似度」提上来当作主证据，并且明确惩罚「目录型」节点组。
 */
function scoreGroup(nodes: Element[], parent: Element, texts: string[]): number {
  const sample = nodes.slice(0, 30);
  const n = sample.length;
  if (!n) return 0;

  // 这一组是「脚本/序列化数据」而不是对话：直接否决，不给任何分数
  if (texts.filter((t) => SCRIPTISH_TEXT.test(t.slice(0, 400))).length >= Math.max(1, Math.ceil(n * 0.3))) {
    return 0;
  }

  let roleHits = 0;
  let mdHits = 0;
  let lenOk = 0;
  let links = 0;
  let total = 0;
  let altN = 0;
  let altOk = 0;
  let prevRole: MessageRole | null = null;

  sample.forEach((el, i) => {
    const role = guessRole(el);
    if (role) roleHits++;
    if (hasMarkdownShape(el)) mdHits++;
    if (isLinkLike(el)) links++;
    const len = texts[i]?.length ?? 0;
    total += len;
    if (len >= 12 && len <= 12_000) lenOk++;
    if (role && prevRole) {
      altN++;
      if (role !== prevRole) altOk++;
    }
    if (role) prevRole = role;
  });

  const avg = total / n;
  let score = 0;
  score += 22 * shapeSimilarity(sample);
  score += 20 * (mdHits / n);
  score += 18 * (roleHits / n);
  score += 15 * (lenOk / n);
  score += 10 * Math.min(1, n / 4);
  // 交替性只在真判出角色时才作数，否则等于用假设证明假设
  if (roleHits / n >= 0.6 && altN) score += 8 * (altOk / altN);

  score -= 30 * (links / n); // 清一色链接 → 导航/历史列表
  // 一组裸段落：这是长回答内部的段落组，不是消息列表
  score -= 20 * (sample.filter((el) => TEXTY_TAGS.has(el.tagName)).length / n);
  if (avg < 15) score -= 25; // 全是短碎片（按钮、标签）
  if (avg > 15_000) score -= 30; // 抓到了整页/整个消息区容器
  if (nodes.length > 80 && avg < 60) score -= 15;
  if (CHROME_HINT.test(`${classNameOf(parent)} ${parent.id} ${attrOf(parent, 'data-testid') ?? ''}`)) score -= 20;
  if (tooNarrow(parent)) score -= 25;
  /**
   * 直接挂在 `body` / `html` 上的「子节点组」几乎都是页面级布局
   * （应用外壳、注入的脚本、noscript、埋点 iframe），不是消息列表。
   * MiniMax 的 `body` 组（35 个节点）就是这样拿到 47 分的。
   */
  if (parent === parent.ownerDocument?.body || parent === parent.ownerDocument?.documentElement) {
    score -= 35;
  }
  // 组内成员把侧边栏也包进来了：这是布局容器，不是消息。
  // 只看前 6 个（querySelector 一个复合选择器不便宜，几百个候选组会拖慢快照）
  if (n <= 12 && spansChrome(sample.slice(0, 6))) score -= 40;
  /**
   * 左右分栏（`[侧边栏, 正文]`）：两个成员里只有一个是窄靠左的 —— 那不是消息。
   * ima 的 `_expandableSidebarPanel` 就是这样拿到 71 分、压过真正的消息组的。
   */
  if (n === 2 && sample.filter((el) => tooNarrow(el)).length === 1) score -= 35;
  /**
   * 一问一答的形状：先一条短提问、再一条长回答。
   * ima 的 `_scrollWrap`（[提问, 回答]）和 `_container`（[提问, 输入框]）同分，
   * 靠这个把「一轮对话」和「正文 + 输入框」分开。
   */
  if (n >= 2 && (texts[0]?.length ?? 0) <= 160 && (texts[1]?.length ?? 0) >= 200) score += 8;
  return score;
}

/**
 * 在页面里发现「像消息列表」的节点组，按分数从高到低返回。
 * 只扫结构容器，跳过语义骨架（nav/aside/header/footer），不做任何 class 匹配。
 */
export function discoverGroups(root: ParentNode): GroupCandidate[] {
  const start = root instanceof Document ? root.body : (root as Element | null);
  if (!start) return [];

  const out: GroupCandidate[] = [];
  const queue: Element[] = [start];
  let visited = 0;
  // 用下标游标而不是 shift()：shift 是 O(n)，几千节点时会白花时间
  for (let head = 0; head < queue.length && visited < MAX_VISITED; head++) {
    const el = queue[head]!;
    visited++;
    if (isChromeTag(el) || isHidden(el)) continue;

    const children = Array.from(el.children);
    if (children.length >= MIN_NODES && children.length <= MAX_NODES * 2) {
      // 空白子节点（头像、图标、分隔线）不参与，但文本要跟着节点一起配对，别错位
      const pairs = children
        .filter((k) => !isChromeTag(k) && !isHidden(k))
        .map((k) => ({ el: k, text: textOf(k) }))
        .filter((p) => p.text.length >= 2);
      if (pairs.length >= MIN_NODES && pairs.length <= MAX_NODES) {
        const score = scoreGroup(
          pairs.map((p) => p.el),
          el,
          pairs.map((p) => p.text),
        );
        if (score > 0) out.push({ parent: el, nodes: pairs.map((p) => p.el), score });
      }
    }

    for (const c of children) queue.push(c);
  }

  return out.sort((a, b) => b.score - a.score);
}

/** 外层节点是否把一组成员全包住了 */
function wrapsAll(outer: Element, nodes: Element[]): boolean {
  return nodes.every((n) => outer === n || outer.contains(n));
}

/**
 * 取最佳候选；分数不够就返回 null（宁可不猜，也不导出一锅汤）。
 *
 * **往外一层**：自愈只在「一组同级节点」里挑，而页面里同一段对话往往会形成多层候选：
 *
 *   4 × 一轮（提问 + 搜索卡片 + 回答）   ← 真正想要的那层
 *        3 × 回答内部的块（搜索卡片 / 正文 / 追问提示）
 *
 * 内层因为「结构更像、markdown 更多」经常分更高（文心 83 vs 67、星火 71 vs 65），
 * 于是导出的就是「一轮里的三个碎片」，条数对了内容却是残的。所以选完之后再看一眼：
 * 如果这一组整组都被**另一个候选组的某一个节点**包住，就升到那一层，最多升 3 级。
 */
export function pickBestGroup(root: ParentNode): GroupCandidate | null {
  const all = discoverGroups(root);
  if (!all.length) return null;
  let best = all[0]!;
  const seen = new Set<GroupCandidate>([best]);

  for (let hop = 0; hop < 3; hop++) {
    const candidates = all.filter(
      (c) =>
        !seen.has(c) &&
        c.score >= best.score - 22 &&
        c.score >= MIN_GROUP_SCORE - 5 &&
        // 外层必须是「一组同类的东西」：≥3 个成员，或 2 个都很长。
        // 否则会把 `[正文, 输入框]`、`[侧边栏, 正文]` 这种外壳当成上一层。
        (c.nodes.length >= 3 || c.nodes.every((n) => textOf(n).length >= 80)) &&
        c.nodes.some((n) => wrapsAll(n, best.nodes)),
    );
    if (!candidates.length) break;
    // 同一层可能有多个视角（父节点不同），取覆盖节点最多的那个
    const outer = candidates.reduce((a, b) => (b.nodes.length > a.nodes.length ? b : a));
    seen.add(outer);
    best = outer;
  }

  if (best.score < MIN_GROUP_SCORE) return null;
  // 容器里唯一的角色标签就是这条消息的角色（ChatGPT 的 sr-only h4）：顺手记下来
  return { ...best, nodes: liftRoleHints(best.nodes) };
}

/** 中间那层「过程/进度」块：夹在提问和回答之间，不是一条消息 */
const PROCESS_HINT =
  /(已完成|共\s*用\s*时|耗时|执行中|正在执行|工具调用|运行代码|搜索\s*\d+\s*个关键词|思考中|thinking|reasoning|loading)/i;

/**
 * 把「一轮问答的容器」拆成「提问 / 回答」。
 *
 * 文心一言、讯飞星火的 DOM 是「一轮一个容器，容器里既有用户提问、也有 AI 回答」，
 * 自愈只能把整个容器当成一条消息 —— 导出的 md 里提问和回答糊在一起，角色还是错的。
 * 这里按子节点的角色证据拆开；夹在中间的过程块（「任务已完成 ・ 共用时 31 s」）
 * 直接丢掉，它既不是提问也不是回答。
 *
 * 只在「容器本身判不出角色、且恰好有一个 user 子节点 + 至少一个 assistant 子节点」
 * 时动手，其余原样返回。
 */
export function splitTurnNodes(nodes: Element[]): Element[] {
  const out: Element[] = [];
  for (const node of nodes) {
    let kids: Element[] = [];
    try {
      kids = Array.from(node.children).filter((k) => !isHidden(k) && textOf(k).length >= 2);
    } catch {
      kids = [];
    }
    // 一轮容器里除了「提问 / 过程 / 回答」还常挂追问建议、操作栏：放宽到 8 个
    if (kids.length < 2 || kids.length > 8 || guessRole(node)) {
      out.push(node);
      continue;
    }
    const roles = kids.map((k) => guessRole(k));
    const userN = roles.filter((r) => r === 'user').length;
    const aiN = roles.filter((r) => r === 'assistant').length;
    const firstUser = roles.indexOf('user');
    const lastAi = roles.lastIndexOf('assistant');
    /**
     * 一轮对话的形状是「先提问、后回答」：
     *  - 只能有一个提问（多个说明是「提问 + 提问里的卡片」这种结构，主流程另有处理）
     *  - 提问必须在前（允许前面有一个头像/序号节点）
     *  - 回答必须在提问之后
     *
     * 千问的「AI 生成的文件卡片」挂在第二个 `[data-chat-question-wrap]` 里，
     * 类名带 `question` 会被判成 user —— 位置不对就不拆，避免把一张卡片拆成一条用户消息。
     */
    if (userN !== 1 || aiN < 1 || firstUser > 1 || lastAi <= firstUser) {
      out.push(node);
      continue;
    }
    const kept = kids.filter((k, i) => {
      if (roles[i]) return true;
      const between = roles.slice(0, i).includes('user') && roles.slice(i + 1).includes('assistant');
      const text = textOf(k);
      return !(between && text.length < 800 && PROCESS_HINT.test(text));
    });
    if (kept.length >= 2) out.push(...kept);
    else out.push(node);
  }
  return out;
}

/**
 * 这个容器像不像「一轮问答」（提问 + 过程 + 回答）？
 *
 * 先看角色证据；角色判不出来时退到形状：第一条短、最后一条明显更长。
 * 只用来判断**能不能往外展开**，不参与正文提取，判错最多是多展开一层。
 */
function looksLikeTurn(el: Element): boolean {
  let kids: Element[] = [];
  try {
    kids = Array.from(el.children).filter((k) => !isHidden(k) && textOf(k).length >= 2);
  } catch {
    return false;
  }
  // 一轮里除了「提问 + 回答」还常挂搜索卡片、操作栏、追问提示：放宽到 8 个
  if (kids.length < 2 || kids.length > 8) return false;
  const roles = kids.map((k) => guessRole(k));
  const users = roles.filter((r) => r === 'user').length;
  const ais = roles.filter((r) => r === 'assistant').length;
  if (users === 1 && ais >= 1) return true;
  // 角色全判不出来：看「短提问 + 后面有一段明显更长的内容」的形状。
  // 取「后续最大长度」而不是「最后一条」—— 很多站点把操作栏挂在回答下面，
  // 最后一条永远是 5 个字的按钮，用 last 判会把整轮判成「不是轮次」。
  const lens = kids.map((k) => textOf(k).length);
  const first = lens[0] ?? 0;
  const rest = lens.slice(1).reduce((n, v) => (v > n ? v : n), 0);
  return first <= 200 && rest >= Math.max(12, first * 1.5);
}

/** 一轮容器里的「消息」子节点：丢掉头像/操作栏/过程块 */
function messageKidsOf(turn: Element): Element[] {
  let kids: Element[] = [];
  try {
    kids = Array.from(turn.children).filter((k) => !isHidden(k) && textOf(k).length >= 2);
  } catch {
    return [];
  }
  const kept = kids.filter((k, i) => {
    // 第一条是提问，哪怕只有两个字（「你好」）也要留
    if (i === 0) return true;
    const t = textOf(k);
    // 纯图片/文件卡片也算一条（用户只发图、回答只有一张配图）
    if (t.length < 8) return Boolean(k.querySelector('img'));
    if (t.length < 800 && PROCESS_HINT.test(t)) return false;
    return true;
  });
  // 过滤太狠会把这一轮整段吃掉：宁可多留一个操作栏，也不能少一轮
  return kept.length >= 2 ? kept : kids;
}

/**
 * 两个元素是不是「同一个组件的两次渲染」。
 *
 * 原来只比 `tagName.className` 全串相等。真实站点经常给当前轮次多挂一个
 * `active` / `_selected_xxx` 修饰类，或者同一组件在不同模式下带不同后缀 ——
 * 全串比较会漏掉一半容器，展开后仍然「不全」。
 * 现在按「标签相同 + 主干类名相同（取最长 token）/ 子结构相同」判。
 */
function primaryToken(cls: string): string {
  const toks = cls.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
  return toks[0] ?? '';
}

function sameTurnShape(a: Element, b: Element): boolean {
  if (a === b) return true;
  if (a.tagName !== b.tagName) return false;
  const ca = classNameOf(a);
  const cb = classNameOf(b);
  if (ca && ca === cb) return true;
  if (!ca || !cb) return !ca && !cb && shapeOf(a) === shapeOf(b);
  const pa = primaryToken(ca);
  const pb = primaryToken(cb);
  if (pa && pa === pb) return true;
  return shapeOf(a) === shapeOf(b);
}

/**
 * 「一轮一个容器」的站点要往外展开一层。
 *
 * 文心一言的 DOM 是 `chat-qa-container` × N，每个容器里装 [提问, 搜索卡片/过程, 回答]。
 * 结构自愈常常只认到**某一个容器里的几条**，于是「抓取页面对话不全」——
 * 实际上同一页还有前几轮。
 *
 * 这里判断：如果这一组的父节点本身像「一轮」，就把祖先下同构的兄弟容器
 * 全部展开成消息级节点。展开后必须**确实多出两条以上**，否则原样返回
 * （单轮会话不该被这步改动）。
 */
export function widenTurnGroups(nodes: Element[]): Element[] {
  if (!nodes.length || nodes.length > 10) return nodes;
  const parent = nodes[0]?.parentElement;
  if (!parent) return nodes;
  const doc = parent.ownerDocument;
  if (parent === doc?.body || parent === doc?.documentElement) return nodes;
  if (!nodes.every((n) => n.parentElement === parent)) return nodes;
  if (!looksLikeTurn(parent)) return nodes;

  /**
   * 兄弟容器可能挂在祖父，也可能再外面包了一层（按日期/分组）：
   * 逐层往外找，找到第一层「≥2 个同构容器」就停。
   */
  let turns: Element[] = [];
  let anc: Element | null = parent.parentElement;
  for (let hop = 0; hop < 2 && anc; hop++, anc = anc.parentElement) {
    if (anc === doc?.body || anc === doc?.documentElement) break;
    const kids = Array.from(anc.children);
    const direct = kids.filter((el) => sameTurnShape(el, parent));
    if (direct.length >= 2) {
      turns = direct;
      break;
    }
    // 每个容器被单独包了一层：取「子节点的子节点」里同构的那些
    const nested = kids.flatMap((k) =>
      sameTurnShape(k, parent) ? [k] : Array.from(k.children).filter((c) => sameTurnShape(c, parent)),
    );
    if (nested.length >= 2) {
      turns = nested;
      break;
    }
  }
  if (turns.length < 2) return nodes;

  const flat: Element[] = [];
  for (const t of turns) flat.push(...messageKidsOf(t));
  if (flat.length < nodes.length + 2) return nodes;
  return flat.sort(documentOrder);
}

/**
 * 一组节点 → 轮次。角色判不出时按「与上一条相反」兜底；
 * 思考块走文案锚点分离，正文里不会带思考过程。
 */
export function structureTurns(nodes: Element[], limit = 300): RawTurn[] {
  const out: RawTurn[] = [];
  let prev: MessageRole | null = null;

  for (const node of splitTurnNodes(expandRoleLabels(liftRoleHints(nodes))).slice(0, limit)) {
    const anchors = findThinkingAnchors(node);
    const thinking = anchors[0] ? domToText(anchors[0]) : '';
    const rawContent = anchors.length ? domToTextExcluding(node, undefined, anchors) : domToText(node);
    const content = stripRoleHeading(rawContent);
    if (!content && !thinking) continue;
    const role: MessageRole = guessRole(node) ?? (prev === 'user' ? 'assistant' : 'user');
    prev = role;
    out.push({
      role,
      content,
      ...(thinking ? { thinking } : {}),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 页面框架剔除（整页快照用）
 *
 * 快照只在「结构也找不到」时用，所以它必须看起来像对话，而不是像网页。
 * 剔的顺序：语义骨架（nav/aside/header/footer/role）→ 目录型容器（子节点全是链接）
 * → 几何窄列（有布局信息时）。几何必须**在原树上**判，再按「子节点序号路径」
 * 在克隆体上删同位置节点 —— 这样不改真实 DOM，也不会删错。
 * ------------------------------------------------------------------ */

function pathTo(root: Element, node: Element): number[] | null {
  return childPath(root, node);
}

const nodeAt = descend;

/** 元素到 region 的层级（只看元素父链，成本低） */
function depthIn(el: Element, root: Element): number {
  let d = 0;
  let p: Element | null = el;
  while (p && p !== root && d <= 8) {
    p = p.parentElement;
    d++;
  }
  return d;
}

/** 找出该区域内属于「页面框架」的元素（原树上的引用） */
export function findChromeRegions(region: Element): Element[] {
  const out: Element[] = [];
  // getBoundingClientRect 会强制同步布局，很贵：只对「有多个子节点、文本不太少」的容器问，
  // 并且给一个硬上限，几千节点的页面也不会因为剔框架而卡住
  let rectCalls = 0;

  const candidates = Array.from(region.querySelectorAll('*')).slice(0, 2500);
  for (const el of candidates) {
    if (isChromeTag(el)) {
      out.push(el);
      continue;
    }
    const kids = Array.from(el.children);
    // 目录型容器：≥3 个子节点且都是链接项（侧边栏历史列表、推荐问题列表）
    if (kids.length >= 3 && kids.every((k) => isLinkLike(k))) {
      out.push(el);
      continue;
    }
    // 几何判定只对靠上层的布局容器做：深层元素再窄也只是消息内部的东西
    if (rectCalls < 200 && kids.length >= 2 && kids.length <= 40 && depthIn(el, region) <= 6) {
      rectCalls++;
      if (tooNarrow(el)) out.push(el);
    }
  }

  // 只留最外层：父子都命中时删父就够，别把路径算重
  const set = new Set(out);
  return out.filter((el) => {
    let p: Element | null = el.parentElement;
    for (let i = 0; i < 30 && p; i++, p = p.parentElement) if (set.has(p)) return false;
    return true;
  });
}

/** 页面框架的命名线索：剔掉之后快照才像「对话」而不像「网页」 */
const CHROME_CLASS_SELECTORS = [
  '[class*="sidebar" i]',
  '[class*="side-bar" i]',
  '[class*="sider" i]',
  '[class*="navbar" i]',
  '[class*="nav-bar" i]',
  '[class*="toolbar" i]',
  '[class*="tool-bar" i]',
  '[class*="page-header" i]',
  '[class*="page-footer" i]',
  '[role="toolbar"]',
  '[role="menu"]',
];

/**
 * 区域内文本（已剔页面框架）。`region` 是真实 DOM，内部自己克隆，不改页面。
 */
export function textWithoutChrome(region: Element): string {
  const chrome = findChromeRegions(region);
  const clone = region.cloneNode(true) as Element;
  const paths = chrome
    .map((el) => pathTo(region, el))
    .filter((p): p is number[] => Array.isArray(p) && p.length > 0);
  // 关键：先把路径全部解析成克隆体上的元素，再统一删除。
  // 边解析边删会因为「兄弟节点删除后索引前移」删错同层后面的节点。
  const targets: Element[] = [];
  for (const p of paths) {
    const node = nodeAt(clone, p);
    if (node && node !== clone) targets.push(node);
  }
  for (const node of targets) node.remove();
  // 命名线索与语义骨架在克隆体上再兜一遍（路径对齐失效时的保险）
  for (const sel of ['nav', 'aside', 'header', 'footer', ...CHROME_CLASS_SELECTORS]) {
    try {
      clone.querySelectorAll(sel).forEach((n) => n.remove());
    } catch {
      /* 无效选择器忽略 */
    }
  }
  return domToText(clone);
}

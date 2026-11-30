/**
 * L2 · 页面快照（排障）
 *
 * 「抓不全」时唯一能定性的是：**扩展眼里的页面到底长什么样**。
 * 这里把选择器命中数、解析出的轮数、首条消息的标记、侧边栏认出的会话、
 * 页面里的 data-* 属性、可滚动容器都压成一份小 JSON（几十 KB 以内），
 * 用户点一下就能导出来。不采集正文以外的私人信息（正文只留前 60 字）。
 */
import type { PageProbe, PageProbeInsight, PageProbeScroller, SiteKey } from '@/utils/shared/api-types';
import type { RawConversation } from './types';
import { textOf } from './dom';
import {
  collectRows,
  countChatAnchors,
  diagnoseRowGroups,
  isClickableNow,
  isRowActive,
  isRowActiveLoose,
} from './sidebar';
import { findFileCards, isFileCard } from './cards';
import { discoverGroups } from './structure';

export interface ProbeConfig {
  messageSelectors?: string[];
  listSelectors?: string[];
  listTitleSelectors?: string[];
}

const MAX_TURNS = 40;
const MAX_ROWS = 30;
const MAX_ATTR_SCAN = 3000;
const MAX_CLS = 90;

function truncCls(el: Element): string {
  const cls = typeof el.className === 'string' ? el.className : '';
  return cls.replace(/\s+/g, ' ').trim().slice(0, MAX_CLS);
}

function countSelector(doc: Document, selector: string): number {
  try {
    return doc.querySelectorAll(selector).length;
  } catch {
    return -1; // 选择器本身写错了也是一种「抓不全」的原因
  }
}

function dataAttrStats(doc: Document): { name: string; count: number }[] {
  const stats = new Map<string, number>();
  const all = Array.from(doc.querySelectorAll('*')).slice(0, MAX_ATTR_SCAN);
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      if (!attr.name.startsWith('data-')) continue;
      stats.set(attr.name, (stats.get(attr.name) ?? 0) + 1);
    }
  }
  return [...stats.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 24);
}

function scrollersOf(doc: Document): PageProbeScroller[] {
  const out: PageProbeScroller[] = [];
  for (const el of Array.from(doc.querySelectorAll('div,main,section,ul'))) {
    if (el.scrollHeight <= el.clientHeight + 40) continue;
    out.push({
      tag: el.tagName.toLowerCase(),
      cls: truncCls(el),
      scrollTop: Math.round(el.scrollTop),
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      children: el.children.length,
    });
    if (out.length >= 5) break;
  }
  return out;
}

/** 子节点轮廓（只看 tag / class / data-* 名字，不含正文） */
function outlineOf(el: Element, max = 14): string[] {
  const out: string[] = [];
  const walk = (root: Element, depth: number) => {
    if (out.length >= max || depth > 3) return;
    for (const child of Array.from(root.children)) {
      if (out.length >= max) return;
      const attrs = Array.from(child.attributes)
        .filter((a) => a.name.startsWith('data-'))
        .map((a) => a.name)
        .slice(0, 4);
      out.push(`${'  '.repeat(depth)}${child.tagName.toLowerCase()}.${truncCls(child).split(' ')[0] ?? ''}${attrs.length ? ` [${attrs.join(',')}]` : ''}`);
      walk(child, depth + 1);
    }
  };
  walk(el, 1);
  return out;
}

function nodeBrief(el: Element): { tag: string; cls: string; attrs: string; textLen: number; outline: string[] } {
  const attrs: string[] = [];
  for (const a of Array.from(el.attributes)) {
    if (a.name === 'class' || a.name === 'style') continue;
    const v = a.value.length > 40 ? `${a.value.slice(0, 40)}…` : a.value;
    attrs.push(`${a.name}="${v}"`);
  }
  return {
    tag: el.tagName.toLowerCase(),
    cls: truncCls(el),
    attrs: attrs.slice(0, 8).join(' '),
    textLen: textOf(el).length,
    outline: outlineOf(el),
  };
}

/** 真正的消息节点数（含去嵌套）——与「选择器命中数」不等时要怀疑卡片/嵌套误判 */
function chooseResolved(doc: Document, cfg: ProbeConfig): number {
  const selectors = cfg.messageSelectors ?? [];
  if (!selectors.length) return 0;
  const seen = new Set<Element>();
  for (const sel of selectors) {
    try {
      for (const el of Array.from(doc.querySelectorAll(sel))) seen.add(el);
    } catch {
      /* ignore */
    }
  }
  // 卡片本身就是「内容」，不是消息；嵌套节点也只算最外层
  const list = [...seen].filter((el) => !isFileCard(el));
  const top = list.filter((el) => !list.some((o) => o !== el && o.contains(el)));
  return top.length;
}

/** iframe：站点把聊天区放进了子文档时，普通 querySelector 永远查不到 */
function framesOf(doc: Document): NonNullable<PageProbe['frames']> {
  const out: NonNullable<PageProbe['frames']> = [];
  let frames: Element[] = [];
  try {
    frames = Array.from(doc.querySelectorAll('iframe,frame')).slice(0, 6);
  } catch {
    return out;
  }
  for (const f of frames) {
    const src = (f.getAttribute('src') ?? '').slice(0, 180);
    let sameOrigin = false;
    let elements = 0;
    try {
      const inner = (f as HTMLIFrameElement).contentDocument;
      if (inner) {
        sameOrigin = true;
        elements = inner.querySelectorAll('*').length;
      }
    } catch {
      sameOrigin = false;
    }
    out.push({ src, sameOrigin, elements });
  }
  return out;
}

/** shadow DOM 宿主数量：这是「页面上明明有字、扩展里一片空」的另一个常见原因 */
function shadowHostCount(doc: Document): number {
  let n = 0;
  try {
    for (const el of Array.from(doc.querySelectorAll('*')).slice(0, MAX_ATTR_SCAN)) {
      if ((el as HTMLElement).shadowRoot) n++;
    }
  } catch {
    return n;
  }
  return n;
}

const CHROME_BOX =
  'nav,aside,header,footer,[role="navigation"],[class*="sidebar"],[class*="history"],[class*="conv-list"],[class*="session-list"]';

/** 「可能被当成标题」的文本：带 chrome 标记，便于区分「真标题」和「栏目名」 */
function titleCandidatesOf(doc: Document): NonNullable<PageProbe['titleCandidates']> {
  const out: NonNullable<PageProbe['titleCandidates']> = [];
  const seen = new Set<string>();
  for (const sel of ['h1', 'h2', 'h3', '[class*="title"]', '[class*="name"]']) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(sel)).slice(0, 8);
    } catch {
      continue;
    }
    for (const el of els) {
      const text = textOf(el).replace(/\s+/g, ' ').trim();
      if (!text || text.length > 80) continue;
      if (seen.has(text)) continue;
      seen.add(text);
      let chrome = false;
      try {
        chrome = Boolean(el.closest(CHROME_BOX));
      } catch {
        chrome = false;
      }
      out.push({
        text,
        tag: el.tagName.toLowerCase(),
        cls: truncCls(el).split(' ')[0] ?? '',
        chrome,
      });
      if (out.length >= 12) return out;
    }
  }
  return out;
}

/** 结构自愈的前几个候选组：能看出「消息结构存在但分数不够」 */
function groupsOf(doc: Document): NonNullable<PageProbe['groups']> {
  let list: ReturnType<typeof discoverGroups> = [];
  try {
    list = discoverGroups(doc).slice(0, 4);
  } catch {
    return [];
  }
  return list.map((g) => ({
    parent: `${g.parent.tagName.toLowerCase()}.${truncCls(g.parent).split(' ')[0] ?? ''}`,
    count: g.nodes.length,
    score: Math.round(g.score),
    heads: g.nodes.slice(0, 3).map((n) => textOf(n).replace(/\s+/g, ' ').slice(0, 40)),
  }));
}

export function buildPageProbe(p: {
  site: SiteKey;
  adapterVersion: number;
  url: string;
  doc: Document;
  cfg: ProbeConfig;
  raw: RawConversation | null;
  virtualScroll?: boolean;
  insight?: PageProbeInsight;
  scrollProbe?: import('@/utils/shared/api-types').PageProbeScroll;
}): PageProbe {
  const { doc, cfg, raw } = p;
  const selectors = cfg.messageSelectors ?? [];
  const messageHits = selectors.map((selector) => ({ selector, count: countSelector(doc, selector) }));
  const chosen = messageHits.find((h) => h.count > 0)?.selector ?? null;

  const samples: PageProbe['samples'] = [];
  if (chosen) {
    try {
      for (const el of Array.from(doc.querySelectorAll(chosen)).slice(0, 3)) samples.push(nodeBrief(el));
    } catch {
      /* 选择器异常时忽略采样 */
    }
  }

  // 即使站点配置里没有 listSelectors，也要试一次 data-*id 通道
  let pageUrl: URL | undefined;
  try {
    pageUrl = new URL(p.url);
  } catch {
    pageUrl = undefined;
  }
  const rows = collectRows(doc, {
    listSelectors: cfg.listSelectors ?? [],
    listTitleSelectors: cfg.listTitleSelectors ?? [],
    ...(pageUrl ? { pageUrl } : {}),
  });
  const active = rows.find((r) => isRowActiveLoose(r.node)) ?? null;

  const cards = findFileCards(doc, 10);
  const turns = raw?.turns ?? [];
  const list = turns.slice(0, MAX_TURNS).map((t) => ({
    role: t.role,
    len: t.content.length,
    head: t.content.replace(/\s+/g, ' ').slice(0, 60),
    ...(t.thinking ? { thinkingLen: t.thinking.length } : {}),
    ...(t.attachments?.length ? { attachments: t.attachments.length } : {}),
  }));

  return {
    generatedAt: new Date().toISOString(),
    site: p.site,
    adapterVersion: p.adapterVersion,
    url: p.url,
    docTitle: doc.title ?? '',
    parsedTitle: raw?.title ?? null,
    remoteId: raw?.remoteId ?? null,
    remoteIdSource: raw?.remoteIdSource ?? null,
    messageHits,
    chosenSelector: chosen,
    samples,
    turns: {
      count: turns.length,
      chars: turns.reduce((n, t) => n + t.content.length, 0),
      ...(raw?.lastMessageAt ? { lastMessageAt: raw.lastMessageAt } : {}),
      virtualScroll: Boolean(p.virtualScroll),
      list,
    },
    sidebar: {
      count: rows.length,
      // 页面里「像会话链接」的锚点数：跟 count 对照能区分「页面没有链接」和
      // 「有链接但没被认出来」（批量采集失败时第一时间看这两个数字）
      chatAnchors: countChatAnchors(doc),
      activeTitle: active?.title ?? null,
      rows: rows.slice(0, MAX_ROWS).map((r) => ({
        id: r.id,
        title: r.title,
        href: r.href,
        active: isRowActiveLoose(r.node),
        // 宽松/严格打架 = 高亮挂在行内的一层壳上：批量「当前页也打不开」的第一现场
        activeStrict: isRowActive(r.node),
        // 抽屉收起时行还在 DOM 里但点不动：批量「未能打开目标会话」的第一现场
        clickable: isClickableNow(r.node),
      })),
      candidates: diagnoseRowGroups(doc, 4),
    },
    fileCards: {
      count: cards.length,
      names: cards.map((c) => c.name),
      result: cards.filter((c) => c.kind === 'result').length,
      upload: cards.filter((c) => c.kind === 'upload').length,
    },
    resolvedCount: chooseResolved(doc, cfg),
    dataAttrs: dataAttrStats(doc),
    scrollers: scrollersOf(doc),
    doc: {
      elements: doc.querySelectorAll('*').length,
      textLength: (doc.body?.textContent ?? '').length,
    },
    frames: framesOf(doc),
    shadowHosts: shadowHostCount(doc),
    titleCandidates: titleCandidatesOf(doc),
    groups: groupsOf(doc),
    ...(p.insight ? { insight: p.insight } : {}),
    ...(p.scrollProbe ? { scrollProbe: p.scrollProbe } : {}),
  };
}

/** 站点不认识时也能给出最小可用快照 */
export function minimalProbe(p: {
  site: SiteKey;
  url: string;
  doc: Document;
  messageSelectors?: string[];
}): PageProbe {
  return buildPageProbe({
    site: p.site,
    adapterVersion: 0,
    url: p.url,
    doc: p.doc,
    cfg: { messageSelectors: p.messageSelectors ?? [] },
    raw: null,
  });
}

/** 汇总多个页面快照，导出成一份文件 */
export function probeFileName(now = new Date()): string {
  const d = now.toISOString().slice(0, 10);
  return `aick-page-probe-${d}.json`;
}

/** 供 UI 预览：标题 + 一句结论 */
export function probeSummary(p: PageProbe): string {
  const hits = p.messageHits.filter((h) => h.count > 0).length;
  const cards = p.fileCards.count
    ? ` · 文件卡片 ${p.fileCards.count} 张（AI ${p.fileCards.result ?? 0} / 上传 ${p.fileCards.upload ?? 0}）`
    : '';
  const src = p.insight
    ? ` · 节点来源 ${
        p.insight.resolvedBy === 'auto'
          ? `结构自愈(${p.insight.autoScore ?? 0} 分)`
          : p.insight.resolvedBy === 'selector'
            ? `选择器(${p.insight.selectorScore} 分)`
            : '未命中'
      }${p.insight.thinkingAnchors ? ` · 思考锚点 ${p.insight.thinkingAnchors}` : ''}`
    : '';
  const side =
    p.sidebar.count > 0
      ? `侧边栏 ${p.sidebar.count} 条`
      : p.sidebar.chatAnchors
        ? `侧边栏 0 条（页面有 ${p.sidebar.chatAnchors} 个会话链接未被认出）`
        : '侧边栏 0 条';

  /**
   * 0 轮时给一句「最可能的成因」。
   * 这三种情况（iframe / shadow DOM / 候选行被打分挡掉）在页面上看不出区别，
   * 但修的地方完全不同，不写出来就只能靠猜。
   */
  const why: string[] = [];
  if (p.turns.count === 0) {
    if (p.frames?.some((f) => f.sameOrigin && f.elements > 20)) why.push('对话内容在 iframe 里');
    if ((p.shadowHosts ?? 0) > 0) why.push(`页面有 ${p.shadowHosts} 个 shadow DOM 宿主`);
    if (p.sidebar.count === 0 && (p.sidebar.candidates?.length ?? 0) > 0) {
      why.push(`侧边栏有 ${p.sidebar.candidates!.length} 组候选行但都被判成非会话`);
    }
  }
  const hint = why.length ? ` · ⚠️ ${why.join('，')}` : '';

  /**
   * 「翻到顶能多出新消息」= 消息是按需挂载的。
   * 这一条直接决定「导出不全」是站点本来就短，还是我们没翻屏 —— 必须写出来。
   */
  const sp = p.scrollProbe;
  const scrollHint = sp
    ? sp.after > sp.before
      ? ` · 翻到顶多出 ${sp.after - sp.before} 条（消息按需挂载）`
      : sp.bounced
        ? ' · ⚠️ 滚动会被拉回底部'
        : ''
    : '';

  return `${p.site} · 消息 ${p.turns.count} 轮 / ${p.turns.chars} 字 · ${side} · 选择器命中 ${hits}/${p.messageHits.length}${src}${cards}${scrollHint}${hint}`;
}

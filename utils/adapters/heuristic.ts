/**
 * L2 · 启发式适配器工厂
 *
 * 15 站里多数站点的 DOM 结构高度相似（消息列表 + 角色标记 + markdown 容器），
 * 差异集中在选择器。这里把「解析流程」收敛成一份，站点适配器只提供选择器配置。
 * 选择器全部写成并列多套，站点改版时只改配置、不改流程。
 */
import type { Account, MessageRole, SiteKey } from '@/utils/shared/types';
import { KeeperError } from '@/utils/shared/errors';
import { UNKNOWN_ACCOUNT_NAME } from '@/utils/shared/account';
import { isHostMatch, normalizeTitle, quickHash, shortHash } from '@/utils/shared/util';
import type {
  AdapterContext,
  ConvStub,
  OpenOutcome,
  RawAttachment,
  RawConversation,
  RawTurn,
  ReadinessOptions,
  ReadinessResult,
  SiteAdapter,
} from './types';
import {
  attrOf,
  contentSignature,
  domToText,
  domToTextExcluding,
  guessAvatarUrl,
  guessDisplayName,
  imageIdentity,
  isDecorativeImage,
  qs,
  qsAll,
  stripRoleHeading,
  textOf,
} from './dom';
import { readIdentity } from './identity';
import {
  activeRow,
  cleanRowTitle,
  clickRow,
  collectRows,
  convIdFromAnywhere,
  findScrollableAncestor,
  isChromeTitle,
  isClickableNow,
  isRowActive,
  isRowActiveLoose,
  pageAccountTitles,
  revealHistoryPanel,
  rowClickCandidates,
  rowCopies,
  routeKeyOf,
  routePathOf,
  type RowQuery,
  type SidebarRow,
} from './sidebar';
import { waitForStable } from './readiness';
import { sniffedMessageTime, sniffedTimeFor } from './netsniff';
import { findThinkingAnchors } from './anchors';
import {
  expandRoleLabels,
  hintedRoleOf,
  isInvisible,
  liftRoleHints,
  pickBestGroup,
  splitTurnNodes,
  textWithoutChrome,
  widenTurnGroups,
} from './structure';
import { buildPageProbe } from './diagnostics';
import { findFileCardEntries, isFileCard } from './cards';
import { resolveAttachmentName } from './naming';

export interface HeuristicConfig {
  id: SiteKey;
  version: number;
  displayName: string;
  hosts: string[];
  /** 会话页 URL → remoteId */
  remoteIdFromUrl?: (url: URL) => string | null;
  titleSelectors?: string[];
  /** 从 document.title 里清洗标题 */
  cleanDocTitle?: (t: string) => string;
  /** 消息节点选择器（并列多套） */
  messageSelectors: string[];
  /** 角色来源：属性名（如 data-message-author-role） */
  roleAttr?: string;
  /** 角色来源属性名（多套并列，按顺序命中即止） */
  roleAttrs?: string[];
  /** 用户消息专属选择器（命中即 user） */
  userSelectors?: string[];
  /** 助手消息专属选择器 */
  assistantSelectors?: string[];
  /** 类名提示 */
  roleClassHints?: { user: RegExp; assistant: RegExp };
  contentSelectors?: string[];
  thinkingSelectors?: string[];
  /**
   * 思考块的「文案锚点」兜底（默认开）。
   *
   * thinkingSelectors 是 class 选择器，改版就废；这里按「思考过程/已深度思考/
   * 思考已完成…」这类 UI 文案 + 可交互语义找折叠块，跨站点通用。
   * 只在 class 选择器没命中时才跑，不会拖慢正常解析。
   */
  thinkingAnchors?: boolean;
  modelSelectors?: string[];
  /** 从正文/标题推断模型名（如 deepseek-reasoner） */
  modelHints?: { pattern: RegExp; model: string }[];
  accountNameSelectors?: string[];
  accountAvatarSelectors?: string[];
  /** 侧边栏会话条目 */
  listSelectors?: string[];
  listTitleSelectors?: string[];
  /**
   * 会话 id → 会话页 URL。
   *
   * 有的站点侧边栏行是「div + 点击事件」，没有 <a href>：批量采集时拿不到 URL，
   * 点击又因为合成事件不生效而失败 → 整批只剩当前页一条。有了这个构造器，
   * 就算行上没有链接，也能用 `location.assign` 直接到达（这条路对 SPA 最稳）。
   */
  conversationUrl?: (remoteId: string, page: URL) => string | null;
  /** 侧边栏可滚动容器（不填则用首条目的可滚动祖先） */
  scrollContainerSelectors?: string[];
  /**
   * 严格校验 `remoteIdFromUrl` 的结果（通用站点默认开）。
   *
   * 通用站点的 URL 规则是「正则猜的」，`/main/alltoolsdetail` 这种**固定路由**
   * 也会被当成会话 id：整站所有会话共用一个 remoteId，每采一条就覆盖上一条
   * （用户看到的就是「只有一个对话，新抓的覆盖旧的」）。开启后只接受「像随机 id」
   * 的段（含数字/连字符/下划线，或大小写混杂），纯小写英文单词当作路由词丢掉。
   *
   * 专属适配器不启用：它们知道自己的 id 长什么样。
   */
  strictRemoteId?: boolean;
  /** 消息区滚动容器（虚拟列表用；不填则用首条消息的可滚动祖先） */
  messageScrollSelectors?: string[];
  /**
   * 向上翻页的最多屏数（只有消息节点带稳定 id 时才启用），**默认不限**。
   * 终止条件只有三个：翻到顶、连续空转、请求被取消。早期写死 8/12 屏、
   * 后来加 60s 时间预算，都会让长对话在真正翻完之前被掐断。
   * 只有测试（或某个站点确实会无限长）才需要显式填一个上限。
   */
  maxScrollSteps?: number;
  /** 每翻一屏的等待（懒加载渲染），默认 260ms */
  scrollWaitMs?: number;
  /**
   * 一个节点里可能装着多条消息（千问的「一轮」= 提问 + 回答）。
   * 返回 null 表示没拆出来，交回默认的「一个节点一条消息」。
   */
  splitNode?: (node: Element) => RawTurn[] | null;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function mimeFromName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

/**
 * 「这段文本/链接像文件名」的扩展名清单。
 *
 * 站点把附件放在普通 `<a href=".../报告.xlsx">` 上的情况很常见（讯飞星火），
 * 只靠 `a[download]` 和 `href*="/file"` 会整类漏掉。扩展名是唯一跨站点不变的线索。
 */
const FILE_EXT =
  /\.(pdf|docx?|xlsx?|pptx?|txt|csv|tsv|md|json|xml|ya?ml|zip|rar|7z|tar|gz|mp3|wav|m4a|mp4|mov|html?)$/i;

/** 消息节点上可能出现的角色属性（新式 Tailwind 站点常用 data-message-role） */
const ROLE_ATTR_FALLBACKS = ['data-message-role', 'data-author-role', 'data-role', 'role'];

function roleFromAttr(el: Element, attrs: string[]): MessageRole | null {
  for (const name of attrs) {
    const v = attrOf(el, name);
    if (!v) continue;
    if (v === 'user' || v === 'human') return 'user';
    if (v === 'assistant' || v === 'model' || v === 'bot' || v === 'ai') return 'assistant';
  }
  return null;
}

/** 正文容器（markdown 主体）：里面的节点是「内容」，不是「消息」 */
const CONTENT_BOX_SELECTOR =
  '[class*="markdown"],[class*="prose"],[class*="md-paragraph"],[data-markdown],[class*="rich-text"]';

function isMarkdownBox(el: Element): boolean {
  try {
    return el.matches(CONTENT_BOX_SELECTOR);
  } catch {
    return false;
  }
}

/** 从某个节点往上找最外层的正文容器（卡片兜底用） */
function outerContentBox(el: Element): Element | null {
  let found: Element | null = null;
  let p: Element | null = el.parentElement;
  for (let i = 0; i < 12 && p; i++, p = p.parentElement) {
    if (isMarkdownBox(p)) found = p;
  }
  return found;
}

function documentOrder(a: Element, b: Element): number {
  if (a === b) return 0;
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

/** 只保留最外层，避免「消息容器 + 它里面的片段」被算成两条 */
function outermost(list: Element[]): Element[] {
  const set = new Set(list);
  return list.filter((el) => {
    let p: Element | null = el.parentElement;
    for (let i = 0; i < 30 && p; i++, p = p.parentElement) {
      if (set.has(p)) return false;
    }
    return true;
  });
}

/**
 * 定位消息节点。
 *
 * 不能简单地「取第一个命中的选择器」：千问的**文件卡片**（office_card）也带
 * `data-message-id`，而且嵌在助手消息的正文里。按老逻辑会把这些卡片当成两条消息，
 * 真正的助手正文（`qk-markdown` 那一段）反而没人解析 —— 表现为「带文件的对话抓不到」。
 *
 * 规则：合并全部选择器命中 → 剔除正文里的卡片 / 正文容器内部的节点 → 只留最外层。
 * 如果剔除后一个都不剩（说明站点没有可识别的消息外壳），退化为「把正文容器当一条助手消息」，
 * 这样至少不会整段丢失。
 */
/** 这一组命中的节点「看起来像不像消息」——打分自愈的核心指标之一 */
function hasMarkdownShape(el: Element): boolean {
  return Boolean(el.querySelector('p,li,pre,blockquote,h1,h2,h3,h4,ol,ul,table'));
}

/**
 * 给一组候选消息节点打分（0–100）。
 *
 * 改版后老选择器经常「还能命中，但命中的是错的节点」（比如命中的是整页容器、
 * 或者每一段都是独立节点）。只看「有没有命中」是分辨不出来的，看这几项可以：
 *  - 角色能判出来（属性/class/素材）说明这是消息级节点，不是内容块
 *  - 有 markdown 结构说明抓到的是正文
 *  - 节点数 ≥2 且长度在合理区间
 *  - 角色大体交替（连续同角色是最强的「抓错了」信号）
 */
function scoreCandidateGroup(nodes: Element[], cfg: HeuristicConfig): number {
  const sample = nodes.slice(0, 40);
  if (!sample.length) return 0;

  let roleHits = 0;
  let mdHits = 0;
  let lenOk = 0;
  let sameAdj = 0;
  let totalLen = 0;
  let prevRole: MessageRole | null = null;

  sample.forEach((el, i) => {
    const hint = roleHintOf(el, cfg);
    if (hint) roleHits++;
    if (hasMarkdownShape(el)) mdHits++;
    const len = textOf(el).length;
    totalLen += len;
    if (len >= 8 && len <= 12_000) lenOk++;
    const role = hint ?? (i % 2 === 0 ? 'user' : 'assistant');
    if (prevRole === role) sameAdj++;
    prevRole = role;
  });

  const n = sample.length;
  let score = 0;
  // 只有一条消息的会话（新对话、只有一问一答）是合法的，不能因为「没法靠重复性作证」
  // 就把它判成垃圾 —— 以前这里给 6 分，单轮会话会被自愈逻辑改成别的节点
  score += n >= 2 ? 25 : 20;
  score += 30 * (roleHits / n);
  score += 20 * (mdHits / n);
  score += 15 * (lenOk / n);
  score += 10 * (n > 2 ? 1 - sameAdj / (n - 1) : 1);

  const avg = totalLen / n;
  if (avg > 12_000) score -= 25; // 抓到的是整个消息区/整页容器
  // 只有一个节点但正文极长：几乎不可能是「一条消息」，是整页/整个会话容器
  if (n === 1 && avg > 1500) score -= 30;
  if (nodes.length > 80 && avg < 40) score -= 15; // 抓到的是段落级碎片
  return score;
}

/** 选择器组 → 去掉卡片/正文内部节点 + 只留最外层 */
function prepareGroup(els: Element[], cfg: HeuristicConfig): Element[] {
  void cfg;
  /**
   * 不可见的命中一律丢掉。
   *
   * ChatGPT 常驻 DOM 的「在对话内搜索」结果面板带 `data-conversation-role`，
   * 面板关着（display:none）但它照样被选择器命中 —— 于是导出的 5 条消息
   * 全是搜索结果片段。jsdom 没有布局信息，这一步会自动跳过。
   */
  const visible = els.filter((el) => !isFileCard(el) && !outerContentBox(el) && !isInvisible(el));
  if (!visible.length) return [];

  /**
   * 同一组里混进侧边栏条目时，把「像导航」的那些剔掉。
   *
   * DeepSeek 改版后侧边栏历史列表也用 `data-virtual-list-item-key` 做虚拟滚动，
   * 于是 `div[data-virtual-list-item-key]` 一次命中「消息 + 历史会话行」两组。
   * 混在一起的打分照样能过信任线（一半是正文），结果是导出的 md 里夹着一堆
   * 会话标题、角色还是猜的 —— 用户看到的就是「导出来的东西不对」。
   *
   * 只在「组里既有导航项、又有别的节点」时才剔：整组都是链接的站点
   * （纯文本会话列表）不应该被清空。
   */
  const navLike = visible.filter((el) => isNavLike(el));
  const kept =
    navLike.length && navLike.length < visible.length ? visible.filter((el) => !isNavLike(el)) : visible;
  if (!kept.length) return [];
  /**
   * 命中的可能是「角色的读屏标签」而不是消息本体（ChatGPT 2026-11 的
   * `<h4 data-conversation-role>你说：</h4>`）。先把标签换成它所在的消息容器，
   * 否则导出的每一条都只有一个「#### 你说：」。
   */
  return liftRoleHints(outermost(expandRoleLabels(kept))).sort(documentOrder);
}

/**
 * 第一组候选达到这个分就信任它（保持「配置顺序优先」的旧行为）。
 * 低于它说明这组抓到的东西不太像消息，才去看别的选择器组。
 */
const GROUP_TRUST_SCORE = 58;
/** 备选组要达到这个分才值得替换第一组，避免在两组都一般时来回抖动 */
const GROUP_REPLACE_SCORE = 62;
/** 配置命中的组低于这个分，才认为「抓到的东西明显不像消息」，交给结构自愈 */
const AUTO_TAKEOVER_SCORE = 40;

export function resolveMessageNodes(
  doc: ParentNode,
  cfg: HeuristicConfig,
  opts?: { auto?: boolean },
): Element[] {
  // 文心一言/讯飞星火的「一轮一个容器（提问 + 过程 + 回答）」在这里收口：
  // 选择器命中也好、结构自愈也好，最终都把可拆的容器拆成提问 + 回答，
  // 否则导出的 md 里提问和回答糊在同一条里，角色还是错的。
  return splitTurnNodes(resolveMessageNodesRaw(doc, cfg, opts));
}

function resolveMessageNodesRaw(
  doc: ParentNode,
  cfg: HeuristicConfig,
  opts?: { auto?: boolean },
): Element[] {
  const auto = opts?.auto !== false;
  // 按配置顺序分组：选择器是从「最精确」排到「最宽松」的，正常情况下第一组就是答案
  const groups: Element[][] = [];
  const raw: Element[] = [];
  for (const sel of cfg.messageSelectors) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(sel));
    } catch {
      continue;
    }
    if (!els.length) continue;
    groups.push(els);
    for (const el of els) if (!raw.includes(el)) raw.push(el);
  }
  // 一个选择器都没命中（真改版 / 从未适配过）：结构自愈接管，而不是直接 0 轮
  if (!raw.length) return auto ? autoNodes(doc) : [];

  const scored: { nodes: Element[]; score: number }[] = [];
  for (const els of groups) {
    const top = prepareGroup(els, cfg);
    if (!top.length) continue;
    // 只命中一小撮（≤6 条）时，先沿父容器扩成完整列表 —— 元宝这类「同一会话里
    // 混着快速回答 / 深度思考 / 专家模式」的站点，三种回答的壳 class 不同，
    // 命中的往往只有其中一种，另一种整段丢。节点多时这步直接返回，不影响速度。
    const widened = expandToSiblings(top, cfg);
    const nodes = widened ?? top;
    const score = scoreCandidateGroup(nodes, cfg);
    scored.push({ nodes, score });
    // 第一组可信就直接用，不为一堆备选组付打分成本（高频轮询路径）
    if (scored.length === 1 && score >= GROUP_TRUST_SCORE) return nodes;
  }

  if (scored.length) {
    const first = scored[0]!;
    const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
    // 换组要「明显更好」：高 10 分以上才换，否则两组差不多时来回抖动会把条数弄乱
    const chosen =
      best !== first && best.score >= GROUP_REPLACE_SCORE && best.score >= first.score + 10 ? best : first;

    if (!auto) return chosen.nodes;
    // 一般分数就尊重配置顺序；只有「明显不像消息」才去问结构自愈
    if (chosen.score >= AUTO_TAKEOVER_SCORE && chosen.nodes.length > 2) return chosen.nodes;
    /**
     * 高分但条数少（一问一答、甚至只有一条回答）**不能**交给结构自愈。
     *
     * 自愈的判据是「找到一个更大的同构节点组」，而侧边栏天然比消息多：
     * 单轮会话在 ima / 智谱上会被整组换成「历史会话 + 导航」——
     * 用户看到的就是「把侧边栏全抓下来了，层次还很乱」。
     * 角色证据齐全（≥58 分）说明这一组确实是消息，条数少只是会话本身短。
     */
    if (chosen.score >= GROUP_TRUST_SCORE) return chosen.nodes;

    const autoBest = pickBestGroup(doc);
    if (!autoBest) return chosen.nodes;
    // 自愈组如果是「配置组内部的片段」（一整段回答里的段落组），不能拿它替换 ——
    // 否则单轮会话会被拆成好几条假消息
    const insideChosen = autoBest.nodes.every((n) => chosen.nodes.some((c) => c !== n && c.contains(n)));
    if (insideChosen) return chosen.nodes;
    const more = autoBest.nodes.length >= chosen.nodes.length + 2;
    const better = autoBest.nodes.length > chosen.nodes.length && autoBest.score >= chosen.score + 10;
    const takeover = more && autoBest.score >= AUTO_TAKEOVER_SCORE;
    return better || takeover ? autoBest.nodes : chosen.nodes;
  }

  // 所有候选都被判定成「内容」：要么命中的只有文件卡片，要么消息全被包在正文容器里
  if (raw.every((el) => isFileCard(el))) {
    const boxes: Element[] = [];
    for (const el of raw) {
      const box = outerContentBox(el);
      if (box && !boxes.includes(box)) boxes.push(box);
    }
    if (boxes.length) return boxes.slice(0, 60).sort(documentOrder);
  }
  if (auto) {
    // 同 autoNodes：零命中时也要享受「往外展开轮次」
    const nodes = autoNodes(doc);
    if (nodes.length) return splitTurnNodes(nodes);
  }
  return outermost(raw).sort(documentOrder);
}

/** 结构自愈：不依赖任何站点选择器，从页面上「像消息列表」的节点组里取最优 */
function autoNodes(doc: ParentNode): Element[] {
  // 拆分（「一轮容器 → 提问 + 回答」）由 `resolveMessageNodes` 统一收口
  const group = pickBestGroup(doc);
  if (!group) return [];
  /**
   * 自愈挑到的可能是「角色的读屏标签」（ChatGPT 的 sr-only h4）：先换成消息容器，
   * 再谈展开轮次。否则每一条都只有一个「#### 你说：」。
   */
  const labeled = expandRoleLabels(group.nodes);
  /**
   * 「一轮一个容器」的站点（文心一言 `chat-qa-container`）：自愈常常只认到
   * **某一个容器里的几条**，于是同页其它轮次整段丢失（用户看到的
   * 「抓取页面对话不全」）。这里往外展开成全部轮次的消息。
   */
  return widenTurnGroups(liftRoleHints(labeled));
}

/** 像导航项（链接占了大半文字）—— 扩组时别把「推荐问题」当消息 */
function isNavLike(el: Element): boolean {
  if (el.tagName === 'A') return true;
  const text = textOf(el);
  if (text.length > 60) return false;
  const links = el.querySelectorAll('a[href]');
  if (!links.length) return false;
  const linked = Array.from(links).reduce((n, a) => n + textOf(a).length, 0);
  return linked >= text.length * 0.6;
}

/**
 * 少数组 → 完整消息列表（沿父容器扩成的兄弟节点）。
 *
 * 真实站点上见过两种「抓不全」，根因相同：
 *  - 元宝同一会话里混着「快速回答 / 深度思考 / 专家模式」，不同模式的回答壳
 *    class 不一样，配置里的选择器只命中其中一种，其它模式的问答整段丢；
 *  - 站点把某一类消息包了一层额外的容器，选择器命中的是那层壳里的 1–2 条。
 * 共同点是：命中的节点**是兄弟节点里的一小撮**，真列表就在同一个父容器里。
 *
 * 不能无条件扩：回答内部的段落、卡片也是兄弟，扩进来就成了「一锅汤」。
 * 所以要求「至少多出两条」且扩完打分不能明显变差（角色证据、交替性掉分就放弃）。
 */
function expandToSiblings(nodes: Element[], cfg: HeuristicConfig): Element[] | null {
  if (!nodes.length || nodes.length > 6) return null;
  const parent = nodes[0]!.parentElement;
  if (!parent) return null;
  if (!nodes.every((n) => n.parentElement === parent)) return null;
  const sibs = Array.from(parent.children);
  if (sibs.length <= nodes.length) return null;

  const extra = sibs.filter((el) => {
    if (nodes.includes(el)) return false;
    if (isFileCard(el) || isNavLike(el)) return false;
    const t = textOf(el);
    if (t.length < 8) return false;
    return hasMarkdownShape(el) || t.length >= 30;
  });
  if (!extra.length) return null;

  const merged = [...nodes, ...extra].sort(documentOrder);
  // 至少要多出两条才算「漏了一整类消息」（只多一条多半是页脚/推荐问题）
  if (merged.length < nodes.length + 2) return null;
  const before = scoreCandidateGroup(nodes, cfg);
  const after = scoreCandidateGroup(merged, cfg);
  // 打分不能明显变差：扩进来的是导航块/卡片流时，角色证据和交替性会掉分
  return after >= before - 4 ? merged : null;
}

/**
 * readiness 用的消息计数。
 *
 * 正常站点走配置选择器就够了（高频轮询不付自愈的成本）。但**一个选择器都不命中的
 * 站点（改版后 / 元宝这类通用配置覆盖不到的）**如果恒返回 0，readiness 会一直认为
 * 「还没渲染出消息」，白等到超时、把会话标成 partial —— 表现就是「抓不全」。
 * 所以零命中时退一步用结构自愈数一次，并缓存 1.5s，避免每次轮询都扫全页。
 */
const autoCountCache = new WeakMap<ParentNode, { at: number; n: number }>();

function countMessages(doc: ParentNode, cfg: HeuristicConfig): number {
  const n = resolveMessageNodes(doc, cfg, { auto: false }).length;
  if (n > 0) return n;

  const now = Date.now();
  const hit = autoCountCache.get(doc);
  if (hit && now - hit.at < 1500) return hit.n;
  const auto = autoNodes(doc).length;
  autoCountCache.set(doc, { at: now, n: auto });
  return auto;
}

function roleOf(el: Element, cfg: HeuristicConfig, index: number): MessageRole {
  return roleHintOf(el, cfg) ?? (isMarkdownBox(el) ? 'assistant' : index % 2 === 0 ? 'user' : 'assistant');
}

/**
 * 只取「有证据」的角色：属性 / 专属选择器 / class 提示 / 用户头像。
 * 判不出来返回 null —— 打分自愈要用它区分「真认出来了」和「靠交替猜的」。
 */
function roleHintOf(el: Element, cfg: HeuristicConfig): MessageRole | null {
  // 「角色标签 → 消息容器」时角色记在容器上（见 structure.expandRoleLabels）
  const hinted = hintedRoleOf(el);
  if (hinted) return hinted;
  const attrs = [...(cfg.roleAttrs ?? []), ...(cfg.roleAttr ? [cfg.roleAttr] : []), ...ROLE_ATTR_FALLBACKS];
  const fromAttr = roleFromAttr(el, attrs);
  if (fromAttr) return fromAttr;
  if (cfg.userSelectors && qs(el, cfg.userSelectors)) return 'user';
  if (cfg.assistantSelectors && qs(el, cfg.assistantSelectors)) return 'assistant';

  const cls = el.className && typeof el.className === 'string' ? el.className : '';
  if (cfg.roleClassHints) {
    if (cfg.roleClassHints.user.test(cls)) return 'user';
    if (cfg.roleClassHints.assistant.test(cls)) return 'assistant';
  }
  // 结构启发：包含用户头像/右对齐 → user
  if (el.querySelector('[class*="user-avatar"],[class*="userAvatar"]')) return 'user';
  return null;
}

/**
 * 消息里的图片 → 附件元数据（装饰图跳过）。
 *
 * 旧逻辑限定「只有 blob:/data: 或带 alt 的才算附件」，站点把上传图挂在自家 CDN 上
 * （`https://files.xxx/…`，没有 alt）时一条都收不到，于是「用户只发了张图」的会话
 * 导出后正文全空 —— 这就是那个摸不着头脑的空白。千问的 splitChatRound 也复用这里。
 */
export function collectImageAttachments(root: Element | null, limit = 12): RawAttachment[] {
  return imageAttachmentEntries(root, limit).map((e) => e.att);
}

interface AttachmentEntry {
  node: Element;
  att: RawAttachment;
}

function imageAttachmentEntries(root: Element | null, limit = 12): AttachmentEntry[] {
  if (!root) return [];
  const out: AttachmentEntry[] = [];
  const seen = new Set<string>();
  const imgs = Array.from(root.querySelectorAll('img[src], img[data-src]')).slice(0, limit);
  let index = 0;
  for (const img of imgs) {
    if (isDecorativeImage(img)) continue;
    const src = (attrOf(img, 'src') ?? attrOf(img, 'data-src') ?? '').trim();
    if (!src) continue;
    // 同一张图会有「缩略图 + 原图」两份渲染，按身份去重，别在附件列表里列两遍
    const identity = imageIdentity(src);
    if (seen.has(identity)) continue;
    const alt = (attrOf(img, 'alt') ?? '').trim();
    // 名字规则与正文占位一致（`dom.ts` 的 imagePlaceholder 也走这里）：
    // 真名 + 扩展名优先，实在没有就叫「资料.png」，别在附件区留一行「图片1」。
    const { name } = resolveAttachmentName({
      alt,
      src,
      mime: 'image/png',
      fallback: '资料',
      index: (index += 1),
    });
    if (out.some((x) => x.att.name === name && x.att.sourceUrl === src)) continue;
    seen.add(identity);
    const guessed = mimeFromName(name);
    out.push({
      node: img,
      att: {
        name,
        mime: guessed === 'application/octet-stream' ? 'image/png' : guessed,
        sourceUrl: src,
      },
    });
  }
  return out;
}

function collectAttachments(el: Element, cfg: HeuristicConfig): RawAttachment[] {
  const found: AttachmentEntry[] = [];

  // 文件卡片（千问 office_card / 豆包 / Kimi 的 file-card）：没有 href，名字和大小只能从卡片上读
  for (const card of findFileCardEntries(el)) {
    found.push({
      node: card.node,
      att: {
        name: card.info.name,
        ...(card.info.mime ? { mime: card.info.mime } : {}),
        ...(card.info.size !== undefined ? { size: card.info.size } : {}),
      },
    });
  }

  /**
   * 文件链接。
   *
   * 早先只认 `a[download]`、`blob:`、`/file` 和 pdf/png/jpg 后缀 ——
   * 讯飞星火这类把附件挂在普通 `<a href=".../xxx.xlsx">` 上的站点一条都收不到
   * （用户看到的就是「能抓到图片，抓不到文件」）。改成按扩展名判断，
   * 图片分支仍由 imageAttachmentEntries 负责（它有装饰图过滤）。
   */
  const links = Array.from(el.querySelectorAll('a[href], a[download]'));
  for (const a of links.slice(0, 60)) {
    const href = a.getAttribute('href') ?? '';
    const isImage = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(href.split('?')[0] ?? '');
    if (isImage) continue; // 图片走专用通道，避免重复
    const text = textOf(a).trim();
    const pathName = decodeURIComponent(href.split('?')[0]?.split('/').pop() ?? '');
    const looksLikeFile =
      Boolean(attrOf(a, 'download')) ||
      /^blob:/i.test(href) ||
      FILE_EXT.test(href.split('?')[0] ?? '') ||
      FILE_EXT.test(text) ||
      FILE_EXT.test(pathName);
    if (!looksLikeFile) continue;
    const name = attrOf(a, 'download') || (FILE_EXT.test(text) ? text : '') || pathName || '附件';
    if (!name || name.length > 120) continue;
    found.push({
      node: a,
      att: {
        name,
        mime: mimeFromName(name),
        ...(href ? { sourceUrl: href } : {}),
      },
    });
  }

  found.push(...imageAttachmentEntries(el));

  // 既不是链接、也没有卡片类名的「纯文件名块」：讯飞星火的附件就是
  // 一个可点 div 里写着「需求文档.docx」，没有 href、没有 download、也没有 file-card。
  // 只认「整段就是文件名 + 能点/在附件容器里」，避免把正文里提到的文件名当成附件。
  found.push(...fileNameEntries(el));

  // 按 DOM 顺序排：截图层在前、文件卡在后，跟页面上看到的顺序一致
  // （分类收集会变成「文件卡 + 图片」，导出的 md 里顺序是反的）
  found.sort((a, b) => {
    if (a.node === b.node) return 0;
    return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });

  const out: RawAttachment[] = [];
  for (const { att } of found) {
    // 同名视为同一个附件：链接、卡片、文件名块会从三条通道各收一次
    if (out.some((x) => x.name === att.name && (!x.sourceUrl || !att.sourceUrl || x.sourceUrl === att.sourceUrl))) continue;
    out.push(att);
  }
  void cfg;
  return out;
}

/** 整段文本就是「文件名.扩展名」（可带尾部大小标注） */
const FILE_NAME_LINE =
  /^[\p{L}\p{N}][^\n]{0,80}?\.(pdf|docx?|xlsx?|pptx?|txt|csv|tsv|md|json|zip|rar|7z|tar|gz|mp3|wav|m4a|mp4|mov)(?:\s*[（(]?\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)[)）]?)?$/iu;
/** 文件名尾部的「（12KB）」这类大小标注 */
const SIZE_SUFFIX = /\s*[（(]?\d+(?:\.\d+)?\s*(?:B|KB|MB|GB)[)）]?\s*$/i;
/** 文本里出现「.docx」这类后缀（不要求结尾，后面可能跟着大小） */
const FILE_EXT_ANY = /\.(pdf|docx?|xlsx?|pptx?|txt|csv|tsv|md|json|zip|rar|7z|tar|gz|mp3|wav|m4a|mp4|mov)(?![a-z0-9])/i;
/**
 * 更松的版本：**不**要求后缀后面不是字母。
 *
 * 附件卡片的文件名和「Word 2.01MB」这种标注常常是两个相邻 span，`textOf` 拼出来
 * 变成 `项目分享.docxWord 2.01MB` —— 严格版会判它不是文件名，于是这句被当成
 * 首轮提问 → 会话标题变成一串文件名。
 */
const FILE_EXT_LOOSE = /\.(pdf|docx?|xlsx?|pptx?|txt|csv|tsv|md|json|zip|rar|7z|tar|gz|mp3|wav|m4a|mp4|mov)/i;

/** 鼠标指针是 pointer → 可点（有些站点的文件 chip 就是个 div + onClick） */
function cursorIsPointer(el: Element): boolean {
  try {
    return getComputedStyle(el as HTMLElement).cursor === 'pointer';
  } catch {
    return false;
  }
}

/**
 * 「纯文件名块」→ 附件。
 *
 * 判定要严：整段文本就是文件名、长度合理、并且**能点**（或落在附件/卡片容器里）。
 * 只靠扩展名的话，正文里「请参考 2024报告.pdf」这种句子也会被当成附件。
 */
function fileNameEntries(root: Element): AttachmentEntry[] {
  const out: AttachmentEntry[] = [];
  const seen = new Set<string>();
  let els: Element[] = [];
  try {
    els = Array.from(root.querySelectorAll('span,div,p,a,li,strong,em')).slice(0, 400);
  } catch {
    return out;
  }

  for (const el of els) {
    if (el.children.length > 3) continue;
    const raw = textOf(el);
    if (raw.length < 4 || raw.length > 120) continue;
    if (!FILE_EXT_ANY.test(raw)) continue;
    const line = raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => FILE_NAME_LINE.test(l) && l.length <= 100);
    if (!line) continue;

    const name = line.replace(SIZE_SUFFIX, '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
    if (name.length < 4 || name.length > 100 || !FILE_EXT.test(name)) continue;
    if (seen.has(name)) continue;

    const clickable =
      el.matches('a,button,[role="button"],[onclick],[download]') ||
      Boolean(el.querySelector('a,button,[role="button"],[onclick],[download]')) ||
      Boolean(el.closest('a,button,[role="button"],[onclick],[download],[data-attachment-index]')) ||
      // 星火的文件 chip 是「带 onClick 的 div」，既不是 a/button 也没有 file/attach 类名：
      // 只有鼠标指针是 pointer 能证明它可点（jsdom 里拿到空串，不影响单测）
      cursorIsPointer(el);
    const inAttachBox = Boolean(
      el.closest('[class*="file"],[class*="attach"],[class*="upload"],[class*="card"],[data-attachment-index]'),
    );
    if (!clickable && !inAttachBox) continue;

    seen.add(name);
    out.push({ node: el, att: { name, mime: mimeFromName(name) } });
  }
  return out;
}

interface TitlePick {
  title: string;
  /** 侧边栏解析出的行：没有高亮态时，用来按「标题和首轮提问的字面重合度」找当前会话 */
  rows: SidebarRow[];
}

function pickTitle(
  doc: Document,
  cfg: HeuristicConfig,
  nodes: Element[] = [],
  pageUrl: URL | undefined = safePageUrl(),
): TitlePick {
  /**
   * 侧边栏里的「栏目名」不是会话标题。
   *
   * 文心一言的侧边栏标题是 `<h1>对话历史</h1>`，而通用配置的 titleSelectors 里有 `h1`
   * —— 每个会话都被命名成「对话历史」（用户反馈的「标题全叫对话历史」）。
   * ima 的「ima」、MiniMax 的「MiniMax Agent」同理，都是页面框架文字。
   */
  const rows = cfg.listSelectors?.length
    ? collectRows(doc, {
        listSelectors: cfg.listSelectors,
        ...(cfg.listTitleSelectors ? { listTitleSelectors: cfg.listTitleSelectors } : {}),
        pageUrl,
      })
        /**
         * 落在消息正文里的「行」不是侧边栏会话：结构兜底有时会把
         * 「提问里的文件卡 + 正文」当成一组同构行（文心就是这个形状），
         * 于是「用行标题当标题」会选到正文开头的文件名。
         */
        .filter((r) => !nodes.some((n) => n === r.node || n.contains(r.node)))
    : [];
  const actives = rows.filter((r) => isRowActiveLoose(r.node));
  // 只有「全表仅一行高亮」时才采信：不少站点的行容器带通用 active 类，整表都会命中。
  // 账号区的容器也常带 active（下拉打开时），所以账号名要排除。
  const accountTitles = pageAccountTitles(doc);
  const isAccount = (t: string) => {
    const key = t.replace(/\s+/g, '').toLowerCase();
    return Boolean(key) && accountTitles.some((n) => n.replace(/\s+/g, '').toLowerCase() === key);
  };
  if (actives.length === 1) {
    const t = normalizeTitle(actives[0]!.title);
    if (t && !isChromeTitle(t) && !isAccount(t)) return { title: t, rows };
  }

  /**
   * 没有高亮行时，用「行上的会话 id == 当前页 URL 里的 id」认这一条。
   *
   * 文心一言的侧边栏不标 active（快照里 `activeTitle: null`），但当前会话行带
   * `data-lid`。它给出的就是用户起的真标题（「我测试一下 项目分享.docx 等2个文件」），
   * 比「首轮提问」和站点口号都准 —— 首轮提问是空的（只有一个附件）时尤其重要。
   */
  const pageId = (() => {
    try {
      const u = pageUrl;
      if (!u) return null;
      return cfg.remoteIdFromUrl?.(u) ?? convIdFromAnywhere(u);
    } catch {
      return null;
    }
  })();
  if (pageId) {
    const hit = rows.find((r) => {
      if (!r.id) return false;
      const id = r.id.replace(/^(sid|u|t):/, '').split('#')[0]!;
      return id === pageId || (id.length >= 8 && pageId.includes(id));
    });
    if (hit) {
      const t = normalizeTitle(hit.title);
      if (t && !isChromeTitle(t) && !isAccount(t)) return { title: t, rows };
    }
  }

  for (const sel of cfg.titleSelectors ?? []) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(sel)).slice(0, 12);
    } catch {
      continue;
    }
    for (const el of els) {
      // 侧边栏/导航里的标题是栏目名（「对话历史」「最近对话」），不是这条会话
      if (insideChromeBox(el)) continue;
      // 消息正文里的 <h1>/<h2> 是回答里的小标题（ChatGPT 的「一、你的英语学习计划」
      // 就曾被当成标题），不是会话名
      if (insideMessageArea(el, nodes)) continue;
      const raw = textOf(el);
      if (!raw || raw.length > 120) continue;
      const t = normalizeTitle(raw);
      if (!t || isChromeTitle(t) || isAccount(t)) continue;
      return { title: t, rows };
    }
  }

  const raw = doc.title ?? '';
  const cleaned = cfg.cleanDocTitle ? cfg.cleanDocTitle(raw) : raw;
  const t = normalizeTitle(cleaned);
  // 页面标题就是站点名/栏目名时留空，交给 refineTitle 用首轮提问兜底
  return { title: isChromeTitle(t) ? '' : t, rows };
}

/**
 * 这个元素在消息正文里吗（或在第一条消息之后）？
 *
 * 会话标题永远在消息列表**外面**：要么是顶部标题栏，要么是侧边栏高亮行。
 * 落在消息节点内部、或排在第一条消息之后的，都是答案里的小标题。
 */
function insideMessageArea(el: Element, nodes: Element[]): boolean {
  if (!nodes.length) return false;
  if (nodes.some((n) => n === el || n.contains(el))) return true;
  const first = nodes[0]!;
  try {
    return Boolean(first.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  } catch {
    return false;
  }
}

function safePageUrl(): URL | undefined {
  try {
    return new URL(location.href);
  } catch {
    return undefined;
  }
}

/** 元素是否在页面框架（侧边栏/导航/历史列表）里 —— 那里的文字不是会话标题 */
function insideChromeBox(el: Element | null): boolean {
  if (!el) return false;
  try {
    return Boolean(
      el.closest(
        // 注意：**不能**把 `chat-list` 算进来 —— 智谱清言/文心一言的消息区类名就叫
        // `chat-list`，把它当框架会让消息里的标题全部被跳过，最后落到站点口号上。
        // 类名提示带 `i`：CSS 属性选择器默认区分大小写，`_expandableSidebarPanel`
        // 这种 PascalCase 类名会被漏掉。
        'nav,aside,header,footer,[role="navigation"],[role="complementary"],[class*="sidebar" i],[class*="side-bar" i],[class*="sider" i],[class*="side-panel" i],[class*="history" i],[class*="conv-list" i],[class*="conversation-list" i],[class*="session-list" i],[class*="nav-list" i],[class*="menu-list" i]',
      ),
    );
  } catch {
    return false;
  }
}

/** 站点口号/宣传语里常见的词：出现在 document.title 里说明它是「首页式」标题 */
const SLOGAN_WORDS =
  /(官网|官方网站|官方|助手|智能|平台|免费|无限可能|一站|全新|升级|对话助手|ai助手|知识管家|云端协作)/i;

/**
 * 标题是不是「站点名 / 站点口号」而不是会话标题。
 *
 * 讯飞星火的 document.title 是「讯飞星火-懂你的ai助手」，ima 是「ima」，
 * MiniMax 是「MiniMax Agent」—— 这些值**每个会话都一样**。它们一旦被当成标题，
 * 无 URL id 的站点就会用 `hash(标题)` 当会话身份：整站会话共用一个 remoteId，
 * 每采一条覆盖上一条（用户反馈的「只有一个对话、新抓的覆盖旧的」）。
 */
function isSiteSlogan(title: string, cfg: HeuristicConfig): boolean {
  const flat = (title ?? '').replace(/\s+/g, '');
  if (flat.length < 2) return true;
  const name = (cfg.displayName ?? '').replace(/\s+/g, '');
  if (!name) return false;
  if (flat === name) return true;
  if (!flat.startsWith(name)) return false;
  const rest = flat.slice(name.length);
  // 站点名后面跟的是「你的 AI 助手」「懂你的ai助手」这类口号，不是用户写的话题
  return /(助手|智能|聊天|对话|助理|super|assistant|chat|agent|ai)/i.test(rest);
}

/**
 * `document.title` 是不是「站点级」的（每个会话都一样）。
 *
 * 智谱清言是「AgentMore - 智谱清言 | 多 Agent 云端协作平台」，MiniMax 是
 * 「MiniMax Code: 简单指令, 无限可能」，文心是「百度文心助手 - 办公学习一站解决」——
 * 这些一律不能当会话标题：用户看到的是「标题全叫 AgentMore / 全叫对话历史」，
 * 而 URL 不带会话 id 的站点还会拿它当身份，互相覆盖。
 *
 * 反过来，ChatGPT 的 `document.title` 就是用户起的会话名（「测试文件读取」），
 * 所以判据必须收窄：**站点名打头**、或**带分隔符 + 宣传词**。
 */
function docTitleIsSlogan(raw: string, cfg: HeuristicConfig): boolean {
  const text = (raw ?? '').trim();
  if (!text) return true;
  const flat = text.replace(/\s+/g, '');
  if (flat.length < 2) return true;
  const name = (cfg.displayName ?? '').replace(/\s+/g, '');
  const sep = /[|｜]/.test(text) || /\s[-–—]\s/.test(text);
  if (name) {
    if (flat === name) return true;
    // 站点名打头：`MiniMax Code: 简单指令, 无限可能`、`讯飞星火-懂你的ai助手`
    if (flat.startsWith(name)) {
      const rest = flat.slice(name.length);
      if (rest.length <= 2) return true;
      return SLOGAN_WORDS.test(rest);
    }
    const at = flat.indexOf(name);
    if (at > 0) {
      /**
       * 站点名在后面：`测试与收费询问 - Kimi` 是**正常标题**（站点把会话名放前面，
       * cleanDocTitle 会把后半段去掉）；`AgentMore - 智谱清言 | 多 Agent 云端协作平台`
       * 才是口号 —— 站点名后面还跟着一串宣传语。
       */
      const after = flat.slice(at + name.length);
      return after.length >= 4 && SLOGAN_WORDS.test(after);
    }
  }
  if (sep) return SLOGAN_WORDS.test(text);
  return SLOGAN_WORDS.test(text) && flat.length >= 10;
}

/** 首轮提问里「其实是文件名」的行：MiniMax 的首问是「项目分享.docx DOCX …」 */
function isFileNameTitle(line: string): boolean {
  const head = line.split(/\s+/)[0] ?? '';
  if (head.length >= 4 && head.length <= 80) {
    if (FILE_EXT_ANY.test(head)) return true;
    /**
     * 「文件名紧跟着大小/类型标注」也算：附件卡片的两个 span 拼出来是
     * `项目分享.docxWord 2.01MB`（`.docx` 后面紧跟字母，`FILE_EXT_ANY` 的
     * 负向前瞻会判它不是文件名）。这类行当标题毫无意义。
     */
    if (FILE_EXT_LOOSE.test(head)) return true;
  }
  return /^(docx?|pdf|xlsx?|pptx?|txt|md|csv|png|jpe?g|gif|webp|zip|rar|7z)$/i.test(line);
}

/** 首轮提问 → 标题。站点给不出标题时，它是最稳定、也最像人写的那个 */
function titleFromFirstUserTurn(turns: RawTurn[]): string | null {
  const first = turns.find((t) => t.role === 'user' && (t.content ?? '').trim().length >= 2);
  if (!first) return null;
  const lines = (first.content ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) =>
      l
        .replace(/^#{1,6}\s*/, '')
        .replace(/^[>*-]\s+/, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((l) => l.length >= 2);
  // 首行往往只是附件名（「项目分享.docx DOCX」），跳过它拿真正的第一句话
  const line = lines.find((l) => !isFileNameTitle(l)) ?? lines[0];
  if (!line) return null;
  let clean = line.trim();
  // 整段都以附件名打头（MiniMax：「项目分享.docx DOCX 测试」）：
  // 把前缀的文件名和类型标记剥掉，剩下的才是用户真正说的话
  if (isFileNameTitle(clean)) {
    clean = clean
      .replace(/^\S+\.(?:pdf|docx?|xlsx?|pptx?|txt|csv|tsv|md|json|zip|rar|7z|tar|gz|mp3|wav|m4a|mp4|mov)\b/i, '')
      .trim()
      .replace(/^(?:docx?|pdf|xlsx?|pptx?|txt|md|csv|png|jpe?g|gif|webp|zip|rar|7z)\b/i, '')
      .replace(/^[\s,，、|/\\-]+/, '')
      .trim();
  }
  if (clean.length < 2) return null;
  return clean.length > 60 ? `${clean.slice(0, 60)}…` : clean;
}

/** 归一化成「只留字/数字」，用于字面重合度比较 */
function matchChars(raw: string): string {
  return (raw ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * 没有高亮行时，用「行标题和首轮提问的字面重合度」找出当前会话。
 *
 * 智谱清言、讯飞星火的侧边栏不标 active（`isRowActive` 全 false），但会话行标题
 * 通常就是首问的缩写 ——「魔方游戏绑定手机号」←「两个微信号可以在魔方游戏中绑定一个手机号吗」。
 * 重合度足够把当前这条和别的会话分开，比退回站点口号准确得多。
 */
function rowTitleMatchesFirstTurn(rows: SidebarRow[], turns: RawTurn[]): string | null {
  if (!rows.length) return null;
  const first = turns.find((t) => t.role === 'user' && (t.content ?? '').trim().length >= 4);
  if (!first) return null;
  const hay = new Set(matchChars(first.content));
  if (hay.size < 4) return null;
  let best: { title: string; score: number } | null = null;
  for (const row of rows) {
    const title = normalizeTitle(row.title);
    const chars = matchChars(title);
    if (chars.length < 4 || chars.length > 60) continue;
    const uniq = new Set(chars);
    let hit = 0;
    for (const c of uniq) if (hay.has(c)) hit++;
    const ratio = hit / uniq.size;
    if (hit < 3 || ratio < 0.6) continue;
    if (!best || ratio > best.score) best = { title, score: ratio };
  }
  return best?.title ?? null;
}

/**
 * 定稿标题。
 *
 * 侧边栏/正文标题优先（那是用户自己起的）；只有「站点名 / 口号 / 新对话」这类
 * 恒定值才换成首轮提问 —— 既让导出可读，也让无 URL id 的站点拿到唯一身份。
 */
function refineTitle(
  domTitle: string,
  docTitle: string,
  turns: RawTurn[],
  cfg: HeuristicConfig,
  accountTitles: string[] = [],
  rows: SidebarRow[] = [],
): string {
  const t = (domTitle ?? '').trim();
  const fallback = rowTitleMatchesFirstTurn(rows, turns) ?? titleFromFirstUserTurn(turns);
  // 站点级 document.title（`AgentMore - 智谱清言 | …`）洗出来的碎片不能当标题
  const docClean = normalizeTitle(docTitle ? (cfg.cleanDocTitle ? cfg.cleanDocTitle(docTitle) : docTitle) : '');
  const docSlogan = docTitleIsSlogan(docTitle ?? '', cfg);
  const flatT = t.replace(/\s+/g, '');
  const fromDoc =
    Boolean(flatT) &&
    ((Boolean(docTitle) && flatT === docTitle.replace(/\s+/g, '')) ||
      (Boolean(docClean) && flatT === docClean.replace(/\s+/g, '')));

  if (!t) return normalizeTitle(fallback ?? (docSlogan ? '' : docClean));
  // 文件夹名/栏目名（「对话历史」「Recent chats」「技能连接器」）不是这条会话的标题：
  // 它们每个会话都一样，一旦被采信，无 URL id 的站点还会因此互相覆盖
  if (isChromeTitle(t)) return normalizeTitle(fallback ?? t);
  // 账号名/昵称更不是（智谱清言把侧边栏底部的用户名当标题）
  const key = t.replace(/\s+/g, '').toLowerCase();
  if (accountTitles.some((n) => n.replace(/\s+/g, '').toLowerCase() === key)) {
    return normalizeTitle(fallback ?? t);
  }
  if (isSiteSlogan(t, cfg)) return normalizeTitle(fallback ?? t);
  // 这个「标题」就是站点级 document.title：换首问/侧边栏里对得上那条行
  if (fromDoc && docSlogan) return normalizeTitle(fallback ?? t);
  if (/^(新对话|新会话|新的对话|新聊天|未命名|无标题|Untitled|New chat|New conversation)$/i.test(t)) {
    return normalizeTitle(fallback ?? t);
  }
  return normalizeTitle(t);
}

function pickModel(doc: Document, cfg: HeuristicConfig, turns: RawTurn[]): string | undefined {
  const fromDom = textOf(qs(doc, cfg.modelSelectors ?? []));
  if (fromDom && fromDom.length <= 40) return fromDom;
  const hay = `${doc.title} ${turns.map((t) => t.content.slice(0, 200)).join(' ')}`.toLowerCase();
  for (const hint of cfg.modelHints ?? []) {
    if (hint.pattern.test(hay)) return hint.model;
  }
  return undefined;
}

/** 页面里的固定路由段：长得像 id，其实是「首页/工具页」的路径词 */
const ROUTE_WORDS = new Set([
  'alltoolsdetail',
  'alltools',
  'alltoolsdetailpage',
  'desk',
  'index',
  'home',
  'main',
  'chat',
  'chats',
  'conversation',
  'conversations',
  'history',
  'new',
  'create',
  'settings',
  'login',
  'explore',
  'discover',
  'market',
  'workbench',
  'knowledge',
  'task',
  'tasks',
  'apps',
  'agent',
  'agents',
]);

/**
 * 这一段路径看起来像「随机生成的会话 id」吗？
 *
 * 不是要精确识别每一家的 id 格式，而是排掉**固定路由词**：
 * 它们每个会话都一样，一旦被当成 remoteId，库里的会话就会互相覆盖。
 * 判据：含数字/连字符/下划线（UUID、时间戳、混合 id 都是这种），
 * 或大小写混杂；纯小写英文一律当路由词 —— 会话 id 极少是全小写单词。
 */
export function idLooksOpaque(id: string): boolean {
  const s = (id ?? '').trim();
  if (s.length < 6 || s.length > 128) return false;
  if (ROUTE_WORDS.has(s.toLowerCase())) return false;
  if (/[0-9_-]/.test(s)) return true;
  if (/[A-Z]/.test(s) && /[a-z]/.test(s)) return true;
  // 全小写但很长（≥16）仍可能是 hash；短的全小写基本是路由词
  return s.length >= 16;
}

/** 站点是否声明了 id 规则，且当前结果是否可信 */
function trustedRemoteId(cfg: HeuristicConfig, id: string | null): string | null {
  if (!id) return null;
  if (!cfg.strictRemoteId) return id;
  return idLooksOpaque(id) ? id : null;
}

/** 从 URL 抽取 remoteId，取不到回退 hash(url) */
export async function resolveRemoteId(
  url: URL,
  cfg: HeuristicConfig,
  extra?: { doc?: Document; title?: string },
): Promise<{ remoteId: string; source: 'url' | 'dom' | 'fallback' }> {
  const fromUrl = trustedRemoteId(cfg, cfg.remoteIdFromUrl?.(url) ?? null);
  if (fromUrl) return { remoteId: fromUrl, source: 'url' };

  /**
   * 站点自己的规则没命中时，再看 hash / 查询参数里的会话 id。
   *
   * ima、MiniMax 这类站点的地址是 `#/chat/{id}` 或 `?chatId=...`：`pathname` 永远是 `/`，
   * 只按路径匹配等于「本站所有会话共用一个人身份」→ 新采的覆盖旧的。
   */
  const anywhere = trustedRemoteId(cfg, convIdFromAnywhere(url));
  if (anywhere) return { remoteId: anywhere, source: 'url' };

  // URL 不带会话 id（纯 SPA / Electron 壳）：用侧边栏高亮行的 data-*id。
  // 否则所有会话都会落到同一个 remoteId 上互相覆盖。
  if (extra?.doc) {
    const row = activeRow(extra.doc, cfg);
    if (row?.id) return { remoteId: `sid:${row.id}`, source: 'dom' };
  }

  const segs = url.pathname.split('/').filter(Boolean);
  const last = segs[segs.length - 1] ?? '';
  // 路径末段得真的像 id：`/main/alltoolsdetail` 这类固定路由词每个会话都一样，
  // 用它 hash 出来的 remoteId 会让整站会话互相覆盖（严格模式才校验）
  if (/^[A-Za-z0-9_-]{6,}$/.test(last) && (!cfg.strictRemoteId || idLooksOpaque(last))) {
    return { remoteId: (await shortHash(url.pathname + url.search, 12)) || 'unknown', source: 'fallback' };
  }
  // 路径是 / 或 /chat 这种通用路由：用标题定身份，至少能区分不同会话
  if (extra?.title) {
    const h = await shortHash(extra.title, 12);
    if (h) return { remoteId: `t:${h}`, source: 'fallback' };
  }
  return { remoteId: (await shortHash(url.pathname + url.search, 12)) || 'unknown', source: 'fallback' };
}

/** 标题比对用的归一键：去掉省略号/空白/大小写差异 */
function titleKey(raw: string): string {
  return cleanRowTitle(raw)
    .replace(/[…\.·]+$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** URL 的「同一页」键：origin + 路由路径（hash 路由站点不能用 pathname，全是 `/`） */
function pathKey(href: string): string {
  return routeKeyOf(href);
}

/** 按 remoteId → URL → 标题 的顺序在侧边栏里找到目标行 */
function pickRow(rows: SidebarRow[], stub: ConvStub): SidebarRow | null {
  if (stub.remoteId.startsWith('sid:')) {
    // 同一 id 可能因为撞车被加了 `#hash` 后缀（见 listFromSidebar），比对时去掉
    const id = stub.remoteId.slice(4).split('#')[0]!;
    const hit = rows.find((r) => r.id === id || (r.id && r.id === stub.remoteId.slice(4)));
    if (hit) return hit;
  }
  /**
   * 裸 id：行 id 拼出过直达地址、被升级成「URL 上能体现的 id」之后，行上还挂着
   * 同一个属性值。少了这一条，这类站点只能靠标题匹配 —— 标题一模一样的会话
   * （用户常直接叫「测试」）就会点错。
   */
  if (!/^(sid|u|t):/.test(stub.remoteId)) {
    const bare = stub.remoteId.split('#')[0]!;
    if (bare) {
      const hit = rows.find((r) => r.id === bare);
      if (hit) return hit;
    }
  }
  if (stub.url) {
    const path = pathKey(stub.url);
    // 只比 pathname：侧边栏 href 常带 `?from=...` 之类的追踪参数，全串比较会漏
    const hit = rows.find((r) => r.href && pathKey(r.href) === path);
    if (hit) return hit;
    const loose = rows.find((r) => r.href && r.href === stub.url);
    if (loose) return loose;
  }

  const key = titleKey(stub.title);
  if (!key) return null;
  const exact = rows.find((r) => titleKey(r.title) === key);
  if (exact) return exact;
  // 侧边栏标题常被截断（"超长的标题…"），用前 8 字兜底。
  //
  // 但「侧边栏比我们短」这一支必须要求**真的带省略号**：否则「会话 15」会把
  // 「会话 150」认成自己 —— 点错一条就是导错一个文件，而且这种错在列表长了以后
  // 非常常见（标题前缀相同的会话一大把）。
  if (key.length >= 4) {
    const head = key.slice(0, 8);
    return (
      rows.find((r) => {
        const k = titleKey(r.title);
        if (k.length < 4) return false;
        if (k.startsWith(head)) return true;
        return head.startsWith(k) && /(…|\.\.\.)\s*$/.test(r.title);
      }) ?? null
    );
  }
  return null;
}

/**
 * 侧边栏「滚到底加载更多」的保险：屏数上限 + 总时间预算 + 连续空转次数。
 *
 * 上千条会话 = 六七十屏（一屏十几行）+ 若干次分页请求，按每屏 150~300ms 算
 * 大约半分钟；加上站点偶尔慢一拍，预算给到 3 分钟。屏数上限只为防「无限滚动的
 * 推荐位」把页面拖死，正常列表远远用不到。
 */
const LIST_SCROLL_MAX_STEPS = 1200;
const LIST_SCROLL_BUDGET_MS = 180_000;
/** 贴底后连续「没有新行」几次才认定到底了（分页请求回来得慢，不能一眼判死） */
const LIST_SCROLL_IDLE_LIMIT = 9;

/**
 * 单条会话「一直翻不出新内容」的容忍时间。
 *
 * 注意这是**没有进展**的时间，不是总耗时：几百轮的长会话只要还在往上翻出旧消息，
 * 翻多久都继续（翻完才算完整）；真正会停摆的是「翻了好几分钟，一屏新消息都没有」——
 * 那种情况继续等只会让整批卡在这儿。超时带着已采到的内容返回并标 `complete=false`
 * （上层记 partial，不会覆盖库里更完整的旧记录），下一条继续。
 */
const CONV_SCROLL_STALL_MS = 90_000;
/**
 * 预算的「续命」上限：滚动过程中每发现一批新行就往后延一点，最多延到这里。
 *
 * 上千条的账号，站点是分批拉取历史页的：3 分钟预算对三百条够用，对一千多条
 * 就正好卡在中间 —— 表现就是「每次只识别出三百来条，数量永远对不上」。
 * 只要还在稳定长出新行，就说明还没到底，继续滚是有意义的。
 */
const LIST_SCROLL_BUDGET_MAX_MS = 480_000;

/** 从侧边栏收集会话条目：兼容 <a href> 与「div + data-*id」两种侧边栏 */
async function listFromSidebar(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
  max: number,
  budgetMs = LIST_SCROLL_BUDGET_MS,
): Promise<{ items: ConvStub[]; hasMore: boolean }> {
  if (!cfg.listSelectors?.length) return { items: [], hasMore: false };
  const seen = new Set<string>();
  const titleKeys = new Set<string>();
  const items: ConvStub[] = [];
  // pageUrl 给「按会话链接形状兜底」用：配置选择器全废时还能把侧边栏找回来
  const query = {
    listSelectors: cfg.listSelectors,
    ...(cfg.listTitleSelectors ? { listTitleSelectors: cfg.listTitleSelectors } : {}),
    pageUrl: ctx.url,
  };

  /** URL → remoteId；站点没声明规则时才退化成「同源路径末段」 */
  const idFromHref = (href: string): string | null => {
    if (!href) return null;
    try {
      const url = new URL(href);
      // 站点声明了自己的 id 规则就优先信它：它返回 null 表示「这条链接不是会话」
      // （元宝侧边栏顶部的 `/chat`、`/chat/1` 智能体入口就是这种）。
      if (cfg.remoteIdFromUrl) {
        const own = trustedRemoteId(cfg, cfg.remoteIdFromUrl(url));
        if (own) return own;
      }
      // hash 路由（`#/chat/{id}`）与查询参数路由（`?chatId=`）：站点规则只读 pathname，
      // 这些链接在它眼里「没有 id」，于是整站会话被当成同一条
      const any = trustedRemoteId(cfg, convIdFromAnywhere(url));
      if (any) return any;
      if (cfg.remoteIdFromUrl) return null;
      if (url.host !== ctx.url.host) return null;
      const segs = routePathOf(url).split('/').filter(Boolean);
      const last = segs[segs.length - 1] ?? '';
      return /^[A-Za-z0-9_.-]{4,}$/.test(last) ? last : null;
    } catch {
      return null;
    }
  };

  /**
   * 站点**声明了**会话 id 规则（`remoteIdFromUrl`）时，链接里解析不出 id 的行基本都不是会话：
   * 元宝侧边栏顶部就有 `/chat`（新建对话）、`/chat/bot`、`/chat/1`（智能体入口）这类链接，
   * 它们和会话行长得一模一样，一旦被当成会话打开，落地的就是**空白的新会话** ——
   * 用户看到的就是「批量抓取总在抓新建对话」。
   *
   * 但要留退路：万一站点改了 URL 形状导致**全部**解析失败，说明是我们的规则过期了，
   * 此时退回「哈希兜底」，否则整个列表会变成 0 条。
   */
  const rows = collectRows(ctx.doc, query);
  /**
   * 一行都没有：可能只是「历史面板收起了」（文心侧边栏版就是对话/历史二选一）。
   * 先试着把面板点开再读，否则整站会判成「未解析到会话列表」。
   *
   * 另一种更隐蔽的状态：**行都在，但一个都点不动、也没有 id/链接** ——
   * 抽屉收起时页面渲染的就是这种「只有标题的副本」。这时列表虽然能列出标题，
   * 批量采集却既点不开（不可点）也导不了航（没有 id 拼地址），整批报
   * 「未能打开目标会话」。所以这种状态也要先把面板点开再读一次。
   */
  const useless = (list: SidebarRow[]) =>
    !list.length ||
    (list.every((r) => !r.id && !r.href) && list.every((r) => !isClickableNow(r.node)));
  if (useless(rows) && revealHistoryPanel(ctx.doc)) {
    await ctx.sleep(400);
    const reopened = collectRows(ctx.doc, query);
    // 点开之后读到的东西**不能更差**（行数变少说明点错了入口）
    if (reopened.length >= rows.length) rows.splice(0, rows.length, ...reopened);
  }
  const snapshotRows = () =>
    collectRows(ctx.doc, query).map((row) => ({ row, hrefId: row.href ? idFromHref(row.href) : null }));
  const realIdRows = rows.filter((r) => (r.href && idFromHref(r.href)) || r.id).length;
  const strictHref = Boolean(cfg.remoteIdFromUrl) && realIdRows > 0;

  const collect = (batch = snapshotRows()) => {
    for (const { row, hrefId } of batch) {
      if (items.length >= max) return;
      // 有真 id 的行存在时，**带链接却解析不出 id** 的行 = 新建对话 / 智能体入口。
      // 但完全没有链接的行（div + onClick 的侧边栏）不能一起丢：那才是真实的会话列表，
      // 丢了整站就只剩零星几条甚至 0 条。
      if (strictHref && !hrefId && !row.id && row.href) continue;

      // 身份优先级：URL 里的会话 id（跨端稳定）→ 行上的 data-*id → 链接/标题的同步哈希。
      // 这里**不能**用 shortHash：它是 async 的，在同步循环里拼接只会得到
      // `[object Promise]`，所有行同 key 后被去重成一条（批量采集「只抓到当前页」的老根因）。
      let remoteId: string | null = hrefId;
      if (!remoteId && row.id) remoteId = `sid:${row.id}`;
      if (!remoteId && row.href) remoteId = `u:${quickHash(row.href)}`;
      if (!remoteId) remoteId = `t:${quickHash(row.title)}`;
      // 只有真 id（来自链接或行属性）才能反推会话页；标题哈希反推出来的是个死链
      const realId = Boolean(hrefId || row.id);

      // 真撞车（同一 id/标题出现在两行）：同标题视为同一条直接跳过，
      // 否则加后缀区分，别把整行悄悄吞掉 —— 少一条会话比多一条更容易被忽略。
      if (seen.has(remoteId)) {
        if (titleKeys.has(titleKey(row.title))) continue;
        const alt = `${remoteId}#${quickHash(row.title || row.href, 6)}`;
        if (seen.has(alt)) continue;
        remoteId = alt;
      }
      seen.add(remoteId);
      titleKeys.add(titleKey(row.title));

      // 行上没有 <a href>（div + onClick 的侧边栏）时用配置构造会话页 URL：
      // 批量采集最后一步是「打不开就直接导航」，没有 URL 就只能判失败。
      // 只对「真 id」反推 —— 哈希是本地算的，拼进 URL 就是个死链。
      const bareId = remoteId.replace(/^(sid|u|t):/, '').split('#')[0]!;
      let url = row.href;
      let finalId = remoteId;
      if (!url && realId) {
        const cand = cfg.conversationUrl?.(bareId, ctx.url) ?? '';
        if (cand) {
          url = cand;
          /**
           * 拼出来的地址能解析回同一个 id → 这个 id 确实出现在 URL 里。
           *
           * 之前行 id 一律包成 `sid:`，上层据此认为「URL 上没有可核对的 id」，
           * 于是点开哪条都算成功、失败也无从判断。改成裸 id 之后，
           * 批量采集能核对「打开的是不是这一条」，也能在点不动时直接导航。
           */
          try {
            const back = cfg.remoteIdFromUrl
              ? trustedRemoteId(cfg, cfg.remoteIdFromUrl(new URL(cand, ctx.url.href)))
              : null;
            if (back && back === bareId) finalId = bareId;
          } catch {
            /* 拼出来的地址解析不了就保持原样 */
          }
        }
      }
      items.push({
        remoteId: finalId,
        title: row.title,
        ...(url ? { url } : {}),
        // 行上的时间（侧边栏通常只给日期）：消息区没有时间戳时用它当 lastMessageAt，
        // 否则导出的文件名日期会变成「导出那一天」
        ...(row.lastMessageAt ? { lastMessageAt: row.lastMessageAt } : {}),
        // 位置兜底：行上没有 id/链接、标题又被站点改写时，按「第 N 行」点
        ordinal: items.length,
      });
    }
  };

  collect();

  // 侧边栏滚动加载：一直滚到「历史最底部」为止。
  //
  // 这段逻辑被改过三次，每次都是同一个现象（全量只导出一百多条），值得写清楚：
  //  1. 最初固定滚 6 屏 → 一屏十几行，第 100 条之后就断了；
  //  2. 改成「滚到不再增长」但仍然 `scrollTop = scrollHeight` —— 一步跳到底，
  //     虚拟列表只会渲染**最后那十几行**，中间窗口整段跳过；分页站点则只来得及
  //     加载一页，第二页还没回来就判「没长」，于是停在一百多条；
  //  3. 现在按「小于一屏的步长」逐屏往下走，每屏读完再走一步；贴底后不立刻收工，
  //     补一次滚轮事件（有些站点只监听 wheel）再等一两拍，给「加载更多」留时间。
  //
  // 容器也不只看最近的可滚动祖先：配置里的 scrollContainerSelectors 常命中外壳
  // （整个 aside），滚它不触发列表分页，而外壳自己又「看起来能滚」。所以每个
  // 候选都实测一次（canActuallyScroll），只认真的会动、且离行最近的那个。
  const rowsNow = collectRows(ctx.doc, query);
  const container = pickListScroller(ctx.doc, rowsNow[0]?.node ?? null, cfg);

  /** 是不是真的滚到了最底部（false = 预算/屏数用完，清单可能还有更早的没加载） */
  let reachedBottom = container ? false : true;

  if (container) {
    /**
     * 从顶部开始走。
     *
     * 用户可能正停在半截回看旧会话，直接从当前位置往下滚，上面的那一段（最新的
     * 一批）就整段漏了；而且每次调用都从头开始，清单才是「同样的输入同样的结果」，
     * 重试一次也不会只拿到尾巴。
     */
    try {
      if (container.scrollTop > 0) {
        container.scrollTop = 0;
        await ctx.sleep(120);
        collect();
      }
    } catch {
      /* 滚不动就算了，按当前位置走 */
    }

    let deadline = Date.now() + budgetMs;
    const hardDeadline = deadline + (LIST_SCROLL_BUDGET_MAX_MS - LIST_SCROLL_BUDGET_MS);
    /** 上一次「续命」时记住的条数：这一批涨得够多，说明还有得滚 */
    let budgetMark = items.length;
    /** 连续「贴底且没有新行」的次数：分页请求回来得慢，一眼判死会截断清单 */
    let idle = 0;
    /** 每屏等待：读到新行就加快，需要重读就放慢（站点渲染快慢差别很大） */
    let waitMs = 160;

    for (let i = 0; i < LIST_SCROLL_MAX_STEPS && items.length < max; i++) {
      // 用户点了取消/暂停：清单滚起来要几分钟，不在这里看一眼的话，
      // 取消之后页面还会继续翻侧边栏，用户看到的就是「点了取消停不下来」。
      if (ctx.signal.aborted) {
        throw new KeeperError('E_CANCELLED', '已取消，停止列举会话');
      }
      // 预算到点不立刻收工：只要还在「成批」长出新行，就说明历史还没拉完，
      // 往后延到硬上限（巨量账号就靠这一段，否则永远停在三五百条）
      if (Date.now() >= deadline) {
        if (items.length - budgetMark >= 20 && Date.now() < hardDeadline) {
          budgetMark = items.length;
          deadline = Date.now() + 90_000;
        } else {
          break;
        }
      }
      const beforeCount = items.length;
      const beforeTop = container.scrollTop;
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      // 步长必须小于可视高度：一步跨过整个视口，虚拟列表会把中间的窗口整段跳过
      const view = container.clientHeight || 480;
      const stepPx = Math.max(160, Math.min(1600, Math.round(view * 0.8)));
      container.scrollTop = Math.min(maxTop, beforeTop + stepPx);
      await ctx.sleep(waitMs);
      collect();

      const grew = items.length > beforeCount;
      const atBottom = maxTop <= 0 || container.scrollTop >= maxTop - 2;
      // 写了 scrollTop 却纹丝不动、按高度算又没到底：这个容器根本不接受程序化
      // 滚动（或被样式锁住），继续转只是白耗预算
      if (container.scrollTop === beforeTop && !atBottom) {
        reachedBottom = true;
        break;
      }
      if (grew) {
        idle = 0;
        waitMs = Math.max(110, waitMs - 10);
        continue;
      }

      idle += 1;
      waitMs = Math.min(320, waitMs + 30);
      // 没到底却也没长出新行：继续往下走（虚拟列表要走到下一个窗口才渲染）。
      // 但连续这么多屏都长不出新行，说明列表卡住了（加载失败/被限流/滚不动），
      // 再把三分钟预算耗在这上面没有意义 —— 收工，并在 hasMore 里如实标记。
      if (!atBottom) {
        if (idle >= LIST_SCROLL_IDLE_LIMIT * 2) break;
        continue;
      }

      // 到底了还没有新行：可能只是「加载更多」的分页请求还没回来，也可能站点
      // 只在 wheel / scroll 事件上挂加载逻辑（同一个 scrollTop 再写一遍不触发事件）。
      // 补一次滚轮 + 一次「往回退一点再到底」的抖动，再等两拍，确认真的没有了才收工。
      nudgeWheel(container, 260);
      container.scrollTop = Math.max(0, maxTop - Math.min(240, Math.round(view * 0.4)));
      container.scrollTop = maxTop;
      // 分页请求常常一两秒才回来：等太短会把「还没到」误判成「没有了」
      await ctx.sleep(Math.max(700, waitMs * 3));
      collect();
      if (items.length > beforeCount) idle = 0;
      if (idle >= LIST_SCROLL_IDLE_LIMIT) {
        reachedBottom = true;
        break;
      }
    }
    if (container.scrollHeight - container.clientHeight <= container.scrollTop + 2) reachedBottom = true;
  }

  // hasMore 诚实地反映「还有没有更早的会话没进清单」：条数到上限，或者滚到一半
  // 就收工（预算用尽），都算还有。上层据此在任务消息里提示，免得又出现
  // 「以为全量导完了，其实只导了一百多条」。
  return { items: items.slice(0, max), hasMore: items.length >= max || !reachedBottom };
}

/**
 * 侧边栏列表的滚动容器。
 *
 * 候选顺序：离行最近的「真的能滚」的祖先 → 配置容器 → 文档滚动元素。
 * 每个候选都必须实测（`canActuallyScroll` 会真的改一次 scrollTop 看它动没动）：
 * 「高度溢出」是假象的情况很常见（外壳被内容撑开但自身不滚），选中它等于整段
 * 不翻 —— 表现就是清单永远停在首屏那几十条。
 */
function pickListScroller(
  doc: ParentNode,
  sample: Element | null,
  cfg: HeuristicConfig,
): HTMLElement | null {
  const candidates: HTMLElement[] = [];
  if (sample) {
    const near = findScrollableAncestor(sample);
    if (near) candidates.push(near);
    // findScrollableAncestor 只爬 6 层、且要求「已经溢出」；列表刚打开时高度
    // 可能刚好等于可视高度，再往上多收几个候选，后面按「能不能滚」筛
    let cur: Element | null = sample.parentElement;
    for (let i = 0; i < 24 && cur; i++, cur = cur.parentElement) {
      const box = cur as HTMLElement;
      if (box.scrollHeight > box.clientHeight + 24) candidates.push(box);
    }
  }
  const configured = qs<HTMLElement>(doc, cfg.scrollContainerSelectors ?? []);
  if (configured) candidates.push(configured);
  const root = (doc as Document).scrollingElement as HTMLElement | null;
  if (root) candidates.push(root);

  const seen = new Set<HTMLElement>();
  for (const box of candidates) {
    if (seen.has(box)) continue;
    seen.add(box);
    if (canActuallyScroll(box)) return box;
  }
  // 一个都滚不动：列表本来就完整显示着，没有「还没加载」的部分
  return null;
}

/**
 * stub 背后的「URL 上体现的会话 id」。
 *
 * 只有来自侧边栏链接 / 当前页 URL 的 remoteId 才可信（没有前缀）；
 * `sid:`（行属性）、`u:` / `t:`（本地哈希）跟 URL 对不上，不能拿来校验。
 */
export function urlConvIdOf(stub: ConvStub): string | null {
  const raw = stub.remoteId ?? '';
  if (!raw || /^(sid|u|t):/.test(raw)) return null;
  const id = raw.split('#')[0]!;
  return id.length >= 4 ? id : null;
}

/** 当前页面（实时 location）对应的会话 id；hash / 查询参数路由也算 */
function currentConvId(cfg: HeuristicConfig): string | null {
  try {
    const u = new URL(location.href);
    return cfg.remoteIdFromUrl?.(u) ?? convIdFromAnywhere(u);
  } catch {
    return null;
  }
}

/** 点一行后等「真的切过去了」：URL 变 / 行变高亮 / 消息区内容变了，任一成立即可 */
async function clickAndWaitChange(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
  target: Element,
  timeoutMs = 6_000,
  expectId?: string | null,
): Promise<boolean> {
  const beforeHref = location.href;
  const beforeSig = contentSignature(ctx.doc, cfg.messageSelectors);
  const beforeId = currentConvId(cfg);
  /** 点击前就已经「看起来高亮」的行：不能拿它当跳转证据（否则等于不点也成功） */
  const wasActive = isRowActiveLoose(target) || isRowActive(target);
  clickRow(target);

  return ctx.waitFor(
    () => {
      // 注意：ctx.url 是调用时的快照，必须读实时 location，否则永远判失败
      if (location.href !== beforeHref) {
        // 有期望 id 时必须核对：「URL 变了」不等于「跳对了」。
        // 点到「新建对话」/智能体入口时 URL 同样会变，接下来就会把那个
        // 空白新会话当成这条会话采集 —— 批量抓取「全是新建对话」就是这么来的。
        if (!expectId) return true;
        const cur = currentConvId(cfg);
        if (cur) return cur === expectId;
        // 站点规则解析不出新 URL 的 id（路由形状和配置的不一样）：只要新地址里
        // 出现了目标 id 就算跳对了。比「id 必须能被规则解析」宽容，也不会误判 ——
        // UUID 级别的 id 不会恰好出现在别的会话地址里。
        try {
          return new URL(location.href).pathname.includes(expectId);
        } catch {
          return false;
        }
      }
      /**
       * URL 没变，但**页面手里的会话 id 变了**：有的站点切会话只走内部状态，
       * 地址栏晚一两拍才跟上（或用 `history.replaceState` 静默改写）。
       * 只盯 `location.href` 会把「其实切过去了」判成失败，接着又去点第二下，
       * 第二下点在旧节点的残留上 —— 文心批量整批失败就是这么来的。
       */
      const nowId = currentConvId(cfg);
      if (beforeId && nowId && nowId !== beforeId) return expectId ? nowId === expectId : true;
      // 高亮态也算「切过去了」，但必须是**这次点击带来的**高亮
      if (!wasActive && isRowActiveLoose(target)) return true;
      if (!wasActive && isRowActive(target)) return true;
      if (!countMessages(ctx.doc, cfg)) return false;
      return contentSignature(ctx.doc, cfg.messageSelectors) !== beforeSig;
    },
    { timeoutMs },
  );
}

/**
 * 找目标行；当前侧边栏里没有就滚动着找。
 *
 * 侧边栏普遍是虚拟滚动：列表阶段为了加载更多会滚到底部，此时**靠前**的会话行
 * 已经不在 DOM 里了。批量采集逐个打开时，目标行找不到就只能判失败 —— 这正是
 * 「一批里只有当前页成功、其余全失败」的第二种成因。
 */
async function pickRowWithScroll(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
  stub: ConvStub,
  rowQuery: RowQuery,
): Promise<SidebarRow | null> {
  const first = pickRow(collectRows(ctx.doc, rowQuery), stub);
  if (first) return first;

  /**
   * 侧边栏整个是空的、或者「行都在但一个都点不动」：多半是「历史面板被收起」。
   * 文心侧边栏版打开一条会话后面板就关，后面的会话全都找不到 ——
   * 批量采集看起来就是「只抓到了第一页」。
   */
  const allRows = collectRows(ctx.doc, rowQuery);
  const unusable = !allRows.length || allRows.every((r) => !isClickableNow(r.node));
  if (unusable && revealHistoryPanel(ctx.doc)) {
    await ctx.sleep(450);
    const reopened = pickRow(collectRows(ctx.doc, rowQuery), stub);
    if (reopened) return reopened;
  }

  const rows = collectRows(ctx.doc, rowQuery);
  const box =
    (rows.length ? findScrollableAncestor(rows[0]!.node) : null) ??
    qs<HTMLElement>(ctx.doc, cfg.scrollContainerSelectors ?? []);
  if (!box) return null;

  // 从顶部重新往下扫（虚拟列表在顶部时才渲染靠前的会话）。
  // 扫到 6 屏就收手：再往下翻多半是「这条本来就不在列表里」，
  // 上层会改用「直接导航到会话 URL」，那比把侧边栏翻个遍快得多。
  box.scrollTop = 0;
  for (let i = 0; i < 6; i++) {
    await ctx.sleep(220);
    const hit = pickRow(collectRows(ctx.doc, rowQuery), stub);
    if (hit) return hit;
    const before = box.scrollTop;
    box.scrollTop = Math.min(box.scrollHeight, box.scrollTop + Math.max(80, box.clientHeight * 0.85));
    if (box.scrollTop === before) break;
  }
  return null;
}

/**
 * 侧边栏点击打开会话。
 *
 * 返回 `{ ok, reason }`：只说「没打开」不够 —— 侧边栏收起（点不动）、
 * 点在了死副本上、点了但站点没反应，这三种失败下一轮要改的地方完全不同，
 * 把原因带回后台，失败列表里就能直接看到。
 */
async function openViaSidebar(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
  stub: ConvStub,
): Promise<OpenOutcome> {
  if (!cfg.listSelectors?.length) return { ok: false, reason: '没有配置侧边栏选择器' };

  const rowQuery = {
    listSelectors: cfg.listSelectors,
    ...(cfg.listTitleSelectors ? { listTitleSelectors: cfg.listTitleSelectors } : {}),
    pageUrl: ctx.url,
  };
  const pickFresh = () => pickRow(collectRows(ctx.doc, rowQuery), stub);
  // 目标 id（URL 上能体现的那种）：用来确认「点完之后真的跳到这条会话了」，
  // 也用来判断「有没有可核对的直达地址」
  const expectId = urlConvIdOf(stub);
  const hasNavUrl = Boolean(stub.url && expectId);

  /**
   * 先在**当前窗口**里找这一行。
   *
   * 上千条会话的侧边栏是虚拟列表：DOM 里只有一屏十几行。以前不管三七二十一就从顶部
   * 翻 6 屏去找，于是「打开每一条会话」都要先把侧边栏跳回顶部、再往下扫六屏，扫完
   * 多半还是找不到（第 90 条之后基本都在六屏以外），然后才去导航 —— 用户看到的就是
   * 「批量抓取成死循环，一直在遍历侧边栏，到特定位置就停下」。
   *
   * 有能核对的直达地址时，不做这种徒劳的扫描：交给上层直接导航，一次整页加载，
   * 但一定落在对的地方。没有地址的站点（div + onClick 侧边栏）才保留翻屏找行。
   */
  const row = pickFresh() ?? (hasNavUrl ? null : await pickRowWithScroll(ctx, cfg, stub, rowQuery));

  if (!row) {
    if (hasNavUrl) {
      return { ok: false, reason: '这一行不在侧边栏当前窗口（长列表），改用会话地址直达' };
    }
    /**
     * 按标题完全找不到行：站点可能把标题改写过了（重命名 / 加未读角标 / 折叠成
     * 「新对话」）。清单里的第 N 条通常就是侧边栏第 N 行 —— 这是最后一条退路。
     *
     * 只在「真的找不到」时才用：正常路径永远走标题/链接匹配，不会因为位置漂移
     * 采错会话。
     */
    if (typeof stub.ordinal === 'number') {
      const byPos = collectRows(ctx.doc, rowQuery)[stub.ordinal];
      // 虚拟列表里 `ordinal` 指向的是「当前窗口的第 N 行」，不是清单里的第 N 条：
      // 标题对不上就不能点，否则会点到另一个会话上去（点错了还要白等 3 秒）
      if (byPos && isClickableNow(byPos.node) && titleKey(byPos.title) === titleKey(stub.title)) {
        if (await clickAndWaitChange(ctx, cfg, byPos.node, 3_000, expectId)) return { ok: true };
      }
    }
    // 兜底：配置选择器没覆盖到，但页面里确实有指向该会话的 <a href>。
    // 比 pathname（忽略 query/hash）——侧边栏链接常带追踪参数。
    if (!stub.url) {
      const seen = collectRows(ctx.doc, rowQuery).length;
      return {
        ok: false,
        reason: seen ? `侧边栏有 ${seen} 行但没有这一行` : '侧边栏读不到任何会话行',
      };
    }
    const path = pathKey(stub.url);
    const anchor = (Array.from(ctx.doc.querySelectorAll('a[href]')) as HTMLAnchorElement[]).find(
      (a) => a.href === stub.url || pathKey(a.href) === path,
    );
    if (!anchor) return { ok: false, reason: '页面上没有指向这条会话的链接' };
    return (await clickAndWaitChange(ctx, cfg, anchor, 3_500, expectId))
      ? { ok: true }
      : { ok: false, reason: '点了会话链接但页面没有切换' };
  }

  // 已经停在这个会话：等高亮行对应的内容渲染出来即可。
  // 再点一次反而可能把侧边栏折叠/把会话切走。
  //
  // 但「高亮」必须**只有这一行**：不少站点的行容器带通用的 active/tailwind 状态类，
  // 整张列表都会命中。要是信了它，批量采集就一次都不点，永远采当前页 ——
  // 用户看到的现象正是「批量抓取总在抓同一个页面 / 新建对话」。
  //
  // 这里用**宽松**高亮判定（也看行内/包裹层的 active 标记）：文心把选中态挂在
  // 行里面的一层壳上，严格判定看不出来，于是当前这条也要去点一下 ——
  // 点当前这条不会跳转，只会白等 3 秒然后判失败，正是「连当前页都打不开」的原因。
  const allRows = collectRows(ctx.doc, rowQuery);
  const activeCount = allRows.filter((r) => isRowActiveLoose(r.node)).length;
  if (activeCount === 1 && isRowActiveLoose(row.node)) {
    if (expectId && currentConvId(cfg) !== expectId) {
      // 高亮的不是目标（同一个标题的另一条会话）：继续往下点
    } else if (countMessages(ctx.doc, cfg)) {
      return { ok: true };
    } else if (await ctx.waitFor(() => countMessages(ctx.doc, cfg) > 0, { timeoutMs: 8_000 })) {
      return { ok: true };
    }
  }

  /**
   * 侧边栏抽屉收起时，行**还在 DOM 里**但既没有 id/链接、也不是高亮态，
   * 合成点击不会有任何反应（文心 `?enter_type=sidebar_dialog` 就是这种）。
   * 这种情况下先把「对话历史」面板点开，再重新找一次目标行。
   */
  let target = row;
  if (!isClickableNow(target.node)) {
    if (revealHistoryPanel(ctx.doc)) {
      await ctx.sleep(450);
      target = pickFresh() ?? target;
    }
  }

  /**
   * 行上没有 `<a href>`、又点不动（抽屉没打开 / 被遮罩盖着）：别在这里干等，
   * 直接让上层用会话地址导航过去。
   */
  if (!target.href && !isClickableNow(target.node) && stub.url) {
    return { ok: false, reason: '这一行点不动（历史面板可能收起）' };
  }

  // 有的站点只把 onClick 挂在标题/链接上，行容器点了没反应：逐个试。
  // 有直达地址时最多试两个候选 —— 点不动就让上层导航，比在这里干等 14 秒可靠。
  //
  // 先把它滚进视口：虚拟列表里「存在于 DOM 但不在视口」的行，合成点击在部分站点
  // 上会被忽略（React 的虚拟行没有真实命中区域），点了个寂寞却照样等满 3 秒。
  try {
    target.node.scrollIntoView({ block: 'center' });
    await ctx.sleep(120);
  } catch {
    /* 没有布局信息（jsdom）时忽略 */
  }

  let tried = 0;
  const clickOne = async (node: Element, timeout: number): Promise<boolean> => {
    tried++;
    return clickAndWaitChange(ctx, cfg, node, timeout, expectId);
  };

  const candidates = rowClickCandidates(target.node);
  const budget = !target.href && stub.url ? Math.min(2, candidates.length) : candidates.length;
  for (let i = 0; i < budget; i++) {
    // 节点可能在列表重渲染里被换掉（用完即弃的虚拟行）：失效了就重新找一次
    let node = candidates[i]!;
    if (!node.isConnected) node = pickFresh()?.node ?? node;
    if (await clickOne(node, i === 0 ? 3_500 : 2_500)) return { ok: true };
  }

  /**
   * 同一行的**多份渲染**：标题一模一样，只有一份是活的。
   * 只点一份时，如果点到的恰好是死副本，看起来就是「点了完全没反应」。
   * 逐份再试一轮，代价最多两三秒，能把文心这类站点的整批失败救回来。
   */
  for (const copy of rowCopies(target.node)) {
    if (copy === target.node || !isClickableNow(copy)) continue;
    if (await clickOne(copy, 2_200)) return { ok: true };
  }

  /**
   * 按序号兜底：标题可能被站点改写（重命名 / 加未读后缀），此时按标题找不到行。
   * 清单里的第 N 条通常就是侧边栏第 N 行 —— 只在「标题匹配不上」时才会走到这里。
   */
  if (typeof stub.ordinal === 'number') {
    const byPos = collectRows(ctx.doc, rowQuery)[stub.ordinal];
    if (byPos && byPos.node !== target.node && isClickableNow(byPos.node)) {
      if (await clickOne(byPos.node, 2_200)) return { ok: true };
    }
  }

  return {
    ok: false,
    reason: `点了 ${tried} 个位置页面都没有切换`,
  };
}

/** 单个消息节点 → 一轮对话 */
/**
 * 取正文节点。
 *
 * 两个坑：
 *  1. 消息节点本身就是正文容器（没有外壳的站点）时，不能在它内部再找
 *     `[class*="content"]`——那会命中文件卡片里的 `.office-content`；
 *  2. contentSelectors 命中的是卡片内部时，整段正文都会丢，必须退回节点本身。
 */
function contentBodyOf(node: Element, cfg: HeuristicConfig): Element {
  if (isMarkdownBox(node)) return node;
  if (!cfg.contentSelectors?.length) return node;

  /**
   * 不能只看「第一条命中的选择器」：一条回答里可能同时挂着几张卡片
   * （元宝专家模式的 `hyc-card` 里也有 markdown 容器），按文档顺序取第一个
   * 会把「已查阅 3 篇资料」这种卡片正文当成回答，真正的答案整段丢掉。
   * 规则：在命中的容器里只留最外层，然后取**正文最长**的那个。
   */
  const hits: Element[] = [];
  for (const sel of cfg.contentSelectors) {
    let els: Element[] = [];
    try {
      els = Array.from(node.querySelectorAll(sel));
    } catch {
      continue;
    }
    for (const el of els) {
      if (hits.includes(el)) continue;
      if (isFileCard(el)) continue;
      if (el.closest('[data-qianwen-card],[data-card-type],[data-c="result_card"]')) continue;
      hits.push(el);
    }
  }
  if (!hits.length) return node;

  const set = new Set(hits);
  const outer = hits.filter((el) => {
    let p: Element | null = el.parentElement;
    for (let i = 0; i < 20 && p; i++, p = p.parentElement) if (set.has(p)) return false;
    return true;
  });
  let best: Element | null = null;
  let bestLen = -1;
  for (const el of outer) {
    const len = textOf(el).length;
    if (len > bestLen) {
      bestLen = len;
      best = el;
    }
  }
  /**
   * 命中的全是空壳（占位节点 / 和标题重名的装饰容器）：不能拿它当正文。
   *
   * 文心一言的提问壳里有个空的 `*content*` 占位块，`[class*="content"]` 一命中
   * 就把整条提问读成空字符串 —— 于是导出的用户消息没有内容，
   * 下游「用首轮提问当标题」也一起失效（用户看到的是「标题也没有了」）。
   * 节点自己有明显更长的文本时，退回节点本身。
   */
  const nodeLen = textOf(node).length;
  if (bestLen <= 8 && nodeLen >= 12) return node;
  return best ?? node;
}

/**
 * 消息节点里是不是裹进了页面框架（侧边栏 / 导航 / 历史列表）。
 *
 * ima 这类站点把「会话列表 + 正文」放在同一个大容器里，选择器一旦命中外层，
 * 导出的正文就成了「侧边栏目录 + 导航 + 回答」一锅汤，层次也全乱。
 */
function bodyHasChrome(body: Element): boolean {
  try {
    return Boolean(
      body.querySelector(
        'nav,aside,[role="navigation"],[class*="sidebar"],[class*="side-bar"],[class*="sider"],[class*="history-list"],[class*="session-list"],[class*="conv-list"]',
      ),
    );
  } catch {
    return false;
  }
}

function buildTurn(node: Element, cfg: HeuristicConfig, index: number): RawTurn | null {
  const role = roleOf(node, cfg, index);
  const body = contentBodyOf(node, cfg);
  // 思考过程单独放 thinking：正文里再留一份，导出的 md 会把「我会先理解……」
  // 这类思考开场白当成回答。
  //
  // 两条定位通道：站点配置的 class 选择器（准，但改版就废）+ 文案锚点
  // （「思考过程/已深度思考」这类 UI 文案，改版几乎不动，跨站点通用）。
  // 配置命中就不必再找锚点，省一次遍历。
  const configured = cfg.thinkingSelectors?.length ? qs(node, cfg.thinkingSelectors) : null;
  let thinking = configured ? domToText(configured) : '';
  // 配置没命中（或命中了空壳）才去找文案锚点：翻屏时 buildTurn 会被反复调用，
  // 不能每条消息都全量扫一遍标签
  let anchors: Element[] = [];
  if (!thinking && cfg.thinkingAnchors !== false) {
    anchors = findThinkingAnchors(node);
    if (anchors[0]) thinking = domToText(anchors[0]);
  }
  let content = domToTextExcluding(body, cfg.thinkingSelectors, anchors);
  // 正文里裹着侧边栏/导航（选择器命中了整页容器）：按页面框架剔一遍。
  // 只在「确实有框架节点」且剔完还有内容时才替换 —— 普通消息不付这个成本。
  if (content.length > 120 && bodyHasChrome(body)) {
    let clean = textWithoutChrome(body);
    if (thinking) clean = clean.replace(thinking, '').trim();
    if (clean.length >= 40 && clean.length < content.length) content = clean;
  }
  const attachments = collectAttachments(node, cfg);
  content = stripRoleHeading(content);
  /**
   * 正文容器读出来是空的、但节点自己确实有字：退回节点文本。
   *
   * 选择器命中的是空壳（占位/装饰容器）时，宁可把附件名一起写进正文，
   * 也不能导出一条「空的提问」—— 那会让标题回退到站点口号，也让导出文件里
   * 只剩回答没有提问。
   */
  if (!content && textOf(node).length >= 2) content = stripRoleHeading(domToText(node));
  if (!content && !thinking && !attachments.length) return null;

  const timeAttr = attrOf(node, 'data-message-time') ?? attrOf(node, 'data-time');
  const timeEl = qs(node, ['time[datetime]', '[datetime]']);
  const createdAt =
    timeAttr || timeEl?.getAttribute('datetime') || timeEl?.getAttribute('title') || undefined;

  return {
    role,
    content,
    ...(thinking ? { thinking } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(attachments.length ? { attachments } : {}),
  };
}

/**
 * 节点 → 一轮或多轮。
 * 千问这类「一轮装问 + 答」的站点由 cfg.splitNode 负责拆开，其余站点沿用单轮。
 */
function buildTurns(node: Element, cfg: HeuristicConfig, index: number): RawTurn[] {
  if (cfg.splitNode) {
    const custom = cfg.splitNode(node);
    if (custom?.length) return custom;
  }
  const one = buildTurn(node, cfg, index);
  return one ? [one] : [];
}

/** 合并相邻同角色碎片（站点常把一轮拆成「正文 + 文件卡片 + 结尾」多个节点） */
function mergeAdjacent(turns: RawTurn[]): RawTurn[] {
  const merged: RawTurn[] = [];
  for (const t of turns) {
    const prev = merged[merged.length - 1];
    // 两边都自带附件 → 更像两条独立消息，不合并
    const mergeable = prev && prev.role === t.role && !(prev.attachments?.length && t.attachments?.length);
    if (prev && mergeable) {
      if (t.content) prev.content = joinNoOverlap(prev.content, t.content);
      if (t.thinking) prev.thinking = joinNoOverlap(prev.thinking, t.thinking);
      if (t.attachments?.length) {
        const known = new Set((prev.attachments ?? []).map((a) => a.name));
        const add = t.attachments.filter((a) => !known.has(a.name));
        if (add.length) prev.attachments = [...(prev.attachments ?? []), ...add];
      }
    } else {
      merged.push({ ...t });
    }
  }
  return merged;
}

function mergeInto(base: RawTurn, add: RawTurn): void {
  base.content = joinNoOverlap(base.content, add.content);
  if (add.thinking) base.thinking = base.thinking ? joinNoOverlap(base.thinking, add.thinking) : add.thinking;
  if (add.attachments?.length) base.attachments = mergeAttachmentList(base.attachments, add.attachments);
}

/**
 * 拼接两段正文，先把「重叠 / 包含」的部分去掉。
 *
 * 虚拟列表向上加载更早的消息时，列表项的序号 key 会整体重编号；同一条消息
 * 因此可能被当成新消息再采一次。就算 key 是稳定的，超长回答也可能被拆成
 * 「先看到完整版、后看到片段版」（或反过来）。早期直接 `a + '\n\n' + b`，
 * 于是后半段答案整段复制一遍 —— 就是「前半段正常、后半段重复」。
 *
 * @internal 导出只为单测，业务代码别直接调。
 */
export function joinNoOverlap(a: string | undefined, b: string | undefined): string {
  const left = (a ?? '').trim();
  const right = (b ?? '').trim();
  if (!left) return right;
  if (!right) return left;
  if (left === right) return left;
  if (right.length <= left.length && left.includes(right)) return left;
  if (left.length < right.length && right.includes(left)) return right;
  // 截断重渲染：左尾与右首可能重叠一段（最多比 400 字，避免 O(n²)）
  const max = Math.min(400, left.length, right.length);
  for (let n = max; n >= 24; n--) {
    if (left.slice(-n) === right.slice(0, n)) return `${left}${right.slice(n)}`;
  }
  return `${left}\n\n${right}`;
}

function mergeAttachmentList(base: RawAttachment[] | undefined, add: RawAttachment[]): RawAttachment[] {
  const known = new Set((base ?? []).map((a) => `${a.sourceUrl ?? ''}|${a.name}`));
  const fresh = add.filter((a) => !known.has(`${a.sourceUrl ?? ''}|${a.name}`));
  return [...(base ?? []), ...fresh];
}

/** 消息节点上的稳定 key —— 跨屏去重必须靠它 */
function messageKeyOf(node: Element): string | null {
  for (const attr of [
    'data-message-id',
    'data-msg-id',
    'data-messageid',
    // DeepSeek：虚拟列表项上的序号 key（1/2/…/100），翻屏去重靠它
    'data-virtual-list-item-key',
    // Kimi：一条消息一个 data-archer-id（用户侧还有 data-conversation-turn-id），
    // 都是 UUID，翻屏时不会像序号那样整体顺移
    'data-conversation-turn-id',
    'data-archer-id',
    'data-id',
    // 千问：一轮一个 data-chat；react-window 另有 list-key
    'data-chat',
    'data-chat-list-key',
  ]) {
    const v = attrOf(node, attr);
    if (v && v.trim()) return `id:${v.trim()}`;
  }
  const inner = node.querySelector('[data-message-id]');
  const v2 = inner?.getAttribute('data-message-id');
  return v2 ? `id:${v2}` : null;
}

/** 同步短哈希（FNV-1a）：内容指纹当 key 用，不需要抗碰撞，只要稳定 */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * 没有稳定 id 时用内容指纹当 key。
 *
 * 元宝这类站点消息节点上没有 `data-message-id`，以前整站不翻屏（怕重复），
 * 于是只抓到首屏就报「文档不全」。历史消息的内容在翻屏时是稳定的，
 * 拿「角色 + 长度 + 开头 120 字」做指纹足够区分，重复交给 acceptTurn 兜。
 */
function fingerprintKey(role: string, content: string): string {
  const text = (content ?? '').replace(/\s+/g, ' ').trim();
  return `fp:${role}:${text.length}:${fnv1a(text.slice(0, 120))}`;
}

/** 归一文本：判重只看「说了什么」，不看排版空白 */
function normText(s: string | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 比较用的「去掉排版差异」：空白、中英标点统一抹掉。
 * 只用于判重，不改变真正存下来的正文。
 */
function squashForCompare(s: string): string {
  return s.replace(/[\s，。、；：！？,.;:!?"'“”‘’()（）\[\]【】]/g, '');
}

/**
 * 两条正文是不是「同一条消息的两个版本」。
 *
 * 只判「完全相同 / 一方包含另一方」不够：向上翻屏时同一个节点会被重读，
 * 每次读到的正文可能差了最后几个字（流式收尾、复制按钮文案、脚注渲染时机），
 * 长度一变指纹就变，于是同一条消息换了个 key 又进一次 —— 用户看到的就是
 * **最后一段问答前面一遍、后面一遍**。
 *
 * 所以补一条「首尾对齐」的判定：开头 40 字与结尾 40 字都对得上，
 * 且长度差不超过一半，就当同一条。太短的消息不走这条路（「继续」「好的」
 * 重复出现是合法的）。
 */
export function sameTurnContent(a: string | undefined, b: string | undefined): boolean {
  const x = normText(a);
  const y = normText(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length < 24 || y.length < 24) return false;
  if ((x.length <= y.length ? x : y).length / (x.length <= y.length ? y : x).length < 0.5) return false;
  const cx = squashForCompare(x);
  const cy = squashForCompare(y);
  if (!cx || !cy) return false;
  if (cx === cy) return true;
  if (cx.includes(cy) || cy.includes(cx)) return true;
  const short = cx.length <= cy.length ? cx : cy;
  const long = short === cx ? cy : cx;
  if (short.length / long.length < 0.5) return false;
  const n = Math.min(40, Math.floor(short.length / 4));
  return short.slice(0, n) === long.slice(0, n) && short.slice(-n) === long.slice(-n);
}

/**
 * 采集完成后的最后一道判重。
 *
 * 翻屏累积时同一条消息可能被两侧各采一次（指纹变了、角色猜反了、站点把最后
 * 一轮又渲染了一份），而它们的位置可能一头一尾 —— 输出里就变成「前面一段、
 * 后面一段」的复读。这里统一收口：**保留靠后那份**（最新消息本来就该在底部），
 * 顺便把更完整的内容/思考/附件合并过去。
 *
 * 相邻的同内容不合并：用户真的连发两遍同一句话是合法的。
 */
export function dedupeTurns(turns: RawTurn[]): RawTurn[] {
  if (turns.length < 2) return turns;
  const absorb = (base: RawTurn, add: RawTurn): void => {
    if (normText(add.content).length > normText(base.content).length) base.content = add.content;
    if (!base.thinking && add.thinking) base.thinking = add.thinking;
    if (add.attachments?.length) base.attachments = mergeAttachmentList(base.attachments, add.attachments);
    if (!base.createdAt && add.createdAt) base.createdAt = add.createdAt;
  };

  const out: RawTurn[] = [];
  for (const turn of turns) {
    const text = normText(turn.content);
    let hit = -1;
    for (let i = 0; i < out.length - 1; i++) {
      const prev = out[i]!;
      // 角色不同但正文一模一样，也算同一条：角色是靠 class 猜的，虚拟列表每屏
      // 挂载的节点顺序不同，同一条消息可能被猜成另一个角色，指纹就跟着变了。
      // 同角色时门槛高一些（≥12 字），跨角色时放宽到 6 字 —— 「问」和「答」正文
      // 一字不差本身就说明是同一条被读了两遍（「好的」「继续」这种短确认不受影响）
      const sameRole = prev.role === turn.role;
      const sameText =
        normText(prev.content) === text && text.length >= (sameRole ? 12 : 6);
      if (!sameRole && !sameText) continue;
      if (!sameText && !sameTurnContent(prev.content, turn.content)) continue;
      hit = i;
      break;
    }
    if (hit < 0) {
      out.push(turn);
      continue;
    }
    const prev = out[hit]!;
    if (hit === 0) {
      // 头上一份多半是「向上翻屏时被前插」的假货：删掉它，把内容并到靠后这份，
      // 位置回到末尾（最新消息本来就该在底部）
      out.shift();
      absorb(turn, prev);
      out.push(turn);
    } else {
      // 中间/尾部的重复：保留原位置那份，当前这份丢掉
      absorb(prev, turn);
    }
  }
  return out;
}

/** 所有节点的最近公共祖先（翻屏时用来锁定「消息列表」容器） */
function commonAncestor(nodes: Element[]): Element | null {
  if (!nodes.length) return null;
  let cur: Element | null = nodes[0]!.parentElement;
  while (cur && !nodes.every((n) => cur!.contains(n))) cur = cur.parentElement;
  return cur;
}

/**
 * 锁定「怎么读消息节点」。
 *
 * 翻屏每屏都要重读一次节点。如果每屏都跑 `resolveMessageNodes`：
 *   1) 虚拟列表每屏节点数不同，打分会算出不同结论，组可能被换掉 → 消息漏采；
 *   2) 结构自愈要扫近千个节点，几十屏下来非常慢。
 * 所以首屏定下「用哪个选择器 / 哪个容器的哪类子节点」，后续直接按同一规则读。
 */
function lockNodeReader(
  doc: ParentNode,
  cfg: HeuristicConfig,
  nodes: Element[],
): () => Element[] {
  const set = new Set(nodes);
  let bestSel: string | null = null;
  let bestRatio = 0;
  for (const sel of cfg.messageSelectors) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(sel));
    } catch {
      continue;
    }
    if (!els.length) continue;
    // 必须和 resolveMessageNodes 走**同一条**管线：prepareGroup 只做到「消息容器」，
    // 最后的 splitTurnNodes 还会把「一轮一条」的容器拆成提问 + 回答。少这一步，
    // 这里的产物和首屏 nodes 永远对不上（命中率算成 0），锁定就会退化到「锁父容器」。
    const top = splitTurnNodes(prepareGroup(els, cfg));
    if (!top.length) continue;
    const hit = top.filter((el) => set.has(el)).length;
    const ratio = hit / Math.max(top.length, nodes.length);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestSel = sel;
    }
  }
  if (bestSel && bestRatio >= 0.8) {
    const sel = bestSel;
    // 后续每屏也要做「一轮容器 → 提问 + 回答」的拆分，否则首屏是问答对、
    // 后面几屏又变回整轮一条（讯飞星火长对话就是这样前后不一致的）
    return () => splitTurnNodes(prepareGroup(Array.from(doc.querySelectorAll(sel)), cfg));
  }

  // 结构自愈/兜底选出来的组：锁父容器 + 同标签名（虚拟列表每次挂载的条目 tag 一致）
  const parent = commonAncestor(nodes);
  const tag = nodes[0]?.tagName.toLowerCase();
  if (parent && tag) {
    return () => {
      /**
       * 先按「直接子节点」取（最快、也最贴近首屏的形状）。取不到时必须退到
       * **后代**：ChatGPT 新版把读屏标签（`[data-conversation-role]` 的 h4）
       * 埋在好几层壳里，只筛直接子节点每屏都是空 —— 翻屏等于白翻，
       * 最后只留下最下面那几轮（「对话抓不全」）。
       */
      const direct = Array.from(parent.children).filter(
        (el) => el.tagName.toLowerCase() === tag && textOf(el).length > 0,
      );
      /**
       * 锁下来的父容器必须是**还在文档里**的那个。
       *
       * 虚拟列表（和 React 重挂载）会在滚动时把整个列表重建一次，首屏拿到的
       * 父容器随即变成游离节点 —— 每屏 querySelectorAll 查到的还是那几条旧消息，
       * 新挂载的更早消息永远进不来（表现就是「翻屏等于白翻、只导出最下面几条」）。
       * 游离时退回完整解析：慢一点，但不会漏。
       */
      if (!parent.isConnected) return resolveMessageNodes(doc, cfg);
      const list = direct.length
        ? direct
        : Array.from(parent.querySelectorAll(tag)).filter((el) => textOf(el).length > 0);
      // 父容器还在、但里面已经查不到消息（列表被整体换掉）时同样退回完整解析
      if (!list.length) return resolveMessageNodes(doc, cfg);
      return splitTurnNodes(list.sort(documentOrder));
    };
  }
  return () => resolveMessageNodes(doc, cfg);
}

/** 把新一屏的 key 序列接到已有序列上（靠重叠锚点对齐；无重叠视为更早的一段） */
function stitchKeys(order: string[], incoming: string[]): string[] {
  if (!incoming.length) return order;
  if (!order.length) return [...incoming];
  for (let i = 0; i < incoming.length; i++) {
    const idx = order.indexOf(incoming[i]!);
    if (idx === -1) continue;
    const merged = [...order];
    merged.splice(idx, incoming.length - i, ...incoming.slice(i));
    return [...incoming.slice(0, i), ...merged];
  }
  return [...incoming, ...order];
}

/** 数字序号 key（`id:12#0` → 12）；千问的 data-chat 是混合串，返回 null */
function ordinalOf(key: string): number | null {
  const m = /^id:(\d+)#\d+$/.exec(key);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function overflowYOf(el: HTMLElement): string {
  try {
    return getComputedStyle(el).overflowY;
  } catch {
    return '';
  }
}

/** 合成一次「向上滚轮」：触发挂在 wheel 上的懒加载，不改变滚动位置假设 */
function nudgeWheel(box: HTMLElement, deltaY = -240): void {
  if (typeof WheelEvent === 'undefined') return;
  try {
    box.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
  } catch {
    /* 老内核没有 WheelEvent */
  }
}

/**
 * 消息区的滚动容器。
 *
 * 不能只按「谁比谁高」判断：虚拟列表有多层包装（`.ds-virtual-list` 里还有
 * visible-items 再套 item），内层高度只是「已渲染项之和」，真正能滚的是更外层。
 * 也不能盲信配置：侧边栏同样可能带 `chat-list` 这类类名，滚错容器等于没翻。
 * 规则：向上找 12 层，先取「显式 overflow 且确实溢出」的最近祖先，再退化为
 * 「确实溢出」的最近祖先。
 */
/**
 * 这个盒子「真的能滚」吗？
 *
 * ChatGPT 的 `#thread` / `main` 常常 `scrollHeight > clientHeight`（子元素用了
 * content-visibility，占位但不参与滚动），设置 scrollTop 却纹丝不动。以前只比
 * 高度就采信它，于是 collectTurns 第一轮看到 `scrollTop === 0` 就判「到顶了」，
 * 只导出首屏几句（用户看到的「ChatGPT 只能抓几句话」）。
 *
 * 真的试一下：把 scrollTop 加 1 看它变不变，再还原。
 */
function canActuallyScroll(box: HTMLElement): boolean {
  if (box.scrollHeight <= box.clientHeight + 24) return false;
  const before = box.scrollTop;
  try {
    const max = box.scrollHeight - box.clientHeight;
    // 已经停在底部时「+1」不会动（会被夹回原位），要往反方向试一次
    const probe = before >= max - 1 ? before - 1 : before + 1;
    box.scrollTop = Math.min(max, Math.max(0, probe));
    const moved = box.scrollTop !== before;
    box.scrollTop = before;
    return moved;
  } catch {
    return true;
  }
}

function pickMessageScroller(nodes: Element[], configured: HTMLElement | null): HTMLElement | null {
  const first = nodes[0];
  if (!first) return null;
  const holdsAll = (el: Element): boolean => nodes.every((n) => el.contains(n));
  if (configured && configured.contains(first) && holdsAll(configured) && canActuallyScroll(configured)) {
    return configured;
  }
  const explicit: HTMLElement[] = [];
  const sized: HTMLElement[] = [];
  let cur: Element | null = first.parentElement;
  /**
   * 往上找的层数上限。
   *
   * 原来写 12 —— 对多数站点够用，但 ChatGPT 2026-11 的结构是
   * 「滚动容器 > 若干层排版壳 > 一条消息」（快照里消息容器到
   * `div.scrollContainer-xxx.thread-scroll-container` 之间有十几层），
   * 12 层爬到一半就断了：容器判定为「没有可滚动祖先」→ 不做翻屏 →
   * 只导出当前挂载的几条消息。用户看到的就是「ChatGPT 抓不全」。
   *
   * 所以一直爬到 documentElement 为止（上限 40 层只防病态 DOM）。真正决定用不用的
   * 仍是「包含全部消息 + 真的能滚」，爬得深不会误选。
   */
  const html = first.ownerDocument?.documentElement ?? null;
  for (let i = 0; i < 40 && cur; i++, cur = cur.parentElement) {
    const box = cur as HTMLElement;
    // body / html 也一起评估：整页在滚的站点（元宝的某些布局）真正的滚动条就在 html 上。
    // 它们排在祖先链最外层，只有「更近的容器都不可用」时才会被选中，不会抢内层列表。
    const last = box === html;
    if (!holdsAll(box)) continue;
    if (box.scrollHeight <= box.clientHeight + 24) continue;
    if (/(auto|scroll|overlay)/.test(overflowYOf(box))) explicit.push(box);
    else sized.push(box);
    if (last) break;
  }
  // 显式 overflow 优先；其次「高度溢出且真的能滚」的祖先
  for (const box of explicit) if (canActuallyScroll(box)) return box;
  for (const box of sized) if (canActuallyScroll(box)) return box;
  return explicit[0] ?? sized[0] ?? null;
}

/**
 * 文档级滚动兜底：消息祖先没有可滚动容器时，看看整页是不是在滚。
 * jsdom / 短页面下 scrollHeight≈clientHeight，这里会直接判否，不改变既有行为。
 */
function documentScroller(doc: ParentNode, sample: Element): HTMLElement | null {
  const root = (doc as Document).scrollingElement as HTMLElement | null;
  if (!root) return null;
  if (!root.contains(sample)) return null;
  if (root.scrollHeight <= root.clientHeight + 240) return null;
  return root;
}

/**
 * 收集全部消息。
 *
 * 千问/豆包/DeepSeek 这类站点把消息列表做成虚拟滚动：首屏只挂载可见的几条，
 * 直接 parse 就会「文档不全」。所以向上翻屏累积，用 key 去重、用重叠锚点还原顺序。
 *
 * 元宝这类「没有稳定 data-id、向上滚动才懒加载」的站点以前被排除在翻屏之外
 * （只在有 id 时才翻），结果只能抓到首屏 —— 就是「消息抓取不全」。现在没有 id
 * 时用**内容指纹**当 key，照样跨屏累积，判重交给内容级比较。
 *
 * 长对话的关键是**不要拿固定屏数或时间预算封顶**：一屏能装几条取决于单条消息多高，
 * 100 条的会话可能要翻 80+ 屏，几百条就是几分钟。所以改成「一直翻到顶，导完为止」，
 * 只有翻到顶 / 连续空转 / 请求取消才停；节点 key 是数字序号时还能算出缺了哪几条，
 * 按位置二分补采。
 */
async function collectTurns(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
): Promise<{ turns: RawTurn[]; complete: boolean }> {
  let nodes = resolveMessageNodes(ctx.doc, cfg);
  /**
   * 刚打开会话时页面往往只渲染了最近几条，React 补齐还要一两拍。
   * readiness 的「条数稳定 500ms」在补齐**之前**就已经成立，于是解析只拿到
   * 两三条 —— ChatGPT 这类站点「只能抓几句话」多数是这个原因。
   * 条数很少时连续看三眼（最多 1.8 秒）：只要还在变多就继续等，不变就立刻走。
   */
  for (let i = 0; i < 3 && nodes.length > 0 && nodes.length <= 4; i++) {
    await ctx.sleep(500);
    const again = resolveMessageNodes(ctx.doc, cfg);
    if (again.length <= nodes.length) break;
    nodes = again;
  }
  if (!nodes.length) return { turns: [], complete: true };

  // 退化成「正文容器当消息」时，几条消息都是助手侧，不能再按同角色合并，
  // 否则整段对话会被并成一条
  const boxMode = nodes.every((n) => isMarkdownBox(n));
  if (boxMode) {
    return { turns: nodes.flatMap((n, i) => buildTurns(n, cfg, i)), complete: true };
  }

  /** 这一页的消息节点有没有稳定 id；没有就得靠内容指纹去重（判重规则要放宽角色） */
  const idKeyed = nodes.every((n) => messageKeyOf(n));

  /**
   * 跨屏内容级判重。
   *
   * 只靠 key 去重不够：DeepSeek 的 `data-virtual-list-item-key` 是列表项序号，
   * 向上加载更早的消息后，已有项的序号会整体顺移，于是「已经采过的后半段」
   * 换了个 key 又被当成新消息收一遍 —— 导出的 md 就是前半段正常、后半段复读。
   * 这里再用内容指纹兜一层：同角色、内容相同（或一方是另一方的片段）视为同一条。
   */
  const seenTurns: { key: string; role: RawTurn['role']; content: string; turn: RawTurn }[] = [];
  const collected = new Set<string>();
  /** 内容撞车但 key 不同的次数：说明序号在漂移，后面不能再信 ordinal */
  let keyDrifts = 0;

  /**
   * @param strictRole 是否要求角色也必须相同。
   *   有稳定 id 时为 true（连续两条同内容不同角色是合法的，比如「继续」）；
   *   纯指纹 key 时为 false —— 角色靠 class 猜，翻屏时若 index 变了会把同一条
   *   判成另一个角色，那样就会重复入库。此时同内容一律视为同一条。
   */
  const acceptTurn = (key: string, turn: RawTurn, strictRole: boolean): boolean => {
    const text = (turn.content ?? '').trim();
    // 太短的消息（「继续」「好的」）重复是合法的，不做内容判重
    if (text.length >= 12) {
      for (const s of seenTurns) {
        if (strictRole && s.role !== turn.role) continue;
        if (s.content !== text) continue;
        keyDrifts++;
        return false;
      }
      for (const s of seenTurns) {
        if (strictRole && s.role !== turn.role) continue;
        // 首尾对齐的近似判重：同一节点重读时正文可能差几个字，长度一变指纹就变，
        // 只认「完全相同 / 包含」会把同一条消息收两遍（前一段、后一段的复读）
        if (!sameTurnContent(text, s.content)) continue;
        const shorter = text.length <= s.content.length ? text : s.content;
        const longer = text.length <= s.content.length ? s.content : text;
        // 长度差太大就不可能是「同一条消息的不同片段」
        if (shorter.length / Math.max(1, longer.length) < 0.3) continue;
        keyDrifts++;
        if (text.length <= s.content.length) return false; // 已有更完整的版本
        // 这次更完整：就地补全，沿用原 key，顺序不变
        s.turn.content = turn.content;
        if (turn.thinking) s.turn.thinking = turn.thinking;
        if (turn.attachments?.length) s.turn.attachments = mergeAttachmentList(s.turn.attachments, turn.attachments);
        s.content = text;
        return false;
      }
    }
    seenTurns.push({ key, role: turn.role, content: text, turn });
    collected.add(key);
    return true;
  };

  const byKey = (list: Element[]): { order: string[]; turns: Map<string, RawTurn> } => {
    const turns = new Map<string, RawTurn>();
    const order: string[] = [];
    /**
     * 有些组件的 `data-id` 是整块容器共用的（一屏里所有消息一个值）。
     * 拿它当去重 key 会把整页压成一条 —— 表现就是「只采到一条 / 抓取不全」。
     * 同一屏里同一个 id 出现在两个以上不同节点上，就判定它不可信，退回内容指纹。
     */
    const baseCount = new Map<string, number>();
    const bases = list.map((n) => {
      const b = messageKeyOf(n);
      if (b) baseCount.set(b, (baseCount.get(b) ?? 0) + 1);
      return b;
    });
    list.forEach((n, i) => {
      const rawBase = bases[i];
      const base = rawBase && (baseCount.get(rawBase) ?? 0) > 1 ? null : rawBase;
      // 一个节点可能拆成多条（问 + 答），key 用「节点 key # 序号」
      buildTurns(n, cfg, i).forEach((turn, k) => {
        const key = `${base ?? fingerprintKey(turn.role, turn.content)}#${k}`;
        const prev = turns.get(key);
        if (prev) {
          // 同一屏内撞 key：重叠感知地补全，不重复贴一遍
          mergeInto(prev, turn);
          return;
        }
        if (collected.has(key)) {
          // 跨屏已采过同一条：序号漂移时 key 会变，但内容一样会被 acceptTurn 拦住；
          // 能走到这里说明 key 稳定，只做补全，不再新增一条
          const rec = seenTurns.find((s) => s.key === key);
          if (rec) mergeInto(rec.turn, turn);
          return;
        }
        if (!acceptTurn(key, turn, Boolean(base))) return;
        turns.set(key, turn);
        order.push(key);
      });
    });
    return { order, turns };
  };

  const single = byKey(nodes);
  const configured = qs<HTMLElement>(ctx.doc, cfg.messageScrollSelectors ?? []);
  /**
   * 滚动容器优先「显式 overflow 的祖先」。但有些站点（元宝的某些布局）消息区
   * 是**整个文档在滚**，消息祖先上一个可滚动元素都没有 —— 以前这里直接返回 null，
   * 于是完全不走翻屏，只能拿到首屏那几条（用户看到的就是「抓取不全」）。
   * 退一步用文档滚动元素，长页面同样能翻。
   */
  const container =
    pickMessageScroller(nodes, configured) ?? documentScroller(ctx.doc, nodes[0]!);
  const toList = (cache: Map<string, RawTurn>, order: string[]): RawTurn[] =>
    order.map((k) => cache.get(k)).filter((t): t is RawTurn => Boolean(t));

  if (!container) {
    const list = toList(single.turns, single.order);
    // 无 id 的站点在单遍模式下原本靠「相邻同角色合并」把一轮的碎片拼起来，这里保持一致
    return { turns: idKeyed ? list : mergeAdjacent(list), complete: true };
  }

  // 翻屏过程中不再重新决策「用哪一组节点」：虚拟列表节点数每屏都在变，
  // 打分/结构自愈每次结果可能不同（还会把组换来换去，消息就漏了），
  // 而且自愈要扫上千个节点，几十屏下来极慢。首屏定下来就锁定。
  const read = lockNodeReader(ctx.doc, cfg, nodes);

  /**
   * 「整段渲染」直读：不翻屏。
   *
   * 有些站点（DeepSeek 的正文区就是）把整段历史一次性挂在 DOM 里 —— 翻屏只是把
   * 屏幕外的内容滚进视野，节点本来就在，解析压根不需要滚动。以前不管这点，每条
   * 会话都要「翻 N 屏 + 硬拉顶部最多 4 轮」，20 条消息就白花一两秒；上千条会话
   * 累起来就是半小时，用户看到的就是「效率太慢」。
   *
   * 判据：消息节点高度之和与滚动区总高度同量级 ⇒ 所有消息都在 DOM 里，没有待加载
   * 的部分。虚拟列表会留一个远高于已挂节点的占位高度（比例通常不到 0.1），差得远，
   * 自然走原路径。jsdom 里 offsetHeight 全是 0 ⇒ 判不出来，保持旧行为，单测不受影响。
   */
  const renderedH = nodes.reduce((a, n) => a + ((n as HTMLElement).offsetHeight || 0), 0);
  const fullyRendered =
    nodes.length >= 2 &&
    renderedH > 0 &&
    container.scrollHeight > 0 &&
    renderedH >= container.scrollHeight * 0.6;
  if (fullyRendered) {
    const list = toList(single.turns, single.order);
    return { turns: idKeyed ? list : mergeAdjacent(list), complete: true };
  }

  // 翻屏节拍：先给一个偏快的值，站点跟不上时自动放慢（见下面 productive/stalled 的调整）。
  // 写死一个值对谁都不合适：元宝这种快的站点一屏 260ms × 几十屏就慢得离谱，
  // 慢站点又会在重读一次时仍然读不到。
  let waitMs = cfg.scrollWaitMs ?? 100;
  // 不限屏数：唯一的终止条件是「翻到顶」或连续空转（页面不再产生新消息）。
  // 显式传 maxScrollSteps 时才封顶，用于单测复现「被掐断」的场景。
  const maxSteps = cfg.maxScrollSteps ?? Number.POSITIVE_INFINITY;

  const cache = new Map(single.turns);
  let order = [...single.order];
  /** key → 首次看到它时的 scrollTop；补洞时用它夹住二分搜索区间 */
  const pos = new Map<string, number>();
  const stamp = (pass: { order: string[]; turns: Map<string, RawTurn> }, at: number): number => {
    let added = 0;
    for (const [k, v] of pass.turns) {
      if (cache.has(k)) continue;
      cache.set(k, v);
      pos.set(k, at);
      added++;
    }
    for (const k of pass.order) if (!pos.has(k)) pos.set(k, at);
    return added;
  };
  stamp(single, container.scrollTop);

  const originTop = container.scrollTop;
  const originHeight = container.scrollHeight;

  // 先把视口对齐到最底部再往上翻：用户很可能正停在半截回看旧消息，
  // 直接从当前位置往上翻，下面那截（最新消息）会整段漏掉。
  if (container.scrollTop + container.clientHeight < container.scrollHeight - 8) {
    container.scrollTop = container.scrollHeight;
    await ctx.sleep(waitMs);
    stamp(byKey(read()), container.scrollTop);
  }

  let stalled = 0;
  let reachedTop = container.scrollTop <= 0;
  /** 最后一次「有新消息 / 还在往上滚」的时刻：只有长时间没有任何进展才收工 */
  let lastGainAt = Date.now();
  /** 卡住超时：结果标 partial，别当成完整会话 */
  let timedOut = false;

  for (let step = 0; step < maxSteps; step++) {
    if (ctx.signal.aborted) break;
    if (Date.now() - lastGainAt >= CONV_SCROLL_STALL_MS) {
      timedOut = true;
      break;
    }
    if (container.scrollTop <= 0) {
      reachedTop = true;
      break;
    }
    const beforeTop = container.scrollTop;
    // 步长必须小于可视高度，否则两步之间会整段跳过（跨屏就漏消息了）
    const h = container.clientHeight || 300;
    const stepPx = Math.max(120, Math.min(1400, Math.round(h * 0.85)));
    container.scrollTop = Math.max(0, beforeTop - stepPx);
    await ctx.sleep(waitMs);

    let pass = byKey(read());
    let reread = false;
    if (!pass.order.some((k) => !cache.has(k))) {
      // 有些站点的「加载更早消息」挂在 wheel/touch 上，只改 scrollTop 不触发；
      // 补一个合成 wheel，再等一拍重读（只有真的没有新 key 才算空转）
      nudgeWheel(container);
      await ctx.sleep(waitMs);
      pass = byKey(read());
      reread = true;
    }
    const added = stamp(pass, container.scrollTop);
    order = stitchKeys(order, pass.order);

    // 节拍自适应：读到新消息说明这一档来得及，再快一点；需要重读说明站点渲染慢，
    // 放慢一点。上下限都不极端，保证「快站快跑、慢站不漏」。
    if (added) waitMs = Math.max(70, waitMs - 20);
    else if (reread) waitMs = Math.min(360, waitMs + 40);

    // 单条回答比屏幕还高时，翻了几屏都不会出现新 key，但只要还在往上滚
    // 就说明没走完，不能记空转。阈值放宽到 3 次（每次还额外等了一拍），
    // 免得站点卡顿时把「还没加载出来」误判成「到顶了」
    const movedUp = container.scrollTop < beforeTop - 1;
    if (added || movedUp) lastGainAt = Date.now();
    stalled = added || movedUp ? 0 : stalled + 1;
    if (stalled >= 3) break;
  }
  if (container.scrollTop <= 0) reachedTop = true;

  /**
   * 收尾「硬拉顶部」。
   *
   * 新版 ChatGPT 的消息区在滚动时会自己把位置拉回底部（流式渲染保持贴底），
   * 主循环看到的 `movedUp` 永远是 false，连续 3 次就判定「到顶了」——
   * 实际只拿到最下面那几轮，用户看到的就是「对话抓不全」。
   *
   * 这里再补几轮：把 scrollTop 直接写成 0、多等一拍再读，只要还能读到新的
   * key 就继续。多花一两秒，换的是「长对话不丢前半段」。
   */
  for (let i = 0; i < 4 && !reachedTop && !timedOut && cfg.maxScrollSteps === undefined; i++) {
    if (ctx.signal.aborted) break;
    if (Date.now() - lastGainAt >= CONV_SCROLL_STALL_MS) {
      timedOut = true;
      break;
    }
    try {
      container.scrollTop = 0;
    } catch {
      break;
    }
    await ctx.sleep(Math.max(360, waitMs * 2));
    const pass = byKey(read());
    const added = stamp(pass, container.scrollTop);
    order = stitchKeys(order, pass.order);
    let atTop = false;
    try {
      atTop = container.scrollTop <= 1;
    } catch {
      atTop = false;
    }
    if (atTop) {
      reachedTop = true;
      // 到了顶部还要再读一眼：最后一屏的内容常常是滚到位之后才渲染出来的
      await ctx.sleep(Math.max(240, waitMs));
      const last = byKey(read());
      stamp(last, container.scrollTop);
      order = stitchKeys(order, last.order);
      break;
    }
    if (!added && i >= 1) break;
  }

  /* ── 补洞 ──────────────────────────────────────────────
   * 虚拟列表偶尔会因为滚动节流/动态高度整屏跳掉。key 是数字序号时能直接
   * 算出缺了哪几条，二分把视口移到目标序号上再采一遍。
   */
  const ordinalSpan = (): { min: number; max: number; seen: Set<number> } | null => {
    // key 在漂移（同一条消息换了序号又出现）时，序号和 DOM 位置已经对不上，
    // 补洞的二分只会乱搜（还特别慢），直接放弃；顺序交给拼接顺序
    if (keyDrifts >= 3) return null;
    const seen = new Set<number>();
    let min = Infinity;
    let max = -Infinity;
    for (const k of cache.keys()) {
      const n = ordinalOf(k);
      if (n === null) return null;
      seen.add(n);
      if (n < min) min = n;
      if (n > max) max = n;
    }
    if (!Number.isFinite(min) || max - min > 3000) return null;
    return { min, max, seen };
  };

  const maxTopNow = (): number => Math.max(0, container.scrollHeight - container.clientHeight);

  /**
   * 二分「按序号找位置」。
   *
   * 不用线性插值：记录到的 scrollTop 是「窗口起点」，不是条目顶点，插值会稳定
   * 偏半条，补不上洞。改成读窗口里最前/最后一条的序号，比目标大就往上、
   * 比目标小就往下，最多 7 次就能把目标夹进窗口。
   */
  const seekCollect = async (target: number, from: number, to: number): Promise<number> => {
    const maxTop = maxTopNow();
    let lo = Math.max(0, Math.min(maxTop, Math.min(from, to)));
    let hi = Math.max(0, Math.min(maxTop, Math.max(from, to)));
    let added = 0;
    for (let iter = 0; iter < 7; iter++) {
      if (ctx.signal.aborted) break;
      container.scrollTop = Math.round((lo + hi) / 2);
      await ctx.sleep(waitMs);
      let pass = byKey(read());
      if (!pass.order.some((k) => !cache.has(k))) {
        await ctx.sleep(waitMs);
        pass = byKey(read());
      }
      added += stamp(pass, container.scrollTop);
      order = stitchKeys(order, pass.order);

      const seq = pass.order.map(ordinalOf).filter((n): n is number => n !== null);
      if (!seq.length) break;
      const minIdx = Math.min(...seq);
      const maxIdx = Math.max(...seq);
      if (minIdx <= target && target <= maxIdx) break;
      const probe = container.scrollTop;
      if (minIdx > target) hi = probe;
      else lo = probe;
      if (hi - lo <= 1) break;
    }
    return added;
  };

  const posOf = (n: number): number | null => {
    for (const [k, v] of pos) if (ordinalOf(k) === n) return v;
    return null;
  };

  for (let round = 0; round < 3 && !timedOut; round++) {
    if (Date.now() - lastGainAt >= CONV_SCROLL_STALL_MS) break;
    const span = ordinalSpan();
    if (!span) break;
    const holes: number[][] = [];
    let run: number[] = [];
    for (let n = span.min; n <= span.max; n++) {
      if (span.seen.has(n)) {
        if (run.length) holes.push(run);
        run = [];
      } else {
        run.push(n);
      }
    }
    if (run.length) holes.push(run);
    if (!holes.length) break;
    holes.sort((a, b) => b.length - a.length);

    let added = 0;
    for (const hole of holes.slice(0, 5)) {
      const target = hole[Math.floor(hole.length / 2)]!;
      // 搜索区间用洞两侧已知条目的位置夹住，二分次数少很多
      let loKey = -Infinity;
      let hiKey = Infinity;
      for (const [k] of pos) {
        const n = ordinalOf(k);
        if (n === null) continue;
        if (n < hole[0]! && n > loKey) loKey = n;
        if (n > hole[hole.length - 1]! && n < hiKey) hiKey = n;
      }
      const low = Number.isFinite(loKey) ? (posOf(loKey) ?? 0) : 0;
      const high = Number.isFinite(hiKey) ? (posOf(hiKey) ?? maxTopNow()) : maxTopNow();
      added += await seekCollect(target, low, high);
    }
    if (!added) break;
  }

  try {
    // 补齐上方新加载的高度，保证用户看到的还是同一段内容
    const grown = container.scrollHeight - originHeight;
    container.scrollTop = Math.max(0, originTop + (grown > 0 ? grown : 0));
  } catch {
    /* 容器可能已被卸载 */
  }

  // 序号是连续的（1/2/3…）时，按序号排序比拼接顺序更可靠
  const finalSpan = ordinalSpan();
  let finalOrder = order;
  if (finalSpan) {
    const dense = finalSpan.max - finalSpan.min + 1 <= cache.size * 3;
    if (dense) {
      finalOrder = [...cache.keys()].sort((a, b) => {
        const na = ordinalOf(a)!;
        const nb = ordinalOf(b)!;
        if (na !== nb) return na - nb;
        return Number(/#(\d+)$/.exec(a)![1]) - Number(/#(\d+)$/.exec(b)![1]);
      });
    }
  }

  const complete =
    !timedOut && reachedTop && (!finalSpan || finalSpan.seen.size === finalSpan.max - finalSpan.min + 1);
  // 翻屏路径**不做**相邻同角色合并：连续两条同角色在真实对话里是合法的
  // （工具调用、重试、连发），合并会把多条真消息压成一条，条数莫名其妙变少
  return { turns: toList(cache, finalOrder), complete };
}

/**
 * 会话页里能读到的「最晚一个时间」。
 *
 * `buildTurns` 只认挂在**消息节点自己身上**的时间（`data-message-time` / `<time>`），
 * 但站点常把时间挂在消息外面的分隔条、悬停提示上。翻屏采集时这些节点是现成的，
 * 顺手扫一遍比「退到采集时间」准得多 —— 导出的文件名就是靠这个对上最后对话日期。
 */
function latestMessageTime(nodes: Element[]): string | undefined {
  const SELECTOR =
    'time[datetime],[data-time],[data-timestamp],[data-msg-time],[data-message-time],[data-created-at]';
  const ATTRS = ['datetime', 'data-time', 'data-timestamp', 'data-msg-time', 'data-message-time', 'data-created-at'];
  const now = Date.now();
  let best = 0;
  for (const node of nodes.slice(-4)) {
    let els: Element[] = [];
    try {
      els = [node, ...Array.from(node.querySelectorAll(SELECTOR))].slice(0, 12);
    } catch {
      els = [node];
    }
    for (const el of els) {
      for (const attr of ATTRS) {
        const raw = (el.getAttribute(attr) ?? '').trim();
        if (!raw) continue;
        const ts = Date.parse(/^\d{10}$/.test(raw) ? `${raw}000` : raw);
        // 只接受「说得过去」的时间：早于 2015 年或晚于明天的一律不要（多是 id 撞上来的）
        if (!Number.isFinite(ts) || ts < 1_420_000_000_000 || ts > now + 86_400_000) continue;
        if (ts > best) best = ts;
      }
    }
  }
  return best ? new Date(best).toISOString() : undefined;
}

/** 标题归一（只用于「在侧边栏里找同名行」的比对） */
function looseTitleKey(raw: string): string {
  return (raw ?? '')
    .replace(/[…\.·\s]+$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * 从侧边栏给当前会话补一个「最后对话时间」。
 *
 * 批量采集会把清单里读到的行时间随 stub 传下来，但**单页采集 / 自动同步**没有清单，
 * 于是 `lastMessageAt` 只能落到「采集时间」——用户看到的就是「文件名永远是今天」。
 * 这里直接从页面侧边栏找：先看高亮那行（就是当前会话），再按标题匹配。
 */
function sidebarTimeForPage(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
  title: string,
): string | undefined {
  if (!cfg.listSelectors?.length) return undefined;
  try {
    const rows = collectRows(ctx.doc, {
      listSelectors: cfg.listSelectors,
      ...(cfg.listTitleSelectors ? { listTitleSelectors: cfg.listTitleSelectors } : {}),
      pageUrl: ctx.url,
    });
    if (!rows.length) return undefined;
    const active = rows.find((r) => isRowActive(r.node)) ?? rows.find((r) => isRowActiveLoose(r.node));
    if (active?.lastMessageAt) return active.lastMessageAt;
    const key = looseTitleKey(title);
    if (!key) return undefined;
    return rows.find((r) => looseTitleKey(r.title) === key)?.lastMessageAt;
  } catch {
    return undefined;
  }
}

async function parseCurrent(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
  opts?: { quick?: boolean },
): Promise<RawConversation> {
  const nodes = resolveMessageNodes(ctx.doc, cfg);
  const picked = pickTitle(ctx.doc, cfg, nodes, ctx.url);
  const domTitle = picked.title;
  if (!nodes.length) {
    const { remoteId, source } = await resolveRemoteId(ctx.url, cfg, {
      doc: ctx.doc,
      title: domTitle,
    });
    return { remoteId, remoteIdSource: source, title: domTitle, url: ctx.url.href, turns: [] };
  }

  // 账号名：既能用来把账号从会话列表里剔掉，也能防止「用户名被当成标题」
  const hintName = textOf(qs(ctx.doc, cfg.accountNameSelectors ?? [])) || guessDisplayName(ctx.doc) || undefined;
  const accountTitles = [...pageAccountTitles(ctx.doc), ...(hintName ? [hintName] : [])];

  // 排障快照只要「看一眼现在这一屏」，不能像正式采集那样一屏屏翻到顶：
  // 长对话要翻几分钟，看板等不到响应就会报「后台响应超时」。
  if (opts?.quick) {
    const turns = dedupeTurns(nodes.flatMap((n, i) => buildTurns(n, cfg, i)));
    const quickTitle = refineTitle(domTitle, ctx.doc.title ?? '', turns, cfg, accountTitles, picked.rows);
    const { remoteId, source } = await resolveRemoteId(ctx.url, cfg, { doc: ctx.doc, title: quickTitle });
    return {
      remoteId,
      remoteIdSource: source,
      title: quickTitle,
      url: ctx.url.href,
      turns,
      partial: true,
    };
  }

  // 虚拟列表跨屏累积；普通列表单遍解析。没翻到顶说明长对话只拿到一部分，
  // 标记 partial 让上层记进日志（而不是当成完整的会话覆盖旧数据）
  const { turns: collected, complete } = await collectTurns(ctx, cfg);
  // 最后一道判重：跨屏累积可能把同一条消息在「头」和「尾」各收一份（导出里读起来
  // 就是最后一段问答复读了一遍），位置不同、指纹也不同，只能按内容收口
  const merged = dedupeTurns(collected);

  // 标题要等消息出来再定：站点名 / 口号 / 用户名这些「不是标题的标题」换成首轮提问。
  // 不只为了好看 —— URL 不带会话 id 的站点靠标题定身份，标题恒定就会让每条会话
  // 覆盖上一条（「只有一个对话、新抓的覆盖旧的」）。所以 remoteId 也用定稿标题算。
  const title = refineTitle(domTitle, ctx.doc.title ?? '', merged, cfg, accountTitles, picked.rows);
  const { remoteId, source } = await resolveRemoteId(ctx.url, cfg, { doc: ctx.doc, title });

  const model = pickModel(ctx.doc, cfg, merged);

  /**
   * 最后对话时间，按可信度排：
   *  1. 消息自己带的时间戳；
   *  2. 消息区里能扫到的最晚时间（分隔条 / 悬停提示）；
   *  3. 页面接口响应里的会话时间（按 remoteId 精确匹配，DeepSeek 这类站点唯一来源）；
   *  4. 同一份响应里最晚的一条消息时间（当前地址已切换才会采用）；
   *  5. 按标题在接口的会话列表里匹配；
   *  6. 侧边栏行上的日期（多数站点只到「昨天 / 11月20日」）。
   * 全拿不到才退到采集时间（由归一化器兜底）。
   */
  const lastTurnAt = [...merged].reverse().find((t) => t.createdAt)?.createdAt;
  const href = ctx.url.href;
  const convAt =
    lastTurnAt ??
    latestMessageTime(nodes) ??
    sniffedTimeFor(href, { remoteId }) ??
    sniffedMessageTime(href) ??
    sniffedTimeFor(href, { title }) ??
    sidebarTimeForPage(ctx, cfg, title);

  return {
    remoteId,
    remoteIdSource: source,
    title,
    url: ctx.url.href,
    ...(model ? { model } : {}),
    ...(convAt ? { lastMessageAt: convAt } : {}),
    turns: merged,
    ...(complete ? {} : { partial: true }),
    ...(hintName ? { accountHint: { displayName: hintName } } : {}),
  };
}

export function createHeuristicAdapter(cfg: HeuristicConfig): SiteAdapter {
  return {
    id: cfg.id,
    version: cfg.version,
    displayName: cfg.displayName,
    hosts: cfg.hosts,

    match(url: URL): boolean {
      return cfg.hosts.some((h) => isHostMatch(url, h));
    },

    async detectAccount(ctx: AdapterContext): Promise<Account | null> {
      // 昵称与登录态一起读：昵称本身就是「已登录」的强证据，
      // 分开判会出现「页面上有昵称、却因为一个登录链接被判成未登录」
      const identity = readIdentity(ctx.doc, cfg.accountNameSelectors ?? []);
      const avatarUrl =
        qs<HTMLImageElement>(ctx.doc, cfg.accountAvatarSelectors ?? [])?.src ||
        identity.avatarUrl ||
        guessAvatarUrl(ctx.doc);
      const loggedIn = identity.loggedIn;
      // 登录了但没昵称时用占位名 + nameUncertain：上层会显示「已登录（昵称未识别）」，
      // 不再像是「没识别到这个站点」
      const name = identity.name ?? (loggedIn ? UNKNOWN_ACCOUNT_NAME : '未登录');
      const id = `${cfg.id}:${(await shortHash(`${cfg.id}${name}${avatarUrl ?? ''}`)).slice(0, 12)}`;
      const now = new Date().toISOString();
      return {
        id,
        site: cfg.id,
        displayName: name,
        ...(avatarUrl ? { avatarUrl } : {}),
        isLoggedIn: loggedIn,
        ...(identity.name ? {} : { nameUncertain: true }),
        detectedAt: now,
        lastSeenAt: now,
      };
    },

    async readiness(ctx: AdapterContext, opts?: ReadinessOptions): Promise<ReadinessResult> {
      return waitForStable(ctx, { count: () => countMessages(ctx.doc, cfg) }, opts);
    },

    async parseConversation(ctx: AdapterContext): Promise<RawConversation | null> {
      return parseCurrent(ctx, cfg);
    },

    async listConversations(ctx, { max, scrollBudgetMs }) {
      return listFromSidebar(ctx, cfg, max, scrollBudgetMs);
    },

    async openConversation(ctx, stub) {
      return openViaSidebar(ctx, cfg, stub);
    },

    // 把站点的 id 规则暴露给上层：批量采集要用它核对「打开后到底落在哪条会话」。
    // 不暴露的话上层只能猜（URL 变了就算成功），点偏到「新建对话」时看不出来。
    // 通用站点的规则是正则猜的，这里统一过一遍严格校验（`/main/alltoolsdetail`
    // 这类固定路由词不能被当成会话 id）。
    ...(cfg.remoteIdFromUrl
      ? { convIdFromUrl: (u: URL) => trustedRemoteId(cfg, cfg.remoteIdFromUrl!(u)) }
      : {}),

    /**
     * 消息区指纹：批量采集「打开下一条」之后，后台靠它确认内容真的换过来了。
     * 只核对 URL 会被 SPA 的异步渲染骗 —— 地址已经是 B、DOM 还是 A，
     * 导出的文件就是「文件名 B、正文 A」。指纹由条数 + 首尾 60 字组成，
     * 切会话必然变化，而同一会话重复读是稳定的。
     */
    pageSignature(ctx) {
      return {
        sig: contentSignature(ctx.doc, cfg.messageSelectors),
        count: countMessages(ctx.doc, cfg),
      };
    },

    async probe(ctx) {
      // 快照只做「轻量解析」：不翻屏。见 parseCurrent 的 quick 分支。
      const raw = await parseCurrent(ctx, cfg, { quick: true });
      const nodes = resolveMessageNodes(ctx.doc, cfg);
      /**
       * 这里必须和正式采集用**同一套**容器判定。
       *
       * 以前用的是 `findScrollableAncestor(node, 6)`：只往上找 6 层，
       * ChatGPT 的消息离滚动容器有十几层，于是快照里永远没有 scrollProbe
       * （看起来像「页面根本不用翻屏」），而采集端也真的没翻 —— 两边一起沉默。
       */
      const configured = qs<HTMLElement>(ctx.doc, cfg.messageScrollSelectors ?? []);
      const box = nodes.length
        ? (pickMessageScroller(nodes, configured) ?? documentScroller(ctx.doc, nodes[0]!))
        : null;
      const scrollable = Boolean(box && box.scrollHeight > box.clientHeight + 40);
      const scrollProbe = await probeScroll(ctx, cfg, nodes, scrollable ? box : null);
      return buildPageProbe({
        site: cfg.id,
        adapterVersion: cfg.version,
        url: ctx.url.href,
        doc: ctx.doc,
        cfg,
        raw,
        virtualScroll: scrollable && nodes.every((n) => Boolean(messageKeyOf(n))),
        insight: buildInsight(ctx.doc, cfg, nodes),
        ...(scrollProbe ? { scrollProbe } : {}),
      });
    },
  };
}

/**
 * 排障探针：实测「翻到顶能不能翻出新消息」。
 *
 * 只数 DOM 里有几条永远分不清「会话本来就短」和「靠上的消息没挂载」——
 * 后者必须靠翻屏，采集端要是没翻，导出一定缺前半段（ChatGPT「抓不全」）。
 * 这里临时把滚动位置拉到顶、再数一次，然后把位置还原，不打扰用户。
 */
async function probeScroll(
  ctx: AdapterContext,
  cfg: HeuristicConfig,
  nodes: Element[],
  box: HTMLElement | null,
): Promise<import('@/utils/shared/api-types').PageProbeScroll | null> {
  if (!box) return null;
  const before = nodes.length;
  const origin = box.scrollTop;
  const info = {
    cls: (typeof box.className === 'string' ? box.className : '').slice(0, 60),
    scrollTop: Math.round(origin),
    scrollHeight: box.scrollHeight,
    clientHeight: box.clientHeight,
    before,
    after: before,
  };
  try {
    box.scrollTop = 0;
  } catch {
    return info;
  }
  await ctx.sleep(650);
  let bounced = false;
  try {
    // 贴底渲染的站点会立刻把位置拉回去：这正是「翻屏采不全」的元凶
    bounced = box.scrollTop > 40;
    if (bounced) {
      box.scrollTop = 0;
      await ctx.sleep(400);
    }
  } catch {
    /* ignore */
  }
  try {
    info.after = resolveMessageNodes(ctx.doc, cfg).length;
  } catch {
    info.after = before;
  }
  try {
    box.scrollTop = origin;
  } catch {
    /* ignore */
  }
  return bounced ? { ...info, bounced } : info;
}

/**
 * 把「这条消息是怎么认出来的」压成几个数字。
 *
 * 打分自愈和文案锚点在正常采集里是隐形的（它们只在异常时改变行为），
 * 出问题时又完全看不出是谁做的决定 —— 诊断快照里带上这几个值，
 * 下次「角色全错 / 思考混进正文」就能直接判断是配置组抓歪了还是自愈接管了。
 */
function buildInsight(
  doc: Document,
  cfg: HeuristicConfig,
  nodes: Element[],
): import('@/utils/shared/api-types').PageProbeInsight {
  const auto = pickBestGroup(doc);
  const selectorScore = nodes.length ? Math.round(scoreCandidateGroup(nodes, cfg)) : 0;
  // 来源看「这批节点本身是不是配置选择器命中的」：自愈经常找到同一组节点，
  // 事后比对节点引用分不出来，只有 matches 才说得清
  const fromSelector =
    nodes.length > 0 &&
    nodes.every((n) =>
      cfg.messageSelectors.some((sel) => {
        try {
          return n.matches(sel);
        } catch {
          return false;
        }
      }),
    );
  // 思考块可能在任意一条消息里（用户消息通常没有），逐条扫才能统计全
  const anchors = nodes.slice(0, 20).flatMap((n) => findThinkingAnchors(n)).slice(0, 6);
  return {
    resolvedBy: !nodes.length ? 'none' : fromSelector ? 'selector' : 'auto',
    selectorScore,
    ...(auto ? { autoScore: Math.round(auto.score), autoNodes: auto.nodes.length } : {}),
    thinkingAnchors: anchors.length,
    thinkingLabels: anchors
      .map((a) => (a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 20))
      .filter(Boolean),
  };
}

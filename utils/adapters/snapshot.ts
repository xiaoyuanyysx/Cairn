/**
 * L2 · 解析兜底：结构化失败时，至少把「页面上看得见的对话」存下来。
 *
 * 目的不是准确，而是**改版 ≠ 空白**：
 *  - 适配器一改版就 0 轮，以前是抛 E_PARSE_EMPTY，用户什么都拿不到、还被迫当天修；
 *  - 现在两档降级：
 *      · `recovered` —— 结构自愈按「一组同级块」把页面切成多轮（角色可能是猜的），
 *        仍是一条正常会话，能搜索、能导出、能一眼看出哪句是问哪句是答；
 *      · `snapshot`  —— 连块都分不出来，才退成整页文本（已剔掉侧边栏/导航/工具栏）。
 *
 * 早期版本只有第二档，直接把整页 innerText 塞进去，结果是「侧边栏目录 + 推荐问题 + 正文」
 * 一锅汤，看不出哪是提问哪是回答 —— 那比报错更难用。所以现在把「先分块」放在前面。
 */
import { shortHash, normalizeTitle } from '@/utils/shared/util';
import { textOf } from './dom';
import { pickBestGroup, structureTurns, textWithoutChrome } from './structure';
import type { RawConversation, RawTurn } from './types';

/** 少于这个字数就认为「页面上没有对话」，不生成快照 */
const MIN_CHARS = 80;
/** 单条快照的正文上限：挡住「整页几 MB」的极端情况，正常对话远达不到 */
const MAX_CHARS = 200_000;

/**
 * 正文区域候选（按优先级）。
 * 刻意不含 `#app` / `body`：那两个几乎总是整页，等于把侧边栏一起装进来。
 */
const REGION_SELECTORS = [
  'main',
  '[role="main"]',
  '[class*="chat-content"]',
  '[class*="conversation-content"]',
  '[class*="message-list"]',
];

const SNAPSHOT_NOTE = '（页面文本快照：结构化解析失败，以下为页面全文，未区分提问与回答）';

/** 选一个「像对话正文」的容器：先按候选顺序找，找不到就用 body（后面还会剔框架） */
function pickRegion(doc: Document): Element | null {
  for (const sel of REGION_SELECTORS) {
    let el: Element | null = null;
    try {
      el = doc.querySelector(sel);
    } catch {
      continue;
    }
    // 便宜的预判：textContent 都不够长就直接跳过，不做整棵转换
    if (el && textOf(el).length >= MIN_CHARS * 3) return el;
  }
  return doc.body ?? null;
}

function clampText(text: string): string {
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n\n…（超出上限，已截断）` : text;
}

export interface SnapshotOptions {
  doc: Document;
  url: URL;
  /** 适配器已经算出的身份/标题（哪怕 0 轮），能复用就复用 */
  base?: RawConversation | null;
}

export interface SnapshotResult {
  conv: RawConversation;
  /** structure = 分块成功（多轮，角色可能是猜的）；text = 只剩整页文本 */
  mode: 'structure' | 'text';
}

/**
 * 生成降级会话；连正文都凑不出来时返回 null（上层照旧报 E_PARSE_EMPTY）。
 */
export async function buildSnapshotConversation(o: SnapshotOptions): Promise<SnapshotResult | null> {
  let turns: RawTurn[] = [];
  let mode: 'structure' | 'text' = 'structure';

  // 1) 先按结构分块：选择器全废了，页面上「一组同级块」通常还在
  const group = pickBestGroup(o.doc);
  if (group) turns = structureTurns(group.nodes);
  const structChars = turns.reduce((n, t) => n + t.content.length, 0);

  // 2) 分不出块（或分出来的东西太短）：退成整页文本，但先剔页面框架
  if (!turns.length || structChars < MIN_CHARS) {
    const region = pickRegion(o.doc);
    const text = region ? textWithoutChrome(region) : '';
    if (text.length < MIN_CHARS) return null;
    turns = [{ role: 'assistant', content: `${SNAPSHOT_NOTE}\n\n${clampText(text)}` }];
    mode = 'text';
  }

  const title = normalizeTitle(o.base?.title || o.doc.title || '未命名会话');
  const remoteId =
    o.base?.remoteId ??
    `snap:${(await shortHash(`${o.url.pathname}${o.url.search}`, 12)) || 'unknown'}`;

  return {
    conv: {
      remoteId,
      remoteIdSource: o.base?.remoteIdSource ?? 'fallback',
      title,
      url: o.url.href,
      turns,
      partial: true,
      // 两种降级要分开记：分块的那种还能当正常会话看，整页文本的必须显式标出来
      ...(mode === 'text' ? { snapshot: true } : { recovered: true }),
    },
    mode,
  };
}

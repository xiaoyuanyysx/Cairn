/**
 * 千问（www.qianwen.com）结构适配
 *
 * 真实 DOM（来自 2026-11-23 的页面快照）：
 *   - 消息不是 `div.message-item`，而是每「一轮」一个 `div.chat-round[data-chat]`；
 *   - 一轮里同时装着**提问**（`[data-chat-question-wrap]`）和**回答**（`.qk-markdown`），
 *     所以「一个节点 = 一条消息」的通用假设在这里不成立，必须拆成两轮；
 *   - 消息列表是 react-window 虚拟列表（`[data-react-window-index]`、容器
 *     `.message-list-scroll-container`），不往上翻屏只能拿到当前挂载的几条。
 *
 * 这三条都写在配置里，核心流程（heuristic.ts）不动。
 */
import { collectImageAttachments, type HeuristicConfig } from './heuristic';
import type { RawAttachment, RawTurn } from './types';
import { domToText, domToTextExcluding, qs, qsAll } from './dom';
import { findFileCards, isResultCard } from './cards';

/** 提问容器：data 属性优先，其次是类名（改版时留多套） */
const QUESTION_SELECTORS = [
  '[data-chat-question-wrap]',
  '[class*="question-wrap"]',
  '[class*="chat-question"]',
  '[class*="user-query"]',
];

/** 回答正文容器 */
const ANSWER_SELECTORS = ['#qk-markdown-react', '.qk-markdown', '[class*="answer-content"]', '[class*="markdown"]'];

/**
 * 「深度思考 / 思考过程」容器。
 *
 * 千问把思考过程也用 `.qk-markdown` 渲染，和回答长得一模一样；不单独摘出来，
 * 导出的正文就会变成「我会先理解你的目标、输入内容和预期结果……」这类开场白，
 * 真回答反而被挤到附件或下一段里去。多套选择器覆盖改版/灰度。
 */
const THINKING_SELECTORS = [
  '[data-chat-thinking]',
  '[data-chat-reasoning]',
  '[data-thinking]',
  '[data-reasoning]',
  '[data-role="thinking"]',
  '[class*="qk-md-think"]',
  '[class*="qk-think"]',
  '[class*="deep-think"]',
  '[class*="deepThink"]',
  '[class*="thinking"]',
  '[class*="Thinking"]',
  '[class*="reasoning"]',
  '[class*="Reasoning"]',
  '[class*="thought"]',
  'details',
];

/** 元素是否落在思考过程里（含自身） */
function inThinking(el: Element | null): boolean {
  if (!el) return false;
  for (const sel of THINKING_SELECTORS) {
    try {
      if (el.closest(sel)) return true;
    } catch {
      /* 无效选择器忽略 */
    }
  }
  return false;
}

/**
 * 找这一轮里真正的思考过程容器。
 *
 * 不能只取第一个命中：折叠面板常常是「标题按钮 + 内容」两层，
 * 第一个命中的往往只是标题，拿不到正文。这里取最外层里文本最长的一个。
 */
function thinkingBoxOf(node: Element): Element | null {
  const all: Element[] = [];
  for (const sel of THINKING_SELECTORS) {
    try {
      for (const el of Array.from(node.querySelectorAll(sel))) {
        if (!all.includes(el)) all.push(el);
      }
    } catch {
      /* 无效选择器忽略 */
    }
  }
  if (!all.length) return null;

  // 嵌套命中去重：只留最外层，否则内容会被数两遍
  const top = all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
  let best = top[0]!;
  for (const el of top.slice(1)) {
    if ((el.textContent ?? '').length > (best.textContent ?? '').length) best = el;
  }
  return best;
}

function toAttachment(c: ReturnType<typeof findFileCards>[number]): RawAttachment {
  return {
    name: c.name,
    ...(c.mime ? { mime: c.mime } : {}),
    ...(c.size !== undefined ? { size: c.size } : {}),
  };
}

/** 按额外条件取卡片（用于「位置 + 类型」组合判断） */
function cardsWhere(root: Element | null, accept: (el: Element) => boolean): RawAttachment[] {
  if (!root) return [];
  return findFileCards(root, 8, undefined, accept).map(toAttachment);
}

/** 合并附件列表，按「名字 + 链接」去重（图片和文件卡片可能指同一份东西） */
function mergeAttachments(a: RawAttachment[], b: RawAttachment[]): RawAttachment[] {
  const seen = new Set(a.map((x) => `${x.name}|${x.sourceUrl ?? ''}`));
  return [...a, ...b.filter((x) => !seen.has(`${x.name}|${x.sourceUrl ?? ''}`))];
}

/** 从节点里去掉提问部分，剩下的当回答（回答不是 markdown 渲染时的兜底） */
function textWithout(root: Element, selectors: string[]): string {
  const clone = root.cloneNode(true) as HTMLElement;
  for (const sel of selectors) {
    try {
      clone.querySelectorAll(sel).forEach((n) => n.remove());
    } catch {
      /* 无效选择器忽略 */
    }
  }
  return domToText(clone);
}

/**
 * 这个节点是不是「一轮」（同时装着问和答）。
 * 老版本/灰度页面是「一个节点一条消息」，不能拆，否则会把整段对话都判成助手。
 */
function looksLikeRound(node: Element): boolean {
  if (node.hasAttribute('data-chat') || node.hasAttribute('data-chat-question-wrap')) return true;
  const cls = typeof node.className === 'string' ? node.className : '';
  if (/chat-round/.test(cls)) return true;
  return Boolean(node.querySelector('[data-chat-question-wrap]'));
}

/** 正文容器优先用千问的固定 id（`#qk-markdown-react`），它只挂在回答上 */
function pickAnswer(node: Element, qWrap: Element | null): Element | null {
  const all = qsAll(node, ANSWER_SELECTORS);
  if (!all.length) return null;

  // 候选：不在提问容器里、也不在思考过程里
  const outside = all.filter((el) => {
    if (qWrap && (el === qWrap || qWrap.contains(el))) return false;
    if (inThinking(el)) return false;
    return true;
  });
  if (outside.length) {
    // 有固定 id 的回答容器就直接用
    const byId = outside.find((el) => el.id === 'qk-markdown-react');
    if (byId) return byId;
    // 否则取正文最长的一段：思考过程一般比回答短，按「最后一个」会在
    // 「回答在前、思考在后」的排版下选错
    let best = outside[0]!;
    let bestLen = (best.textContent ?? '').length;
    for (const el of outside.slice(1)) {
      const len = (el.textContent ?? '').length;
      if (len >= bestLen) {
        best = el;
        bestLen = len;
      }
    }
    return best;
  }

  // 问答被同一个包裹层套住，且唯一的 markdown 就是回答
  const inner = all.find((el) => qWrap?.contains(el) && !inThinking(el));
  if (inner && textWithout(qWrap!, ANSWER_SELECTORS).trim()) return inner;

  return null;
}

/**
 * 一轮 → 「问 + 答」两条消息。
 * 返回 null 表示这轮里没识别出问/答容器，交回通用逻辑（整节点一条）。
 */
export function splitChatRound(node: Element): RawTurn[] | null {
  if (!looksLikeRound(node)) return null;

  const qWrap = qs(node, QUESTION_SELECTORS);
  const aWrap = pickAnswer(node, qWrap);
  if (!qWrap && !aWrap) return null;

  // 问答被包裹层套住时，提问要剥掉回答那一坨，否则提问里也带回答；
  // 思考块也要一起剥，不然「我会先理解……」会被当成用户说的话
  const nested = Boolean(qWrap && aWrap && qWrap.contains(aWrap));
  const questionRaw = qWrap
    ? nested
      ? textWithout(qWrap, [...ANSWER_SELECTORS, ...THINKING_SELECTORS])
      : domToTextExcluding(qWrap, THINKING_SELECTORS)
    : '';
  const answerRaw = aWrap
    ? domToTextExcluding(aWrap, THINKING_SELECTORS)
    : qWrap
      ? textWithout(node, [...QUESTION_SELECTORS, ...THINKING_SELECTORS])
      : domToTextExcluding(node, THINKING_SELECTORS);

  // 思考过程：挂到助手那一轮，正文里不再重复
  const thinkingBox = thinkingBoxOf(node);
  const thinking = thinkingBox ? domToText(thinkingBox).trim() : '';

  // 用户侧：提问区里不是「AI 结果卡」的附件；
  // 助手侧：整轮里的结果卡 + 提问区之外的卡片（标记不全时也不会凭空消失）
  const uploadCards = cardsWhere(qWrap, (el) => !isResultCard(el));
  const resultCards = cardsWhere(
    node,
    (el) => isResultCard(el) || !qWrap?.contains(el),
  );

  // 图片也算附件（提问里的截图、回答里的生成图）：正文里已经有 markdown 图片，
  // 这里补一份元数据；旧逻辑只看文件卡片，纯图片的提问导出后附件是空的
  const uploads = mergeAttachments(uploadCards, collectImageAttachments(qWrap));
  const answers = mergeAttachments(
    resultCards,
    collectImageAttachments(aWrap ?? node).filter((img) => !uploads.some((u) => u.sourceUrl === img.sourceUrl)),
  );

  const turns: RawTurn[] = [];
  if (questionRaw.trim() || uploads.length) {
    turns.push({
      role: 'user',
      content: questionRaw.trim(),
      ...(uploads.length ? { attachments: uploads } : {}),
    });
  }
  if (answerRaw.trim() || answers.length) {
    turns.push({
      role: 'assistant',
      content: answerRaw.trim(),
      ...(thinking ? { thinking } : {}),
      ...(answers.length ? { attachments: answers } : {}),
    });
  }

  // 一条都没认出来 → 交给通用逻辑（整节点一条）
  return turns.length ? turns : null;
}

export const QIANWEN_OVERRIDES: Partial<HeuristicConfig> = {
  version: 4,
  // 前两套是现网结构；后两套留着兜老版本/灰度版本，避免改版期直接 0 条
  messageSelectors: [
    '[data-chat]',
    'div[class*="chat-round"]',
    '[data-message-id]',
    '[data-message-author-role]',
  ],
  messageScrollSelectors: [
    '[class*="message-list-scroll-container"]',
    '[class*="message-list-container"]',
    '[class*="chat-list"]',
  ],
  // splitChatRound 自己摘思考过程；这里配一份，让通用兜底路径也能认出来
  thinkingSelectors: THINKING_SELECTORS,
  // 虚拟列表：react-window 只挂可视的几轮。一屏装几轮取决于单条回答多高，
  // 写死屏数会让长对话只拿到最后一截 —— 改成一直翻到顶、导完为止，
  // 不设屏数上限也不设时间预算
  scrollWaitMs: 300,
  splitNode: splitChatRound,
};

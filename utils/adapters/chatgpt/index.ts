/**
 * ChatGPT 适配器（P0）
 * 会话页：https://chatgpt.com/c/{id}
 * 侧边栏为虚拟滚动：listConversations 会按「小于一屏的步长」逐步往下滚，
 * 边滚边收（只滚一屏等于永远只有首屏那十几条）。
 */
import { createHeuristicAdapter } from '../heuristic';
import { MODEL_HINTS, SELECTORS } from './selectors';

export const adapter = createHeuristicAdapter({
  id: 'chatgpt',
  version: 4,
  displayName: 'ChatGPT',
  hosts: ['chatgpt.com', 'chat.openai.com'],
  remoteIdFromUrl: (url) => url.pathname.match(/\/c\/([0-9a-f-]{8,})/i)?.[1] ?? null,
  cleanDocTitle: (t) => t.replace(/\s*[-|–]\s*(ChatGPT|OpenAI).*$/i, '').trim(),
  messageSelectors: SELECTORS.message,
  roleAttr: 'data-message-author-role',
  // 2026-11 的消息壳把角色挂在读屏标题上（<h4 data-conversation-role>你说：</h4>），
  // 标签会由结构层换成消息容器（expandRoleLabels），这里补一层属性兜底
  roleAttrs: ['data-message-author-role', 'data-conversation-role'],
  contentSelectors: SELECTORS.content,
  thinkingSelectors: SELECTORS.thinking,
  titleSelectors: SELECTORS.title,
  modelSelectors: SELECTORS.model,
  modelHints: MODEL_HINTS,
  accountNameSelectors: SELECTORS.accountName,
  listSelectors: SELECTORS.list,
  listTitleSelectors: SELECTORS.listTitle,
  scrollContainerSelectors: SELECTORS.scroll,
  messageScrollSelectors: SELECTORS.messageScroll,
});

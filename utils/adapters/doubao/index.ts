/**
 * 豆包适配器（v3）
 * 会话页：https://www.doubao.com/chat/{id}
 */
import { createHeuristicAdapter } from '../heuristic';
import { MODEL_HINTS, ROLE_HINTS, SELECTORS } from './selectors';

export const adapter = createHeuristicAdapter({
  id: 'doubao',
  version: 3,
  displayName: '豆包',
  hosts: ['www.doubao.com', 'doubao.com'],
  remoteIdFromUrl: (url) => url.pathname.match(/\/chat\/(\d{6,})/)?.[1] ?? null,
  cleanDocTitle: (t) => t.replace(/\s*[-|–]\s*豆包.*$/i, '').trim(),
  messageSelectors: SELECTORS.message,
  // 好消息：豆包把角色直接写在消息节点上（send_message / receive_message 都带），
  // 不用再靠类名或奇偶猜——虚拟列表翻屏时奇偶猜会整体反转
  roleAttrs: ['data-message-role'],
  roleClassHints: ROLE_HINTS,
  contentSelectors: SELECTORS.content,
  thinkingSelectors: SELECTORS.thinking,
  titleSelectors: SELECTORS.title,
  modelSelectors: SELECTORS.model,
  modelHints: MODEL_HINTS,
  accountNameSelectors: SELECTORS.accountName,
  listSelectors: SELECTORS.list,
  listTitleSelectors: SELECTORS.listTitle,
  scrollContainerSelectors: SELECTORS.scroll,
});

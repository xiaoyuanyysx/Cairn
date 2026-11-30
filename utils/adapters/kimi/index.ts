/**
 * Kimi 适配器（v1）
 * 会话页：https://www.kimi.com/chat/{uuid}
 *
 * 从通用适配器升级为专属适配器的原因：Kimi 的消息节点既没有 `data-message-id`
 * 也没有 `data-message-role`，只有 `div.chat-content-item` + `data-archer-id`，
 * 通用选择器一条都命中不了（导出表现为「未解析到消息」）。即使硬加上消息选择器，
 * 通用配置的 `[class*="markdown"]` 也会先命中思考块里的那段 markdown，把
 * 「思考过程」当回答导出。
 */
import { createHeuristicAdapter } from '../heuristic';
import { MODEL_HINTS, ROLE_HINTS, SELECTORS } from './selectors';

export const adapter = createHeuristicAdapter({
  id: 'kimi',
  // 通用适配器是 v2；专属适配器接着往上编，日志/健康度里能看出「换过实现」
  version: 3,
  displayName: 'Kimi',
  hosts: ['www.kimi.com', 'kimi.com', 'kimi.moonshot.cn'],
  remoteIdFromUrl: (url) => url.pathname.match(/\/chat\/([A-Za-z0-9_-]{6,})/)?.[1] ?? null,
  cleanDocTitle: (t) =>
    t
      .replace(/\s*[-|–]\s*Kimi.*$/i, '')
      .replace(/\s*[-|–]\s*(AI|聊天|对话).*$/i, '')
      .trim(),
  messageSelectors: SELECTORS.message,
  // 角色没有属性，靠 segment 的 class 判：比交替猜稳，虚拟列表少挂几条也不会反转
  userSelectors: ['.segment-user', '[class*="chat-content-item-user"]'],
  assistantSelectors: ['.segment-assistant', '[class*="chat-content-item-assistant"]'],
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

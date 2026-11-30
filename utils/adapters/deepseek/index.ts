/**
 * DeepSeek 适配器（P0，首个打通站点）
 * 会话页：https://chat.deepseek.com/a/chat/s/{id}
 *
 * v3（2026-11 改版）：消息区改成虚拟列表，思维链容器叫 `.ds-think-content`，
 * 答案在 `.ds-assistant-message-main-content`。详见 selectors.ts 顶部结构注释。
 */
import { createHeuristicAdapter } from '../heuristic';
import { MODEL_HINTS, ROLE_HINTS, ROLE_SELECTORS, SELECTORS } from './selectors';

export const adapter = createHeuristicAdapter({
  id: 'deepseek',
  version: 4,
  displayName: 'DeepSeek',
  hosts: ['chat.deepseek.com'],
  remoteIdFromUrl: (url) => url.pathname.match(/\/a\/chat\/s\/([A-Za-z0-9_-]{6,})/)?.[1] ?? null,
  cleanDocTitle: (t) => t.replace(/\s*[-|–]\s*DeepSeek.*$/i, '').trim(),
  messageSelectors: SELECTORS.message,
  userSelectors: ROLE_SELECTORS.user,
  assistantSelectors: [...ROLE_SELECTORS.assistant, '[class*="assistant"]'],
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
  // 虚拟列表：一条消息 = 一个虚拟项，单条回答可能就比屏幕还高，
  // 所以屏数不能拍脑袋定（100 条的会话要翻 80+ 屏）。改成一直翻到顶、
  // 导完为止，不设屏数上限也不设时间预算；节点 key 是数字序号，
  // 缺屏会被二分补洞逻辑捞回来。
  scrollWaitMs: 240,
});

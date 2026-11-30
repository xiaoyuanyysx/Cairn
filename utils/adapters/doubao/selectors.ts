/**
 * 豆包适配器选择器（v3，2026-11 线上 DOM）
 * 会话页：https://www.doubao.com/chat/{id}
 *
 * 结构（已从线上 DOM 核对）：
 *  - 侧边栏：`div[data-testid="conversation-list-v2-item"][data-conversation-id]`，
 *    选中态是 `data-conversation-active="true"`；条目不是 <a href>，点击在行容器上
 *  - 消息：`div[data-message-role="user|assistant"]`（send_message / receive_message），
 *    外层还有 `div[data-testid="union_message"]`，但角色属性只在里面那层
 *  - 正文：`div[data-container-type="block-v2"]`，一条回答会拆成多个 block
 *    （文字 → 图片 → 文字），只取第一个 `message_text_content` 会少掉后半段
 *  - 思考：`.collapse-wrapper-K8DEfQ`，**里面也是 `[data-testid="message_text_content"]`**，
 *    和正文同一套 markdown 容器，不排除就会把思考过程当成回答
 *  - 图片：`div[data-testid="message_image_content"]`，先渲染一张 data:image/svg 占位图，
 *    真正的图随后挂上；把占位图当附件会导出一堆坏链接
 */
export const SELECTORS = {
  message: [
    // 一条消息一个节点，角色就在这个属性上（send_message / receive_message 都有）
    'div[data-message-role]',
    'div[data-testid="union_message"]',
    'div[data-testid="send_message"], div[data-testid="receive_message"]',
    'div[class*="message-item"]',
    'div[data-testid="message"]',
    'div[class*="chat-message"]',
  ],
  content: [
    // 整段回答的容器（含文字块 + 图片块），不能只取第一个文字块
    '[data-container-type="block-v2"]',
    '[class*="blockLayout"]',
    '[data-testid="message_text_content"]',
    '.md-box-root',
    'div[class*="message-content"]',
    '.markdown',
  ],
  thinking: [
    // 先取内容本体，标题「已完成思考」不进正文
    '[data-testid="think_block_expand"]',
    '.think-block-container-sFuRNk',
    '[data-message-selection-module="thinking_progress"]',
    // 整个折叠壳（含标题）：只用于「从正文里剔除」，取文本时上面的选择器优先
    '[data-testid="collapse_button"]',
    'div[class*="thinking"]',
    'div[class*="reason"]',
  ],
  title: ['[class*="chat-title"]', '[class*="conversation-title"]', 'h1'],
  model: ['[class*="model-name"]', '[class*="modelName"]'],
  accountName: ['[class*="user-name"]', '[class*="nickname"]', '[class*="account"]'],
  list: [
    'div[data-testid="conversation-list-v2-item"]',
    '[data-conversation-id]',
    'a[href*="/chat/"]',
    'div[class*="session"] a[href]',
  ],
  listTitle: [
    // 标题在可见的那个 span 里；同一行还有一份 aria-hidden 的克隆，别取到它
    'span.block.whitespace-nowrap',
    '[class*="text-ellipsis"]',
    '[class*="truncate"]',
  ],
  scroll: ['div[class*="session-list"]', 'div[class*="history"]', 'div[class*="sidebar"]'],
};

export const ROLE_HINTS = {
  user: /(send|user|right|mine)/i,
  assistant: /(receive|assistant|bot|left)/i,
};

export const MODEL_HINTS = [
  { pattern: /doubao[- ]?pro|1\.5\s*pro/, model: 'doubao-pro' },
  { pattern: /doubao/, model: 'doubao' },
];

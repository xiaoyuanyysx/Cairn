/**
 * Kimi 适配器选择器（v1，2026-11 线上 DOM，kimi.com）
 * 会话页：https://www.kimi.com/chat/{uuid}
 *
 * 结构（已从线上 DOM 核对）：
 *  - 侧边栏：`li > div.next-sidebar-history-item > a.next-sidebar-history-item__link[href="/chat/{uuid}"]`，
 *    标题 `span.next-sidebar-history-item__title`，当前会话是 `aria-current="page"`
 *  - 消息：`div.chat-content-item.chat-content-item-user|-assistant`，
 *    带 `data-archer-id`（每条唯一）；用户那侧还带 `data-conversation-turn-id`
 *  - 正文：`div.segment-content-box`（用户和助手都有）。**不能取第一个 `.markdown`**：
 *    助手回答里第一段 markdown 在思考块（`.toolcall-flow`）内部，取第一个等于把
 *    「思考过程」当答案导出，真正的回答在后面那个 `.toolcall-rollup__tail` 里
 *  - 思考：`.toolcall-flow` 整块（含「思考过程」摘要按钮 + 「思考已完成」标题），
 *    里面正文是 `.markdown-container.toolcall-content-text`；只按 `.thinking-container`
 *    排除会把摘要按钮那行字留在正文里
 *  - 附件：`div.attachment-list` 里 `img.image-main`（图片，src 带 `?filename=`）与
 *    `.file-card-container`（`.file-card-info-name` + `.file-ext` + `.file-size`）
 */
export const SELECTORS = {
  message: [
    // 一条消息一个节点，角色写在 class 上
    'div.chat-content-item',
    '[data-conversation-turn-id]',
    '[data-archer-id]',
  ],
  content: [
    // 正文区（两侧同一套 class）：不含底部操作栏、不含头像
    '.segment-content-box',
    '.segment-content',
  ],
  thinking: [
    // 提取用：思考正文（不带「思考过程」摘要与标题）
    '[class*="toolcall-content-text"]',
    '.thinking-container',
    // 排除用：整个思考折叠块，摘要按钮那行字也一起剔掉
    '[class*="toolcall-flow"]',
    '[class*="thinking"]',
  ],
  title: ['[class*="chat-title"]', '[class*="conversation-title"]', 'h1'],
  model: ['[class*="model-name"]', '[class*="modelName"]'],
  accountName: ['[class*="user-name"]', '[class*="nickname"]', '[class*="account"]'],
  list: [
    'a.next-sidebar-history-item__link',
    '[class*="sidebar-history-item"] a[href]',
    'a[href*="/chat/"]',
  ],
  listTitle: [
    '.next-sidebar-history-item__title',
    '[class*="history-item__title"]',
    '[class*="text-ellipsis"]',
  ],
  scroll: ['[class*="sidebar-history"]', '[class*="sidebar"]', 'nav'],
};

export const ROLE_HINTS = {
  user: /(^|[\s_-])(user|send|human)([\s_-]|$)/i,
  assistant: /(assistant|bot|receive|(^|[\s_-])ai([\s_-]|$))/i,
};

export const MODEL_HINTS = [
  { pattern: /k2|kimi[- ]?k2/i, model: 'kimi-k2' },
  { pattern: /kimi/, model: 'kimi' },
];

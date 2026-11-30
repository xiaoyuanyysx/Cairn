/**
 * DeepSeek 适配器选择器（v3）
 * 类名带哈希，全部写成并列多套 + 结构启发，改版时优先改这里。
 *
 * 2026-11 改版后的真实结构（chat.deepseek.com）：
 *
 *   <div data-virtual-list-item-key="1">              ← 一条消息（虚拟列表项）
 *     <div class="d29f3d7d ds-message _63c77b1">      ← 用户消息
 *       <div class="eafda4ae">…图片…</div>
 *       <div class="fbb737a4"><div class="ds-collapsible-text">这两个有什么区别</div></div>
 *     </div>
 *     <div class="_11d6b3a">…操作按钮…</div>
 *   </div>
 *
 *   <div data-virtual-list-item-key="2">
 *     <div class="ds-message _63c77b1">               ← 助手消息
 *       <div class="_74c0879">
 *         <div class="ds-think-content">              ← 思维链（里面也有 .ds-markdown！）
 *           <div class="ds-markdown">…</div>
 *         </div>
 *         <div class="ds-markdown ds-assistant-message-main-content">…答案…</div>
 *       </div>
 *     </div>
 *   </div>
 *
 * 两个坑：
 *  1. 思维链和答案都用 `.ds-markdown` 渲染 → content 必须把
 *     `.ds-assistant-message-main-content` 排在前面，否则导出的是「已思考」正文；
 *  2. 思维链容器叫 `.ds-think-content`（不是 thinking/reason），漏配就会混进答案。
 */
export const SELECTORS = {
  /**
   * 一条消息 = 虚拟列表项。
   * 用外层项而不是内部的 `.ds-message`：项上有 `data-virtual-list-item-key`，
   * 跨屏去重（翻屏累积）全靠它；同时能把「图片 + 文字」整体包住。
   * `.ds-message` 留作兜底（老版本 DOM 没有虚拟列表属性）。
   */
  message: ['div[data-virtual-list-item-key]', '.ds-message'],
  /**
   * 正文容器（顺序即优先级）：
   *  1. 助手答案：`.ds-assistant-message-main-content`
   *  2. 用户提问：`.ds-collapsible-text`（折叠只是 CSS max-height，全文仍在 DOM 里；
   *     放在 `.ds-markdown` 前面，是为了「提问里夹代码块」时不会只抓到代码块）
   *  3. 通用 markdown 兜底
   */
  content: [
    '.ds-assistant-message-main-content',
    '.ds-collapsible-text',
    '.ds-markdown',
    'div[class*="markdown"]',
  ],
  thinking: [
    '.ds-think-content',
    'div[class*="think-content"]',
    'div[class*="thinking"]',
    '[class*="_thinking_"]',
  ],
  title: ['.chat-title', '[class*="chat-title"]', '[class*="session-title"]'],
  model: ['[class*="model-name"]', '[class*="modelName"]'],
  accountName: ['[class*="user-name"]', '[class*="username"]', '[class*="nickname"]'],
  /** 侧边栏：新式 `a[href="/a/chat/s/<uuid>"]`，标题是没有语义类名的 div */
  list: ['a[href*="/a/chat/s/"]', 'div[class*="history"] a[href]', 'div[class*="session"] a[href]'],
  listTitle: ['[class*="title"]', 'span'],
  /**
   * 侧边栏滚动容器（listConversations 翻页用）。
   * 消息区的滚动容器不写死：`.ds-virtual-list` 有好几层，写错就永远拿不到
   * 可滚动的那一层，改为 `findScrollableAncestor` 从消息节点往上找。
   */
  scroll: ['div[class*="history"]', 'div[class*="sider"]', 'div[class*="sidebar"]'],
};

/**
 * 角色靠语义类名判断，不靠「奇偶交替」。
 * 虚拟列表可能只挂载半截对话（第一条不是用户提问），奇偶会整体反掉。
 */
export const ROLE_SELECTORS = {
  user: ['.ds-collapsible-text'],
  assistant: ['.ds-assistant-message-main-content', '.ds-think-content'],
};

export const ROLE_HINTS = {
  user: /(^|[\s_-])user([\s_-]|$)/i,
  assistant: /(assistant|bot|(^|[\s_-])ai([\s_-]|$))/i,
};

export const MODEL_HINTS = [
  { pattern: /deepseek[-_ ]?reasoner|r1|深度思考/, model: 'deepseek-reasoner' },
  { pattern: /deepseek[-_ ]?chat|v3/, model: 'deepseek-chat' },
];

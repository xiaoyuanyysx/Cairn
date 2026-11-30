/**
 * ChatGPT 适配器选择器（v2）
 * 会话页：https://chatgpt.com/c/{id}
 */
export const SELECTORS = {
  /**
   * 消息节点。
   *
   * 2026-11 的 ChatGPT 把 `article[data-testid^="conversation-turn"]` 换掉了：
   * 快照里这个选择器命中 0，于是在结构自愈里挑到了回答内部的 5 个段落
   * （「1. 发音基础 / 2. 积累词汇…」），导出只有 5 条 170 字的碎片。
   * 所以这里按「越来越宽松」排：先认 role 属性，再认 turn 的 testid（不限标签名），
   * 最后退到 message-id。
   */
  message: [
    '[data-message-author-role]',
    /**
     * 2026-11 的快照里 `article[data-testid^="conversation-turn"]`、
     * `[data-turn]`、`[data-message-id]` 全部命中 0，而页面里有 26 个
     * `data-conversation-role`（与 23 个 `data-markdown-copy`、26 个 search unit 同数量级）
     * —— 消息壳换成了 role 属性。
     *
     * 不可见的会被 `prepareGroup` 剔掉（「在对话内搜索」的结果面板也带这个属性，
     * 但它是 display:none），所以这里可以放心地把它排在前面。
     */
    '[data-conversation-role]',
    'article[data-testid^="conversation-turn"]',
    '[data-testid^="conversation-turn"]',
    'article[data-turn]',
    '[data-message-id]',
  ],
  content: [
    '.markdown',
    '[class*="markdown"]',
    '[data-message-content]',
    '.whitespace-pre-wrap',
    '[class*="prose" i]',
  ],
  thinking: ['[class*="reasoning"]', 'div[class*="thinking"]', '[data-testid*="reasoning"]'],
  title: ['[class*="conversation-title"]', 'h1'],
  model: ['[data-testid="model-switcher-dropdown"]', 'button[class*="model"]'],
  accountName: ['[data-testid="accounts-profile-button"] + div', '[class*="user-name"]'],
  list: ['nav a[href^="/c/"]', 'a[href^="/c/"]'],
  listTitle: ['div[class*="truncate"]', 'span'],
  scroll: ['nav [class*="scroll"]', 'nav'],
  /**
   * 消息区的滚动容器。
   *
   * ChatGPT 没有虚拟列表，但长会话是「滚到上面再加载」。消息祖先里确实有
   * overflow 容器，可一旦页面还没撑开（只渲染了几条），pickMessageScroller
   * 就找不到它，翻屏整段跳过 → 只导出首屏几句。`main` 是最后一个可靠的兜底：
   * 上层会校验它「包含全部消息节点且确实溢出」，不满足就不会用。
   */
  messageScroll: ['#thread', 'main', '[class*="react-scroll-to-bottom"]'],
};

export const MODEL_HINTS = [
  { pattern: /gpt-5|gpt5/, model: 'gpt-5' },
  { pattern: /gpt-4o/, model: 'gpt-4o' },
  { pattern: /o[13]([- ]?(mini|pro))?/, model: 'o-series' },
];

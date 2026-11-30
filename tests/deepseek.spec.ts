/**
 * DeepSeek 适配器回归（2026-11 改版后的真实 DOM）
 *
 * 结构要点（从线上 DOM 抄回来，去掉哈希类和 SVG）：
 *  - 会话列表：`a[href="/a/chat/s/<uuid>"]`，标题在一个无类名语义的 div 里
 *  - 消息区：`div[data-virtual-list-item-key]`（虚拟列表项）里包一层 `.ds-message`
 *  - 角色：用户消息带 `.ds-collapsible-text`，助手消息带 `.ds-assistant-message-main-content`
 *  - 思考过程：`.ds-think-content`，**里面也有 `.ds-markdown`**
 *  - 答案：`.ds-markdown.ds-assistant-message-main-content`
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

const deepseek = ADAPTERS.deepseek;

function makeCtx(doc: Document, href = 'https://chat.deepseek.com/a/chat/s/69aec8f1-df89-4527-83f7-343e0cd09b2f'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

/** 消息区：一条用户消息（带图片 + 文字）+ 一条带思考过程的助手消息 */
const MESSAGE_HTML = `
<div class="ds-virtual-list-visible-items">
  <div class="_9663006 _2c189bc" data-virtual-list-item-key="1">
    <div class="d29f3d7d ds-message _63c77b1">
      <div class="eafda4ae">
        <div class="cc804671 _4037039"><img src="https://files.deepseek.com/a.webp" alt="image.png"></div>
      </div>
      <div class="fbb737a4 _8271fc3">
        <div class="ds-collapsible-text"><div><span>这两个有什么区别</span></div></div>
      </div>
    </div>
    <div class="_11d6b3a"><div class="ds-flex _78e0558"><div role="button" class="ds-button" tabindex="0"></div></div></div>
  </div>
  <div class="_4f9bf79 d7dc56a8 _43c05b5" data-virtual-list-item-key="2">
    <div class="ds-message _63c77b1">
      <div class="_74c0879">
        <div class="_245c867 _34a54ec">
          <div class="_5ab5d64"><span class="_5255ff8 _4d41763">已思考（用时 4 秒）</span></div>
        </div>
        <div class="e1675d8b ds-think-content _767406f">
          <div class="ds-markdown">
            <p class="ds-markdown-paragraph">用户想知道 DeepSeek 里 deepseek-chat 和 deepseek-reasoner 的区别。我需要先搜索。</p>
          </div>
        </div>
        <div class="ds-markdown ds-assistant-message-main-content">
          <p class="ds-markdown-paragraph">这两个模型的核心区别在于是否开启深度思考模式。</p>
          <h3>如何选择</h3>
          <ul>
            <li><p class="ds-markdown-paragraph">日常对话用 <code>deepseek-chat</code></p></li>
            <li><p class="ds-markdown-paragraph">复杂推理用 <code>deepseek-reasoner</code></p></li>
          </ul>
        </div>
      </div>
      <div class="ds-flex _0a3d93b">
        <div role="button" class="ds-button ds-button--icon" aria-label="朗读" tabindex="0"></div>
      </div>
    </div>
  </div>
</div>`;

const SIDEBAR_HTML = `
<div class="sidebar">
  <a class="_546d736" href="/a/chat/s/69aec8f1-df89-4527-83f7-343e0cd09b2f" tabindex="0">
    <div class="c08e6e93">Grok使用指南</div>
    <div class="_254829d"><div role="button" class="ds-button ds-button--icon" tabindex="0"></div></div>
  </a>
  <a class="_546d736" href="/a/chat/s/11111111-2222-3333-4444-555555555555" tabindex="0">
    <div class="c08e6e93">千问使用指南</div>
  </a>
</div>`;

function mount(html: string): void {
  document.body.innerHTML = html;
}

describe('DeepSeek · 消息解析', () => {
  it('问答各算一条，角色不靠奇偶猜', async () => {
    mount(MESSAGE_HTML);
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    expect(raw.turns).toHaveLength(2);
    expect(raw.turns[0]!.role).toBe('user');
    expect(raw.turns[0]!.content).toContain('这两个有什么区别');
    expect(raw.turns[1]!.role).toBe('assistant');
  });

  it('答案只取正文，不把「已思考」的思维链当回答', async () => {
    mount(MESSAGE_HTML);
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    const answer = raw.turns[1]!;
    expect(answer.content).toContain('这两个模型的核心区别');
    expect(answer.content).not.toContain('我需要先搜索');
    expect(answer.thinking).toContain('我需要先搜索');
  });

  it('用户消息里的图片记成附件，不混进正文', async () => {
    mount(MESSAGE_HTML);
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    const user = raw.turns[0]!;
    expect(user.attachments?.map((a) => a.name)).toContain('image.png');
    expect(user.content).not.toContain('image.png');
  });

  it('remoteId 取自 URL 里的会话 id', async () => {
    mount(MESSAGE_HTML);
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    expect(raw.remoteId).toBe('69aec8f1-df89-4527-83f7-343e0cd09b2f');
  });

  it('提问里夹代码块时，正文不能只剩代码', async () => {
    mount(`
      <div class="ds-virtual-list-visible-items">
        <div data-virtual-list-item-key="1">
          <div class="ds-message">
            <div class="ds-collapsible-text">
              <div><span>帮我看看这段为什么报错</span></div>
              <pre><code>const a = 1</code></pre>
            </div>
          </div>
        </div>
      </div>`);
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    expect(raw.turns[0]!.content).toContain('帮我看看这段为什么报错');
    expect(raw.turns[0]!.content).toContain('const a = 1');
  });
});

/** 虚拟列表：只挂载窗口内的几条，scrollTop 变化就重渲染 */
function mountVirtualList(total: number, windowSize = 2): void {
  document.body.innerHTML = '<div class="ds-virtual-list"><div id="list" class="ds-virtual-list-visible-items"></div></div>';
  const list = document.getElementById('list')!;
  let top = (total - windowSize) * 100;

  const render = () => {
    const start = Math.max(0, Math.min(total - windowSize, Math.round(top / 100)));
    list.innerHTML = Array.from({ length: windowSize }, (_, i) => {
      const n = start + i;
      const isUser = n % 2 === 0;
      return `<div data-virtual-list-item-key="${n + 1}">
        <div class="ds-message">
          ${isUser
            ? `<div class="ds-collapsible-text"><div>问题-${n + 1}</div></div>`
            : `<div class="ds-markdown ds-assistant-message-main-content"><p>答案-${n + 1}</p></div>`}
        </div>
      </div>`;
    }).join('');
  };

  Object.defineProperty(list, 'clientHeight', { configurable: true, value: windowSize * 100 });
  Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => total * 100 });
  Object.defineProperty(list, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v;
      render();
    },
  });

  render();
}

describe('DeepSeek · 虚拟列表', () => {
  it('往上翻屏把整段对话累积出来，顺序不乱', async () => {
    mountVirtualList(6);
    const raw = (await deepseek.parseConversation(makeCtx(document)))!;
    expect(raw.turns).toHaveLength(6);
    expect(raw.turns.map((t) => t.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(raw.turns[0]!.content).toContain('问题-1');
    expect(raw.turns[5]!.content).toContain('答案-6');
  });
});

describe('DeepSeek · 侧边栏', () => {
  it('从 a[href] 行读出标题与链接', async () => {
    mount(`<div class="chat"><div class="chat-body"></div>${SIDEBAR_HTML}</div>`);
    const res = await deepseek.listConversations!(makeCtx(document), { max: 50 });
    expect(res.items.map((i) => i.title)).toEqual(['Grok使用指南', '千问使用指南']);
    expect(res.items[0]!.remoteId).toBe('69aec8f1-df89-4527-83f7-343e0cd09b2f');
  });
});

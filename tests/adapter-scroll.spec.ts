/**
 * 消息区「抓不全」的两类结构：
 *  1. 虚拟列表：首屏只挂载可见几条（千问/豆包的聊天区）
 *  2. 普通列表：所有消息都在 DOM 里
 * 以及排障用的页面快照。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import { buildPageProbe } from '@/utils/adapters/diagnostics';
import type { AdapterContext } from '@/utils/adapters/types';

function makeCtx(doc: Document, href = 'https://www.qianwen.com/'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

/** 挂一个虚拟列表：窗口内只有 windowSize 条，scrollTop 变化就重渲染 */
function mountVirtualList(ids: string[], windowSize = 3): HTMLElement {
  document.body.innerHTML = '<main><div id="list"></div></main>';
  const list = document.getElementById('list')!;
  let top = (ids.length - windowSize) * 100;

  const render = () => {
    const start = Math.max(0, Math.min(ids.length - windowSize, Math.floor(top / 100)));
    list.innerHTML = ids
      .slice(start, start + windowSize)
      .map(
        (id, i) =>
          `<div data-message-id="${id}" data-message-role="${(start + i) % 2 === 0 ? 'user' : 'assistant'}">
             <div class="markdown">内容-${id}</div>
           </div>`,
      )
      .join('');
  };

  Object.defineProperty(list, 'clientHeight', { configurable: true, value: windowSize * 100 });
  Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => ids.length * 100 });
  Object.defineProperty(list, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v;
      render();
    },
  });

  render();
  return list;
}

const qianwen = ADAPTERS.qianwen;

describe('消息采集 · 虚拟列表', () => {
  it('向上翻屏累积出全部消息，并按原顺序拼回', async () => {
    const ids = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'];
    const list = mountVirtualList(ids, 3);

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns).toHaveLength(6);
    expect(raw?.turns.map((t) => t.content.trim())).toEqual(ids.map((id) => `内容-${id}`));
    // 采集完把滚动位置还原，不打扰用户
    expect(list.scrollTop).toBe(300);
  });

  it('相邻两屏有重叠时不会重复计数', async () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5'];
    mountVirtualList(ids, 2);

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns).toHaveLength(5);
    expect(new Set(raw?.turns.map((t) => t.content.trim())).size).toBe(5);
  });

  it('消息节点没有稳定 id 时保持单遍解析（避免误去重丢内容）', async () => {
    document.body.innerHTML = `
      <main><div id="list">
        <div data-message-role="user"><div class="markdown">一</div></div>
        <div data-message-role="assistant"><div class="markdown">二</div></div>
        <div data-message-role="user"><div class="markdown">三</div></div>
      </div></main>`;
    const list = document.getElementById('list')!;
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 900 });

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns).toHaveLength(3);
  });

  /**
   * 元宝这类站点：消息节点没有 data-message-id，向上滚动才把更早的消息插进来。
   * 以前「没有稳定 id 就不翻屏」，于是只能抓到首屏 —— 用户看到的就是「消息抓取不全」。
   * 现在没有 id 用内容指纹当 key，照样累积。
   */
  it('没有稳定 id 的懒加载列表也能翻屏采全（元宝这类结构）', async () => {
    const all = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'];
    document.body.innerHTML = '<main><div id="list"></div></main>';
    const list = document.getElementById('list')!;
    const H = 100;
    const viewport = 2;
    // 初始只加载最后 4 条
    let loaded = [...all.slice(-4)];
    let top = (loaded.length - viewport) * H;

    const render = () => {
      const start = Math.max(0, Math.min(loaded.length - viewport, Math.floor(top / H)));
      list.innerHTML = loaded
        .slice(start, start + viewport)
        .map(
          (id) =>
            `<div data-message-role="user" class="msg"><div class="markdown">内容-${id}</div></div>`,
        )
        .join('');
    };

    Object.defineProperty(list, 'clientHeight', { configurable: true, value: viewport * H });
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => loaded.length * H,
    });
    Object.defineProperty(list, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(v, Math.max(0, loaded.length * H - viewport * H)));
        // 滚到顶 → 站点把更早的消息插进来（懒加载），并把视口停在原处
        if (top <= 0) {
          const missing = all.length - loaded.length;
          if (missing > 0) {
            const take = Math.min(2, missing);
            loaded = [...all.slice(Math.max(0, all.length - loaded.length - take), all.length - loaded.length), ...loaded];
            top = Math.min(take * H, Math.max(0, loaded.length * H - viewport * H));
          }
        }
        render();
      },
    });

    render();
    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns.map((t) => t.content.trim())).toEqual(all.map((id) => `内容-${id}`));
  });

  it('所有消息共用一个 data-id 时不会把它们压成一条（容器级 id 不可信）', async () => {
    document.body.innerHTML = `
      <main><div id="list">
        <div data-id="conv-1" data-message-role="user"><div class="markdown">第一句提问的内容在这里</div></div>
        <div data-id="conv-1" data-message-role="assistant"><div class="markdown">第一句回答的内容在这里</div></div>
        <div data-id="conv-1" data-message-role="user"><div class="markdown">第二句提问的内容在这里</div></div>
        <div data-id="conv-1" data-message-role="assistant"><div class="markdown">第二句回答的内容在这里</div></div>
      </div></main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns).toHaveLength(4);
    expect(raw?.turns.map((t) => t.content.trim())).toEqual([
      '第一句提问的内容在这里',
      '第一句回答的内容在这里',
      '第二句提问的内容在这里',
      '第二句回答的内容在这里',
    ]);
  });

  it('选择器全废时 readiness 也能 ready（不会白等到超时、把会话标成不完整）', async () => {
    // 元宝改版/通用配置覆盖不到时的样子：class 全是哈希，没有任何 data-message-*
    document.body.innerHTML = `
      <main><div class="q1">
        <div class="x9"><p>我在元宝里攒了几十条对话，想把它们导出来存成 markdown 方便以后查。</p></div>
        <div class="x9"><p>打开侧边栏点「采集当前页面」就行，长对话会自己往上翻屏，不用手动滚。</p></div>
        <div class="x9"><p>我点了但是只进去十几条，后面的回答好像没有跟着一起导出来。</p></div>
        <div class="x9"><p>那说明这个页面的消息节点在滚动时才加载，重新采一次等它翻到顶部再看。</p></div>
      </div></main>`;

    const res = await ADAPTERS.yuanbao.readiness(
      makeCtx(document, 'https://yuanbao.tencent.com/chat/abcdef123456'),
      { timeoutMs: 600, stableMs: 120 },
    );
    expect(res.ready).toBe(true);
  });
});

describe('页面快照', () => {
  it('给出选择器命中数、解析轮数、侧边栏与 data-* 标记', async () => {
    document.body.innerHTML = `
      <nav>
        <div data-session-id="sess-1" data-session-active="true"><div class="text-ellipsis">BYOK概念定义</div></div>
        <div data-session-id="sess-2"><div class="text-ellipsis">如何写周报</div></div>
      </nav>
      <main>
        <div data-message-id="1" data-message-role="user"><div class="markdown">什么是 BYOK</div></div>
        <div data-message-id="2" data-message-role="assistant"><div class="markdown">Bring Your Own Key</div></div>
      </main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    const probe = buildPageProbe({
      site: 'qianwen',
      adapterVersion: qianwen.version,
      url: 'https://www.qianwen.com/',
      doc: document,
      cfg: {
        messageSelectors: ['[data-message-author-role]', '[data-message-id]'],
        listSelectors: [],
      },
      raw,
    });

    expect(probe.messageHits).toEqual([
      { selector: '[data-message-author-role]', count: 0 },
      { selector: '[data-message-id]', count: 2 },
    ]);
    expect(probe.chosenSelector).toBe('[data-message-id]');
    expect(probe.turns.count).toBe(2);
    expect(probe.sidebar.count).toBe(2);
    expect(probe.sidebar.activeTitle).toBe('BYOK概念定义');
    expect(probe.turns.list[0]!.head).toContain('什么是 BYOK');
    expect(probe.dataAttrs.map((d) => d.name)).toContain('data-message-id');
    expect(probe.parsedTitle).toBe('BYOK概念定义');
  });
});

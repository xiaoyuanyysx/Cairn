/**
 * 「整段渲染」直读回归。
 *
 * 现象：DeepSeek 这类把整段历史一次性挂在 DOM 里的站点，采集时也会老老实实
 * 一屏一屏往上翻 + 硬拉顶部，20 条消息白花一两秒，上千条会话就是半小时。
 * 判据是「消息节点高度之和 ≈ 滚动区总高度」—— 所有消息都在 DOM 里，不用翻。
 *
 * jsdom 的 offsetHeight 恒为 0（判不出来，走旧路径），所以这里显式给节点和
 * 滚动区定义高度，才能复现线上行为。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

const deepseek = ADAPTERS.deepseek;

function makeCtx(doc: Document): AdapterContext {
  return {
    doc,
    url: new URL('https://chat.deepseek.com/a/chat/s/aaaaaaaa-1111-2222-3333-444444444444'),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

/** 成对的「问 + 答」节点，全部一次性挂在 DOM 里（非虚拟列表） */
function buildConversation(pairs: number): { doc: Document; writes: () => number; box: HTMLElement } {
  const doc = document.implementation.createHTMLDocument('ds');
  const box = doc.createElement('div');
  box.className = 'ds-virtual-list';
  doc.body.appendChild(box);

  let n = 1;
  for (let i = 0; i < pairs; i++) {
    const q = doc.createElement('div');
    q.setAttribute('data-virtual-list-item-key', String(n++));
    const qt = doc.createElement('div');
    qt.className = 'ds-collapsible-text';
    qt.textContent = `第 ${i + 1} 个问题：这两个有什么区别`;
    q.appendChild(qt);
    box.appendChild(q);

    const a = doc.createElement('div');
    a.setAttribute('data-virtual-list-item-key', String(n++));
    const at = doc.createElement('div');
    at.className = 'ds-markdown ds-assistant-message-main-content';
    at.innerHTML = `<p>第 ${i + 1} 个回答：核心区别在于是否开启深度思考模式。</p>`;
    a.appendChild(at);
    box.appendChild(a);
  }

  // 每条 300px，容器可视 600px、内容高 = 节点总高（没有虚拟占位）→ 整段渲染
  const nodes = Array.from(box.querySelectorAll('[data-virtual-list-item-key]'));
  for (const el of nodes) {
    Object.defineProperty(el, 'offsetHeight', { value: 300, configurable: true });
  }
  Object.defineProperty(box, 'clientHeight', { value: 600, configurable: true });
  Object.defineProperty(box, 'scrollHeight', { value: nodes.length * 300, configurable: true });

  let top = 0;
  let writes = 0;
  Object.defineProperty(box, 'scrollTop', {
    get: () => top,
    set: (v: number) => {
      writes += 1;
      top = Math.max(0, Math.min(v, nodes.length * 300 - 600));
    },
    configurable: true,
  });

  return { doc, writes: () => writes, box };
}

describe('整段渲染 · 不翻屏直读', () => {
  it('所有消息都在 DOM 里时一次读完，不做翻屏', async () => {
    const { doc, writes } = buildConversation(6);
    const raw = await deepseek.parseConversation(makeCtx(doc));
    expect(raw).not.toBeNull();

    expect(raw!.turns.length).toBe(12);
    expect(raw!.partial).not.toBe(true);
    // 关键：以前这里会「翻到顶 + 硬拉顶部 4 轮」，一共十几次 scrollTop 写入
    // 2 次是「探测容器能不能滚」的试探写入；虚拟列表那条要写十几次
    expect(writes()).toBeLessThanOrEqual(2);
  });

  it('节点高度远小于滚动区（虚拟列表）时仍然翻屏', async () => {
    const { doc, box, writes } = buildConversation(6);
    // 只挂了几条、下面是一大段占位：和虚拟列表一样，必须翻
    Object.defineProperty(box, 'scrollHeight', { value: 12_000, configurable: true });
    await deepseek.parseConversation(makeCtx(doc));
    expect(writes()).toBeGreaterThan(5);
  });
});

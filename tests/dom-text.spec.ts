/**
 * DOM → 文本 · 隐藏副本
 *
 * 线上表现：长回答导出后「后半段整段又复读了一遍」。
 * 一类原因是虚拟列表的 key 漂移（见 long-conversation.spec），另一类是页面
 * 把同一段文字渲染了多份：可见的一份 + 给读屏器的隐藏克隆（豆包侧边栏标题
 * 就是「可见 + 两个 aria-hidden 克隆」）。innerText 会自动忽略隐藏节点，
 * 但 domToText 是按 textContent 遍历的，必须自己跳过。
 */
import { describe, expect, it } from 'vitest';
import { domToText } from '@/utils/adapters/dom';

function box(html: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'ds-markdown';
  el.innerHTML = html;
  return el;
}

describe('DOM → 文本 · 隐藏副本', () => {
  it('visibility:hidden 的读屏克隆不进正文（否则后半段整段复读）', () => {
    const el = box(`
      <p>前半段：这是回答的开头。</p>
      <p>后半段：这是回答的结尾，本来只该出现一次。</p>
      <span aria-hidden="true" style="visibility: hidden;">
        <p>后半段：这是回答的结尾，本来只该出现一次。</p>
      </span>
    `);
    const text = domToText(el);
    expect(text.match(/本来只该出现一次/g)).toHaveLength(1);
    expect(text).toContain('这是回答的开头');
  });

  it('带 hidden 属性的副本被跳过', () => {
    const el = box(`
      <p>只该出现一次的内容。</p>
      <div hidden><p>只该出现一次的内容。</p></div>
    `);
    expect(domToText(el).match(/只该出现一次/g)).toHaveLength(1);
  });

  it('inline display:none 的副本被跳过', () => {
    const el = box(`
      <p>只该出现一次的内容。</p>
      <div style="display: none"><p>只该出现一次的内容。</p></div>
    `);
    expect(domToText(el).match(/只该出现一次/g)).toHaveLength(1);
  });

  it('只标了 aria-hidden 但没有隐藏样式时照常保留（避免把正文清空）', () => {
    const el = box('<div aria-hidden="true"><p>正常正文</p></div>');
    expect(domToText(el)).toContain('正常正文');
  });
});

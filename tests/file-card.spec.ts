/**
 * 带文件卡片的对话解析（千问 office_card）
 *
 * 真实 DOM 片段来自用户抓的千问助手消息：卡片 `div[data-qianwen-card="office_card"]`
 * 上也带 `data-message-id`（与所属消息同 id），且嵌在 `qk-markdown` 正文里。
 * 老逻辑把它当消息容器 → 正文丢失；这里锁住修复后的行为。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import { domToText } from '@/utils/adapters/dom';
import { findFileCards, isFileCard } from '@/utils/adapters/cards';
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

const MID = 'd7e5cd9d680844a4a9c9c0059838375f';

/** 用户贴的真实卡片结构（去掉无关的样式类，保留属性/层级） */
function officeCard(format: string, desc: string, title = '题目2_selenium_txt'): string {
  return `
    <div class="qk-md-paragraph qk-md-has-multi-modal">
      <div class="qk-md-has-multi-modal" data-c="result_card" data-d="partial"
           data-exposure-extra='{"mime_type":"office_card","card_type":"office_card","format":"${format}","card_status":"complete"}'
           data-card-trace-id="mwt09koz9k0z0y:${MID}:0:41"
           data-card-type="office_card" data-qianwen-card="office_card" data-message-id="${MID}">
        <div>
          <div class="office-card-optimized-xNftMY">
            <div class="card-top-xYFbm6">
              <img draggable="false" class="office-logo-ijmDep" src="https://cdn.sm.cn/static/26/01/20/14a57cd76b387f31df7389ccc657aac7.png" alt="logo">
              <div class="office-content-kYL3Xz">
                <div class="title-wrapper-OixrlS"><div class="title-REHbuY title-chinese-yL6xlu">${title}</div></div>
                <div class="subtitle-wrapper-n97wjQ"><div class="desc-IlZpaB">${desc}</div></div>
              </div>
            </div>
            <div class="btn-wrapper-FXX3Aj" data-button-text="download"><svg viewBox="0 0 1024 1024"></svg></div>
          </div>
        </div>
      </div>
    </div>`;
}

function codeBlock(code: string): string {
  return `
    <div class="qk-md-paragraph">
      <div class="contain-layout-style relative mb-4 flex rounded-12 qw-md-code">
        <div class="rounded-[12px]">
          <div class="h-[36px] sticky top-0"><div class="flex items-center"><span class="font-medium mr-auto">文本</span>
            <button type="button">复制</button></div></div>
          <div class="codeHighlighterWrapper-_O3AS8"><pre><code><span><span class="linenumber react-syntax-highlighter-line-number">1</span><span>${code}
</span></span></code></pre></div>
        </div>
      </div>
    </div>`;
}

/** 助手消息正文（与用户贴的一致：正文和卡片都在 qk-markdown 里） */
function assistantBody(): string {
  return `
    <div class="qk-markdown qk-markdown-code-dark qk-markdown-complete" id="qk-markdown-react">
      ${officeCard('pyc', '创建于 11-20 14:28・0B')}
      ${officeCard('py', '创建于 11-20 14:27・5KB')}
      <div class="qk-md-paragraph"><span class="qk-md-text complete">修好了，已通过编译验证。</span></div>
      ${codeBlock("f.write('共抓到 %d 首')")}
      <div class="qk-md-paragraph"><span class="qk-md-text complete">直接替换原来那份重跑即可。</span></div>
    </div>`;
}

const qianwen = ADAPTERS.qianwen;

describe('文件卡片 · 识别', () => {
  it('卡片带 data-message-id 也按「内容块」处理，不当消息容器', () => {
    document.body.innerHTML = `<main>${assistantBody()}</main>`;
    const card = document.querySelector('[data-qianwen-card]')!;
    expect(isFileCard(card)).toBe(true);

    const files = findFileCards(document.body);
    expect(files.map((f) => f.name)).toEqual(['题目2_selenium_txt', '题目2_selenium_txt.py']);
    expect(files[1]!.size).toBe(5 * 1024);
  });

  it('正文里只留一行 [文件] 占位，不再把标题/时间糊在一起', () => {
    document.body.innerHTML = `<main>${assistantBody()}</main>`;
    const text = domToText(document.querySelector('#qk-markdown-react'));
    expect(text).toContain('[资料] 题目2_selenium_txt.py');
    expect(text).not.toContain('创建于');
    expect(text).not.toContain('logo');
  });
});

describe('文件卡片 · 消息解析', () => {
  it('卡片嵌在助手消息里时，正文与附件都不丢', async () => {
    document.body.innerHTML = `<main>
      <div data-message-id="u1" data-message-role="user"><div class="markdown">帮我把题目2的代码修好</div></div>
      <div data-message-id="${MID}" data-message-role="assistant">${assistantBody()}</div>
    </main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns.map((t) => t.role)).toEqual(['user', 'assistant']);

    const assistant = raw!.turns[1]!;
    expect(assistant.content).toContain('修好了，已通过编译验证');
    expect(assistant.content).toContain('直接替换原来那份重跑即可');
    expect(assistant.content).toContain('共抓到 %d 首');
    expect(assistant.attachments?.map((a) => a.name)).toEqual([
      '题目2_selenium_txt',
      '题目2_selenium_txt.py',
    ]);
  });

  it('没有消息外壳、只有卡片带 data-message-id 时，退化为一条助手消息', async () => {
    document.body.innerHTML = `<main>${assistantBody()}</main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns).toHaveLength(1);
    expect(raw?.turns[0]!.role).toBe('assistant');
    expect(raw!.turns[0]!.content).toContain('修好了，已通过编译验证');
    expect(raw!.turns[0]!.attachments?.length).toBe(2);
  });

  it('代码块去掉行号与「文本」标签，且保留围栏', async () => {
    document.body.innerHTML = `<main>
      <div data-message-id="${MID}" data-message-role="assistant">${assistantBody()}</div>
    </main>`;
    const raw = await qianwen.parseConversation!(makeCtx(document));
    const content = raw!.turns[0]!.content;

    expect(content).toContain('```');
    expect(content).toContain("f.write('共抓到 %d 首')");
    expect(content).not.toMatch(/1\.write/);
    expect(content.split('\n').filter((l) => l.trim() === '文本')).toHaveLength(0);
  });

  it('退化成正文容器时，两条助手消息不会被合并成一条', async () => {
    document.body.innerHTML = `<main>${assistantBody()}${assistantBody()}</main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns.length).toBe(2);
    expect(raw!.turns.every((t) => t.role === 'assistant')).toBe(true);
  });
});

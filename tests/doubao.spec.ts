/**
 * 豆包适配器回归（2026-11 线上 DOM）
 *
 * 结构要点（从线上 DOM 抄回来，去掉哈希类与 SVG）：
 *  - 侧边栏：`div[data-testid="conversation-list-v2-item"][data-conversation-id]`，
 *    选中态是 `data-conversation-active="true"`；不是 <a href>
 *  - 消息：`div[data-testid="union_message"]` → `div[data-message-role="user|assistant"]`
 *  - 正文：`div[data-testid="message_content"][data-message-id]` 里的
 *    `div[data-container-type="block-v2"]`（一条回答可能拆成多个 block）
 *  - 思考：`.collapse-wrapper-K8DEfQ`，里面有 `[data-testid="message_text_content"]`
 *    —— 和正文同一套 markdown 容器，不排除就会把思考当成回答
 *  - 图片：`div[data-testid="message_image_content"]`，正文里是懒加载的 svg 占位 + 真图
 *  - 操作栏：`div[data-testid="message_action_bar"]`，里面 `<time>` 的时间不能混进正文
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

const doubao = ADAPTERS.doubao;

function makeCtx(doc: Document, href = 'https://www.doubao.com/chat/38448357431783938'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

const SIDEBAR_HTML = `
<div class="sidebar">
  <div data-testid="conversation-list-v2-item" data-conversation-id="38448357431783938" data-conversation-active="true">
    <span class="size-20 shrink-0"><img alt="" src="https://p3-flow-imagex-sign.byteimg.com/cover.png"></span>
    <span class="min-w-0 flex-1"><span class="block whitespace-nowrap">卡通厕所纸巾架设计</span></span>
    <div data-sidebar-item-actions="true">
      <button type="button" aria-label="归档对话" data-testid="conversation-list-v2-item-hide"><svg></svg></button>
      <button type="button" aria-label="更多" data-testid="chat_list_item_more_button"><svg></svg></button>
    </div>
  </div>
  <div data-testid="conversation-list-v2-item" data-conversation-id="38448357431783939">
    <span class="min-w-0 flex-1"><span class="block whitespace-nowrap">周报模板整理</span></span>
  </div>
</div>`;

const ACTION_BAR = `
<div data-testid="message_action_bar">
  <div>
    <div class="message-action-bar">
      <time datetime="2026-10-21T15:42:49.000Z">10月21日 23:42</time>
      <button data-testid="message_action_copy"><svg></svg></button>
      <button data-testid="message_action_more"><svg></svg></button>
    </div>
  </div>
</div>`;

const USER_HTML = `
<div class="v_list_row">
  <div data-testid="union_message">
    <div data-testid="message-block-container">
      <div data-testid="send_message" data-message-role="user">
        <div data-testid="message_content" data-message-id="59280893114898690">
          <div class="content-jnse3">
            <div data-container-type="block-v2" class="flex max-w-full min-w-0 flex-col gap-8">
              <div data-render-engine="node" data-plugin-identifier="block_type:10000">
                <div class="container-h3Yzeb">
                  <div data-testid="message_text_content" data-streaming="false" class="md-box-root">
                    <div class="container-fBOrXO"><div class="container-enLQFx">偏了！正视图正对纸巾</div></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        ${ACTION_BAR}
      </div>
    </div>
  </div>
</div>`;

const ASSISTANT_HTML = `
<div class="v_list_row">
  <div data-testid="union_message">
    <div data-testid="message-block-container" data-reply-message="true">
      <div data-testid="receive_message" data-message-role="assistant">
        <div data-testid="message_content" data-message-id="59291840969307906">
          <div class="collapse-wrapper-K8DEfQ" data-testid="collapse_button">
            <div class="flex min-w-0 items-center"><span class="think-block-title-qMrLNF">已完成思考</span></div>
            <div data-testid="think_block_expand">
              <div class="think-block-container-sFuRNk" data-message-selection-module="thinking_progress">
                <div data-render-engine="node" data-plugin-identifier="block_type:10000">
                  <div data-testid="message_text_content" class="md-box-root">
                    <div class="container-fBOrXO"><div class="container-enLQFx">先确认用户要的是正视图，再调提示词。</div></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div data-container-type="block-v2" class="flex w-full flex-col">
            <div data-render-engine="node" data-plugin-identifier="block_type:10000">
              <div data-testid="message_text_content" class="md-box-root">
                <div class="container-fBOrXO"><div class="container-enLQFx">这次我按“严格正视图”处理：支架轴线水平正对镜头。</div></div>
              </div>
            </div>
            <div data-plugin-identifier="block_type:2074">
              <div data-testid="message_image_content">
                <div>
                  <div data-testid="mdbox_image">
                    <span style="display: inline-block">
                      <span style="display: block">
                        <img alt="" aria-hidden="true" src="data:image/svg+xml,%3csvg%20xmlns=%27http://www.w3.org/2000/svg%27%20width=%27384%27%20height=%27384%27/%3e" style="display: block">
                      </span>
                      <picture>
                        <source type="image/avif" srcset="https://p3-flow-imagex-sign.byteimg.com/gen/abc.jpeg~tplv-cthumb_dwm3.png">
                        <img loading="lazy" alt="image" width="384" height="384" src="https://p3-flow-imagex-sign.byteimg.com/gen/abc.jpeg~tplv-cthumb_dwm3.png" imagex-type="react">
                      </picture>
                    </span>
                  </div>
                  <img src="https://p3-flow-imagex-sign.byteimg.com/gen/abc.jpeg~tplv-cgen_dwm3.png" class="pointer-events-none absolute inset-0 h-full w-full object-cover" draggable="false" alt="">
                </div>
              </div>
            </div>
            <div data-render-engine="node" data-plugin-identifier="block_type:10000">
              <div data-testid="message_text_content" class="md-box-root">
                <div class="container-fBOrXO"><div class="container-enLQFx">这版已按严格正视图处理。</div></div>
                <div class="container-fBOrXO"><div class="container-enLQFx">如果还要继续校准，建议下一版做成“无透视正投影”。</div></div>
              </div>
            </div>
          </div>
        </div>
        ${ACTION_BAR}
      </div>
    </div>
  </div>
</div>`;

function mount(): void {
  document.body.innerHTML = `${SIDEBAR_HTML}<div class="chat-scroll">${USER_HTML}${ASSISTANT_HTML}</div>`;
}

describe('doubao 适配器', () => {
  it('认出两条消息，角色按 data-message-role 判断（不靠奇偶）', async () => {
    mount();
    const raw = (await doubao.parseConversation(makeCtx(document)))!;
    expect(raw).toBeTruthy();
    expect(raw.turns).toHaveLength(2);
    expect(raw.turns.map((t) => t.role)).toEqual(['user', 'assistant']);
  });

  it('用户正文只取气泡文字，不含操作栏时间', async () => {
    mount();
    const raw = (await doubao.parseConversation(makeCtx(document)))!;
    expect(raw.turns[0]!.content).toBe('偏了！正视图正对纸巾');
  });

  it('助手正文含全部 block（首段 + 尾段），不含思考过程与「已完成思考」', async () => {
    mount();
    const raw = (await doubao.parseConversation(makeCtx(document)))!;
    const answer = raw.turns[1]!;
    // 一条回答 = 文字块 + 图片块 + 文字块，只取第一个文字块会少掉后半段
    expect(answer.content).toBe(
      [
        '这次我按“严格正视图”处理：支架轴线水平正对镜头。',
        '',
        '![abc.jpeg](https://p3-flow-imagex-sign.byteimg.com/gen/abc.jpeg~tplv-cthumb_dwm3.png)',
        '',
        '这版已按严格正视图处理。',
        '',
        '如果还要继续校准，建议下一版做成“无透视正投影”。',
      ].join('\n'),
    );
    expect(answer.content).not.toContain('已完成思考');
    expect(answer.content).not.toContain('先确认用户要的是正视图');
    expect(answer.content).not.toContain('10月21日');
  });

  it('思考过程单独进 thinking', async () => {
    mount();
    const raw = (await doubao.parseConversation(makeCtx(document)))!;
    const answer = raw.turns[1]!;
    expect(answer.thinking).toContain('先确认用户要的是正视图');
    expect(answer.thinking).not.toContain('已完成思考');
  });

  it('懒加载占位图不算附件，同一张图的缩略图/原图只算一次', async () => {
    mount();
    const raw = (await doubao.parseConversation(makeCtx(document)))!;
    const answer = raw.turns[1]!;
    const urls = (answer.attachments ?? []).map((a) => a.sourceUrl ?? '');
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/gen/abc.jpeg');
    expect(urls.some((u) => u.startsWith('data:image/svg'))).toBe(false);
    // 正文里也只留一份，不能同一张图连着出现两遍
    expect(answer.content.match(/!\[[^\]]*\]\(/g) ?? []).toHaveLength(1);
    expect(answer.content).not.toContain('[图片]');
  });

  it('标题取侧边栏当前会话（data-conversation-active），不取 document.title', async () => {
    mount();
    document.title = '豆包 - 你的 AI 助手';
    const raw = (await doubao.parseConversation(makeCtx(document)))!;
    expect(raw.title).toBe('卡通厕所纸巾架设计');
  });

  it('侧边栏条目能列出来（div + data-conversation-id，不是 <a>）', async () => {
    mount();
    const page = (await doubao.listConversations!(makeCtx(document), { max: 20 }))!;
    const items = 'items' in page ? page.items : page;
    // 没有 <a href> 时 id 带 sid: 前缀，但数字部分必须是会话 id（批量点击靠它定位行）
    expect(items.map((i) => i.remoteId.replace(/^sid:/, ''))).toEqual([
      '38448357431783938',
      '38448357431783939',
    ]);
    expect(items[0]!.title).toBe('卡通厕所纸巾架设计');
  });
});

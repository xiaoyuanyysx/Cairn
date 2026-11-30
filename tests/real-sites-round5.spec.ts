/**
 * 第五轮真实快照回归（2026-11-25 21:40 用户导出）。
 *
 * 两个仍然坏着的症状：
 *
 *  1. ChatGPT：`[data-message-author-role]` / `[data-message-id]` /
 *     `conversation-turn` 全部命中 0，页面里只有 20 个 `data-conversation-role`。
 *     它们是**读屏标题**（`<h4 class="sr-only">你说：</h4>`），正文在兄弟节点里。
 *     按标签读出来的正文就是「#### 你说：你」（快照 turns = 2 条 / 31 字）。
 *  2. 文心一言：`chat-qa-container` 里除了「提问 + 回答」还夹着搜索卡片，
 *     当前轮次还多挂一个修饰类 —— 展开轮次时按 class 全串比较会漏掉这些容器，
 *     用户看到的就是「抓取页面对话不全」。
 */
import { describe, expect, it } from 'vitest';
import { getAdapter } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';
import { expandRoleLabels, guessRole, pickBestGroup, widenTurnGroups } from '@/utils/adapters/structure';

function makeCtx(doc: Document, href: string): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

const WENXIN_URL = 'https://wenxin.baidu.com/search/9049122031989083869?enter_type=sidebar_dialog';
const CHATGPT_URL = 'https://chatgpt.com/c/6b068bcb-38d4-83ea-a797-8ba963a7279c';

describe('ChatGPT 2026-11：角色标签（sr-only h4）要换成消息容器', () => {
  it('导出的正文是消息本身，不是「#### 你说：」', async () => {
    document.title = '你好问候';
    document.body.innerHTML = `
      <main>
        <div class="thread">
          <div class="msg-1">
            <h4 class="sr-only" data-conversation-role="user">你说：</h4>
            <div class="markdown"><p>你好</p></div>
          </div>
          <div class="msg-1">
            <h4 class="sr-only" data-conversation-role="assistant" tabindex="-1">ChatGPT 说：</h4>
            <div class="markdown"><p>你好！我是 ChatGPT，有什么可以帮你的？</p></div>
          </div>
          <div class="msg-1">
            <h4 class="sr-only" data-conversation-role="user">你说：</h4>
            <div class="markdown"><p>帮我写一份自我介绍</p></div>
          </div>
          <div class="msg-1">
            <h4 class="sr-only" data-conversation-role="assistant" tabindex="-1">ChatGPT 说：</h4>
            <div class="markdown"><p>当然可以，先给我三个关键词：行业、岗位、亮点。</p></div>
          </div>
        </div>
      </main>`;

    const best = pickBestGroup(document);
    expect(best).toBeTruthy();
    // 自愈组也必须是 4 条消息，而不是 4 个读屏标题
    expect(best!.nodes).toHaveLength(4);
    expect(best!.nodes.map((n) => guessRole(n))).toEqual(['user', 'assistant', 'user', 'assistant']);

    const adapter = getAdapter('chatgpt')!;
    const raw = await adapter.parseConversation!(makeCtx(document, CHATGPT_URL));
    expect(raw).toBeTruthy();
    expect(raw!.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(raw!.turns[0]!.content).toBe('你好');
    expect(raw!.turns[1]!.content).toContain('有什么可以帮你的');
    expect(raw!.turns[2]!.content).toBe('帮我写一份自我介绍');
    // 读屏标题不能留在正文里
    for (const t of raw!.turns) expect(t.content).not.toContain('你说');
    expect(raw!.turns.some((t) => t.content.includes('ChatGPT 说'))).toBe(false);
  });

  it('普通消息节点（自带角色属性、正文就在自己身上）不会被误扩成整页', () => {
    document.body.innerHTML = `
      <div class="list">
        <div class="turn" data-message-author-role="user">你好</div>
        <div class="turn" data-message-author-role="assistant">你好，我在。</div>
      </div>`;
    const nodes = Array.from(document.querySelectorAll('.turn'));
    const expanded = expandRoleLabels(nodes);
    expect(expanded).toEqual(nodes);
  });
});

describe('文心一言：修饰类 + 搜索卡片的轮次容器也要全部展开', () => {
  it('3 轮（其中一轮带 active 类和搜索卡片）应导出 6 条', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    document.body.innerHTML = `
      <div class="_content-area_1ozo5_9">
        <div class="chat-list">
          <div class="chat-qa-container" data-qa-pair-id="p1">
            <div class="chat-qa-item--user">你是免费的吗</div>
            <div class="chat-qa-item--ai"><p>我是完全免费的，放心用，聊天、查资料、写东西都不收费。</p></div>
          </div>
          <div class="chat-qa-container chat-qa-container--active" data-qa-pair-id="p2">
            <div class="chat-qa-item--user">腾讯魔方游戏能够用两个微信账号绑定同一个手机号吗</div>
            <div class="_title-main_118n5_8">搜索6个关键词 使用工具 品牌官方</div>
            <div class="chat-qa-item--ai"><p>不行，一个手机号只能绑定一个微信账号，游戏里也一样。</p></div>
          </div>
          <div class="chat-qa-container" data-qa-pair-id="p3">
            <div class="chat-qa-item--user">我有两个微信号</div>
            <div class="chat-qa-item--ai"><p>两个微信号在手，游戏里也绑不了同一个手机号，微信侧只能主绑一个。</p></div>
          </div>
        </div>
      </div>`;

    const adapter = getAdapter('wenxin')!;
    const raw = await adapter.parseConversation!(makeCtx(document, WENXIN_URL));
    expect(raw).toBeTruthy();
    expect(raw!.turns.map((t) => t.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(raw!.turns[0]!.content).toBe('你是免费的吗');
    expect(raw!.turns[2]!.content).toContain('腾讯魔方游戏');
    // 搜索卡片是过程块，不能单独变成一条消息
    expect(raw!.turns.some((t) => t.content.includes('搜索6个关键词'))).toBe(false);
    expect(raw!.turns[3]!.content).toContain('只能绑定一个微信账号');
    expect(raw!.turns[5]!.content).toContain('只能主绑一个');
  });

  it('长对话（6 轮）：按容器逐轮取，不能只拿最后一屏', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    const pair = (i: number) => `
      <div class="chat-qa-container${i === 3 ? ' chat-qa-container--active' : ''}" data-qa-pair-id="p${i}">
        <div class="chat-qa-item--user">第 ${i} 个问题</div>
        ${i % 2 === 0 ? '<div class="_title-main_118n5_8">搜索6个关键词 使用工具 品牌官方</div>' : ''}
        <div class="chat-qa-item--ai"><p>第 ${i} 个回答，写长一点，方便判断有没有被拆错。</p></div>
      </div>`;
    document.body.innerHTML = `<div class="_content-area_1ozo5_9"><div class="chat-list">
      ${pair(1)}${pair(2)}${pair(3)}${pair(4)}${pair(5)}${pair(6)}
    </div></div>`;

    const adapter = getAdapter('wenxin')!;
    const raw = await adapter.parseConversation!(makeCtx(document, WENXIN_URL));
    expect(raw!.turns).toHaveLength(12);
    expect(raw!.turns.map((t) => t.role)).toEqual(
      Array.from({ length: 6 }, () => ['user', 'assistant'] as const).flat(),
    );
    expect(raw!.turns[0]!.content).toBe('第 1 个问题');
    expect(raw!.turns[10]!.content).toBe('第 6 个问题');
    expect(raw!.turns[11]!.content).toContain('第 6 个回答');
  });

  it('widenTurnGroups：当前轮多挂修饰类也要认出同构兄弟', () => {
    document.body.innerHTML = `
      <div class="list">
        <div class="qa"><div class="u">第一问</div><div class="a"><p>第一答，内容长一些，说明白一点。</p></div></div>
        <div class="qa qa--active"><div class="u">第二问</div><div class="a"><p>第二答，也写得长一些，别太短。</p></div></div>
        <div class="qa"><div class="u">第三问</div><div class="a"><p>第三答，同样长一点，凑够字数。</p></div></div>
      </div>`;
    const kids = Array.from(document.querySelectorAll('.qa')[1]!.children);
    expect(widenTurnGroups(kids)).toHaveLength(6);
  });
});

describe('文心一言侧边栏：没有链接、只有当前行带 id 时仍然能列全', () => {
  it('3 行全部列出；有 id 的行给出可直达地址', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    document.body.innerHTML = `
      <aside class="sidebar">
        <div class="chat-history-time-item">
          <div class="chat-history-item">
            <span class="history-item-file-name">我测试一下 项目分享.docx 等2个文件</span>
          </div>
          <div class="chat-history-item">
            <span class="history-item-file-name">你好，我怎么没印象我用过你</span>
          </div>
          <div class="chat-history-item">
            <span class="history-item-file-name" data-lid="9049122031989083869">你是免费的吗</span>
          </div>
        </div>
      </aside>
      <div class="chat-list">
        <div class="chat-qa-container">
          <div class="chat-qa-item--user">你是免费的吗</div>
          <div class="chat-qa-item--ai"><p>我是完全免费的。</p></div>
        </div>
      </div>`;

    const adapter = getAdapter('wenxin')!;
    const list = await adapter.listConversations!(makeCtx(document, WENXIN_URL), { max: 20 });
    expect(list.items.map((i) => i.title)).toEqual([
      '我测试一下 项目分享.docx 等2个文件',
      '你好，我怎么没印象我用过你',
      '你是免费的吗',
    ]);
    const active = list.items[2]!;
    expect(active.remoteId).toBe('9049122031989083869');
    expect(active.url).toBe(
      'https://wenxin.baidu.com/search/9049122031989083869?enter_type=sidebar_dialog',
    );
    // 没有 id 的行不能凭空编地址（会导航到死链），但必须留下可点击的条目
    expect(list.items[0]!.url).toBeUndefined();
    expect(list.items[0]!.remoteId.startsWith('t:')).toBe(true);
  });

  it('同一行有多个副本时，带 id 的那份胜出', async () => {
    document.body.innerHTML = `
      <aside class="sidebar">
        <div class="chat-history-time-item">
          <div class="chat-history-item"><span class="history-item-file-name">测试</span></div>
          <div class="chat-history-item"><span class="history-item-file-name">测试2</span></div>
        </div>
        <div class="chat-history-time-item mobile">
          <div class="chat-history-item"><span class="history-item-file-name" data-lid="9049122031989083877">测试</span></div>
          <div class="chat-history-item"><span class="history-item-file-name" data-lid="9049122031989083878">测试2</span></div>
        </div>
      </aside>`;

    const adapter = getAdapter('wenxin')!;
    const list = await adapter.listConversations!(makeCtx(document, WENXIN_URL), { max: 20 });
    expect(list.items.map((i) => i.remoteId)).toEqual([
      '9049122031989083877',
      '9049122031989083878',
    ]);
  });
});

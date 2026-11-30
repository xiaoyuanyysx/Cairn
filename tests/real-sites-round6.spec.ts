/**
 * 第六轮真实快照回归（2026-11-25 22:25 用户导出）。
 *
 * 三个症状：
 *
 *  1. 文心一言「批量全部未能打开目标会话」：侧边栏抽屉收起时行**还在 DOM 里**，
 *     但没有 `data-lid`、没有高亮、点了没反应 —— 列表能列标题，却既点不开也
 *     拼不出会话地址，整批全灭。
 *  2. 文心一言「标题也没有了」：提问的正文容器命中了空的占位块，用户消息读成
 *     空字符串 → 「用首轮提问当标题」失效 → 回落到站点口号
 *     「百度文心助手 - 办公学习一站解决」。
 *  3. ChatGPT「还是缺」：`data-conversation-role` 命中 20 个但只导出 6 条 ——
 *     有的布局是「一个父容器里装好几条消息」，每个标签的正文是它的**兄弟**，
 *     往上爬会因为「父容器里有多个标签」立刻停住。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { getAdapter } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';
import { revealHistoryPanel } from '@/utils/adapters/sidebar';

/** 适配器可能只返回布尔值，也可能带上「为什么没打开」——测试只关心 ok */
const openOk = (r: boolean | { ok: boolean }): boolean => (typeof r === 'boolean' ? r : r.ok);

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

const WENXIN_URL = 'https://wenxin.baidu.com/search/11753122297034778690?enter_type=sidebar_dialog';
const CHATGPT_URL = 'https://chatgpt.com/c/6b068cb6-ac9c-83e8-a6ae-b0f7cb026c27';

afterEach(() => {
  history.replaceState(null, '', '/');
});

/** 快照里的文心会话壳：提问容器里有个空的 `*content*` 占位块 */
const WENXIN_PAGE = `
  <aside class="sidebar">
    <div class="chat-history-time-item">
      <div class="chat-history-item"><span class="history-item-file-name">你是免费的吗</span></div>
      <div class="chat-history-item"><span class="history-item-file-name">你好，我怎么没印象我用过你</span></div>
    </div>
  </aside>
  <div class="_content-area_1ozo5_9">
    <div class="chat-qa-container _history-hidden_1ozo5_26 cs-rank-container last-history"
         data-qa-pair-id="0" data-lid="11753122297034778690" data-session-id="11753122297034778690">
      <div class="_question-wrapper_1ozo5_49">
        <div class="conversation-flow-question-container">
          <div class="question-content"></div>
        </div>
        <div class="conversation-flow-question-container">
          <div class="cs-rank" data-share-disabled>
            <div class="file-card"><span>项目分享.docx</span><span>Word 2.01MB</span></div>
            <div class="text">我测试一下</div>
          </div>
        </div>
      </div>
      <div class="conversation-flow-answer-container">
        <div class="history-answer-box">
          <div class="_chat-search-history-answer_fl9x2_53">
            <p>两份内容我都读到了——图片是鲸鱼拟人立绘，文档是桌宠项目介绍。</p>
          </div>
        </div>
      </div>
    </div>
  </div>`;

describe('文心一言：提问正文命中空壳时不能把用户消息读成空', () => {
  it('用户消息有内容，标题也不再落到站点口号', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    document.body.innerHTML = WENXIN_PAGE;

    const adapter = getAdapter('wenxin')!;
    const raw = await adapter.parseConversation!(makeCtx(document, WENXIN_URL));
    expect(raw).toBeTruthy();
    expect(raw!.turns).toHaveLength(2);
    expect(raw!.turns[0]!.role).toBe('user');
    expect(raw!.turns[0]!.content).toContain('我测试一下');
    expect(raw!.turns[0]!.attachments?.map((a) => a.name)).toContain('项目分享.docx');
    expect(raw!.turns[1]!.content).toContain('两份内容我都读到了');
    // 标题：不能是站点口号
    expect(raw!.title ?? '').not.toContain('办公学习');
    expect(raw!.title ?? '').toContain('我测试一下');
  });
});

describe('文心一言：没有高亮行时用「行 id == 当前页 id」认这一条', () => {
  it('首轮提问只有附件（没有文字）时，标题仍然来自侧边栏那一行', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    document.body.innerHTML = `
      <aside class="sidebar">
        <div class="chat-history-time-item">
          <div class="chat-history-item"><span class="history-item-file-name">你是免费的吗</span></div>
          <div class="chat-history-item">
            <span class="history-item-file-name" data-lid="11753122297034778690">我测试一下 项目分享.docx 等2个文件</span>
          </div>
        </div>
      </aside>
      <div class="_content-area_1ozo5_9">
        <div class="chat-qa-container" data-qa-pair-id="0">
          <div class="_question-wrapper_1ozo5_49">
            <div class="file-card"><span>项目分享.docx</span></div>
          </div>
          <div class="conversation-flow-answer-container">
            <div class="history-answer-box"><p>两份内容我都读到了，文件里的需求也看完了。</p></div>
          </div>
        </div>
      </div>`;

    const adapter = getAdapter('wenxin')!;
    const raw = await adapter.parseConversation!(makeCtx(document, WENXIN_URL));
    expect(raw).toBeTruthy();
    expect(raw!.title).toBe('我测试一下 项目分享.docx 等2个文件');
  });
});

describe('文心一言：历史面板收起时先把面板点开', () => {
  it('入口只有 <span>对话历史</span> 时也能点到它的按钮外壳', async () => {
    document.body.innerHTML = `
      <div class="panel-header" role="button">
        <span class="history-chat-title">对话历史</span>
      </div>
      <div class="chat-list"><div class="chat-qa-container"></div></div>`;
    let clicked = 0;
    document.querySelector('.panel-header')!.addEventListener('click', () => {
      clicked++;
    });
    expect(revealHistoryPanel(document)).toBe(true);
    expect(clicked).toBe(1);
  });

  it('行没有链接、也有直达地址时，仍然先点行（点了就跳，地址只是兜底）', async () => {
    document.body.innerHTML = WENXIN_PAGE;
    const row = document.querySelectorAll('.chat-history-item')[0]!;
    row.addEventListener('click', () => {
      history.pushState(null, '', '/search/9049122031989083869?enter_type=sidebar_dialog');
    });

    const adapter = getAdapter('wenxin')!;
    const ok = await adapter.openConversation!(makeCtx(document, WENXIN_URL), {
      remoteId: '9049122031989083869',
      title: '你是免费的吗',
      url: 'https://wenxin.baidu.com/search/9049122031989083869?enter_type=sidebar_dialog',
    });
    expect(openOk(ok as never)).toBe(true);
  });
});

describe('ChatGPT：标签与正文是兄弟、且一个父容器里有多条消息', () => {
  it('4 条消息都要拿到正文，不能停在「#### 你说：」', async () => {
    document.title = '测试文件读取';
    document.body.innerHTML = `
      <main>
        <div class="conversation">
          <h4 class="sr-only" data-conversation-role="user">你说：</h4>
          <div class="body"><div class="markdown"><p>我的英语水平：有中学基础但忘得差不多，请为我制定学习方案。</p></div></div>
          <h4 class="sr-only" data-conversation-role="assistant" tabindex="-1">ChatGPT 说：</h4>
          <div class="body"><div class="markdown"><p>太好了，那我们就正式开启你的英语学习计划，先定一个方向。</p></div></div>
          <h4 class="sr-only" data-conversation-role="user">你说：</h4>
          <div class="body"><div class="markdown"><p>每次和我对话时你显示的图片也是你自己生成的吗</p></div></div>
          <h4 class="sr-only" data-conversation-role="assistant" tabindex="-1">ChatGPT 说：</h4>
          <div class="body"><div class="markdown"><p>不一定哦！这里其实有三种情况，给你区分一下。</p></div></div>
        </div>
      </main>`;

    const adapter = getAdapter('chatgpt')!;
    const raw = await adapter.parseConversation!(makeCtx(document, CHATGPT_URL));
    expect(raw).toBeTruthy();
    expect(raw!.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(raw!.turns[0]!.content).toContain('我的英语水平');
    expect(raw!.turns[1]!.content).toContain('正式开启你的英语学习计划');
    expect(raw!.turns[2]!.content).toContain('你自己生成的吗');
    expect(raw!.turns[3]!.content).toContain('三种情况');
    for (const t of raw!.turns) {
      expect(t.content).not.toContain('你说');
      expect(t.content).not.toContain('ChatGPT 说');
    }
  });
});

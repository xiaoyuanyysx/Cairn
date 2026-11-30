/**
 * 千问真机结构：一轮 = 提问 + 回答
 *
 * 页面快照（2026-11-23）显示：
 *   - 消息节点是 `div.chat-round[data-chat]`，一轮里同时有
 *     `[data-chat-question-wrap]`（提问）和 `.qk-markdown`（回答）；
 *   - 列表是 react-window 虚拟滚动（容器 `.message-list-scroll-container`）。
 * 老逻辑「一个节点一条消息」会把整整一轮（含回答）当成一条用户消息。
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

function makeCtx(doc: Document, href = 'https://www.qianwen.com/chat/38e33bc87e2341df86853f2c7e5bd92d'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

/** 一轮的 HTML：提问 + 回答（回答可选，最后一条常常还没生成） */
function roundHtml(i: number, opts: { answer?: boolean; card?: boolean } = {}): string {
  const { answer = true, card = false } = opts;
  const q = `第${i}个问题：帮我修一下代码`;
  const a = `第${i}个回答：已经修好了`;
  return `
    <div class="chat-round${i === 0 ? ' last-message-item' : ''}"
         data-chat="chat-${i}-question" data-chat-pos="${1795080031161 + i}"
         data-chat-list-key="key-${i}" data-chat-list-index="${i}" data-react-window-index="${i}">
      <div data-chat-question-wrap>
        <div class="qk-markdown"><div class="qk-md-paragraph"><span class="qk-md-text">${q}</span></div></div>
      </div>
      ${
        answer
          ? `<div class="answer-wrapper">
               <div class="qk-markdown qk-markdown-complete" id="qk-markdown-react">
                 ${card ? `<div data-qianwen-card="office_card" data-card-type="office_card" data-exposure-extra='{"format":"py"}'>
                            <div class="office-content"><div class="title-wrapper-xx"><div class="title-yy">题目2_selenium_txt</div></div>
                            <div class="desc-zz">创建于 11-20 14:27・5KB</div></div>
                          </div>` : ''}
                 <div class="qk-md-paragraph"><span class="qk-md-text">${a}</span></div>
               </div>
             </div>`
          : ''
      }
    </div>`;
}

/** 虚拟列表：容器里只挂载 windowSize 轮，scrollTop 变化就重渲染 */
function mountVirtualRounds(total: number, windowSize = 2): HTMLElement {
  document.body.innerHTML = '<main><div class="scroll-container message-list-scroll-container h-full" id="list"></div></main>';
  const list = document.getElementById('list')!;
  let top = (total - windowSize) * 100;

  const render = () => {
    const start = Math.max(0, Math.min(total - windowSize, Math.round(top / 100)));
    // DOM 顺序与真实页面一致：越靠上越早
    list.innerHTML = Array.from({ length: windowSize }, (_, k) => roundHtml(start + k + 1)).join('');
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
  return list;
}

const qianwen = ADAPTERS.qianwen;

describe('千问 · 一轮拆成问 + 答', () => {
  it('两条 round 解析出 4 条消息，角色顺序正确', async () => {
    document.body.innerHTML = `<main>${roundHtml(1)}${roundHtml(0)}</main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(raw?.turns[0]!.content).toContain('第1个问题');
    expect(raw?.turns[1]!.content).toContain('第1个回答');
    expect(raw?.turns[2]!.content).toContain('第0个问题');
  });

  it('提问里不会混进回答（老逻辑会把整轮当一条用户消息）', async () => {
    document.body.innerHTML = `<main>${roundHtml(1)}</main>`;
    const raw = await qianwen.parseConversation!(makeCtx(document));

    expect(raw?.turns).toHaveLength(2);
    expect(raw!.turns[0]!.content).not.toContain('第1个回答');
    expect(raw!.turns[1]!.content).not.toContain('第1个问题');
  });

  it('回答里的文件卡片记到助手侧附件，并从提问里排除', async () => {
    document.body.innerHTML = `<main>${roundHtml(1, { card: true })}</main>`;
    const raw = await qianwen.parseConversation!(makeCtx(document));

    expect(raw?.turns[0]!.attachments).toBeUndefined();
    expect(raw?.turns[1]!.attachments?.map((a) => a.name)).toEqual(['题目2_selenium_txt.py']);
  });

  it('最后一轮只有提问时不会硬造一条空回答', async () => {
    document.body.innerHTML = `<main>${roundHtml(1, { answer: false })}</main>`;
    const raw = await qianwen.parseConversation!(makeCtx(document));

    expect(raw?.turns).toHaveLength(1);
    expect(raw?.turns[0]!.role).toBe('user');
  });

  it('包裹层同时套住问和答时，提问里不会残留回答', async () => {
    document.body.innerHTML = `<main>
      <div class="chat-round" data-chat="chat-x-question">
        <div data-chat-question-wrap>
          <div class="qk-md-paragraph">请修代码</div>
          <div class="qk-markdown"><div class="qk-md-paragraph">修好了，见下</div></div>
        </div>
      </div>
    </main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw?.turns).toHaveLength(2);
    expect(raw!.turns[0]!.content).toBe('请修代码');
    expect(raw!.turns[1]!.content).toContain('修好了');
  });
});

describe('千问 · 思考过程不能当回答', () => {
  /** 千问把「深度思考」也用 qk-markdown 渲染，和回答长得一样 */
  function roundWithThinking(opts: { thinkInsideAnswer?: boolean; cardInQuestion?: boolean } = {}): string {
    const think = `<div class="thinking-container" data-chat-thinking>
        <div class="thinking-title">思考过程</div>
        <div class="qk-markdown"><div class="qk-md-paragraph">我会先理解你的目标、输入内容和预期结果，再选择合适的方式继续处理。</div></div>
      </div>`;
    const answer = `<div class="qk-md-paragraph"><span class="qk-md-text">真正的回答：已经修好了</span></div>`;
    const card = `<div data-qianwen-card="office_card" data-card-type="office_card" data-exposure-extra='{"format":"py"}'>
        <div class="office-content"><div class="title-wrapper-xx"><div class="title-yy">修好的脚本</div></div>
        <div class="desc-zz">创建于 11-20 14:27・5KB</div></div>
      </div>`;

    return `
      <div class="chat-round" data-chat="chat-9-question">
        <div data-chat-question-wrap><div class="qk-md-paragraph">帮我修代码</div></div>
        ${
          opts.thinkInsideAnswer
            ? `<div class="qk-markdown" id="qk-markdown-react">${think}${answer}</div>`
            : `<div class="answer-wrapper">${think}<div class="qk-markdown" id="qk-markdown-react">${answer}</div></div>`
        }
        ${opts.cardInQuestion ? `<div class="result-after-question" data-chat-question-wrap>${card}</div>` : ''}
      </div>`;
  }

  it('思考过程进 thinking，正文只留真回答', async () => {
    document.body.innerHTML = `<main>${roundWithThinking()}</main>`;
    const raw = await qianwen.parseConversation!(makeCtx(document));

    const assistant = raw!.turns[1]!;
    expect(assistant.role).toBe('assistant');
    expect(assistant.content).toContain('已经修好了');
    expect(assistant.content).not.toContain('我会先理解你的目标');
    expect(assistant.thinking).toContain('我会先理解你的目标');
  });

  it('思考块嵌在回答容器内部时也会被剥掉', async () => {
    document.body.innerHTML = `<main>${roundWithThinking({ thinkInsideAnswer: true })}</main>`;
    const raw = await qianwen.parseConversation!(makeCtx(document));

    const assistant = raw!.turns[1]!;
    expect(assistant.content).toBe('真正的回答：已经修好了');
    expect(assistant.thinking).toContain('我会先理解你的目标');
  });

  it('只有思考块的 markdown 时，不会把它当成回答正文', async () => {
    document.body.innerHTML = `<main>
      <div class="chat-round" data-chat="chat-y-question">
        <div data-chat-question-wrap><div class="qk-md-paragraph">帮我想个方案</div></div>
        <div class="thinking-container"><div class="qk-markdown">我会先理解你的目标、输入内容和预期结果。</div></div>
      </div>
    </main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    // 只有提问 + 空的回答（思考不算回答正文）
    expect(raw!.turns[0]!.content).toBe('帮我想个方案');
    expect(raw!.turns[1]?.content ?? '').not.toContain('我会先理解');
  });

  it('思考块没有可识别类名时，也优先取更长的正文而不是思考开场白', async () => {
    // 兜底路径：两个 qk-markdown 兄弟，都没有 thinking 类名、没有固定 id
    document.body.innerHTML = `<main>
      <div class="chat-round" data-chat="chat-w-question">
        <div data-chat-question-wrap><div class="qk-md-paragraph">帮我分析这段日志</div></div>
        <div class="qk-markdown"><div class="qk-md-paragraph">我会先理解你的目标、输入内容和预期结果。</div></div>
        <div class="qk-markdown"><div class="qk-md-paragraph">日志里第 42 行是空指针，原因是 token 还没初始化就取了值，改法是把初始化提到循环之前。</div></div>
      </div>
    </main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw!.turns[1]!.content).toContain('空指针');
    expect(raw!.turns[0]!.content).toBe('帮我分析这段日志');
  });

  it('AI 生成的文件卡片落在提问后面，也归助手而不是「我」', async () => {
    document.body.innerHTML = `<main>${roundWithThinking({ cardInQuestion: true })}</main>`;
    const raw = await qianwen.parseConversation!(makeCtx(document));

    const user = raw!.turns[0]!;
    const assistant = raw!.turns[1]!;
    expect(user.attachments).toBeUndefined();
    expect(assistant.attachments?.map((a) => a.name)).toEqual(['修好的脚本.py']);
  });

  it('用户自己上传的文件仍归用户，不会被算到助手侧', async () => {
    document.body.innerHTML = `<main>
      <div class="chat-round" data-chat="chat-z-question">
        <div data-chat-question-wrap>
          <div class="qk-md-paragraph">看下这份代码</div>
          <div class="attach-card" data-file-name="my_code.py"><div class="name-xx">my_code.py</div></div>
        </div>
        <div class="qk-markdown" id="qk-markdown-react"><div class="qk-md-paragraph">看过了</div></div>
      </div>
    </main>`;

    const raw = await qianwen.parseConversation!(makeCtx(document));
    expect(raw!.turns[0]!.attachments?.map((a) => a.name)).toEqual(['my_code.py']);
    expect(raw!.turns[1]!.attachments).toBeUndefined();
  });
});

describe('千问 · react-window 虚拟列表', () => {
  it('向上翻屏把整段对话采全，顺序不倒', async () => {
    mountVirtualRounds(5, 2);
    const raw = await qianwen.parseConversation!(makeCtx(document));

    expect(raw?.turns).toHaveLength(10);
    const questions = raw!.turns.filter((t) => t.role === 'user').map((t) => t.content.trim());
    expect(questions).toHaveLength(5);
    // 每轮的提问都在，且不与回答错位
    for (const q of questions) expect(q).toMatch(/^第\d个问题/);
    expect(raw!.turns[0]!.role).toBe('user');
    expect(raw!.turns[0]!.content).toContain('第1个问题');
    expect(raw!.turns[1]!.role).toBe('assistant');
    // 最后一轮的提问确实是第 5 个，说明没有漏屏/错位
    expect(raw!.turns[8]!.content).toContain('第5个问题');
  });
});

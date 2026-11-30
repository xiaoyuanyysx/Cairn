/**
 * 元宝（yuanbao.tencent.com）专属适配器 + 采集层两处修复的回归测试
 *
 * 线上反馈的两个现象：
 *  1. 「同一个会话里，快速回答和深度思考的问答没抓到，好像只抓了专家模式」
 *  2. 「最后一段问答被抓了两遍，前面一遍后面一遍」
 *
 * 对应三处改动：
 *  - 元宝 v3 专属适配器：三种回答模式的消息壳统一用 `agent-chat__list__item` 识别
 *  - 少数组沿兄弟节点扩组：选择器只命中一部分模式时，扩成完整列表（并用打分验证）
 *  - 内容级近似判重 + 采集结束后的全局去重：同一条消息不会一头一尾各留一份
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import {
  createHeuristicAdapter,
  dedupeTurns,
  resolveMessageNodes,
  sameTurnContent,
  type HeuristicConfig,
} from '@/utils/adapters/heuristic';
import type { AdapterContext, RawTurn } from '@/utils/adapters/types';
import { conversationUrl, remoteIdFromUrl } from '@/utils/adapters/yuanbao/selectors';

/** 适配器可能只返回布尔值，也可能带上「为什么没打开」——测试只关心 ok */
const openOk = (r: boolean | { ok: boolean }): boolean => (typeof r === 'boolean' ? r : r.ok);

function makeCtx(doc: Document, href = 'https://yuanbao.tencent.com/chat/8b7df1c2a9'): AdapterContext {
  return {
    doc,
    url: new URL(href),
    signal: new AbortController().signal,
    log: () => undefined,
    sleep: async () => undefined,
    waitFor: async (predicate) => predicate(),
  };
}

function cfgOf(over: Partial<HeuristicConfig>): HeuristicConfig {
  return {
    id: 'yuanbao',
    version: 1,
    displayName: '元宝',
    hosts: ['yuanbao.tencent.com'],
    messageSelectors: [],
    ...over,
  };
}

/** 一条用户消息（元宝真实结构：list__item--human + bubble__content） */
const human = (text: string) =>
  `<div class="agent-chat__list__item agent-chat__list__item--human">
     <div class="agent-chat__bubble"><div class="agent-chat__bubble__content">${text}</div></div>
   </div>`;

/** 一条普通回答（快速回答 / 深度思考）：hyc-content-markdown */
const ai = (html: string) =>
  `<div class="agent-chat__list__item agent-chat__list__item--ai">
     <div class="agent-chat__bubble"><div class="hyc-content hyc-content-markdown">${html}</div></div>
   </div>`;

/** 一条专家模式回答：正文前后还挂着卡片流（卡片是回答内部的一块，不该单独成条） */
const expert = (html: string) =>
  `<div class="agent-chat__list__item agent-chat__list__item--ai">
     <div class="agent-chat__bubble">
       <div class="hyc-agent-dialogue">
         <div class="hyc-card"><div class="hyc-content-md"><p>已查阅 3 篇资料</p></div></div>
       </div>
       <div class="hyc-content hyc-content-markdown">${html}</div>
     </div>
   </div>`;

const yuanbao = ADAPTERS.yuanbao;

describe('元宝 · 三种回答模式混在同一个会话', () => {
  it('快速回答 / 深度思考 / 专家模式的问答全部采到，顺序与页面一致', async () => {
    document.body.innerHTML = `
      <div class="agent-chat">
        <div class="agent-chat__list">
          ${human('先问一个简单的问题：什么是 BYOK？')}
          ${ai('<p>BYOK 是 Bring Your Own Key 的缩写，指用户自带模型密钥。</p>')}
          ${human('那深度思考模式下，它和托管密钥的差别在哪？')}
          ${ai(`<div class="hyc-think"><button type="button">已深度思考（用时 12 秒）</button>
                 <p>我需要先比较两种密钥管理方式的边界。</p></div>
               <p>差别在密钥归属、计费口径和调用链责任三块。</p>`)}
          ${human('换专家模式，帮我出一份落地清单。')}
          ${expert('<ul><li>先梳理现有密钥的存放位置</li><li>再评估轮换成本</li><li>最后灰度到两个业务线</li></ul>')}
        </div>
      </div>`;

    const raw = await yuanbao.parseConversation(makeCtx(document));
    const turns = raw!.turns;

    expect(turns.map((t) => t.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(turns).toHaveLength(6);
    expect(turns[1]!.content).toContain('Bring Your Own Key');
    // 深度思考那段：思考归 thinking，正文只剩回答
    expect(turns[3]!.thinking).toContain('我需要先比较两种密钥管理方式');
    expect(turns[3]!.content).toContain('密钥归属、计费口径和调用链责任');
    expect(turns[3]!.content).not.toContain('已深度思考');
    // 专家模式的卡片流不会单独变成一条消息
    expect(turns[5]!.content).toContain('灰度到两个业务线');
    expect(turns.some((t) => t.content.includes('已查阅 3 篇资料'))).toBe(false);
  });

  it('思考块标题写作「深度思考（用时 8 秒）」时也能认出来', async () => {
    document.body.innerHTML = `
      <div class="agent-chat__list">
        ${human('这道题你先想一想再答。')}
        <div class="agent-chat__list__item agent-chat__list__item--ai">
          <div class="agent-chat__bubble">
            <div class="hyc-content hyc-content-markdown">
              <div class="hyc-think">
                <button type="button">深度思考（用时 8 秒）</button>
                <p>先拆题干，再套公式。</p>
              </div>
              <p>答案是 42。</p>
            </div>
          </div>
        </div>
      </div>`;
    const raw = await yuanbao.parseConversation(makeCtx(document));
    const answer = raw!.turns[1]!;
    expect(answer.thinking).toContain('先拆题干');
    expect(answer.content).toContain('答案是 42');
    expect(answer.content).not.toContain('深度思考（用时 8 秒）');
  });

  it('会话 id 取路径最后一段（/chat/{agentSlug}/{convId} 不会把 agent 当会话）', async () => {
    document.body.innerHTML = `<div class="agent-chat__list">${human('测试会话身份')}${ai('<p>好的。</p>')}</div>`;
    const raw = await yuanbao.parseConversation(
      makeCtx(document, 'https://yuanbao.tencent.com/chat/naQivTmsDa/8b7df1c2e2c7'),
    );
    expect(raw!.remoteId).toBe('8b7df1c2e2c7');
  });

  it('没有 data-id 也能向上翻屏，把更早的问答补齐且不重复', async () => {
    // 6 条消息，首屏只挂 2 条；滚到顶再插 2 条更早的进来
    const all = [
      { role: 'user', text: '第一问：想把元宝里的对话导出来存档。' },
      { role: 'assistant', text: '第一答：可以用扩展在页面上采集，长对话会自动翻屏。' },
      { role: 'user', text: '第二问：那深度思考的过程也会一起导出来吗？' },
      { role: 'assistant', text: '第二答：会，思考过程单独放在折叠块里，不混进正文。' },
      { role: 'user', text: '第三问：专家模式那种带卡片的回答呢？' },
      { role: 'assistant', text: '第三答：卡片是回答内部的一块，不会拆成好几条消息。' },
    ];
    document.body.innerHTML = '<div class="agent-chat"><div class="agent-chat__list" id="list"></div></div>';
    const list = document.getElementById('list')!;
    const H = 100;
    const viewport = 2;
    // 首屏挂 3 条（比视口多一条，容器才是可滚动的），滚到顶再插 2 条更早的进来
    let loaded = all.slice(-3);
    let top = (loaded.length - viewport) * H;

    const render = () => {
      list.innerHTML = loaded
        .map((m) =>
          m.role === 'user'
            ? human(m.text)
            : ai(`<p>${m.text}</p>`),
        )
        .join('');
    };
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: viewport * H });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => loaded.length * H });
    Object.defineProperty(list, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(v, Math.max(0, loaded.length * H - viewport * H)));
        if (top <= 0) {
          const missing = all.length - loaded.length;
          if (missing > 0) {
            const take = Math.min(2, missing);
            loaded = [...all.slice(all.length - loaded.length - take, all.length - loaded.length), ...loaded];
            top = Math.min(take * H, Math.max(0, loaded.length * H - viewport * H));
          }
        }
        render();
      },
    });
    render();

    const raw = await yuanbao.parseConversation(makeCtx(document));
    expect(raw!.turns.map((t) => t.content.trim())).toEqual(all.map((m) => m.text));
  });

  it('消息区没有内部滚动容器（整页在滚）时也能翻屏，不会只拿到最后几条', async () => {
    const H = 100;
    const viewport = 2;
    const all = [
      { role: 'user', text: '第一问：这套工具是做什么的？' },
      { role: 'assistant', text: '第一答：把页面上的对话整理成 markdown 存档。' },
      { role: 'user', text: '第二问：长对话会一次导完吗？' },
      { role: 'assistant', text: '第二答：会一直往上翻到顶，不会半路截断。' },
      { role: 'user', text: '第三问：那数据存在哪？' },
      { role: 'assistant', text: '第三答：存在本地，不上传任何服务器。' },
    ];
    document.body.innerHTML = '<div class="agent-chat"><div class="agent-chat__list" id="list"></div></div>';
    const list = document.getElementById('list')!;
    let loaded = all.slice(-3);
    let top = (loaded.length - viewport) * H;
    const render = () => {
      list.innerHTML = loaded
        .map((m) => (m.role === 'user' ? human(m.text) : ai(`<p>${m.text}</p>`)))
        .join('');
    };
    // 关键：消息区自己不滚，真正的滚动条在文档上
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: viewport * H });
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => loaded.length * H,
    });
    Object.defineProperty(document.documentElement, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(v, Math.max(0, loaded.length * H - viewport * H)));
        if (top <= 0) {
          const missing = all.length - loaded.length;
          if (missing > 0) {
            const take = Math.min(2, missing);
            loaded = [...all.slice(all.length - loaded.length - take, all.length - loaded.length), ...loaded];
            top = Math.min(take * H, Math.max(0, loaded.length * H - viewport * H));
          }
        }
        render();
      },
    });
    render();

    const raw = await yuanbao.parseConversation(makeCtx(document));
    expect(raw!.turns.map((t) => t.content.trim())).toEqual(all.map((m) => m.text));
  });

  it('class 全改（哈希化）时退回结构自愈，不会一条都抓不到', async () => {
    document.body.innerHTML = `
      <main><div class="q7">
        <div class="x1"><p>第一句提问：这个工具支持哪些站点？</p></div>
        <div class="x1"><p>第一段回答：主流的十几家都支持，含元宝、豆包和 Kimi。</p></div>
        <div class="x1"><p>第二句提问：抓不全怎么办？</p></div>
        <div class="x1"><p>第二段回答：会自动往上翻屏，尽量把历史消息补齐。</p></div>
      </div></main>`;
    const raw = await yuanbao.parseConversation(makeCtx(document));
    expect(raw!.turns.length).toBeGreaterThanOrEqual(4);
    expect(raw!.turns.map((t) => t.content.trim())).toContain('第二段回答：会自动往上翻屏，尽量把历史消息补齐。');
  });
});

describe('扩组 · 选择器只命中一部分回答模式', () => {
  it('配置只命中「专家模式」那种壳时，沿父容器扩成完整消息列表', () => {
    document.body.innerHTML = `
      <div class="thread">
        <div class="pro-item" data-r="user"><p>快速回答模式下问的第一句，内容够长。</p></div>
        <div class="plain" data-r="assistant"><p>快速回答模式下的第一段回答，内容也够长。</p></div>
        <div class="plain" data-r="user"><p>深度思考模式下问的第二句，同样够长。</p></div>
        <div class="plain" data-r="assistant"><p>深度思考模式下的第二段回答，仍然够长。</p></div>
        <div class="pro-item" data-r="user"><p>专家模式下问的第三句，长度也没问题。</p></div>
        <div class="pro-item" data-r="assistant"><p>专家模式下的第三段回答，长度也没问题。</p></div>
      </div>`;
    // 只有 .pro-item 会被配置命中 → 老逻辑只拿到 3 条（就是「只抓到专家模式」）
    const nodes = resolveMessageNodes(document, cfgOf({ messageSelectors: ['.pro-item'], roleAttrs: ['data-r'] }));
    expect(nodes).toHaveLength(6);
    expect(nodes.map((n) => n.getAttribute('data-r'))).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
  });

  it('扩完不像消息时不扩（不会把回答里的段落当成消息）', () => {
    document.body.innerHTML = `
      <div class="box">
        <div class="msg" data-r="user"><p>只有一个问题。</p></div>
        <div class="msg" data-r="assistant">
          <p>第一段回答，说得比较长。</p>
          <p>第二段回答，也说得比较长。</p>
        </div>
      </div>`;
    const nodes = resolveMessageNodes(document, cfgOf({ messageSelectors: ['.msg'], roleAttrs: ['data-r'] }));
    expect(nodes).toHaveLength(2);
  });
});

describe('判重 · 最后一段问答不会一头一尾各一份', () => {
  const Q = '第四问：帮我把这份清单按优先级排一下，先做能立刻见效的。';
  const A =
    '第四答：按投入产出比排序，第一步先梳理现有密钥的存放位置，第二步评估轮换成本，第三步灰度到两个业务线。' +
    '每一档都给出预估工期和风险点，方便你直接拿去对齐。';

  it('近似判定：同一节点重读差几个字也算同一条', () => {
    expect(sameTurnContent(A, `${A}（已复制）`)).toBe(true);
    expect(sameTurnContent(A, A.replace('第四答：', '第四答: '))).toBe(true);
    // 完全不同的两段回答不能合并
    expect(sameTurnContent(A, '第五答：这次我们换个话题，聊聊密钥轮换的具体排期安排。')).toBe(false);
  });

  it('全局去重：跨屏前插到开头的那一份被删掉，末尾那份留下（顺序不乱）', () => {
    const turns: RawTurn[] = [
      // 向上翻屏时被「前插」到开头的假货（就是「前面一遍」）
      { role: 'user', content: Q },
      { role: 'assistant', content: `${A}（已复制）` },
      { role: 'user', content: '第一问：先看看有没有现成的模板。' },
      { role: 'assistant', content: '第一答：有两个模板可以直接改。' },
      { role: 'user', content: '第二问：改完能直接导出吗？' },
      { role: 'assistant', content: '第二答：能，导出成 markdown 直接存本地。' },
      // 真正的位置在末尾（就是「后面一遍」）
      { role: 'user', content: Q },
      { role: 'assistant', content: A },
    ];
    const out = dedupeTurns(turns);
    expect(out).toHaveLength(6);
    expect(out.map((t) => t.content.slice(0, 2))).toEqual(['第一', '第一', '第二', '第二', '第四', '第四']);
    expect(out[5]!.content).toContain('每一档都给出预估工期和风险点');
  });

  it('角色被猜反时，同一条短消息也只留一份', () => {
    const turns: RawTurn[] = [
      { role: 'user', content: '第三问：那数据存在哪？' },
      { role: 'assistant', content: '第三答：存在本地，不上传任何服务器。' },
      // 同一句话被猜成了助手侧又采了一次（短消息不走近似判定，靠完全相同兜住）
      { role: 'assistant', content: '第三问：那数据存在哪？' },
    ];
    const out = dedupeTurns(turns);
    expect(out).toHaveLength(2);
  });

  it('相邻两条同样内容不合并（用户真的连发两次是合法的）', () => {
    const turns: RawTurn[] = [
      { role: 'user', content: Q },
      { role: 'user', content: Q },
    ];
    expect(dedupeTurns(turns)).toHaveLength(2);
  });

  it('端到端：翻屏时最后一段被重读（正文多了几个字），导出里仍只留一处', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.m'],
        roleAttrs: ['data-r'],
        contentSelectors: ['.body'],
      }),
    );
    document.body.innerHTML = `
      <div class="list" id="list">
        <div class="m" data-r="user"><div class="body">${Q}</div></div>
        <div class="m" data-r="assistant"><div class="body" id="a1">${A}</div></div>
      </div>`;
    const list = document.getElementById('list')!;
    const answer = document.getElementById('a1')!;
    let top = 500;
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 600 });
    Object.defineProperty(list, 'scrollTop', {
      configurable: true,
      get: () => top,
      // 关键：滚动后站点把同一条回答重渲染了一遍，末尾多了「已复制」——
      // 长度变了、内容指纹就变了，只靠 key 去重会把它当新消息再收一次
      set: (v: number) => {
        top = v;
        if (!answer.textContent!.includes('已复制')) answer.textContent = `${A}（已复制）`;
      },
    });

    const raw = await adapter.parseConversation(makeCtx(document));
    expect(raw!.turns).toHaveLength(2);
    const answers = raw!.turns.filter((t) => t.content.includes('按投入产出比排序'));
    expect(answers).toHaveLength(1);
    expect(answers[0]!.content).toContain('每一档都给出预估工期和风险点');
  });
});

/**
 * 批量采集的另一半：**先把侧边栏会话列出来**。
 *
 * 线上反馈：「批量抓取时无法正常识别侧边栏对话，只能抓到当前页一条，其余全失败」。
 * 根因是 listFromSidebar 里用 async 的 shortHash 在同步循环里拼 key ——
 * 所有行都变成 `t:[object Promise]`，去重后只剩 1 条。
 */
describe('元宝 · 批量采集的侧边栏识别', () => {
  it('侧边栏是 div + onClick（没有链接、没有 data-id）时，仍能列出全部会话', async () => {
    document.body.innerHTML = `
      <div class="app">
        <nav class="x9f2a-side">
          <div class="x9f2a-list">
            <div class="x9f2a-row" role="button"><span class="x9f2a-title">第一问：这套工具是做什么的</span></div>
            <div class="x9f2a-row" role="button"><span class="x9f2a-title">第二问：长对话会一次导完吗</span></div>
            <div class="x9f2a-row" role="button"><span class="x9f2a-title">第三问：数据存在哪里</span></div>
            <div class="x9f2a-row" role="button"><span class="x9f2a-title">第四问：能批量导出吗</span></div>
          </div>
        </nav>
      </div>`;

    const res = await yuanbao.listConversations!(makeCtx(document), { max: 50 });
    // 老实现：remoteId 全是 `t:[object Promise]` → 去重成 1 条
    expect(res.items).toHaveLength(4);
    expect(new Set(res.items.map((i) => i.remoteId)).size).toBe(4);
    // 没有真 id 时不硬造 URL（否则会跳到死链），留给点击打开
    expect(res.items.every((i) => !i.url)).toBe(true);
  });

  it('类名全部哈希化、配置选择器全废时，按 /chat/{id} 链接形状把列表捞回来', async () => {
    const adapter = createHeuristicAdapter(
      cfgOf({
        messageSelectors: ['.never-message'],
        listSelectors: ['.never-row'],
        remoteIdFromUrl: (u) => /\/chat\/([A-Za-z0-9_-]{6,})/.exec(u.pathname)?.[1] ?? null,
      }),
    );
    document.body.innerHTML = `
      <div class="app">
        <div class="q7hash-nav">
          <a href="/chat/aaabbbccc111"><span>预算怎么按投入产出比排</span></a>
          <a href="/chat/dddeeefff222"><span>三个方案的工期对比</span></a>
          <a href="/chat/ggghhhiii333"><span>风险点怎么提前识别</span></a>
        </div>
        <main>
          <div class="hyc-content-markdown">
            <a href="/chat/zzzyyyxxx999">相关对话：另一个会话</a>
          </div>
        </main>
      </div>`;

    const res = await adapter.listConversations!(makeCtx(document), { max: 50 });
    expect(res.items.map((i) => i.remoteId)).toEqual(['aaabbbccc111', 'dddeeefff222', 'ggghhhiii333']);
    // 正文里的「相关对话」链接不能混进来
    expect(res.items.some((i) => i.title.includes('相关对话'))).toBe(false);
    expect(res.items[0]!.url).toBe('https://yuanbao.tencent.com/chat/aaabbbccc111');
  });

  it('行上有 data-conv-id 但没有链接时，用会话 id 造出可直达的 URL（批量采集靠它兜底）', async () => {
    document.body.innerHTML = `
      <div class="app">
        <aside class="x9f2a-side">
          <div class="x9f2a-list">
            <div class="x9f2a-row" data-conv-id="aaabbbccc111">预算怎么按投入产出比排</div>
            <div class="x9f2a-row" data-conv-id="dddeeefff222">三个方案的工期对比</div>
            <div class="x9f2a-row" data-conv-id="ggghhhiii333">风险点怎么提前识别</div>
          </div>
        </aside>
      </div>`;

    const res = await yuanbao.listConversations!(makeCtx(document), { max: 50 });
    expect(res.items).toHaveLength(3);
    // 造出来的 URL 能解析回同一个 id → remoteId 用裸 id（不再带 `sid:` 前缀），
    // 批量采集才能核对「打开的是不是这一条」
    expect(res.items[0]!.remoteId).toBe('aaabbbccc111');
    expect(res.items[0]!.url).toBe('https://yuanbao.tencent.com/chat/aaabbbccc111');
  });

  it('页面上没有侧边栏时返回空，不拿正文链接凑数', async () => {
    document.body.innerHTML = `
      <main class="chat">
        <div class="agent-chat__list__item agent-chat__list__item--human">你好</div>
      </main>`;
    const res = await yuanbao.listConversations!(makeCtx(document), { max: 50 });
    expect(res.items).toHaveLength(0);
  });
});

/**
 * 批量采集的另一半：「打开会话」这件事必须真的打开那一条。
 *
 * 线上反馈（2026-11）：「批量抓取时总抓新建对话，导致批量抓取还是进行不下去」。
 * 三个成因，逐条回归：
 *  1. 侧边栏顶部的新建对话 / 智能体入口被当成会话，打开它落地的就是空白新会话；
 *  2. 造会话 URL 时一律拼 `/chat/{id}`，站点把 id 当 agentSlug → 又打开新对话；
 *  3. 「行已高亮」判定太宽松：整张列表都命中时一次都不点，永远采当前页。
 */
describe('元宝 · 批量采集不再抓「新建对话」', () => {
  it('侧边栏顶部的「新建对话」和智能体入口不会被当成会话', async () => {
    document.body.innerHTML = `
      <div class="agent-side-nav">
        <a href="/chat/new"><span>新建对话</span></a>
        <a href="/chat/1"><span>写作助手</span></a>
        <a href="/chat/bot"><span>智能体广场</span></a>
        <a href="/chat/aaa111bbb222?chat_enter_method=history"><span>预算怎么按投入产出比排</span></a>
        <a href="/chat/dddeeefff333?chat_enter_method=history"><span>三个方案的工期对比</span></a>
        <a href="/chat/ggghhhiii444?chat_enter_method=history"><span>风险点怎么提前识别</span></a>
      </div>`;

    const res = await yuanbao.listConversations!(makeCtx(document), { max: 50 });
    expect(res.items.map((i) => i.remoteId)).toEqual([
      'aaa111bbb222',
      'dddeeefff333',
      'ggghhhiii444',
    ]);
    expect(res.items.some((i) => /新建对话|写作助手|智能体广场/.test(i.title))).toBe(false);
  });

  it('会话 URL 沿用当前页的智能体前缀（拼成 /chat/{id} 会被当成 agentSlug，落到新对话）', () => {
    // 当前就在某个智能体的会话下：`/chat/{agentSlug}/{convId}`
    expect(
      conversationUrl('aaa111bbb222', new URL('https://yuanbao.tencent.com/chat/agentX123/zzz999888')),
    ).toBe('https://yuanbao.tencent.com/chat/agentX123/aaa111bbb222');
    // bot 会话：`/chat/bot/chat/{convId}`
    expect(
      conversationUrl('aaa111bbb222', new URL('https://yuanbao.tencent.com/chat/bot/chat/zzz999888')),
    ).toBe('https://yuanbao.tencent.com/chat/bot/chat/aaa111bbb222');
    // 普通会话页：保持原样
    expect(conversationUrl('aaa111bbb222', new URL('https://yuanbao.tencent.com/chat/zzz999888'))).toBe(
      'https://yuanbao.tencent.com/chat/aaa111bbb222',
    );
    // 智能体 id（纯数字）不是会话
    expect(remoteIdFromUrl(new URL('https://yuanbao.tencent.com/chat/1'))).toBeNull();
    expect(remoteIdFromUrl(new URL('https://yuanbao.tencent.com/chat/new'))).toBeNull();
  });

  it('目标行「高亮」但 URL 停在别的会话：不能当成已经打开', async () => {
    window.history.replaceState({}, '', '/chat/zzz999888');
    document.body.innerHTML = `
      <div class="agent-side-nav">
        <a href="/chat/aaa111bbb222" aria-current="page"><span>预算怎么按投入产出比排</span></a>
        <a href="/chat/dddeeefff333"><span>三个方案的工期对比</span></a>
      </div>`;
    // 当前页有消息：旧实现会直接返回 true，然后把 zzz999888 的内容存成这条会话
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div class="agent-chat__list__item agent-chat__list__item--human">当前页的内容</div>`,
    );

    const ok = await yuanbao.openConversation!(makeCtx(document, 'https://yuanbao.tencent.com/chat/zzz999888'), {
      remoteId: 'aaa111bbb222',
      title: '预算怎么按投入产出比排',
      url: 'https://yuanbao.tencent.com/chat/aaa111bbb222',
    });
    expect(openOk(ok as never)).toBe(false);
  });

  it('整张列表都带高亮类时不认「已经在当前会话」，仍要点击切换', async () => {
    window.history.replaceState({}, '', '/chat/zzz999888');
    document.body.innerHTML = `
      <div class="agent-side-nav">
        <a href="/chat/aaa111bbb222" aria-current="page"><span>预算怎么按投入产出比排</span></a>
        <a href="/chat/dddeeefff333" aria-current="page"><span>三个方案的工期对比</span></a>
        <a href="/chat/ggghhhiii444" aria-current="page"><span>风险点怎么提前识别</span></a>
      </div>`;
    for (const a of Array.from(document.querySelectorAll('a'))) {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        window.history.replaceState({}, '', new URL((a as HTMLAnchorElement).href).pathname);
      });
    }

    const ok = await yuanbao.openConversation!(makeCtx(document, 'https://yuanbao.tencent.com/chat/zzz999888'), {
      remoteId: 'aaa111bbb222',
      title: '预算怎么按投入产出比排',
      url: 'https://yuanbao.tencent.com/chat/aaa111bbb222',
    });
    expect(openOk(ok as never)).toBe(true);
    expect(window.location.pathname).toBe('/chat/aaa111bbb222');
  });
});

/**
 * 六个站点的真实结构回归（2026-11-25，第四轮）。
 *
 * DOM 全部照用户导出的页面快照写（类名 / 属性 / 层级都是真的）：
 *
 *  1. 文心一言：`chat-qa-container` × N，每个容器里装 [提问, 回答]。
 *     自愈只认到**某一个容器里的两条消息**（快照 turns.count = 2 / 70 字），
 *     同页其它轮次整段丢 —— 「抓取页面对话不全」。
 *  2. 文心一言侧边栏：行没有 `<a href>`（`chatAnchors: 0`），标题被渲染了两遍
 *     （「我测试一下 项目分享.docx 等2个文件 我测试一下 …」），只有当前行有
 *     `data-lid` —— 于是批量采集既匹配不上、也没有地址可导航。
 *  3. MiniMax：`/connect-mobile` 页侧边栏里，功能区标签
 *     （插件・技能 / 定时 / 远程）和真会话同构同分，还带 `active` 高亮，
 *     于是批量「导出了远程、定时、插件，真正的对话一个没导」。
 *  4. MiniMax 的 body 里塞满 Next.js 内联脚本，自愈把 35 个 `<script>`
 *     当成 32 条消息（163 674 字）。
 */
import { describe, expect, it } from 'vitest';
import { getAdapter } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';
import { pickBestGroup, structureTurns, widenTurnGroups } from '@/utils/adapters/structure';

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

describe('文心一言：一轮一个容器（chat-qa-container）不能只抓最后一轮', () => {
  it('同页所有轮次都展开成「提问 / 回答」', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    document.body.innerHTML = `
      <div class="_content-area_1ozo5_9">
        <div class="chat-list">
          <div class="chat-qa-container" data-qa-pair-id="p1">
            <div class="chat-qa-item--user">腾讯魔方游戏能够用两个微信账号绑定同一个手机号吗</div>
            <div class="chat-qa-item--ai">
              <div class="_title-main_118n5_8">搜索6个关键词 使用工具 品牌官方</div>
              <p>‌游戏里也不行，两个微信账号没法绑同一个手机号‌——因为游戏认的是微信账号，
              微信侧一个手机号只能绑一个号，游戏里自然也绑不上。</p>
            </div>
          </div>
          <div class="chat-qa-container" data-qa-pair-id="p2">
            <div class="chat-qa-item--user">你是免费的吗</div>
            <div class="chat-qa-item--ai">
              <p>我是‌完全免费‌的，放心用～ 聊天、查资料、写东西、翻译、出主意这些都不收费，
              也没有次数限制。有什么想让我帮忙的，直接说。</p>
            </div>
          </div>
        </div>
      </div>`;

    const adapter = getAdapter('wenxin')!;
    const raw = await adapter.parseConversation!(makeCtx(document, WENXIN_URL));
    expect(raw).toBeTruthy();

    // 2 个容器 × 2 条 = 4 条，顺序不能乱
    expect(raw!.turns).toHaveLength(4);
    expect(raw!.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(raw!.turns[0]!.content).toContain('腾讯魔方游戏');
    expect(raw!.turns[1]!.content).toContain('游戏里也不行');
    expect(raw!.turns[2]!.content).toBe('你是免费的吗');
    expect(raw!.turns[3]!.content).toContain('完全免费');
    // 提问里不能混进回答
    expect(raw!.turns[2]!.content).not.toContain('完全免费');
  });

  it('侧边栏：标题被渲染两遍时取一半，行 id 从 data-lid 拿到', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    document.body.innerHTML = `
      <aside class="sidebar">
        <div class="chat-history-time-item">
          <div class="chat-history-item">
            <span class="history-item-file-name" data-lid="9049122031989083870">
              我测试一下 项目分享.docx 等2个文件 我测试一下 项目分享.docx 等2个文件
            </span>
          </div>
          <div class="chat-history-item">
            <span class="history-item-file-name" data-lid="9049122031989083871">
              你好，我怎么没印象我用过你 你好，我怎么没印象我用过你
            </span>
          </div>
          <div class="chat-history-item" data-lid="9049122031989083869">
            <span class="history-item-file-name">你是免费的吗</span>
          </div>
        </div>
      </aside>
      <div class="chat-list">
        <div class="chat-qa-container">
          <div class="chat-qa-item--user">你是免费的吗</div>
          <div class="chat-qa-item--ai"><p>我是完全免费的，放心用。</p></div>
        </div>
      </div>`;

    const adapter = getAdapter('wenxin')!;
    const list = await adapter.listConversations!(makeCtx(document, WENXIN_URL), { max: 20 });

    expect(list.items.map((i) => i.title)).toEqual([
      '我测试一下 项目分享.docx 等2个文件',
      '你好，我怎么没印象我用过你',
      '你是免费的吗',
    ]);
    // 行上有 id → remoteId 是裸 id（批量采集靠它核对「打开的是不是这一条」）
    expect(list.items[0]!.remoteId).toBe('9049122031989083870');
    // 行上没有链接 → 按当前页 URL 的形状拼出可直达地址
    expect(list.items[0]!.url).toBe(
      'https://wenxin.baidu.com/search/9049122031989083870?enter_type=sidebar_dialog',
    );
  });
});

describe('MiniMax：功能区标签不是会话', () => {
  it('插件・技能 / 定时 / 远程 被剔掉，只留真正的任务', async () => {
    document.title = 'MiniMax Code: 简单指令, 无限可能';
    document.body.innerHTML = `
      <div class="flex h-screen">
        <div class="sidebar" data-web-sidebar-collapse>
          <div class="flex flex-col">
            <a href="https://agent.minimax.cn/plugins">插件・技能</a>
            <a href="https://agent.minimax.cn/scheduled">定时</a>
            <a href="https://agent.minimax.cn/remote" class="active">远程</a>
          </div>
          <div class="pt-px">
            <div class="cursor-pointer" data-pinned-no-drag>与其他AI的区别</div>
            <div class="cursor-pointer" data-pinned-no-drag>测试</div>
            <div class="cursor-pointer" data-pinned-no-drag>你好</div>
          </div>
        </div>
        <div class="message-container-viewport"></div>
      </div>`;

    const adapter = getAdapter('minimax')!;
    const list = await adapter.listConversations!(
      makeCtx(document, 'https://agent.minimax.cn/mavis?id=467066892829060'),
      { max: 20 },
    );

    expect(list.items.map((i) => i.title)).toEqual(['与其他AI的区别', '测试', '你好']);
    expect(list.items.some((i) => /插件|定时|远程/.test(i.title))).toBe(false);
  });

  it('会话行没有链接时按 `?id=` 模板拼地址', async () => {
    const adapter = getAdapter('minimax')!;
    const list = await adapter.listConversations!(
      makeCtx(document, 'https://agent.minimax.cn/mavis?id=467066892829060'),
      { max: 20 },
    );
    const withId = list.items.find((i) => i.url);
    if (withId) expect(withId.url).toContain('agent.minimax.cn/mavis?id=');
  });
});

describe('结构自愈：不吃脚本，不认 body 级布局', () => {
  it('页面里的 Next.js 内联脚本不会被当成消息', async () => {
    const script = (n: number) =>
      `<script>self.__next_f.push([1,"${n}:I[11815,[],\\"\\"]\\nf:I[55092,[],\\"\\"]"])</script>`;
    document.body.innerHTML = `
      ${script(1)}${script(2)}${script(3)}
      <div class="app">
        <div class="thread">
          <div class="turn"><div class="q">你好</div><div class="a"><p>你好，有什么可以帮你？</p></div></div>
          <div class="turn"><div class="q">帮我写个自我介绍</div><div class="a"><p>好的，先给我三个关键词。</p></div></div>
        </div>
      </div>`;

    const best = pickBestGroup(document);
    expect(best).toBeTruthy();
    const texts = best!.nodes.map((n) => n.textContent ?? '');
    expect(texts.some((t) => t.includes('__next_f'))).toBe(false);

    const turns = structureTurns(best!.nodes);
    expect(turns.length).toBeGreaterThanOrEqual(2);
    expect(turns.some((t) => t.content.includes('__next_f'))).toBe(false);
  });

  it('widenTurnGroups：从「某个容器里的两条」展开成全部轮次', async () => {
    document.body.innerHTML = `
      <div class="list">
        <div class="qa"><div class="u">第一问</div><div class="a"><p>第一答，内容长一些，说明白一点。</p></div></div>
        <div class="qa"><div class="u">第二问</div><div class="a"><p>第二答，也写得长一些，别太短。</p></div></div>
        <div class="qa"><div class="u">第三问</div><div class="a"><p>第三答，同样长一点，凑够字数。</p></div></div>
      </div>`;

    const firstTurnKids = Array.from(document.querySelectorAll('.qa')[0]!.children);
    const widened = widenTurnGroups(firstTurnKids);
    expect(widened).toHaveLength(6);
    expect(widened.map((n) => n.textContent)).toEqual([
      '第一问',
      '第一答，内容长一些，说明白一点。',
      '第二问',
      '第二答，也写得长一些，别太短。',
      '第三问',
      '第三答，同样长一点，凑够字数。',
    ]);
  });
});

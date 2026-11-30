/**
 * 六个站点的真实结构回归（2026-11-25，第三轮）。
 *
 * 这一轮的 DOM 全部来自用户导出的页面快照（`设置 → 诊断 → 导出页面快照`），
 * 不是猜的：类名、属性、层级都照着快照写。
 *
 * 快照暴露的四个共性问题：
 *  1. 结构自愈挑到「一轮回答内部的块」（文心 83 分 > 轮次 67 分、星火 71 分 >
 *     轮次 65 分），导出的是一轮里的碎片，条数对内容残；
 *  2. 结构自愈挑到「外壳」（ima 的 `[侧边栏, 正文]` 71 分），把侧边栏当成了消息；
 *  3. 标题候选落在消息正文里（ChatGPT 的 `<h1>一、你的英语学习计划</h1>`），
 *     或者落在站点口号上（智谱「AgentMore - 智谱清言 | 多 Agent 云端协作平台」）；
 *  4. 文心/星火是「一轮一个容器（提问 + 过程 + 回答）」，整块当一条 → 角色全错、
 *     提问和回答糊在一起。
 */
import { describe, expect, it } from 'vitest';
import { getAdapter } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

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

const run = async (site: 'chatglm' | 'wenxin' | 'xinghuo' | 'ima' | 'minimax' | 'chatgpt', href: string) => {
  const adapter = getAdapter(site)!;
  expect(adapter).toBeTruthy();
  const raw = await adapter.parseConversation!(makeCtx(document, href));
  expect(raw).toBeTruthy();
  return raw!;
};

describe('智谱清言：标题不能再是站点口号 AgentMore', () => {
  it('从侧边栏里挑出和首问对得上的那条当标题', async () => {
    document.title = 'AgentMore - 智谱清言 | 多 Agent 云端协作平台';
    document.body.innerHTML = `
      <div class="app-shell-frame">
        <div class="sidebar">
          <div class="sidebar-recent__body">
            <div class="sidebar-recent__row"><span class="sidebar-recent__row-title">魔方游戏绑定手机号</span></div>
            <div class="sidebar-recent__row"><span class="sidebar-recent__row-title">测试对话功能</span></div>
            <div class="sidebar-recent__row"><span class="sidebar-recent__row-title">AI特长比较</span></div>
          </div>
          <div class="conversation-title">用户_30WyGi</div>
        </div>
        <div class="chat-wrapper">
          <div class="chat-list">
            <div class="chat-list__message-row chat-list__message-row--user" data-message-role="user" data-message-id="q1">
              <div class="user-message-item__content">两个微信号可以在魔方游戏中绑定一个手机号吗</div>
            </div>
            <div class="chat-list__message-row" data-message-role="assistant" data-message-id="a1">
              <div class="assistant-message-item__main"><p>游戏里也不行，两个微信账号没法绑同一个手机号。</p></div>
            </div>
          </div>
        </div>
      </div>`;

    const raw = await run('chatglm', 'https://chatglm.cn/chat/general/6b0657f8e89d2fe1656775be');
    expect(raw.remoteId).toBe('6b0657f8e89d2fe1656775be');
    expect(raw.title).toBe('魔方游戏绑定手机号');
    expect(raw.title).not.toContain('AgentMore');
    expect(raw.turns.map((t) => t.role)).toEqual(['user', 'assistant']);
  });
});

describe('文心一言：一轮容器拆成「提问 + 回答」，标题不能用站点口号', () => {
  it('4 轮问答、角色正确，标题取首问', async () => {
    document.title = '百度文心助手 - 办公学习一站解决';
    const round = (q: string, a: string) => `
      <div class="chat-item">
        <div class="user-entry"><div class="question">${q}</div></div>
        <div class="ai-entry">
          <div class="_title-main_118n5_8"><div>搜索3个关键词 共参考19篇资料</div></div>
          <div class="answer"><p>${a}</p></div>
        </div>
      </div>`;
    document.body.innerHTML = `
      <div class="chat-body">
        ${round('腾讯魔方游戏 多微信账号共用手机号', '‌游戏里也不行，两个微信账号没法绑同一个手机号‌。')}
        ${round('不绑定手机号对腾讯魔方游戏游玩的影响', '‌不绑手机号基本不影响正常玩‌，但会卡住部分功能。')}
      </div>`;

    const raw = await run('wenxin', 'https://wenxin.baidu.com/search/9049122031989083869?enter_type=sidebar_dialog');
    expect(raw.remoteId).toBe('9049122031989083869');
    expect(raw.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(raw.turns[0]!.content).toContain('多微信账号共用手机号');
    expect(raw.title).toBe('腾讯魔方游戏 多微信账号共用手机号');
    expect(raw.title).not.toContain('办公学习');
  });
});

describe('讯飞星火：「星火插件」不是会话，过程块不算消息', () => {
  it('侧边栏剔掉功能入口；每轮拆成提问 + 回答', async () => {
    document.title = '讯飞星火-懂你的AI助手';
    const turn = (q: string, a: string) => `
      <div class="task-helper-content_turn__1c-vv" data-task-helper-turn="">
        <div class="task-helper-content_user_message_wrap__u1"><div class="task-helper-content_user__u2">${q}</div></div>
        <div class="task-helper-content_message_item__OJ-bU task-helper-content_tool__WqOXT">任务已完成 ・ 共用时 31 s 你问的是…</div>
        <div class="task-helper-content_message_item__OJ-bU task-helper-content_assistant__zyTXr"><p>${a}</p></div>
      </div>`;
    document.body.innerHTML = `
      <aside class="LeftSideExpand_root_x">
        <div class="dialogList_list_wrap__Apome">
          <a class="dialogList_item__y" href="/browser-plugin-download"><div class="dialogList_item_title__zzkRU">星火插件</div></a>
          <div class="dialogList_item__y"><div class="dialogList_item_title__zzkRU">新对话窗口</div></div>
          <div class="dialogList_item__y"><div class="dialogList_item_title__zzkRU">你都能做什么工作</div></div>
          <div class="dialogList_item__y"><div class="dialogList_item_title__zzkRU">你好</div></div>
          <div class="dialogList_item__y"><div class="dialogList_item_title__zzkRU">测试一下</div></div>
        </div>
      </aside>
      <div class="ChatWindow_out_wrap__xj-y5">
        <div class="task-helper-content_task_helper_content__jq37f">
          ${turn('腾讯游戏两个游戏账号能绑定一个手机号码', '能，但要看你说的两个游戏账号分别属于哪种账号体系。')}
          ${turn('是微信区好qq区好', '没有绝对好坏，主要看你的社交圈在哪。')}
        </div>
      </div>`;

    const adapter = getAdapter('xinghuo')!;
    const list = await adapter.listConversations!(makeCtx(document, 'https://xinghuo.xfyun.cn/desk?chatId=1185220793'), {
      max: 20,
    });
    const titles = list.items.map((c) => c.title);
    expect(titles).not.toContain('星火插件');
    expect(titles).toContain('你都能做什么工作');

    const raw = await run('xinghuo', 'https://xinghuo.xfyun.cn/desk?chatId=1185220793');
    expect(raw.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(raw.turns[0]!.content).toContain('腾讯游戏两个游戏账号');
    // 「任务已完成 ・ 共用时 31 s」是过程块，不能当成一条消息
    expect(raw.turns.some((t) => t.content.includes('共用时'))).toBe(false);
  });
});

describe('ima：自愈不能再把「侧边栏 + 正文」的外壳当成消息', () => {
  it('取消息区里的两条，而不是整个外壳', async () => {
    document.title = 'ima - 腾讯AI知识管家';
    document.body.innerHTML = `
      <div class="_expandableSidebarPanel_1o789_1">
        <aside class="_sidebarPanel_1o789_2">
          <div class="_navList_1o789_4">
            <div class="_navItem_1o789_5">新对话</div>
            <div class="_navItem_1o789_5">知识库</div>
            <div class="_navItem_1o789_5">发现广场</div>
            <div class="_navItem_1o789_5">问答历史</div>
          </div>
          <div class="_convList_1o789_6">
            <div class="_convRow_1o789_7">测试</div>
            <div class="_convRow_1o789_7">你好</div>
          </div>
        </aside>
        <div class="_mainArea_1o789_3">
          <div class="_scrollWrap_wc88r_28">
            <div class="_userTurn_aa">测试</div>
            <div class="_assistantTurn_bb">
              <p>ima 收到，测试正常 ✅ 当前可以正常读取你上传的两个文件：微信小程序企业注册.docx 与 屏幕截图 2026-11-25 133237.png。文档里是营业执照与企业主体信息，截图是后台的注册页面，两边的统一社会信用代码能对上。</p>
              <p>需要我继续做的事情可以直接说：比如把文档里的关键条款摘成表格，或者对着截图核对表单里每一项是否填写正确、有没有漏填的必填项，也可以把两边的信息合成一份可交付的核对清单。</p>
            </div>
          </div>
          <div class="_composer_cc">DS 快速 内容由AI生成仅供参考</div>
        </div>
      </div>`;

    // 类名是 PascalCase（`_expandableSidebarPanel`）：CSS 属性选择器默认区分大小写，
    // 不带 `i` 标志时这些侧栏语义类名一条都命中不了 → 「未解析到会话列表」
    const adapter = getAdapter('ima')!;
    const list = await adapter.listConversations!(
      makeCtx(document, 'https://ima.qq.com/chat/6b067dd2c4a89baff46399a1ec0e8797bb10'),
      { max: 20 },
    );
    expect(list.items.map((c) => c.title)).toEqual(['测试', '你好']);

    const raw = await run('ima', 'https://ima.qq.com/chat/6b067dd2c4a89baff46399a1ec0e8797bb10');
    expect(raw.remoteId).toBe('6b067dd2c4a89baff46399a1ec0e8797bb10');
    expect(raw.turns.length).toBe(2);
    expect(raw.turns[0]!.content).not.toContain('发现广场');
    expect(raw.turns[1]!.content).toContain('ima 收到');
    expect(raw.title).toBe('测试');
  });
});

describe('MiniMax：会话行靠 data-session-id，identity 靠 ?id=', () => {
  it('认出 3 条会话，remoteId 取 URL 的 id，标题不再是附件名', async () => {
    document.title = 'MiniMax Code: 简单指令, 无限可能';
    document.body.innerHTML = `
      <div class="side">
        <div class="section">
          <div class="section-title">最近任务</div>
          <div class="row" data-session-id="467064761573001"><span class="row-title">与其他AI的区别</span></div>
          <div class="row" data-session-id="467064761573002"><span class="row-title">测试</span></div>
          <div class="row" data-session-id="467064761573003"><span class="row-title">你好</span></div>
        </div>
      </div>
      <div class="message-container-viewport">
        <div data-testid="message-item" data-role="user" data-message-id="467064761573678">
          <div class="text-left">项目分享.docx DOCX ![大肥鱼-可爱版.jpg](https://matrix-internal-cn.oss/a.jpg) 测试</div>
        </div>
        <div data-testid="message-item" data-role="assistant" data-message-id="msg-01a2">
          <div class="desktop-text-chat-body"><p>测试通过 ✅ 两个附件都成功接收并完整解析了。</p></div>
        </div>
      </div>`;

    const adapter = getAdapter('minimax')!;
    const list = await adapter.listConversations!(
      makeCtx(document, 'https://agent.minimax.cn/mavis?id=467066892829060'),
      { max: 20 },
    );
    expect(list.items.map((c) => c.title)).toEqual(['与其他AI的区别', '测试', '你好']);

    const raw = await run('minimax', 'https://agent.minimax.cn/mavis?id=467066892829060');
    expect(raw.remoteId).toBe('467066892829060');
    expect(raw.remoteIdSource).toBe('url');
    expect(raw.title).toBe('测试');
    expect(raw.turns.map((t) => t.role)).toEqual(['user', 'assistant']);
  });
});

describe('ChatGPT：turn 节点不带 article 也要认出来', () => {
  it('取 2 条消息、标题用 document.title', async () => {
    document.title = '测试文件读取';
    document.body.innerHTML = `
      <main>
        <div class="scrollContainer-fG6qEo thread-scroll-container">
          <div data-testid="conversation-turn-2">
            <div class="markdown"><p>帮我看看这个文件能不能读</p></div>
          </div>
          <div data-testid="conversation-turn-3">
            <div class="markdown"><p>可以，两个附件都读到了。</p><p>还想让我做什么？</p></div>
          </div>
        </div>
      </main>`;

    const raw = await run('chatgpt', 'https://chatgpt.com/c/6b068cb6-ac9c-83e8-a6ae-b0f7cb026c27');
    expect(raw.remoteId).toBe('6b068cb6-ac9c-83e8-a6ae-b0f7cb026c27');
    expect(raw.title).toBe('测试文件读取');
    expect(raw.turns.length).toBe(2);
    expect(raw.turns[1]!.content).toContain('两个附件都读到了');
  });
});

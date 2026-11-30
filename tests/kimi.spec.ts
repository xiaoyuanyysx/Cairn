/**
 * Kimi 适配器回归（2026-11 线上 DOM，kimi.com）
 *
 * 结构要点（从线上 DOM 抄回来，去掉哈希 data-v 与 SVG path）：
 *  - 侧边栏：`li > div.next-sidebar-history-item > a.next-sidebar-history-item__link[href="/chat/{uuid}?chat_enter_method=history"]`，
 *    标题 `span.next-sidebar-history-item__title`，当前会话 `aria-current="page"`
 *  - 消息：`div.chat-content-item.chat-content-item-user|assistant` + `data-archer-id`
 *  - 正文：`div.segment-content-box`（两侧同一套）
 *  - 思考：助手回答里第一段 markdown 在 `.toolcall-flow` 内部（思考），
 *    **不能**按 `[class*="markdown"]` 取第一个，否则导出的「回答」其实是思考过程
 *  - 附件：`img.image-main`（src 带 `?filename=`）+ `.file-card-container`（文件名在
 *    `.file-card-info-name`，格式在 `.file-ext`）
 */
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '@/utils/adapters/registry';
import type { AdapterContext } from '@/utils/adapters/types';

const kimi = ADAPTERS.kimi;
const CHAT_ID = '1a20d238-6e82-86c3-8000-096dd042992c';

function makeCtx(doc: Document, href = `https://www.kimi.com/chat/${CHAT_ID}`): AdapterContext {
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
<aside>
  <ul>
    <li>
      <div class="next-sidebar-history-item is-active">
        <a href="/chat/${CHAT_ID}?chat_enter_method=history" class="next-sidebar-history-item__link" aria-current="page">
          <div class="next-sidebar-history-item__main"><span class="next-sidebar-history-item__title">测试与收费询问</span></div>
        </a>
        <div class="next-sidebar-history-item__action">
          <button type="button" class="next-sidebar-history-item__more" aria-label="更多">…</button>
        </div>
      </div>
    </li>
    <li>
      <div class="next-sidebar-history-item">
        <a href="/chat/2b30d349-7f93-97d4-9000-1a7ee153003d?chat_enter_method=history" class="next-sidebar-history-item__link">
          <div class="next-sidebar-history-item__main"><span class="next-sidebar-history-item__title">周报模板整理</span></div>
        </a>
      </div>
    </li>
  </ul>
</aside>`;

const USER_HTML = `
<div class="chat-content-item chat-content-item-user" data-archer-id="1a20d238-6e82-86c4-8000-0a6d40aead4e"
     data-conversation-turn-id="1a20d238-6e82-86c4-8000-0a6d40aead4e">
  <div class="segment segment-user">
    <div class="segment-container" dir="auto">
      <div class="attachment-list">
        <div class="attachment-list-image single">
          <div class="image-thumbnail large success">
            <span class="image-wrapper image-detail">
              <img class="image-main is-cover" loading="eager" alt=""
                   src="https://www.kimi.com/apiv2-files/sign-obj/kimi-fs%2Ffiles%2Fblob%2F082eff28d1477efa74ea0c717b55386c?filename=%E5%B1%8F%E5%B9%95%E6%88%AA%E5%9B%BE+2026-08-25+163549.png&amp;sig=2qYevVjCns0&amp;t=t">
            </span>
          </div>
        </div>
        <div class="attachment-list-file">
          <div class="file-card-container normal success">
            <img class="file-card-icon" src="data:image/svg+xml,%3csvg%20width='40'%3e%3c/svg%3e" alt="docx">
            <div class="file-card-info">
              <p class="file-card-info-name">项目分享</p>
              <div class="file-card-info-status">
                <div class="file-card-info-detail">
                  <span class="file-ext">DOCX</span>
                  <span class="file-size">2.01 MB</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="segment-content">
        <div class="segment-content-box">
          <div class="toolcall-rollup">
            <div class="toolcall-rollup__tail is-open toolcall-rollup__part toolcall-rollup__flat">
              <div class="toolcall-rollup__tail-in">
                <div class="user-content"></div>
                <span class="user-content__text">没别的意思，我就是做一个测试</span>
              </div>
            </div>
          </div>
          <div class="okc-cards-container"></div>
        </div>
      </div>
    </div>
    <div class="segment-user-action-row">
      <div class="simple-button size-small">编辑</div>
      <div class="simple-button size-small">复制</div>
      <div class="simple-button size-small">分享</div>
    </div>
  </div>
</div>`;

const ASSISTANT_HTML = `
<div class="chat-content-item chat-content-item-assistant" data-archer-id="1a20d238-6e82-86c4-8000-0a6de7fd1f64">
  <div class="segment segment-assistant">
    <div class="segment-avatar"><div class="avatar avatar-rive is-ready"><canvas class="avatar-rive-canvas"></canvas></div></div>
    <div class="segment-container" dir="auto">
      <div class="segment-content">
        <div class="segment-content-box">
          <div class="toolcall-rollup">
            <div class="toolcall-flow is-open">
              <div class="toolcall-flow__summary-clp">
                <div class="toolcall-flow__summary-in">
                  <div class="toolcall-flow__summary-wrap">
                    <button type="button" class="toolcall-flow__summary" aria-expanded="true" aria-label="收起工具调用">
                      <span class="toolcall-flow__summary-text" title="思考过程">思考过程</span>
                    </button>
                  </div>
                </div>
              </div>
              <div class="toolcall-flow__collapse is-open">
                <div class="toolcall-flow__collapse-inner">
                  <div class="toolcall-flow__body">
                    <div class="toolcall-flow__item">
                      <div class="toolcall-container thinking-container is-expanded block-container is-flat-think">
                        <div class="toolcall-title-container default is-expandable is-interactive is-thinking-title is-expanded" role="button" aria-expanded="true">
                          <div class="toolcall-title-line"><div class="toolcall-title-name line"><span class="toolcall-title-name-text">思考已完成</span></div></div>
                        </div>
                        <div class="process-resize-host toolcall-content">
                          <div class="resize-container process-resize-container">
                            <div class="markdown-container toolcall-content-text" data-streaming-block="3">
                              <div class="markdown"><div class="paragraph" dir="auto">The user uploaded files: a screenshot of Node.js setup and a docx about "tissue-pet".</div></div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div class="toolcall-rollup__tail is-open toolcall-rollup__part toolcall-rollup__flat">
              <div class="toolcall-rollup__tail-in">
                <div class="markdown-container" data-streaming-block="4">
                  <div class="markdown">
                    <div class="paragraph" dir="auto">收到，测试成功！文件都能正常读取。</div>
                    <div class="paragraph" dir="auto">如果之后有具体问题，随时问我。</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="okc-cards-container"></div>
        </div>
      </div>
    </div>
    <div class="segment-assistant-actions">
      <button class="speech-button" aria-label="朗读">朗读</button>
      <div class="icon-button">复制</div>
    </div>
  </div>
</div>`;

function makeDoc(): Document {
  document.title = '测试与收费询问 - Kimi';
  document.body.innerHTML = `${SIDEBAR_HTML}<main>${USER_HTML}${ASSISTANT_HTML}</main>`;
  return document;
}

describe('kimi 适配器 · 侧边栏', () => {
  it('认出 a.next-sidebar-history-item__link，标题取 __title', async () => {
    const res = await kimi.listConversations!(makeCtx(makeDoc()), { max: 20 });
    expect(res.items.map((i) => i.title)).toEqual(['测试与收费询问', '周报模板整理']);
    expect(res.items[0]!.remoteId).toBe(CHAT_ID);
    expect(res.items[0]!.url).toContain(`/chat/${CHAT_ID}`);
  });
});

describe('kimi 适配器 · 消息解析', () => {
  it('两条消息（问 + 答），角色靠 segment class 判定', async () => {
    const raw = await kimi.parseConversation!(makeCtx(makeDoc()));
    expect(raw?.turns.map((t) => t.role)).toEqual(['user', 'assistant']);
  });

  it('用户正文取 segment-content-box，不混进底部操作栏', async () => {
    const raw = await kimi.parseConversation!(makeCtx(makeDoc()));
    const user = raw?.turns[0];
    expect(user?.content).toBe('没别的意思，我就是做一个测试');
    expect(user?.content).not.toContain('编辑');
  });

  it('回答只取正文，思考单独放 thinking（不把思考当答案）', async () => {
    const raw = await kimi.parseConversation!(makeCtx(makeDoc()));
    const assistant = raw?.turns[1];
    expect(assistant?.content).toContain('收到，测试成功');
    expect(assistant?.content).toContain('如果之后有具体问题');
    expect(assistant?.content).not.toContain('思考过程');
    expect(assistant?.content).not.toContain('The user uploaded files');
    expect(assistant?.thinking).toContain('The user uploaded files');
    expect(assistant?.thinking).not.toContain('收到，测试成功');
  });
});

describe('kimi 适配器 · 附件与会话身份', () => {
  it('图片按 ?filename= 取名字，文件卡读 name + ext + size', async () => {
    const raw = await kimi.parseConversation!(makeCtx(makeDoc()));
    const user = raw?.turns[0];
    expect(user?.attachments?.map((a) => a.name)).toEqual([
      '屏幕截图 2026-08-25 163549.png',
      '项目分享.docx',
    ]);
    const doc = user?.attachments?.find((a) => a.name === '项目分享.docx');
    expect(doc?.size).toBe(2107638); // 2.01 MB
    expect(doc?.mime).toContain('wordprocessingml');
  });

  it('remoteId 取 URL 里的 uuid，标题用侧边栏高亮行', async () => {
    const raw = await kimi.parseConversation!(makeCtx(makeDoc()));
    expect(raw?.remoteId).toBe(CHAT_ID);
    expect(raw?.remoteIdSource).toBe('url');
    expect(raw?.title).toBe('测试与收费询问');
  });
});

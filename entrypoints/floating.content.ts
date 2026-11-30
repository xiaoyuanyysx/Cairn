/**
 * 页面内小窗（弹窗）Content Script
 *
 * 职责：只做 DOM 注入与显隐控制，业务 UI 复用 sidepanel.html（?embed=1），
 * 因此「弹窗」与「侧边栏面板」永远是同一份代码、同一套能力。
 *
 * 行为：
 * - 默认不弹页内小窗：Chrome/Edge/Firefox 都有原生侧边栏，直接用侧边栏
 * - 只有浏览器**没有**侧边栏能力时才自动弹小窗（此时小窗是唯一入口）
 * - 页面上常驻一个可拖动的悬浮球：左键 = 打开侧边栏（无侧边栏时开小窗），
 *   右键 = 退出（本标签页内不再出现），设置里也能整体关掉
 *
 * 层级：宿主节点挂在 <html> 上（不是 body），z-index 用 int 上限，
 * 这样不会被页面自己的 `transform` 容器困住，也不会被站点的高 z-index 浮层盖住。
 *
 * 工程约束（踩过的坑）：
 * - 不能用 innerHTML：千问这类站点开了 Trusted Types（require-trusted-types-for 'script'），
 *   在内容脚本里赋值 innerHTML 会抛 TypeError；而 WXT 生产构建把 console 全改成 no-op，
 *   表现就是「什么都没发生」。
 * - 首屏不 await 任何 RPC：先挂 DOM，再用 storage.local 直读设置，避免后台未唤醒时静默不显示。
 * - 扩展重载前就打开的标签页不会自动拿到 content script，background 会兜底 executeScript，
 *   所以本文件必须可重复执行（__aickFloat 守卫）。
 * - 拖动用 pointer 事件 + setPointerCapture：宿主页面普遍 ban 了 document 级的 mousemove 监听，
 *   而 pointer capture 不受影响。
 */
import { browser } from 'wxt/browser';
import { HOST_PERMISSIONS } from '@/utils/shared/constants';
import { rpc } from '@/utils/messaging/client';

const Z = 2147483647;
const EXIT_KEY = 'aick:popup-exited';
const POS_KEY = 'aick:launcher-pos';
const SETTINGS_KEY = 'aick:settings';
const LAUNCHER_SIZE = 48;
const EDGE_GAP = 8;
/** 位移小于这个值算点击，不算拖动（手抖容错） */
const DRAG_THRESHOLD = 4;

const STYLE = `
:host { all: initial; }
.card {
  position: fixed; right: 20px; bottom: 20px; z-index: ${Z};
  width: 396px; height: 620px;
  max-width: calc(100vw - 32px); max-height: calc(100vh - 32px);
  border-radius: 14px; background: #fff; border: 1px solid #e3e7ee;
  box-shadow: 0 12px 40px rgba(20,30,50,.18), 0 2px 8px rgba(20,30,50,.08);
  overflow: hidden; display: flex; flex-direction: column;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
}
.card[hidden] { display: none; }
.frame { flex: 1; width: 100%; border: 0; display: block; background: #f6f7f9; }
.frame[hidden] { display: none; }
.close {
  position: absolute; top: 9px; right: 10px; z-index: 2;
  width: 24px; height: 24px; padding: 0; border: 1px solid #e3e7ee; border-radius: 50%;
  background: #fff; color: #5b6678; font-size: 15px; line-height: 1; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 1px 3px rgba(20,30,50,.08);
}
.close:hover { color: #1b2330; background: #f1f3f6; }
.fallback {
  flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; padding: 28px; text-align: center; color: #5b6678; font-size: 13px; line-height: 1.7;
  background: #f6f7f9;
}
.fallback[hidden] { display: none; }
.fallback b { color: #1b2330; font-size: 14px; }
.fallback button {
  border: 1px solid #4f46e5; background: #4f46e5; color: #fff; border-radius: 8px;
  padding: 6px 14px; font-size: 12.5px; cursor: pointer;
}
.launcher {
  position: fixed; right: 20px; bottom: 96px; z-index: ${Z};
  width: ${LAUNCHER_SIZE}px; height: ${LAUNCHER_SIZE}px; padding: 0;
  border: 1px solid #e3e7ee; border-radius: 14px;
  background: #fff; cursor: grab; box-shadow: 0 6px 20px rgba(20,30,50,.16);
  display: flex; align-items: center; justify-content: center;
  transition: transform 120ms ease-out;
  touch-action: none; user-select: none; -webkit-user-select: none;
}
.launcher[hidden] { display: none; }
.launcher:hover { transform: translateY(-1px); }
.launcher.dragging { transition: none; transform: none; cursor: grabbing; }
.launcher img { width: 30px; height: 30px; display: block; border-radius: 8px; pointer-events: none; }
.launcher .dot {
  position: absolute; top: -3px; right: -3px; width: 11px; height: 11px;
  border-radius: 50%; background: #4f46e5; border: 2px solid #fff; pointer-events: none;
}
.launcher .tip {
  position: absolute; right: 56px; white-space: nowrap; font-size: 12px; color: #fff;
  background: rgba(27,35,48,.92); border-radius: 6px; padding: 3px 8px;
  opacity: 0; transform: translateX(4px); transition: opacity 140ms ease-out, transform 140ms ease-out;
  pointer-events: none;
}
/* 拖到屏幕左侧后提示气泡翻到右边，避免出屏 */
.launcher.on-left .tip { right: auto; left: 56px; transform: translateX(-4px); }
.launcher:hover .tip, .launcher.dragging .tip, .launcher.hint .tip { opacity: 1; transform: none; }
`;

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export default defineContentScript({
  matches: HOST_PERMISSIONS,
  runAt: 'document_idle',
  allFrames: false,

  main() {
    const scope = window as unknown as { __aickFloat?: number };
    if (scope.__aickFloat) return;
    try {
      if (window.top !== window.self) return;
    } catch {
      return;
    }
    scope.__aickFloat = 1;

    try {
      mount();
    } catch (e) {
      // WXT 生产构建会把它的 logger 置空，这里自己打日志，方便在页面控制台定位
      console.warn('[aick] 小窗注入失败：', e);
    }
  },
});

interface Pos {
  left: number;
  top: number;
}

function mount(): void {
  const host = make('div');
  host.id = 'aick-floating-host';
  // 挂在 <html> 上而不是 body：body 上常见 transform/filter/contain，
  // 会把 position:fixed 变成「相对 body」并困在自己的层叠上下文里，
  // 表现就是悬浮球被页面浮层盖住、或者跟着页面滚动跑偏。
  host.style.cssText = `position:fixed;top:0;left:0;width:0;height:0;z-index:${Z};`;
  const shadow = host.attachShadow({ mode: 'open' });

  const style = make('style');
  style.textContent = STYLE;

  const card = make('div', 'card');
  card.hidden = true;
  const closeBtn = make('button', 'close', '×');
  closeBtn.title = '收起（点悬浮球可打开侧边栏）';
  closeBtn.setAttribute('aria-label', '收起');

  const frame = make('iframe', 'frame');
  frame.title = 'AI 对话沉淀';
  frame.setAttribute('allow', 'clipboard-write');

  const fallback = make('div', 'fallback');
  fallback.hidden = true;
  const fbTitle = make('b', undefined, '小窗没能加载出来');
  const fbDesc = make(
    'div',
    undefined,
    '当前页面可能拦住了扩展页面的内嵌。可以改用侧边栏 / 看板，或点扩展图标打开。',
  );
  const fbBtn = make('button', undefined, '打开看板');
  fbBtn.type = 'button';
  fallback.append(fbTitle, fbDesc, fbBtn);
  card.append(closeBtn, frame, fallback);

  const launcher = make('button', 'launcher');
  launcher.setAttribute('aria-label', '打开 AI 对话沉淀侧边栏');
  launcher.title = '左键打开侧边栏 · 可拖动 · 右键退出';
  const icon = make('img');
  icon.alt = '';
  icon.src = browser.runtime.getURL('/icon/48.png');
  const dot = make('span', 'dot');
  let defaultTip = '打开侧边栏 · 可拖动 · 右键退出';
  const tip = make('span', 'tip', defaultTip);
  launcher.append(icon, dot, tip);
  launcher.hidden = true;

  shadow.append(style, card, launcher);

  // 直接挂到 <html>，绕开 body 的层叠上下文与定位容器
  document.documentElement.appendChild(host);

  let frameStarted = false;
  let frameReady = false;
  let autoPopup = true;
  let floatingLauncher = true;
  /** 浏览器是否有原生侧边栏：有就永远不主动弹页内小窗 */
  let sidePanelSupported = true;
  let exited = false;
  try {
    exited = sessionStorage.getItem(EXIT_KEY) === '1';
  } catch {
    /* 某些上下文禁用 storage */
  }

  const isOpen = () => !card.hidden;

  function syncChrome(): void {
    if (exited) {
      card.hidden = true;
      launcher.hidden = true;
      return;
    }
    launcher.hidden = isOpen() || !floatingLauncher;
  }

  function startFrame(): void {
    if (frameStarted) return;
    frameStarted = true;
    frame.src = browser.runtime.getURL('/sidepanel.html?embed=1');
    // 被页面策略拦掉时不会有 load 事件，给个兜底提示而不是一片空白
    setTimeout(() => {
      if (!frameReady) {
        frame.hidden = true;
        fallback.hidden = false;
      }
    }, 4000);
  }

  function openCard(): void {
    startFrame();
    card.hidden = false;
    syncChrome();
  }

  function closeCard(): void {
    card.hidden = true;
    syncChrome();
  }

  function exitAll(): void {
    exited = true;
    try {
      sessionStorage.setItem(EXIT_KEY, '1');
    } catch {
      /* ignore */
    }
    card.hidden = true;
    launcher.hidden = true;
  }

  /* ──────────────────── 悬浮球位置（可拖动 + 记忆） ──────────────────── */

  let pos: Pos | null = null;

  function clamp(p: Pos): Pos {
    const maxLeft = Math.max(EDGE_GAP, window.innerWidth - LAUNCHER_SIZE - EDGE_GAP);
    const maxTop = Math.max(EDGE_GAP, window.innerHeight - LAUNCHER_SIZE - EDGE_GAP);
    return {
      left: Math.min(Math.max(EDGE_GAP, p.left), maxLeft),
      top: Math.min(Math.max(EDGE_GAP, p.top), maxTop),
    };
  }

  function applyPos(p: Pos): void {
    const c = clamp(p);
    pos = c;
    launcher.style.left = `${c.left}px`;
    launcher.style.top = `${c.top}px`;
    launcher.style.right = 'auto';
    launcher.style.bottom = 'auto';
    launcher.classList.toggle('on-left', c.left < 140);
  }

  void (async () => {
    try {
      const stored = await browser.storage.local.get(POS_KEY);
      const p = stored?.[POS_KEY] as Pos | undefined;
      if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) applyPos(p);
    } catch {
      /* 没有记录就沿用默认的右下角 */
    }
  })();

  window.addEventListener('resize', () => {
    if (pos) applyPos(pos);
  });

  /* ──────────────────── 点击：优先打开侧边栏 ──────────────────── */

  /** 悬浮球文案随「有没有侧边栏」变，避免让人以为会开小窗 */
  function refreshLauncherText(): void {
    defaultTip = sidePanelSupported
      ? '打开侧边栏 · 可拖动 · 右键退出'
      : '打开面板 · 可拖动 · 右键退出';
    tip.textContent = defaultTip;
    launcher.title = defaultTip;
    launcher.setAttribute(
      'aria-label',
      sidePanelSupported ? '打开 AI 对话沉淀侧边栏' : '打开 AI 对话沉淀面板',
    );
  }

  let hintTimer: ReturnType<typeof setTimeout> | null = null;

  /** 临时把提示气泡当 toast 用（侧边栏没打开时给个说法，不弹小窗） */
  function hint(text: string): void {
    if (hintTimer) clearTimeout(hintTimer);
    tip.textContent = text;
    launcher.classList.add('hint');
    hintTimer = setTimeout(() => {
      launcher.classList.remove('hint');
      tip.textContent = defaultTip;
      hintTimer = null;
    }, 2600);
  }

  /** 后台是否具备原生侧边栏（Chrome/Edge 的 sidePanel、Firefox 的 sidebarAction） */
  async function askSidePanelSupport(): Promise<boolean> {
    try {
      const res = (await browser.runtime.sendMessage({ type: 'aick:sidepanel-support' })) as
        | { supported?: boolean }
        | undefined;
      // 拿不到明确回复时按「有侧边栏」处理：宁可不弹小窗，也不要误弹
      return res?.supported !== false;
    } catch {
      return true;
    }
  }

  /** 请求后台打开扩展原生侧边栏；返回是否成功 + 浏览器是否支持 */
  async function openSidePanel(): Promise<{ ok: boolean; supported: boolean }> {
    try {
      const res = (await browser.runtime.sendMessage({ type: 'aick:open-sidepanel' })) as
        | { ok?: boolean; supported?: boolean }
        | undefined;
      return { ok: Boolean(res?.ok), supported: res?.supported !== false };
    } catch {
      return { ok: false, supported: true };
    }
  }

  frame.addEventListener('load', () => {
    frameReady = true;
    frame.hidden = false;
    fallback.hidden = true;
  });

  closeBtn.addEventListener('click', closeCard);

  /* 拖动：pointerdown → move（超过阈值才移动）→ up（落位并记住） */
  let dragging = false;
  let moved = 0;
  let startX = 0;
  let startY = 0;
  let originLeft = 0;
  let originTop = 0;
  /** 拖动结束后紧跟的那次 click 要吞掉，否则会误开侧边栏 */
  let suppressClick = false;

  launcher.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const rect = launcher.getBoundingClientRect();
    dragging = true;
    moved = 0;
    startX = e.clientX;
    startY = e.clientY;
    originLeft = rect.left;
    originTop = rect.top;
    launcher.classList.add('dragging');
    try {
      launcher.setPointerCapture(e.pointerId);
    } catch {
      /* 老浏览器忽略 */
    }
  });

  launcher.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    moved = Math.max(moved, Math.abs(dx) + Math.abs(dy));
    if (moved < DRAG_THRESHOLD) return;
    applyPos({ left: originLeft + dx, top: originTop + dy });
  });

  function endDrag(save: boolean): void {
    if (!dragging) return;
    dragging = false;
    launcher.classList.remove('dragging');
    const wasDrag = moved >= DRAG_THRESHOLD;
    if (wasDrag) suppressClick = true;
    if (wasDrag && save && pos) {
      try {
        void browser.storage.local.set({ [POS_KEY]: pos });
      } catch {
        /* ignore */
      }
    }
    // 拖动结束的 click 在 pointerup 之后立刻触发，用定时器放行后续真正的点击
    if (wasDrag) setTimeout(() => (suppressClick = false), 300);
  }

  launcher.addEventListener('pointerup', () => endDrag(true));
  launcher.addEventListener('pointercancel', () => endDrag(false));

  launcher.addEventListener('click', async () => {
    if (suppressClick) return;
    // 有侧边栏就只开侧边栏；没有（或打开失败）才退回页内小窗
    if (sidePanelSupported) {
      const res = await openSidePanel();
      sidePanelSupported = res.supported;
      if (res.ok) {
        card.hidden = true;
        syncChrome();
        return;
      }
      if (res.supported) {
        // 支持但这次没打开（一般是点击手势在消息里丢了）：给个提示，不弹小窗
        hint('侧边栏没打开，点工具栏图标再试');
        return;
      }
    }
    exited = false;
    try {
      sessionStorage.removeItem(EXIT_KEY);
    } catch {
      /* ignore */
    }
    openCard();
  });

  launcher.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    exitAll();
  });

  fbBtn.addEventListener('click', () => {
    void browser.runtime
      .sendMessage({ type: 'aick:open-dashboard' })
      .catch(() => console.warn('[aick] 打开看板失败'));
  });

  // 图标点击 / 其它入口：有侧边栏就开侧边栏，没有才开合小窗
  browser.runtime.onMessage.addListener((message) => {
    const data = message as { type?: string } | null;
    if (data?.type !== 'aick:toggle-popup') return false;
    if (sidePanelSupported) {
      void openSidePanel().then((res) => {
        sidePanelSupported = res.supported;
        if (!res.ok && !res.supported) openCardFallback();
      });
      return false;
    }
    if (isOpen()) closeCard();
    else openCardFallback();
    return false;
  });

  function openCardFallback(): void {
    exited = false;
    try {
      sessionStorage.removeItem(EXIT_KEY);
    } catch {
      /* ignore */
    }
    openCard();
  }

  // 小窗内部的按钮通过 postMessage 通知外层
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow) return;
    const data = e.data as { source?: string; type?: string } | null;
    if (!data || data.source !== 'aick') return;
    if (data.type === 'popup:close') closeCard();
    if (data.type === 'popup:open') openCardFallback();
  });

  /* 先读设置与「有没有侧边栏」再决定显隐：
     storage.local 直读，不依赖后台唤醒；只有没有侧边栏时才自动弹小窗 */
  void (async () => {
    const [s, supported] = await Promise.all([readUiSettings(), askSidePanelSupport()]);
    sidePanelSupported = supported;
    refreshLauncherText();
    if (s) {
      autoPopup = s.autoPopup;
      floatingLauncher = s.floatingLauncher;
    }
    if (exited) {
      syncChrome();
      return;
    }
    if (!supported && autoPopup) openCard();
    else syncChrome();
  })();

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    void (async () => {
      const s = await readUiSettings();
      if (!s) return;
      autoPopup = s.autoPopup;
      floatingLauncher = s.floatingLauncher;
      if (!sidePanelSupported && s.autoPopup && !isOpen()) openCard();
      else syncChrome();
    })();
  });
}

async function readUiSettings(): Promise<{ autoPopup: boolean; floatingLauncher: boolean } | null> {
  const pick = (raw: unknown): { autoPopup: boolean; floatingLauncher: boolean } | null => {
    const ui = (raw as { ui?: { autoPopup?: boolean; floatingLauncher?: boolean } } | null)?.ui;
    if (!ui) return null;
    return { autoPopup: ui.autoPopup !== false, floatingLauncher: ui.floatingLauncher !== false };
  };
  try {
    const stored = await browser.storage.local.get(SETTINGS_KEY);
    const hit = pick(stored?.[SETTINGS_KEY]);
    if (hit) return hit;
  } catch {
    /* storage 不可用时退回 RPC */
  }
  const settings = await rpc('settings.get').catch(() => null);
  return pick(settings);
}

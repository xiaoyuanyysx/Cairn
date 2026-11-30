/**
 * 页面内小窗（floating content script）行为回归
 *
 * 只验证 DOM 与显隐状态机：真实注入链路由 manifest + background 兜底负责，
 * 这里用 jsdom + 假的 wxt/browser 把 main() 跑起来。
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

const messageListeners: ((m: unknown) => void)[] = [];
const settingsBox: { value: unknown } = { value: undefined };
/** 后台对 sendMessage 的回复：默认 undefined（= 打开侧边栏失败） */
const sendResult: { value: unknown } = { value: undefined };
/** 浏览器是否有原生侧边栏：false 才允许自动弹页内小窗 */
const supportBox: { value: boolean } = { value: false };
const sentMessages: unknown[] = [];
const storedWrites: Record<string, unknown>[] = [];

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      getURL: (p: string) => `chrome-extension://test${p}`,
      sendMessage: async (m: unknown) => {
        sentMessages.push(m);
        if ((m as { type?: string }).type === 'aick:sidepanel-support') {
          return { supported: supportBox.value };
        }
        return sendResult.value;
      },
      onMessage: { addListener: (fn: (m: unknown) => void) => messageListeners.push(fn) },
    },
    storage: {
      local: {
        get: async () => ({ 'aick:settings': settingsBox.value }),
        set: async (v: Record<string, unknown>) => {
          storedWrites.push(v);
        },
      },
      onChanged: { addListener: () => undefined },
    },
  },
}));

beforeAll(() => {
  (globalThis as unknown as { defineContentScript: (d: unknown) => unknown }).defineContentScript = (d) =>
    d;
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('页面内小窗', () => {
  it('没有侧边栏时：进入页面自动展开，叉掉后出现悬浮球，右键退出后全部消失', async () => {
    supportBox.value = false;
    settingsBox.value = { ui: { autoPopup: true, floatingLauncher: true } };
    delete (window as unknown as { __aickFloat?: number }).__aickFloat;
    document.getElementById('aick-floating-host')?.remove();
    sentMessages.length = 0;

    const mod = await import('@/entrypoints/floating.content');
    (mod.default as unknown as { main: () => void }).main();
    await tick(20);

    const host = document.getElementById('aick-floating-host');
    expect(host).toBeTruthy();
    // 挂在 <html> 上而不是 body：避免被 body 的层叠上下文/定位容器困住
    expect(host!.parentElement).toBe(document.documentElement);
    const shadow = host!.shadowRoot!;
    const card = shadow.querySelector('.card') as HTMLElement;
    const launcher = shadow.querySelector('.launcher') as HTMLElement;
    const frame = shadow.querySelector('iframe') as HTMLIFrameElement;

    // 没有侧边栏 → 按设置自动弹出
    expect(card.hidden).toBe(false);
    expect(launcher.hidden).toBe(true);
    expect(frame.getAttribute('src')).toContain('/sidepanel.html?embed=1');

    // 点 ×（自己叉掉）→ 收起，悬浮球出现
    (shadow.querySelector('.close') as HTMLElement).click();
    expect(card.hidden).toBe(true);
    expect(launcher.hidden).toBe(false);

    // 点悬浮球 → 没侧边栏，直接在页内展开
    launcher.click();
    await tick(10);
    expect(sentMessages.some((m) => (m as { type?: string }).type === 'aick:open-sidepanel')).toBe(false);
    expect(card.hidden).toBe(false);
    expect(launcher.hidden).toBe(true);

    // 悬浮球右键 → 退出（本页不再出现）
    (shadow.querySelector('.close') as HTMLElement).click();
    launcher.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(card.hidden).toBe(true);
    expect(launcher.hidden).toBe(true);
  });

  it('有侧边栏时：进页面不弹小窗，点悬浮球只开侧边栏', async () => {
    sessionStorage.clear();
    supportBox.value = true;
    sendResult.value = { ok: true, supported: true };
    settingsBox.value = { ui: { autoPopup: true, floatingLauncher: true } };
    delete (window as unknown as { __aickFloat?: number }).__aickFloat;
    document.getElementById('aick-floating-host')?.remove();
    sentMessages.length = 0;

    const mod = await import('@/entrypoints/floating.content');
    (mod.default as unknown as { main: () => void }).main();
    await tick(20);

    const shadow = document.getElementById('aick-floating-host')!.shadowRoot!;
    const card = shadow.querySelector('.card') as HTMLElement;
    const launcher = shadow.querySelector('.launcher') as HTMLElement;

    // 即使开了「自动弹出」，有侧边栏也不弹页内小窗
    expect(card.hidden).toBe(true);
    expect(launcher.hidden).toBe(false);

    sentMessages.length = 0;
    launcher.click();
    await tick(10);
    expect(sentMessages.map((m) => (m as { type?: string }).type)).toEqual(['aick:open-sidepanel']);
    expect(card.hidden).toBe(true);
    sendResult.value = undefined;
  });

  it('有侧边栏但这次没打开时也不弹小窗，只给提示', async () => {
    sessionStorage.clear();
    supportBox.value = true;
    settingsBox.value = { ui: { autoPopup: true, floatingLauncher: true } };
    sendResult.value = { ok: false, supported: true };
    delete (window as unknown as { __aickFloat?: number }).__aickFloat;
    document.getElementById('aick-floating-host')?.remove();

    const mod = await import('@/entrypoints/floating.content');
    (mod.default as unknown as { main: () => void }).main();
    await tick(20);

    const shadow = document.getElementById('aick-floating-host')!.shadowRoot!;
    const card = shadow.querySelector('.card') as HTMLElement;
    (shadow.querySelector('.launcher') as HTMLElement).click();
    await tick(10);
    expect(card.hidden).toBe(true);
    sendResult.value = undefined;
  });

  it('悬浮球可拖动，落位后记住坐标', async () => {
    sessionStorage.clear();
    supportBox.value = false;
    settingsBox.value = { ui: { autoPopup: false, floatingLauncher: true } };
    delete (window as unknown as { __aickFloat?: number }).__aickFloat;
    document.getElementById('aick-floating-host')?.remove();
    storedWrites.length = 0;
    sentMessages.length = 0;

    const mod = await import('@/entrypoints/floating.content');
    (mod.default as unknown as { main: () => void }).main();
    await tick(20);

    const shadow = document.getElementById('aick-floating-host')!.shadowRoot!;
    const launcher = shadow.querySelector('.launcher') as HTMLElement;
    const card = shadow.querySelector('.card') as HTMLElement;
    const fire = (type: string, x: number, y: number) =>
      launcher.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }), {
          pointerId: 1,
        }),
      );

    fire('pointerdown', 500, 400);
    fire('pointermove', 400, 300);
    fire('pointerup', 400, 300);
    await tick(10);

    expect(launcher.style.left).toBeTruthy();
    expect(launcher.style.right).toBe('auto');
    // 拖动结束后那次 click 被吞掉，不会误开面板
    launcher.click();
    await tick(10);
    expect(card.hidden).toBe(true);
    expect(sentMessages.some((m) => (m as { type?: string }).type === 'aick:open-sidepanel')).toBe(false);
    expect(storedWrites.some((w) => 'aick:launcher-pos' in w)).toBe(true);
  });

  it('关闭自动弹窗时只留悬浮球', async () => {
    sessionStorage.clear(); // 上一个用例右键「退出」会写 sessionStorage
    supportBox.value = false;
    settingsBox.value = { ui: { autoPopup: false, floatingLauncher: true } };
    // 清掉上一个用例的注入状态，模拟新页面
    delete (window as unknown as { __aickFloat?: number }).__aickFloat;
    document.getElementById('aick-floating-host')?.remove();

    const mod = await import('@/entrypoints/floating.content');
    (mod.default as unknown as { main: () => void }).main();
    await tick(20);

    const shadow = document.getElementById('aick-floating-host')!.shadowRoot!;
    expect((shadow.querySelector('.card') as HTMLElement).hidden).toBe(true);
    expect((shadow.querySelector('.launcher') as HTMLElement).hidden).toBe(false);
  });
});

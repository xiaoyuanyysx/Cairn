/**
 * 消息入口守卫（guards）
 *
 * 这里锁死一个曾经真实发生的回归：
 * dashboard / settings 都是用 tabs.create 在标签页里打开的，
 * Chrome 对这类页面同样会填 sender.tab。早期实现用「没有 tab 才算扩展页面」
 * 判断，导致全部 needs='userGesture' 的方法（绑目录、存 AI 配置、备份、清库）
 * 一律被拒为 E_INVALID_ARG「参数不合法」，而 UI 只显示 code 的通用文案，
 * 完全定位不到原因。
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', () => ({
  browser: { runtime: { id: 'selfid' } },
}));

import { assertNeeds, assertSender, assertShape, toSenderInfo } from '@/utils/messaging/guards';

const SELF = 'selfid';
const EXT = `chrome-extension://${SELF}`;

describe('toSenderInfo · 来源判定', () => {
  it('标签页中打开的扩展页面（有 tab）仍判定为扩展页面', () => {
    const info = toSenderInfo({
      id: SELF,
      url: `${EXT}/settings.html`,
      origin: EXT,
      tab: { id: 7, url: `${EXT}/settings.html` },
    });
    expect(info.fromExtensionPage).toBe(true);
    expect(info.tabId).toBe(7);
  });

  it('侧边栏（无 tab 字段）判定为扩展页面', () => {
    const info = toSenderInfo({ id: SELF, url: `${EXT}/sidepanel.html` });
    expect(info.fromExtensionPage).toBe(true);
  });

  it('Firefox 的 moz-extension 同样识别', () => {
    const info = toSenderInfo({
      id: SELF,
      url: `moz-extension://uuid/dashboard.html`,
      tab: { id: 2, url: 'moz-extension://uuid/dashboard.html' },
    });
    expect(info.fromExtensionPage).toBe(true);
  });

  it('content script（站点地址）判定为非扩展页面', () => {
    const info = toSenderInfo({
      id: SELF,
      url: 'https://chat.deepseek.com/a/chat/s/abc',
      origin: 'https://chat.deepseek.com',
      tab: { id: 9, url: 'https://chat.deepseek.com/a/chat/s/abc' },
    });
    expect(info.fromExtensionPage).toBe(false);
    expect(info.tabId).toBe(9);
  });

  it('url 声称是扩展、但 tab.url 是网页 → 不算扩展页面（从严）', () => {
    const info = toSenderInfo({
      id: SELF,
      url: `${EXT}/fake.html`,
      tab: { id: 3, url: 'https://evil.example.com/' },
    });
    expect(info.fromExtensionPage).toBe(false);
  });

  it('origin 为 null（沙箱 iframe）时不认作扩展页面', () => {
    const info = toSenderInfo({ id: SELF, url: `${EXT}/x.html`, origin: 'null' });
    expect(info.fromExtensionPage).toBe(false);
  });
});

describe('assertNeeds', () => {
  it('userGesture 放行标签页中的扩展页面', () => {
    const info = toSenderInfo({
      id: SELF,
      url: `${EXT}/dashboard.html`,
      tab: { id: 1, url: `${EXT}/dashboard.html` },
    });
    expect(() => assertNeeds('userGesture', info)).not.toThrow();
  });

  it('userGesture 拒绝内容脚本', () => {
    const info = toSenderInfo({
      id: SELF,
      url: 'https://chat.deepseek.com/',
      tab: { id: 1, url: 'https://chat.deepseek.com/' },
    });
    expect(() => assertNeeds('userGesture', info)).toThrowError(/看板或设置页/);
  });

  it('tab 类型要求存在 tabId', () => {
    expect(() => assertNeeds('tab', toSenderInfo({ id: SELF, url: `${EXT}/x.html` }))).toThrowError(
      /站点标签页/,
    );
  });
});

describe('assertSender', () => {
  it('接受本扩展页面', () => {
    expect(() =>
      assertSender({ id: SELF, url: `${EXT}/settings.html`, tab: { id: 5, url: `${EXT}/settings.html` } }),
    ).not.toThrow();
  });

  it('拒绝其它扩展 id', () => {
    expect(() => assertSender({ id: 'other', url: 'chrome-extension://other/x.html' })).toThrowError(
      /非法的消息来源/,
    );
  });

  it('拒绝没有 id 的普通网页', () => {
    expect(() => assertSender({ url: 'https://evil.example.com/' })).toThrowError(/非法的消息来源/);
  });
});

describe('dispatch · userGesture 端到端', () => {
  it('从看板（标签页中的扩展页面）调 export.dir.bind 能进 handler', async () => {
    const { dispatch, register } = await import('@/utils/messaging/server');
    const { makeEnvelope } = await import('@/utils/messaging/protocol');

    let called = false;
    register('export.dir.bind', 'userGesture', () => {
      called = true;
      return { bound: true as const };
    });

    const res = await dispatch(
      makeEnvelope('req', 'export.dir.bind', {
        handleKey: 'fsa:docs:abcd1234',
        displayPath: 'docs',
        channel: 'fsa',
      }),
      {
        id: SELF,
        url: `${EXT}/settings.html`,
        origin: EXT,
        tab: { id: 7, url: `${EXT}/settings.html` },
      },
    );

    expect(res.error).toBeUndefined();
    expect(called).toBe(true);
    expect(res.payload).toEqual({ bound: true });
  });

  it('侧边栏（扩展页面但没有 tab）也能进 handler', async () => {
    const { dispatch, register } = await import('@/utils/messaging/server');
    const { makeEnvelope } = await import('@/utils/messaging/protocol');

    let called = false;
    register('export.dir.bind', 'userGesture', () => {
      called = true;
      return { bound: true as const };
    });

    const res = await dispatch(
      makeEnvelope('req', 'export.dir.bind', {
        handleKey: 'fsa:docs:abcd1234',
        displayPath: 'docs',
        channel: 'fsa',
      }),
      // 侧边栏是 chrome-extension:// 页面，宿主标签页不是它自己，所以没有 tab
      { id: SELF, url: `${EXT}/sidepanel.html`, origin: EXT },
    );

    expect(res.error).toBeUndefined();
    expect(called).toBe(true);
  });

  it('只有 origin、没有 url 的扩展页面同样放行', async () => {
    const info = assertSender({ id: SELF, origin: EXT });
    expect(info.fromExtensionPage).toBe(true);
  });

  it('内容脚本调 needs=userGesture 的方法被拒，且错误码可定位', async () => {
    const { dispatch } = await import('@/utils/messaging/server');
    const { makeEnvelope } = await import('@/utils/messaging/protocol');

    const res = await dispatch(
      makeEnvelope('req', 'export.dir.bind', {
        handleKey: '',
        displayPath: 'd',
        channel: 'downloads',
      }),
      {
        id: SELF,
        url: 'https://chat.deepseek.com/',
        tab: { id: 9, url: 'https://chat.deepseek.com/' },
      },
    );

    expect(res.error?.code).toBe('E_INVALID_ARG');
    expect(res.error?.message).toMatch(/看板或设置页/);
  });
});

describe('assertShape', () => {
  it('缺参数时报具体字段名', () => {
    expect(() =>
      assertShape('export.dir.bind', { handleKey: 'k', displayPath: 'd' }, [
        'handleKey',
        'displayPath',
        'channel',
      ]),
    ).toThrowError(/缺少参数 channel/);
  });

  it('空字符串不算缺参数（下载通道的 handleKey 就是空串）', () => {
    expect(() =>
      assertShape('export.dir.bind', { handleKey: '', displayPath: 'd', channel: 'downloads' }, [
        'handleKey',
        'displayPath',
        'channel',
      ]),
    ).not.toThrow();
  });
});

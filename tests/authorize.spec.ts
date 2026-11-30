/**
 * 目录授权：一次授权、之后复用的行为回归。
 *
 * 只验证调度逻辑：真拿到 granted 后不再挂手势、不再弹框；
 * 还是 prompt 时第一次用户手势顺手补一次，且同一会话不会反复弹。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  directory: { channel: 'fsa' as string, handleKey: 'fsa:demo:1' },
  perm: 'prompt' as 'granted' | 'prompt' | 'denied',
  requests: 0,
}));

vi.mock('@/utils/messaging/client', () => ({
  rpc: async () => ({ directory: state.directory }),
}));

vi.mock('@/utils/db/repos/exportState', () => ({
  getDirHandle: async () => ({ handle: {} }),
}));

vi.mock('@/utils/fs/handleStore', () => ({
  handlePermission: async () => state.perm,
  requestHandlePermission: async () => {
    state.requests += 1;
    // 模拟用户在浏览器弹框里点了「允许」
    state.perm = 'granted';
    return state.perm;
  },
  persistPickedHandle: async () => ({ handleKey: 'k', displayPath: 'demo' }),
}));

import { ensureDirectoryPermission, installAutoAuthorize } from '@/utils/fs/authorize';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  state.directory = { channel: 'fsa', handleKey: 'fsa:demo:1' };
  state.perm = 'prompt';
  state.requests = 0;
});

describe('目录授权', () => {
  it('已授权时直接返回 granted，不弹框', async () => {
    state.perm = 'granted';
    expect(await ensureDirectoryPermission()).toBe('granted');
    expect(state.requests).toBe(0);
  });

  it('未绑定目录时返回 unbound，不打扰用户', async () => {
    state.directory = { channel: 'downloads', handleKey: '' };
    expect(await ensureDirectoryPermission()).toBe('unbound');
    expect(state.requests).toBe(0);
  });

  it('页面装载时只探测；第一次手势才补授权，成功后不再挂监听', async () => {
    const seen: string[] = [];
    const dispose = installAutoAuthorize({ onState: (s) => seen.push(s) });
    await tick(20);

    // 装载阶段没有手势：只报告 prompt，不发授权请求
    expect(seen).toContain('prompt');
    expect(state.requests).toBe(0);

    // 第一次点击 → 在同一个手势里补授权
    window.dispatchEvent(new MouseEvent('pointerdown'));
    await tick(20);
    expect(state.requests).toBe(1);
    expect(seen[seen.length - 1]).toBe('granted');

    // 之后再点不会重复请求
    window.dispatchEvent(new MouseEvent('pointerdown'));
    window.dispatchEvent(new KeyboardEvent('keydown'));
    await tick(20);
    expect(state.requests).toBe(1);

    dispose();
  });

  it('并发调用只发一次授权请求', async () => {
    const [a, b] = await Promise.all([ensureDirectoryPermission(), ensureDirectoryPermission()]);
    expect(a).toBe('granted');
    expect(b).toBe('granted');
    expect(state.requests).toBe(1);
  });
});

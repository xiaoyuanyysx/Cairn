/**
 * 账号统计口径：占位名与同名重复行不能算「识别到账号」。
 *
 * 站点管理顶部那张卡是 `sites.reduce((a, s) => a + s.accounts.length, 0)`，
 * 所以任何一条脏账号都会直接变成误报数字。
 */
import { describe, expect, it } from 'vitest';
import {
  accountLabel,
  isIdentifiedAccount,
  isPlaceholderAccountName,
  visibleAccounts,
} from '@/utils/shared/account';

const acc = (displayName: string, isLoggedIn = true, lastSeenAt = '2026-11-29T10:00:00.000Z') => ({
  displayName,
  isLoggedIn,
  lastSeenAt,
});

describe('isPlaceholderAccountName', () => {
  it('适配器/采集兜底拼出来的名字都算占位', () => {
    expect(isPlaceholderAccountName('未知账号')).toBe(true);
    expect(isPlaceholderAccountName('未登录')).toBe(true);
    expect(isPlaceholderAccountName('DeepSeek 默认账号')).toBe(true);
    expect(isPlaceholderAccountName('')).toBe(true);
    expect(isPlaceholderAccountName(undefined)).toBe(true);
  });

  it('真实昵称不算占位', () => {
    expect(isPlaceholderAccountName('张小明')).toBe(false);
    expect(isPlaceholderAccountName('kevin')).toBe(false);
  });

  it('选择器抓到的导航文案也不算账号', () => {
    expect(isPlaceholderAccountName('账号设置')).toBe(true);
    expect(isPlaceholderAccountName('个人中心')).toBe(true);
    expect(isPlaceholderAccountName('Sign in')).toBe(true);
    expect(isPlaceholderAccountName('一段很长很长的页面说明文字，明显不是昵称，应该被过滤掉不要显示')).toBe(true);
  });

  it('昵称里含「会员」「升级」这类词不算占位（整串匹配，不是包含匹配）', () => {
    expect(isPlaceholderAccountName('VIP会员小明')).toBe(false);
    expect(isPlaceholderAccountName('升级版的小王')).toBe(false);
  });
});

describe('isIdentifiedAccount / accountLabel', () => {
  it('已登录 + 真实昵称才算识别出来', () => {
    expect(isIdentifiedAccount(acc('小明'))).toBe(true);
    expect(isIdentifiedAccount(acc('未知账号'))).toBe(false);
    expect(isIdentifiedAccount(acc('小明', false))).toBe(false);
    expect(isIdentifiedAccount({ ...acc('未知账号'), nameUncertain: true })).toBe(false);
  });

  it('登录态确认但昵称缺失时给出可读文案', () => {
    expect(accountLabel(acc('小明'))).toBe('小明');
    expect(accountLabel({ ...acc('未知账号'), nameUncertain: true })).toBe('已登录（昵称未识别）');
  });
});

describe('visibleAccounts', () => {
  it('滤掉占位名与未登录账号', () => {
    const out = visibleAccounts([acc('未知账号'), acc('小明'), acc('未登录', false)]);
    expect(out.map((a) => a.displayName)).toEqual(['小明']);
  });

  it('只有占位名、但登录态确认过：保留一行（显示成「昵称未识别」而不是「未识别」）', () => {
    const out = visibleAccounts([{ ...acc('未知账号'), nameUncertain: true }]);
    expect(out).toHaveLength(1);
    expect(accountLabel(out[0]!)).toBe('已登录（昵称未识别）');
  });

  it('同站点同一个占位行只留一条（不同头像 hash 会产生多个 id）', () => {
    const out = visibleAccounts([
      { ...acc('未知账号', true, '2026-11-20T10:00:00.000Z'), nameUncertain: true },
      { ...acc('未知账号', true, '2026-11-29T10:00:00.000Z'), nameUncertain: true },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.lastSeenAt).toBe('2026-11-29T10:00:00.000Z');
  });

  it('认出过真实昵称后，占位行不再展示', () => {
    const out = visibleAccounts([
      { ...acc('未知账号', true, '2026-11-29T10:00:00.000Z'), nameUncertain: true },
      acc('小明', true, '2026-11-20T10:00:00.000Z'),
    ]);
    expect(out.map((a) => a.displayName)).toEqual(['小明']);
  });

  it('同一昵称的多个 hash 只留最近的一条（换头像会产生新 id）', () => {
    const out = visibleAccounts([
      acc('小明', true, '2026-11-20T10:00:00.000Z'),
      acc('小明', true, '2026-11-29T10:00:00.000Z'),
      acc('小红'),
    ]);
    expect(out.map((a) => a.displayName)).toEqual(['小明', '小红']);
    expect(out[0]!.lastSeenAt).toBe('2026-11-29T10:00:00.000Z');
  });

  it('两个真实账号都保留（同站多账号是支持的）', () => {
    const out = visibleAccounts([acc('工作号'), acc('个人号')]);
    expect(out).toHaveLength(2);
  });
});

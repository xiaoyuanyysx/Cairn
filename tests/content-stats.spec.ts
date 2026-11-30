/**
 * 内容分析口径：各平台答案长度
 *
 * 旧口径按 `model` 聚合（大多数站点读不到 model，图上一片「未知模型」），
 * 现改为按会话 site（平台）聚合，标签用平台展示名。
 */
import { describe, expect, it } from 'vitest';
import { buildAnswerLenBySite } from '@/utils/stats/aggregate';
import { siteDisplayName, siteFolder, siteHomeUrl, isRetiredSite } from '@/utils/shared/constants';
import type { Conversation, SiteKey } from '@/utils/shared/types';

const conv = (site: SiteKey, charCount: number): Pick<Conversation, 'site' | 'charCount'> => ({
  site,
  charCount,
});

describe('buildAnswerLenBySite', () => {
  it('按平台聚合并返回平台展示名，而不是模型名', () => {
    const rows = buildAnswerLenBySite([
      conv('deepseek', 100),
      conv('deepseek', 300),
      conv('qianwen', 50),
      conv('chatgpt', 200),
    ]);

    expect(rows).toEqual([
      { site: 'deepseek', name: 'DeepSeek', avgChars: 200, count: 2 },
      { site: 'chatgpt', name: 'ChatGPT', avgChars: 200, count: 1 },
      { site: 'qianwen', name: '千问', avgChars: 50, count: 1 },
    ]);
  });

  it('同长度按插入顺序稳定（deepseek 先出现排在 chatgpt 前）', () => {
    const rows = buildAnswerLenBySite([conv('chatgpt', 120), conv('deepseek', 120)]);
    expect(rows.map((r) => r.name)).toEqual(['ChatGPT', 'DeepSeek']);
  });

  it('已下线站点（grok）不参与统计', () => {
    const rows = buildAnswerLenBySite([conv('deepseek', 10), conv('grok' as SiteKey, 999)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe('DeepSeek');
  });

  it('空输入返回空数组', () => {
    expect(buildAnswerLenBySite([])).toEqual([]);
  });
});

describe('已下线站点兜底', () => {
  it('历史数据的 site="grok" 仍能拿到展示名 / 目录名 / 首页', () => {
    const key = 'grok' as SiteKey;
    expect(siteDisplayName(key)).toBe('Grok');
    expect(siteFolder(key)).toBe('Grok');
    expect(siteHomeUrl(key)).toBe('https://grok.com/');
    expect(isRetiredSite(key)).toBe(true);
  });

  it('现行站点不会被判为已下线', () => {
    expect(isRetiredSite('deepseek')).toBe(false);
    expect(siteDisplayName('deepseek')).toBe('DeepSeek');
  });

  it('完全未知的 key 原样返回，不抛异常', () => {
    expect(siteDisplayName('nope')).toBe('nope');
    expect(siteHomeUrl('nope')).toBeNull();
  });
});

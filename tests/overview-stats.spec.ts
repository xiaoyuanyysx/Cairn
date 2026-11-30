/**
 * 总量概览 · 平台覆盖分母
 *
 * 曾经写死 15（早期站点数），站点表收敛到 11 后界面一直是「11 / 15」，
 * 看着像漏了 4 个平台。现在分母必须跟「可采集站点表」一致，
 * 分子也只算仍支持的站点（下架站点的历史会话、插件内的本地问答都不算覆盖）。
 */
import { describe, expect, it } from 'vitest';
import { buildOverview } from '@/utils/stats/aggregate';
import { CAPTURE_SITE_META_LIST } from '@/utils/shared/constants';
import type { Conversation, SiteKey } from '@/utils/shared/types';

const conv = (site: SiteKey): Pick<Conversation, 'site' | 'messageCount' | 'charCount'> => ({
  site,
  messageCount: 2,
  charCount: 100,
});

/** 已下线的站点：库里还留着它的历史会话 */
const RETIRED = 'claude' as SiteKey;

describe('buildOverview · 站点覆盖', () => {
  it('分母等于当前可采集站点数（不含本地问答）', () => {
    const o = buildOverview([], [], null, '2026-11-29');
    expect(o.sitesTotal).toBe(CAPTURE_SITE_META_LIST.length);
    expect(o.sitesTotal).toBe(11);
    expect(o.sitesCovered).toBe(0);
  });

  it('只算仍支持的站点，下架站点的历史数据不进分子', () => {
    const o = buildOverview(
      [],
      [conv('deepseek'), conv(RETIRED), conv('kimi')],
      null,
      '2026-11-29',
    );
    expect(o.sitesCovered).toBe(2);
    expect(o.sitesTotal).toBe(11);
    expect(o.sitesCovered).toBeLessThanOrEqual(o.sitesTotal);
  });

  it('本地问答的会话不计入覆盖', () => {
    const o = buildOverview([], [conv('deepseek'), conv('local')], null, '2026-11-29');
    expect(o.sitesCovered).toBe(1);
  });
});

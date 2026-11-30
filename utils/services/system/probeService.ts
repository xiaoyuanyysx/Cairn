/**
 * L3 · 页面快照采集（排障）
 *
 * 「抓不全」时最省事的定位方式：让用户点一下，导出**每个站点标签页**的
 * 解析快照（选择器命中数、解析出几轮、侧边栏认出几条、data-* 标记）。
 * 不依赖用户手抄 DOM，也不会带出正文全文（只保留每条消息前 60 字）。
 */
import { browser } from 'wxt/browser';
import type { PageProbe, ProbeBundle, SiteKey } from '@/utils/shared/api-types';
import { resolve } from '@/utils/adapters/registry';
import { csRpc } from '@/utils/messaging/client';
import { toApiError } from '@/utils/shared/errors';
import { isoNow } from '@/utils/shared/util';

export async function collectProbes(req: { site?: SiteKey } = {}): Promise<ProbeBundle> {
  const tabs = await browser.tabs.query({}).catch(() => []);
  const targets: { site: SiteKey; tabId: number }[] = [];
  const skipped: { site: SiteKey; reason: string }[] = [];
  const seen = new Set<SiteKey>();

  for (const tab of tabs) {
    if (typeof tab.id !== 'number' || !tab.url) continue;
    let site: SiteKey | null = null;
    try {
      site = resolve(new URL(tab.url))?.siteKey ?? null;
    } catch {
      site = null;
    }
    if (!site) continue;
    if (req.site && site !== req.site) continue;
    // 同站点多个标签页只取第一个，避免快照重复
    if (seen.has(site)) continue;
    seen.add(site);
    targets.push({ site, tabId: tab.id });
  }

  /**
   * 并行探测。
   *
   * 早先是串行 + 每页 25 秒：开了 5 个站点标签页时，最坏要等 2 分钟，
   * 看板的 RPC（10 秒）早就超时了 —— 用户看到的就是「后台响应超时」。
   * 每个页面本来就是独立的 content script，并行没有副作用。
   */
  const results = await Promise.all(
    targets.map(async ({ site, tabId }) => {
      try {
        const page = await csRpc<PageProbe>(tabId, 'cs.probe', undefined, { timeoutMs: 15_000 });
        return { site, page };
      } catch (e) {
        const err = toApiError(e);
        skipped.push({
          site,
          reason: /timeout|超时/i.test(err.message)
            ? '页面响应超时，可能没加载完或内容脚本未注入（在该页按 F5 后重试）'
            : err.message || '无法读取该标签页',
        });
        return { site, page: null };
      }
    }),
  );

  const pages: PageProbe[] = [];
  for (const r of results) {
    if (r.page) pages.push(r.page);
    // 同一个站点探测失败时不重复写 skipped
  }

  if (!pages.length && !skipped.length) {
    skipped.push({
      site: req.site ?? 'qianwen',
      reason: '没有打开任何支持的 AI 站点标签页——请先在站点页面打开一个对话，再点导出',
    });
  }

  return {
    generatedAt: isoNow(),
    appVersion: browser.runtime.getManifest().version,
    probeVersion: 1,
    pages,
    skipped,
  };
}

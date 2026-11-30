/**
 * L3 · 健康度（只有 result==='empty' 累加 consecutiveEmpty）
 */
import type { SiteKey } from '@/utils/shared/types';
import { broadcast } from '@/utils/messaging/ports';
import { recordCaptureResult } from '@/utils/db/repos/sites';
import { getSettings } from '@/utils/settings/store';

export async function recordHealth(
  site: SiteKey,
  result: 'success' | 'empty' | 'error',
  adapterVersion: number,
): Promise<void> {
  const settings = await getSettings();
  const row = await recordCaptureResult(site, result, {
    failThreshold: settings.capture.failThreshold,
    adapterVersion,
  });
  await broadcast('evt.health.changed', { site, health: row.health });
}

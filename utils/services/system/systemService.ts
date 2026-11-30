/**
 * L3 · 系统能力与诊断包
 */
import { browser } from 'wxt/browser';
import type { Capabilities, DiagnosticsBundle } from '@/utils/shared/api-types';
import { DB_VERSION } from '@/utils/db/schema';
import { adapterVersions, importedAdapterCount } from '@/utils/adapters/registry';
import { getSettings, listMaskedProviders } from '@/utils/settings/store';
import { recentCaptureLogs } from '@/utils/db/repos/logs';
import { recent as recentAiJobs } from '@/utils/db/repos/aiJobs';
import { healthStats } from '../stats/statsService';
import { invalidateAdapterCache } from './adapterCache';

const BROWSER = (import.meta.env.BROWSER ?? 'chrome') as 'chrome' | 'firefox';

export async function capabilities(): Promise<Capabilities> {
  const settings = await getSettings();
  const isFirefox = BROWSER === 'firefox';
  const hasFsa = typeof FileSystemDirectoryHandle !== 'undefined';

  return {
    browser: isFirefox ? 'firefox' : 'chrome',
    sidePanel: isFirefox
      ? Boolean((browser as unknown as { sidebarAction?: unknown }).sidebarAction)
      : Boolean(browser.sidePanel),
    fileSystemAccess: hasFsa,
    // 目录选择器只在有 window 的页面可用（ADR-03）
    directoryPicker: !isFirefox && hasFsa,
    downloadsFallback: Boolean(browser.downloads),
    channel: isFirefox ? 'downloads' : settings.directory.channel,
    unlimitedStorage: true,
  };
}

export async function diagnostics(): Promise<DiagnosticsBundle> {
  const [caps, settings, health, logs, jobs, providers] = await Promise.all([
    capabilities(),
    getSettings(),
    healthStats(),
    recentCaptureLogs(50),
    recentAiJobs(20),
    listMaskedProviders(),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    protocolVersion: 1,
    dbVersion: DB_VERSION,
    appVersion: browser.runtime.getManifest().version,
    capabilities: caps,
    adapters: adapterVersions().map((a) => ({ ...a, imported: a.version > 0 })),
    captureLogs: logs,
    aiJobs: jobs,
    storage: health.storage,
    // 已脱敏：providers 里只有 apiKeyMask
    settings: { ...settings, ai: { ...settings.ai, providers } },
  };
}

export async function reloadAdapters(): Promise<{ reloaded: number }> {
  invalidateAdapterCache();
  return { reloaded: importedAdapterCount() };
}

export { DB_VERSION };

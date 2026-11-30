/**
 * L1 · Settings 默认值（PRD 7.2 的每一项都必须有默认）
 */
import type { Settings } from '@/utils/shared/types';

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 4,
  directory: {
    handleKey: '',
    displayPath: '',
    channel: 'fsa',
    subdir: 'AI对话数据',
  },
  capture: {
    autoSync: false,
    intervalMs: 300,
    retry: 1,
    failThreshold: 3,
    // 4 路并行：一条在主标签页，其余各自一个独立窗口（可见 → 会渲染、不被节流）。
    // 单条会话要「打开 + 翻屏」，串行一条 1.5~3 秒；4 路并行才能压到 1 秒以内。
    concurrency: 4,
    // 独立窗口是并行的前提：同窗口后台标签页是隐藏的，站点虚拟列表不渲染时
    // 会被判定「采不全」并回退串行。
    parallelWindows: true,
    // 停止/暂停时把已抓到的会话补导出成文件：默认开，别让一次停止丢掉整批成果
    saveOnStop: true,
  },
  classify: {
    activeSchemeId: '',
    allowAiOverwriteManual: false,
    batchSize: 10,
  },
  ai: {
    providers: [],
    defaultModelId: '',
    cheapModelId: '',
    timeoutMs: 45_000,
  },
  intent: {
    enabled: true,
    level1: false,
    allowList: [],
  },
  ui: {
    siteSort: 'fixed',
    pageSize: 50,
    autoPopup: true,
    floatingLauncher: true,
  },
  privacy: {
    keepIntentQuery: false,
  },
};

/** 数值型设置的范围约束（越界即 clamp，不报错） */
export const SETTINGS_RANGES = {
  'capture.intervalMs': [120, 3000],
  'capture.retry': [0, 3],
  'capture.failThreshold': [2, 10],
  'capture.concurrency': [1, 8],
  'classify.batchSize': [8, 12],
  'ai.timeoutMs': [5000, 180_000],
  'ui.pageSize': [10, 200],
} as const;

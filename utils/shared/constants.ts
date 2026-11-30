/**
 * L0 · 站点表与全局常量
 *
 * SITE_TABLE 是「站点元信息」的唯一来源：manifest 的 host_permissions、
 * 站点管理页、适配器 match() 全部从这里派生（ARCHITECTURE §12.1）。
 */
import type { SiteKey } from './types';
import { SITE_KEYS } from './types';

export interface SiteMeta {
  key: SiteKey;
  /** 展示名 */
  name: string;
  /** 落盘子目录名（§8.1：与 site_name 一致，不用 key） */
  folder: string;
  /** 站点首页 / 对话页 */
  url: string;
  /** 用于 adapter.match 的域名（含新旧域名，不含通配） */
  hosts: string[];
  /** 用于 manifest host_permissions / content_scripts matches 的匹配模式 */
  hostPatterns: string[];
  needsLogin: boolean;
  supportsThinking: boolean;
  supportsAttachments: boolean;
  supportsFullScan: boolean;
  /** 产品定义顺序 */
  order: number;
  /**
   * 本地问答：不是可采集站点。
   *
   * 这类条目只为了给「插件内提问」沉淀出来的会话一个 site 归属，
   * 不参与站点管理、批量采集、覆盖率分母与平台维度图表。
   */
  local?: boolean;
}

const site = (m: Omit<SiteMeta, 'order'>): SiteMeta => ({ ...m, order: 0 });

export const SITE_TABLE: Record<SiteKey, SiteMeta> = {
  deepseek: site({
    key: 'deepseek',
    name: 'DeepSeek',
    folder: 'DeepSeek',
    url: 'https://chat.deepseek.com/',
    hosts: ['chat.deepseek.com'],
    hostPatterns: ['https://chat.deepseek.com/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  doubao: site({
    key: 'doubao',
    name: '豆包',
    folder: 'Doubao',
    url: 'https://www.doubao.com/chat/',
    hosts: ['www.doubao.com', 'doubao.com'],
    hostPatterns: ['https://*.doubao.com/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  kimi: site({
    key: 'kimi',
    name: 'Kimi',
    folder: 'Kimi',
    url: 'https://www.kimi.com/',
    hosts: ['www.kimi.com', 'kimi.com', 'kimi.moonshot.cn'],
    hostPatterns: ['https://*.kimi.com/*', 'https://*.moonshot.cn/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  qianwen: site({
    key: 'qianwen',
    name: '千问',
    folder: 'Qianwen',
    url: 'https://www.qianwen.com/',
    hosts: ['www.qianwen.com', 'qianwen.com', 'tongyi.aliyun.com', 'chat.qwen.ai'],
    hostPatterns: [
      'https://www.qianwen.com/*',
      'https://chat.qwen.ai/*',
      'https://tongyi.aliyun.com/*',
    ],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  yuanbao: site({
    key: 'yuanbao',
    name: '腾讯元宝',
    folder: 'Yuanbao',
    url: 'https://yuanbao.tencent.com/',
    hosts: ['yuanbao.tencent.com'],
    hostPatterns: ['https://yuanbao.tencent.com/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  wenxin: site({
    key: 'wenxin',
    name: '文心一言',
    folder: 'Wenxin',
    url: 'https://wenxin.baidu.com/',
    hosts: ['wenxin.baidu.com', 'yiyan.baidu.com'],
    hostPatterns: ['https://wenxin.baidu.com/*', 'https://yiyan.baidu.com/*'],
    needsLogin: true,
    supportsThinking: false,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  chatglm: site({
    key: 'chatglm',
    name: '智谱清言',
    folder: 'ChatGLM',
    url: 'https://chatglm.cn/',
    hosts: ['chatglm.cn', 'www.chatglm.cn', 'chat.z.ai'],
    hostPatterns: ['https://chatglm.cn/*', 'https://chat.z.ai/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  xinghuo: site({
    key: 'xinghuo',
    name: '讯飞星火',
    folder: 'Xinghuo',
    url: 'https://xinghuo.xfyun.cn/',
    hosts: ['xinghuo.xfyun.cn'],
    hostPatterns: ['https://xinghuo.xfyun.cn/*'],
    needsLogin: true,
    supportsThinking: false,
    supportsAttachments: false,
    supportsFullScan: true,
  }),
  minimax: site({
    key: 'minimax',
    name: 'MiniMax Agent',
    folder: 'MiniMax',
    url: 'https://agent.minimax.cn/',
    hosts: ['agent.minimax.cn', 'agent.minimaxi.com'],
    hostPatterns: ['https://agent.minimax.cn/*', 'https://agent.minimaxi.com/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  ima: site({
    key: 'ima',
    name: '腾讯 ima',
    folder: 'ima',
    url: 'https://ima.qq.com/',
    hosts: ['ima.qq.com'],
    hostPatterns: ['https://ima.qq.com/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  chatgpt: site({
    key: 'chatgpt',
    name: 'ChatGPT',
    folder: 'ChatGPT',
    url: 'https://chatgpt.com/',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    hostPatterns: ['https://chatgpt.com/*'],
    needsLogin: true,
    supportsThinking: true,
    supportsAttachments: true,
    supportsFullScan: true,
  }),
  local: site({
    key: 'local',
    name: '本地问答',
    folder: 'Local',
    url: '',
    hosts: [],
    hostPatterns: [],
    needsLogin: false,
    supportsThinking: false,
    supportsAttachments: false,
    supportsFullScan: false,
    local: true,
  }),
};

// 顺序即产品定义顺序（INTERFACES §1.2）
SITE_KEYS.forEach((k, i) => {
  SITE_TABLE[k].order = i;
});

export const SITE_META_LIST: SiteMeta[] = SITE_KEYS.map((k) => SITE_TABLE[k]);

/**
 * 「可采集站点」= SITE_TABLE 去掉本地问答。
 *
 * 凡是把站点当**平台**看的地方（站点管理行数、批量采集清单、覆盖率分母、
 * 平台维度图表）都必须用这一份，否则本地问答会被当成第 12 个平台。
 */
export const CAPTURE_SITE_META_LIST: SiteMeta[] = SITE_META_LIST.filter((m) => !m.local);

/** 「本地问答」的 site key（用于会话归属与界面展示） */
export const LOCAL_SITE = 'local' as const;

/** 是否是可采集站点（本地问答返回 false） */
export function isCaptureSite(key: string): boolean {
  const meta = (SITE_TABLE as Record<string, SiteMeta>)[key];
  return meta !== undefined && !meta.local;
}

/** 是否是本地问答会话 */
export function isLocalSite(key: string): boolean {
  return key === LOCAL_SITE;
}

/**
 * 已下线站点（暂时性问题，不是永久删除）。
 *
 * 从 SITE_TABLE / SITE_KEYS 里摘掉一个站点后，**历史数据还在库里**：
 * conversations.site、accounts.site、sites 表、导出目录名都可能留着旧 key。
 * 如果不做兜底，这些会话在列表里会裸露成 `site: "grok"`，导出的目录也会变成
 * 小写 key。所以这里保留展示名 / 目录名，只把它从「可采集站点」里摘出去。
 *
 * 重新上线时：把条目加回 SITE_TABLE，然后从这里删掉即可。
 */
export const RETIRED_SITES: Record<string, { name: string; folder: string; url: string }> = {
  grok: { name: 'Grok', folder: 'Grok', url: 'https://grok.com/' },
  // 2026-11 主动下掉：单会话为主、没有稳定侧边栏，维护成本高于收益
  duckai: { name: 'Duck.ai', folder: 'DuckAI', url: 'https://duck.ai/' },
  // 2026-11 主动下掉：域名不可达 / 页面结构不稳定，保留历史数据展示名与目录名
  claude: { name: 'Claude', folder: 'Claude', url: 'https://claude.ai/' },
  gemini: { name: 'Gemini', folder: 'Gemini', url: 'https://gemini.google.com/' },
};

/** 站点展示名：现行站点 → 已下线站点 → 原始 key */
export function siteDisplayName(key: string): string {
  return (SITE_TABLE as Record<string, SiteMeta>)[key]?.name ?? RETIRED_SITES[key]?.name ?? key;
}

/** 站点首页：已下线站点仍可跳转，方便回看历史会话；本地问答没有首页，返回 null */
export function siteHomeUrl(key: string): string | null {
  const url = (SITE_TABLE as Record<string, SiteMeta>)[key]?.url ?? RETIRED_SITES[key]?.url ?? null;
  // 本地问答的 url 是空串：不能让它以 '' 传进 tabs.create（会被当成非法地址）
  return url || null;
}

/** 是否为已下线站点（数据仍在，但不再可采集） */
export function isRetiredSite(key: string): boolean {
  return !(key in SITE_TABLE) && key in RETIRED_SITES;
}

/** manifest host_permissions 与 content_scripts.matches 共用的单一来源 */
export const HOST_PERMISSIONS: string[] = Array.from(
  new Set(SITE_META_LIST.flatMap((s) => s.hostPatterns)),
);

/* ──────────────────────────── 运行期阈值 ──────────────────────────── */

export const LIMITS = {
  PAGE_SIZE: 50,
  MAX_PAGE_SIZE: 200,
  /** readiness：DOM 稳定窗口 */
  STABLE_MS: 500,
  /** readiness：整体超时 */
  READINESS_TIMEOUT_MS: 15_000,
  /** 自动同步去重窗口 */
  AUTO_SYNC_DEDUP_MS: 60_000,
  /** manifest 写盘防抖 */
  MANIFEST_DEBOUNCE_MS: 2_000,
  /** Port 心跳，用于续 SW 空闲计时 */
  PORT_HEARTBEAT_MS: 20_000,
  /** token ≈ 字符数 / 1.5（ADR-10 唯一口径） */
  CHARS_PER_TOKEN: 1.5,
  /** 分类占比超过该值提示「建议拆分」 */
  OVER_SPLIT_RATIO: 0.3,
  /** 关键词 Top N */
  KEYWORDS_TOP_N: 60,
  /** 关键词缓存有效期 */
  KEYWORDS_TTL_MS: 7 * 24 * 3_600_000,
  /** AI 分类单条标题 / 首轮提问截断 */
  CLASSIFY_TITLE_MAX: 60,
  CLASSIFY_QUERY_MAX: 300,
  CLASSIFY_NOTE_MAX: 200,
  /** 容量阈值（诊断面板提示归档） */
  CAPACITY_WARN: { conversations: 50_000, messages: 2_000_000 },
} as const;

export const RPC_TIMEOUTS = {
  DEFAULT: 10_000,
  // 单页采集包含「虚拟列表往上翻屏」：不设时间预算，翻完为止。
  // 0 = 不限时，避免长对话翻到一半被掐断（早期 20s/30s/150s 都这么挂过）
  CAPTURE_ACTIVE: 0,
  AI_JOB: 60_000,
} as const;

export const PORT_NAMES = ['capture', 'ai', 'export'] as const;

/**
 * 「节拍」端口：后台每 50ms 敲一下，隐藏标签页里的 sleep 靠它推进。
 *
 * Chrome 会把隐藏标签页的 setTimeout 压到 ≥1 秒。翻屏一屏本来 100ms，节流后变 1s，
 * 多标签并行等于白开（这是「开了并发也没变快」的真正原因）。端口消息投递不受
 * 计时器节流影响，所以拿它当「心跳时钟」用。
 */
export const TICK_PORT_NAME = 'aick-tick';
/** 节拍间隔：越小越精确，越大越省 CPU。50ms 对翻屏足够 */
export const TICK_INTERVAL_MS = 50;
export type PortName = (typeof PORT_NAMES)[number];

/** 单站目录名 */
export function siteFolder(site: SiteKey): string {
  return (SITE_TABLE as Record<string, SiteMeta>)[site]?.folder ?? RETIRED_SITES[site]?.folder ?? site;
}

export function siteName(site: SiteKey): string {
  return siteDisplayName(site);
}

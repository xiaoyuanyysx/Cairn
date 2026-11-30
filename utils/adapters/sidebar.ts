/**
 * L2 · 侧边栏行识别（站点无关）
 *
 * 现在的 AI 站点侧边栏几乎都是 Tailwind + div：条目上既没有 <a href>，
 * 也没有可用的类名，只有 `data-session-id` 这类 id 属性和一段
 * `.text-ellipsis` 文本（如千问 PC 版）：
 *
 *   <div data-session-id="9af6..." data-session-active="true" class="group relative flex ...">
 *     <div class="text-ellipsis whitespace-nowrap overflow-hidden ...">BYOK概念定义</div>
 *     <button data-session-id="9af6..." aria-haspopup="menu">…</button>
 *   </div>
 *
 * 这里把「找行 / 取 id / 取标题 / 判选中 / 点击」收敛成纯 DOM 函数，
 * 适配器与单测共用；新增站点只改选择器配置，不动流程。
 */
import { textOf } from './dom';

/** 会话条目上常见的 id 属性（按可信度排序） */
export const ROW_ID_ATTRS = [
  'data-session-id',
  'data-sessionid',
  'data-conversation-id',
  'data-conversationid',
  'data-conv-id',
  'data-chat-id',
  'data-chatid',
  'data-thread-id',
  'data-dialog-id',
  // 文心一言的会话行是 `data-lid="9049122031989083869"`；不认它就没有会话 id，
  // 批量采集只能靠点击（侧边栏没展开时点不动），整批报「未能打开目标会话」
  'data-lid',
] as const;

export const ROW_ID_SELECTORS = ROW_ID_ATTRS.map((a) => `[${a}]`);

/** 标题容器的兜底选择器：Tailwind 截断类 → 语义类名 */
const TITLE_FALLBACK_SELECTORS = [
  '[class*="text-ellipsis"]',
  '[class*="ellipsis"]',
  '[class*="truncate"]',
  '[class*="line-clamp"]',
  '[class*="conv-title"]',
  '[class*="conversation-title"]',
  '[class*="item-title"]',
  '[class*="chat-title"]',
  '[class*="title"]',
  '[class*="name"]',
];

/** 行的操作按钮/时间戳文本，不能混进标题 */
const JUNK_LINE =
  /^(置顶|取消置顶|更多|分享|重命名|删除|归档|新建对话|新对话|Pin|Unpin|More|Share|Rename|Delete|Archive|\.{3}|…)$/i;
/**
 * 「整行就是时间」的文本：会话标题清洗时要整行剔掉。
 *
 * 各站点写法差别很大（千问 `11-20`、Kimi `3 小时前`、元宝 `昨天`、豆包 `11月20日`…），
 * 漏一种，那段时间就会粘进标题里，导出文件名变成「周报整理 昨天.md」。
 */
const DATE_LINE =
  /^(\d{1,2}:\d{2}(?::\d{2})?|刚刚|刚才|今天|今日|昨天|昨日|前天|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,3}\s*(?:秒|分钟|分|小时|天|日|周|星期|个月|月|年)\s*前|\d{1,2}月\d{1,2}日|\d{4}年\d{1,2}月\d{1,2}日|\d{1,2}[-/]\d{1,2}|\d{4}[-/]\d{1,2}[-/]\d{1,2})$/;

/**
 * 侧边栏里跟会话同级、但**不是会话**的固定入口：通知中心、服务通知、消息中心…
 *
 * 豆包把「服务通知」放在 `conversation-list-v2-item` 里，跟对话长得一模一样，
 * 采集时会被当成一个会话打开（点开是抖音商城的订单通知），既污染列表，
 * 还会因为「一个消息都没有」被判成解析失败。
 *
 * 只做整串匹配（允许尾部未读数字/括号计数），用户自己起的近似标题不会被误伤。
 */
const SYSTEM_ROW_LABELS =
  '服务通知|通知中心|系统通知|系统消息|站内通知|站内信|消息中心|消息通知|客服消息|我的通知|全部通知';

/**
 * 整串匹配：允许尾部未读数（`服务通知 3`、`服务通知(3)`、`服务通知 3条未读`），
 * 但标签后面还有正文就不算（用户真的聊过「服务通知怎么关」这类话题）。
 */
const SYSTEM_ROW_TITLE = new RegExp(
  `^(?:${SYSTEM_ROW_LABELS})(?:[（(]?\\d{1,3}[)）]?)?(?:条)?(?:未读|新消息|条新消息)?$`,
);

/** 行自身属性 / 链接路径上的「非会话」标记（新式站点的 testid 常带 notice） */
const SYSTEM_ROW_ATTRS = [
  'data-testid',
  'data-type',
  'data-item-type',
  'data-conversation-type',
  'data-module',
  'data-entry',
  'data-kind',
  'data-category',
];
const SYSTEM_ROW_MARK = /(^|[^a-z])(notice|notification|system-?message|system-?notice|announcement)([^a-z]|$)/i;
const SYSTEM_ROW_HREF = /(^|\/)(notice|notices|notification|notifications|system-?message|announcement)(\/|$)/i;

/**
 * 一眼就不是会话页的路径段（下载/插件/设置/帮助…）。
 * 星火的「星火插件」→ `/browser-plugin-download` 就是靠这个剔掉的。
 */
const NON_CHAT_HREF =
  /(?:^|[-/])(?:download|downloads|plugin|plugins|extension|extensions|skill|skills|market|store|pricing|price|plans?|settings?|preferences|profile|billing|invite|feedback)(?:[-/]|$)/i;

/**
 * 「新建对话」入口：几乎每个站点的侧边栏顶部都有，而且往往和会话行是**同一个组件**
 * （同一个 class、同样可点、同样带图标），只是文案不同。
 *
 * 它一旦被当成一条会话，批量采集就会「打开它 → 落到空白新会话 → 采不到消息 →
 * 失败或存成一份空记录」；如果它在列表第一条，还会让人以为「批量抓取只会抓新建对话」。
 */
const NEW_CHAT_LABELS =
  '新建对话|新对话|新建聊天|新聊天|新建会话|新会话|新的对话|开启新对话|开始新对话|发起新对话|创建新对话|New chat|New conversation|Start new chat|Start a new chat';

/**
 * 整串匹配，允许尾部带快捷键（`新建对话 Ctrl+K` / `New chat ⌘K`）。
 * 只要后面还跟着真正的标题就不算（用户聊过「新建对话按钮在哪」这类话题）。
 */
const NEW_CHAT_TITLE = new RegExp(
  `^(?:${NEW_CHAT_LABELS})(?:[\\s·+＋]*(?:(?:Ctrl|⌘|Cmd|Shift|Alt)[\\s+＋]*)?[A-Za-z0-9]{0,3})?$`,
  'i',
);

/** 只可能是「新建会话」的链接：`/chat`、`/chat/bot`、`/chat/new`… */
const NEW_CHAT_HREF = /^\/chat(?:\/bot)?\/?(?:new|create)?\/?$/i;

/**
 * 侧边栏的「分组标题」：置顶 / 今天 / 更早… 跟会话行同级、也是同样式的文本，
 * 但点不开、也没有 id。MiniMax 的「置顶」被当成会话后，批量采集会去打开它，
 * 落地的是空白页；列表阶段它还会占掉一条名额。
 *
 * 只做整串匹配：用户真聊过「置顶是什么意思」不会被误伤。
 */
const GROUP_LABELS =
  '置顶|已置顶|取消置顶|今天|昨天|前天|今天早些时候|最近7天|最近七天|本周|上周|本月|更早|较早|近30天|近一个月|所有对话|全部对话|历史对话|对话历史|历史记录|会话记录|会话列表|对话列表|聊天记录|最近对话|最近会话|最近任务|最近项目|我的对话|我的会话|Pinned|Today|Yesterday|Previous 7 Days|Previous 30 Days|Older';
const GROUP_ROW_TITLE = new RegExp(`^(?:${GROUP_LABELS})$`, 'i');

/**
 * 跟会话同级、但其实是站点功能区/标签栏的入口（讯飞星火的「定时任务」就是这样
 * 被抓成会话的）。这些栏目上的链接没有会话 id，点开也不是一条对话。
 */
const NAV_ROW_LABELS =
  '定时任务|我的任务|任务中心|任务|收藏|收藏夹|发现|探索|应用|应用中心|插件|插件市场|插件中心|市场|模型广场|知识库|工作台|智能体|智能体广场|智能体中心|AI应用|我的应用|技能|技能中心|技能连接器|连接器|发现广场|问答历史|问答记录|历史问答|远程|远程控制|定时|插件・技能|插件与技能|插件和技能|技能与插件|工具|工具集|文档|笔记|文档库|回收站|模板|案例|案例库|学习中心|活动|公告|设置|偏好设置|帮助|帮助中心|帮助与反馈|意见反馈|反馈|通知|消息|更新日志|新功能|我的|个人中心|个人资料|账号|账号设置|登录|注册|退出登录|升级|会员';
const NAV_ROW_TITLE = new RegExp(`^(?:${NAV_ROW_LABELS})(?:\\s*[（(]?\\d{1,3}[)）]?)?$`, 'i');

/* ────────────────────── 路由形状：hash 路由站点 ────────────────────── */

/**
 * hash 路由（`https://site.com/#/chat/abc123`）里的路径部分。
 *
 * ima / MiniMax / 文心一言的部分版本都是 hash 路由：`new URL(href).pathname` 永远是 `/`，
 * 于是「会话链接」在扩展眼里全一样 —— 侧边栏几十条会被去重成一条（用户看到的
 * 「只认出一条会话 / 未解析到会话列表」就是这个），批量也拿不到能区分会话的身份。
 */
export function hashRoutePath(href: string): string | null {
  const i = href.indexOf('#');
  if (i < 0) return null;
  const raw = href.slice(i + 1).replace(/^!?/, '');
  if (!raw) return null;
  const path = raw.startsWith('/') ? raw : `/${raw}`;
  const clean = path.split('?')[0] ?? '';
  if (!clean || clean === '/') return null;
  // 只认「路由型」hash：`#!/chat/abc`、`#/conversation/abc`，不认 `#top` / `#section-2`
  if (!/^\/(?:chat|chats|c|conversation|conversations|chatbot|app|apps|assistant|agent|session|sessions|thread|threads|workspace|knowledge)\b/i.test(clean)) {
    return null;
  }
  return clean;
}

/** URL 的「路由路径」：优先 pathname，纯 SPA 壳则用 hash 路由 */
export function routePathOf(u: URL): string {
  const viaHash = hashRoutePath(u.href);
  if (viaHash && (u.pathname === '/' || u.pathname === '' || u.pathname === '/index.html')) return viaHash;
  return u.pathname;
}

/**
 * 「页面身份」键：origin + 路由路径 + 查询串。
 *
 * 不能只留 pathname：hash 路由站点所有行都变成 `https://site/`，去重时互相吞掉。
 * 也不能留整个 href：`?from=history` 这类追踪参数会让同一行在两次采集里对不上。
 */
export function routeKeyOf(href: string): string {
  try {
    const u = new URL(href, location.href);
    const p = routePathOf(u).replace(/\/+$/, '');
    // 只保留「带会话 id 的查询参数」：`?from=history` 这类追踪参数会让同一行对不上
    const idq: string[] = [];
    for (const k of ID_QUERY_KEYS) {
      const v = u.searchParams.get(k) ?? hashQueryOf(u).get(k);
      if (v) idq.push(`${k}=${v}`);
    }
    return `${u.origin}${p}${idq.length ? `?${idq.sort().join('&')}` : ''}`;
  } catch {
    return href;
  }
}

/** 这一行是不是「页面框架文字」（分组标题 / 功能区入口 / 新建对话） */
export function isChromeTitle(title: string): boolean {
  const raw = (title ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return true;
  if (GROUP_ROW_TITLE.test(raw.replace(/\s+/g, ''))) return true;
  if (NEW_CHAT_TITLE.test(raw)) return true;
  if (NAV_ROW_TITLE.test(raw)) return true;
  return false;
}

/**
 * 这个链接看起来指向「某条会话」吗。
 *
 * 只看「路径里有个 6 个字符以上的段」会把 `/skills`、`/plugins` 这类固定路由
 * 也算成会话（于是「技能连接器」被留下、真会话反而被挤掉）。要求：
 * 段必须挂在会话型路由下面，且不是 new/login/settings 这类固定词。
 */
const CONV_HREF_RE =
  /\/(?:chat|chats|c|conversation|conversations|chatbot|app|apps|assistant|agent|session|sessions|thread|threads)\/(?:[^/?#]+\/)*([A-Za-z0-9_-]{6,})/;

function hrefHasConvId(href: string): boolean {
  if (!href) return false;
  try {
    const u = new URL(href, location.href);
    const hit = CONV_HREF_RE.exec(routePathOf(u));
    if (!hit) return false;
    const seg = hit[1]!;
    return !/^(new|create|login|settings?|index|home|share)$/i.test(seg);
  } catch {
    return false;
  }
}

export function isNonChatRowTitle(title: string): boolean {
  return SYSTEM_ROW_TITLE.test(title.replace(/\s+/g, ''));
}

/** 这一行是不是「新建对话」入口（不是会话） */
export function isNewChatRowTitle(title: string): boolean {
  return NEW_CHAT_TITLE.test(title.replace(/\s+/g, ' ').trim());
}

/** 链接是否只指向「新建会话」页（没有会话 id） */
export function isNewChatHref(href: string): boolean {
  if (!href) return false;
  try {
    const p = new URL(href, location.href).pathname;
    return NEW_CHAT_HREF.test(p);
  } catch {
    return false;
  }
}

/**
 * 这一行是不是「非会话入口」。
 * 判断顺序：标题整串命中 → 行属性带 notice 语义 → 链接指向通知页。
 */
export function isNonChatRow(node: Element, title: string): boolean {
  if (isNonChatRowTitle(title)) return true;
  if (isNewChatRowTitle(title)) return true;

  const anchor = node.matches('a[href]') ? node : node.querySelector('a[href]');
  const href = anchor?.getAttribute('href') ?? '';

  // 分组标题（置顶/今天/更早）：一定不是会话，链接也不会带会话 id
  if (GROUP_ROW_TITLE.test(title.replace(/\s+/g, ''))) return true;

  // 功能区/标签栏入口：只在「没有会话级链接」时才丢 —— 真实会话标题恰好叫
  // 「任务」「收藏」时，它的行是带 id 的链接，不会被误杀。
  if (NAV_ROW_TITLE.test(title.replace(/\s+/g, ' ').trim())) {
    const abs = anchor ? (anchor as HTMLAnchorElement).href : '';
    if (!abs || !hrefHasConvId(abs)) return true;
  }

  for (const attr of SYSTEM_ROW_ATTRS) {
    const v = node.getAttribute(attr);
    if (v && SYSTEM_ROW_MARK.test(v)) return true;
  }

  if (href && SYSTEM_ROW_HREF.test(href)) return true;

  /**
   * 链接指向的是功能页（下载/插件/设置…）→ 这一行不是会话。
   *
   * 讯飞星火侧边栏里的「星火插件」和会话行同构、同样可点，href 是
   * `/browser-plugin-download`；它被当成会话后，批量采集点开它、页面没有会话可采，
   * 整个任务就停在那里（用户看到的「抓到了技能连接器标签栏，抓完就停了」）。
   *
   * 用「黑名单」而不是「必须解出会话 id」：DeepSeek 是 `/a/chat/s/{id}`、
   * 部分站点是 `/c/{id}`，白名单式判断会把这些真会话一起误杀。
   */
  if (href) {
    try {
      const path = new URL(href, location.href).pathname;
      if (NON_CHAT_HREF.test(path)) return true;
    } catch {
      /* 解析不了就不判 */
    }
  }

  return false;
}

export interface SidebarRow {
  node: Element;
  /** data-* id 值（没有则 null） */
  id: string | null;
  /** 绝对 URL（没有链接则空串） */
  href: string;
  title: string;
  /** 行上显示的时间（只有日期粒度：`YYYY-MM-DD`） */
  lastMessageAt?: string;
}

/** 本地日期 → `YYYY-MM-DD` */
function ymdLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 本地时间 → `YYYY-MM-DDTHH:mm:00+08:00`。
 *
 * 行上给了「时分」（`10:30` / `昨天 10:30` / `3 小时前`）时才用：文件名能精确到分钟，
 * 同一个标题的多次会话不会互相覆盖；只有日期时仍然只写日期。
 */
function isoLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return (
    `${ymdLocal(d)}T${p(d.getHours())}:${p(d.getMinutes())}:00` +
    `${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
  );
}

/** 这些属性上挂着时间（`<time datetime>`、`data-*`、鼠标悬停提示） */
const TIME_ATTRS = [
  'datetime',
  'data-time',
  'data-timestamp',
  'data-msg-time',
  'data-message-time',
  'data-created-at',
  'data-updated-at',
  'data-last-message-at',
  'data-last-time',
  'data-last-active-time',
  'data-date',
  'title',
] as const;
const TIME_ATTR_SELECTOR = [...TIME_ATTRS].map((a) => `[${a}]`).join(',');

/**
 * 属性值 → 日期。
 *
 * `title` 走严格模式：它常常是「完整会话标题」，只有整串就是一个日期/时刻才算数，
 * 否则标题里写着「11月20日的会议」会被当成时间。
 */
function dateFromAttrValue(raw: string, strict: boolean): string | undefined {
  const s = raw.trim();
  if (!s || s.length > 40) return undefined;
  // 纯数字时间戳（秒 / 毫秒）
  if (/^\d{10,13}$/.test(s)) {
    const ts = Number(s);
    if (Number.isFinite(ts) && ts > 0) {
      const d = new Date(s.length <= 10 ? ts * 1000 : ts);
      if (!Number.isNaN(d.getTime())) return ymdLocal(d);
    }
    return undefined;
  }
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (!m) return undefined;
  if (strict && !/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(s)) {
    return undefined;
  }
  // 只取日期部分：`2025-11-20T23:00:00Z` 直接 slice 比 new Date 按时区换算更稳，
  // 不会在东八区把日期整体挪一天
  return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
}

function timeFromAttrs(node: Element): string | undefined {
  for (const attr of TIME_ATTRS) {
    const raw = node.getAttribute(attr);
    const t = raw ? dateFromAttrValue(raw, attr === 'title') : undefined;
    if (t) return t;
  }
  let els: Element[] = [];
  try {
    els = Array.from(node.querySelectorAll(TIME_ATTR_SELECTOR)).slice(0, 6);
  } catch {
    els = [];
  }
  for (const el of els) {
    for (const attr of TIME_ATTRS) {
      const raw = el.getAttribute(attr);
      // title 走严格模式：它常常只是「完整标题」或按钮说明（「更多」）
      const t = raw ? dateFromAttrValue(raw, attr === 'title') : undefined;
      if (t) return t;
    }
  }
  return undefined;
}

const RE_ISO_DAY = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
const RE_CN_YMD = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/;
const RE_CN_MD = /^(\d{1,2})\s*月\s*(\d{1,2})\s*日$/;
const RE_SHORT_MD = /^(\d{1,2})[-/](\d{1,2})$/;
const RE_CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const RE_REL_AGO = /^(\d{1,3})\s*(秒|分钟|分|小时|个?小时|天|日|周|个?星期|个?月|年)\s*前$/;
const RE_WEEKDAY = /^(?:周|星期|礼拜)([一二三四五六日天])$/;
const RE_EN_MD = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,\s*(\d{4}))?$/i;
const WEEKDAY_INDEX: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
const EN_MONTH_INDEX: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

/** 年 / 月 / 日 → Date（非法日期返回 null，避免 2月31日 之类被推进下个月） */
function dayOf(y: number, m: number, d: number): Date | null {
  if (!Number.isFinite(y) || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  return dt.getMonth() === m - 1 && dt.getDate() === d ? dt : null;
}

/** 只给到「月日」时按今年算；算出来比今天还晚一天以上，说明是去年 */
function fromMonthDay(month: number, day: number, now: Date): Date | null {
  const d = dayOf(now.getFullYear(), month, day);
  if (!d) return null;
  if (d.getTime() - now.getTime() > 86_400_000) return dayOf(now.getFullYear() - 1, month, day);
  return d;
}

/** 纯日期文本 → Date（不含时分） */
function parseDateOnly(line: string, now: Date): Date | null {
  let m = RE_ISO_DAY.exec(line);
  if (m) return dayOf(Number(m[1]), Number(m[2]), Number(m[3]));

  m = RE_CN_YMD.exec(line);
  if (m) return dayOf(Number(m[1]), Number(m[2]), Number(m[3]));

  m = RE_CN_MD.exec(line) ?? RE_SHORT_MD.exec(line);
  if (m) return fromMonthDay(Number(m[1]), Number(m[2]), now);

  if (/^(今天|今日|today)$/i.test(line)) return new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (/^(昨天|昨日|yesterday)$/i.test(line)) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return d;
  }
  if (line === '前天') {
    const d = new Date(now);
    d.setDate(d.getDate() - 2);
    return d;
  }

  m = RE_WEEKDAY.exec(line);
  if (m) {
    // 侧边栏的「周一」指的是**最近一个**周一（今天就是周一 → 今天）
    const target = WEEKDAY_INDEX[m[1]!]!;
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - ((d.getDay() - target + 7) % 7));
    return d;
  }

  m = RE_EN_MD.exec(line);
  if (m) {
    const month = EN_MONTH_INDEX[m[1]!.toLowerCase()]!;
    const day = Number(m[2]);
    if (m[3]) return dayOf(Number(m[3]), month, day);
    return fromMonthDay(month, day, now);
  }
  return null;
}

/** 「刚刚 / N 分钟前 / N 小时前」→ 具体时刻；「N 天前」这类只到日 */
function parseRelative(line: string, now: Date): string | undefined {
  if (/^(刚刚|刚才|just\s*now)$/i.test(line)) return isoLocal(new Date(now));
  const m = RE_REL_AGO.exec(line);
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = m[2]!;
  const d = new Date(now);
  if (unit === '秒') {
    d.setSeconds(d.getSeconds() - n);
    return isoLocal(d);
  }
  if (unit === '分钟' || unit === '分') {
    d.setMinutes(d.getMinutes() - n);
    return isoLocal(d);
  }
  if (unit.endsWith('小时')) {
    d.setHours(d.getHours() - n);
    return isoLocal(d);
  }
  if (unit === '天' || unit === '日') {
    d.setDate(d.getDate() - n);
    return ymdLocal(d);
  }
  if (unit.endsWith('星期') || unit === '周') {
    d.setDate(d.getDate() - n * 7);
    return ymdLocal(d);
  }
  if (unit.endsWith('月')) {
    d.setMonth(d.getMonth() - n);
    return ymdLocal(d);
  }
  d.setFullYear(d.getFullYear() - n);
  return ymdLocal(d);
}

/** 一段文本 → 时间（`10:30` / `昨天` / `11-20` / `3 小时前` / `昨天 10:30`） */
function parseLineTime(line: string, now: Date): string | undefined {
  const t = line.trim();
  // 太长的多半是标题，别硬套
  if (!t || t.length > 40) return undefined;

  // 「昨天 10:30」「11月20日 10:30」「2025-11-20 10:30」
  const withClock = /^(.*?)[\s,，]+(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(t);
  if (withClock) {
    const day = parseDateOnly(withClock[1]!.trim(), now);
    const c = RE_CLOCK.exec(withClock[2]!);
    if (day && c) {
      day.setHours(Number(c[1]), Number(c[2]), 0, 0);
      return isoLocal(day);
    }
  }

  // 纯时刻（今天 10:30）
  const c = RE_CLOCK.exec(t);
  if (c) {
    const d = new Date(now);
    d.setHours(Number(c[1]), Number(c[2]), 0, 0);
    return isoLocal(d);
  }

  const rel = parseRelative(t, now);
  if (rel) return rel;

  const day = parseDateOnly(t, now);
  return day ? ymdLocal(day) : undefined;
}

/**
 * 行文本 → 时间。
 *
 * 从**后往前**找：时间几乎总挂在行的末尾。整行不是时间、但末尾那一段是
 * （`BYOK概念定义 昨天`，标题和时间在同一个 inline 行里时 innerText 就是这样）
 * 也认 —— 这是「行上有日期却读不出来」最常见的一种。
 */
function timeFromText(text: string, now: Date): string | undefined {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    const hit = parseLineTime(lines[i]!, now);
    if (hit) return hit;
  }

  // 单行/两行的行：末尾那个词可能就是时间
  if (lines.length <= 2) {
    const last = lines[lines.length - 1];
    if (!last) return undefined;
    const parts = last.split(' ').filter(Boolean);
    if (parts.length < 2) return undefined;
    for (const take of [2, 1]) {
      if (parts.length <= take) continue;
      const hit = parseLineTime(parts.slice(-take).join(' '), now);
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * 行上显示的时间（`YYYY-MM-DD`，给了时分时是带时区的 ISO）。
 *
 * 侧边栏这一格很值钱：站点的消息区几乎都不渲染时间戳，没有它 `lastMessageAt`
 * 只能退到「采集时间」——导出的 Markdown 文件名里就永远是导出那一天，本地文档
 * 列表按「消息时间」排序也就全挤在同一天（用户反馈的「日期不对」）。
 *
 * 三个来源，按可信度：
 *  1. 属性和语义标签（`<time datetime>`、`data-time`、悬停 `title`）；
 *  2. 行自己的文本（整行是时间，或行尾那一段是时间）；
 *  3. 往上一两层的行容器 —— 配置选择器经常只命中包住标题的 `<a>`，
 *     时间格其实是它的兄弟节点。
 */
export function rowTimeOf(node: Element, now: Date = new Date()): string | undefined {
  const byAttr = timeFromAttrs(node);
  if (byAttr) return byAttr;

  const own = textOf(node);
  const byText = timeFromText(own, now);
  if (byText) return byText;

  let up: Element | null = node.parentElement;
  for (let i = 0; i < 2 && up; i++, up = up.parentElement) {
    const doc = up.ownerDocument;
    if (!up || up === doc?.body || up === doc?.documentElement) break;
    const upText = textOf(up);
    if (upText.length <= own.length) continue;
    // 只认「除了这一行自己的文字之外没多出多少」的祖先：再往上就是整个列表了
    const extra = upText.replace(own, '').replace(/\s+/g, ' ').trim();
    if (!extra || extra.length > 40) break;
    const hit = parseLineTime(extra, now) ?? timeFromText(extra, now);
    if (hit) return hit;
  }
  return undefined;
}

export interface RowQuery {
  listSelectors?: string[];
  listTitleSelectors?: string[];
  /**
   * 当前页面 URL。配置选择器一条都没命中时，用它推断「会话链接长什么样」
   * （`/chat/{id}`、`/c/{id}`…）再从页面里把会话链接捞回来。
   */
  pageUrl?: URL;
  /**
   * 整串排除的标题：页面里的账号名。
   *
   * 智谱清言的侧边栏底部是账号区，它和会话行同样是「可点的 div + 一行文字」，
   * 配置里的 `[class*="name"]` 会把它抓成会话 —— 列表只剩这一条，标题还是用户名
   * （用户反馈的「把用户名识别成标题、只有一个对话」）。账号名是页面已知值，
   * 按整串排除最准；真的叫这个名字的会话会带会话链接/id，不会被误伤。
   */
  excludeTitles?: string[];
}

function safeQueryAll(root: ParentNode, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

function safeQuery(root: ParentNode, selector: string): Element | null {
  try {
    return root.querySelector(selector);
  } catch {
    return null;
  }
}

/** 同一选择器组里，只要第一个有命中的（保留旧行为，避免导航链接混进列表） */
function nodesFromGroup(doc: ParentNode, selectors: string[]): Element[] {
  for (const sel of selectors) {
    const els = safeQueryAll(doc, sel);
    if (els.length) return els;
  }
  return [];
}

/** 只保留最外层节点：`div[data-session-id]` 里还嵌着 `button[data-session-id]` */
function outermost(nodes: Element[]): Element[] {
  if (nodes.length < 2) return nodes;
  return nodes.filter((n) => !nodes.some((o) => o !== n && o.contains(n)));
}

function inDocOrder<T extends Element>(nodes: T[]): T[] {
  return [...nodes].sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
}

function readIdAttr(el: Element): string | null {
  for (const attr of ROW_ID_ATTRS) {
    const v = el.getAttribute(attr);
    if (v && v.trim().length >= 4) return v.trim();
  }
  return null;
}

/**
 * 取行自身的 id；允许往上找 5 层（有的站点把 id 挂在 <li> / 分组包装层上）。
 * 祖先节点文本明显超过这一行说明是列表容器而不是单行，直接放弃。
 */
export function rowIdOf(node: Element): string | null {
  let cur: Element | null = node;
  const ownLen = textOf(node).length;
  for (let i = 0; i < 5 && cur; i++, cur = cur.parentElement) {
    const id = readIdAttr(cur);
    if (id) {
      if (i === 0) return id;
      // 越往上越可能爬到「整个列表」上：要求这一层的文本仍然接近单行
      const len = textOf(cur).length;
      return len <= Math.max(160, ownLen + 60) ? id : null;
    }
  }
  // 有的站点把 id 挂在**行内**的元素上（文心一言是标题壳上的 `data-lid`）：
  // 只往上看会漏掉，行就没有 id，批量采集只能退化成「点一下试试」。
  try {
    for (const sel of ROW_ID_SELECTORS) {
      const inner = node.querySelector(sel);
      const id = inner ? readIdAttr(inner) : null;
      if (id) return id;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** 行文本被重复了两遍（「你好 你好」/「ABAB」）—— 取一半 */
function collapseDoubled(text: string): string {
  if (text.length < 6) return text;
  const n = text.length;
  if (n % 2 === 0) {
    const half = text.slice(0, n / 2).trim();
    if (half && half === text.slice(n / 2).trim()) return half;
  }
  const parts = text.split(/\s+/).filter(Boolean);
  if (parts.length >= 2 && parts.length % 2 === 0) {
    const h = parts.length / 2;
    if (parts.slice(0, h).join(' ') === parts.slice(h).join(' ')) return parts.slice(0, h).join(' ');
  }
  return text;
}

export function cleanRowTitle(raw: string): string {
  if (!raw) return '';
  const lines = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const kept = lines.filter((l) => !JUNK_LINE.test(l) && !DATE_LINE.test(l));
  let text = (kept.length ? kept : lines).join(' ').replace(/\s+/g, ' ').trim();
  /**
   * 标题和时间挤在同一行时（`BYOK概念定义 昨天`，innerText 不会为 inline 元素换行），
   * 行尾那段时间会跟着进标题，导出成「BYOK概念定义 昨天_2026-11-27.md」。
   * 只在**后面还有正文**时砍掉，避免把整行就是时间的条目削成空标题。
   */
  const words = text.split(' ');
  while (words.length > 1 && DATE_LINE.test(words[words.length - 1]!)) words.pop();
  text = words.join(' ').trim();
  // 文心一言的会话行同时渲染「标题」和「悬停提示」，取整行文本就变成
  // 「我测试一下 项目分享.docx 等2个文件 我测试一下 项目分享.docx 等2个文件」——
  // 导出的文件名、批量按标题匹配全部跟着坏掉
  const flat = collapseDoubled(text);
  return flat.length > 160 ? flat.slice(0, 160) : flat;
}

/** 行标题：配置选择器 → title 属性 → 截断类容器 → 整行文本 */
export function rowTitleOf(node: Element, extra: string[] = []): string {
  for (const sel of extra) {
    const el = safeQuery(node, sel);
    const t = cleanRowTitle(textOf(el));
    if (t) return t;
  }

  const titled = node.matches('[title]') ? node : safeQuery(node, '[title]');
  if (titled) {
    const t = cleanRowTitle(titled.getAttribute('title') ?? '');
    if (t) return t;
  }

  for (const sel of TITLE_FALLBACK_SELECTORS) {
    const el = safeQuery(node, sel);
    const t = cleanRowTitle(textOf(el));
    if (t) return t;
  }

  return cleanRowTitle(textOf(node));
}

function hrefOf(node: Element): string {
  const anchor = (node.closest('a[href]') ?? safeQuery(node, 'a[href]')) as HTMLAnchorElement | null;
  if (!anchor) return '';
  const raw = anchor.getAttribute('href') ?? '';
  // javascript:/# 这类“假链接”当作没有链接
  if (!raw || raw === '#' || /^javascript:/i.test(raw)) return '';
  return anchor.href || '';
}

/** 一眼不像「列表行」的节点：正文太长、或明显是消息气泡 */
/** 「这是消息，不是会话行」的属性标记（各站点挂在消息容器上的那种） */
const MESSAGE_MARK_SELECTOR =
  '[data-message-author-role],[data-message-id],[data-message-role],[data-conversation-role],[data-qa-pair-id],[data-turn-id],[data-msg-id]';

function plausibleRowNode(node: Element): boolean {
  if (textOf(node).length > 300) return false;
  /**
   * 消息容器本身也常常带 `data-lid` / `data-session-id`（文心一言的
   * `.chat-qa-container` 就挂着当前会话的两个 id）。把它当成「会话行」，
   * `collectRows` 就会多出一条标题等于正文开头的假行 ——
   * 于是「用侧边栏行标题当标题」会选到它，导出的标题变成「项目分享.docx」。
   */
  try {
    if (node.matches(MESSAGE_MARK_SELECTOR)) return false;
  } catch {
    /* 无效选择器忽略 */
  }
  if (node.querySelector('[data-message-author-role],[data-message-id],[data-conversation-role]')) {
    return false;
  }
  return true;
}

/** 多个节点要在 8 层以内共享祖先（且不能是 body），才算同一个侧边栏列表 */
function looksLikeList(nodes: Element[]): boolean {
  if (nodes.length < 2) return true;
  const first = nodes[0]!;
  const need = Math.ceil(nodes.length * 0.8);
  let p: Element | null = first.parentElement;
  // MiniMax 的会话行分在「项目」「最近任务」几个分组里，共同祖先进侧栏根节点，
  // 往往在第 5–7 层 —— 只往回看 4 层会判成「零散 data-*id」，整条通道被丢掉。
  for (let i = 0; i < 8 && p; i++, p = p.parentElement) {
    if (p === first.ownerDocument.body || p === first.ownerDocument.documentElement) return false;
    if (nodes.filter((n) => p!.contains(n)).length >= need) return true;
  }
  return false;
}

/** 账号名/昵称的容器：它们跟会话行同级，但点开是账号菜单，不是对话 */
const ACCOUNT_TITLE_SELECTORS = [
  '[class*="user-name"]',
  '[class*="username"]',
  '[class*="userName"]',
  '[class*="nickname"]',
  '[class*="nickName"]',
  '[class*="account-name"]',
  '[class*="accountName"]',
  '[class*="profile-name"]',
  '[class*="user-info"] [class*="name"]',
  '[class*="userInfo"] [class*="name"]',
  '[class*="user"] [class*="name"]',
  '[class*="account"] [class*="name"]',
  '[class*="profile"] [class*="name"]',
  '[class*="avatar"] + [class*="name"]',
  '[data-testid*="account"] [class*="name"]',
  '[data-testid*="user"] [class*="name"]',
  '[data-testid*="profile"]',
];

/** 页面上「账号名」的文本（最多取几条）：用于把账号行从会话列表里剔掉 */
export function pageAccountTitles(doc: ParentNode): string[] {
  const out: string[] = [];
  for (const sel of ACCOUNT_TITLE_SELECTORS) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(sel)).slice(0, 4);
    } catch {
      continue;
    }
    for (const el of els) {
      // 正文里的「用户名样式」不是账号区（消息气泡里的 name 容器也算），别把对话标题剔掉
      try {
        if (el.closest('article,[class*="markdown"],[class*="message-"],[class*="msg-"],[class*="bubble"]')) continue;
      } catch {
        /* 选择器异常时不排除 */
      }
      const t = cleanRowTitle(textOf(el)).replace(/\s+/g, '');
      // 昵称都很短；长文本更可能是「用户名 + 一串说明」，不做排除
      if (t.length >= 1 && t.length <= 24 && !out.includes(t)) out.push(t);
    }
  }
  return out;
}

/**
 * 收集侧边栏行。
 *
 * 三条通道（按可信度叠加，不再「二选一」）：
 *  1. `data-*id` 行（新式 Tailwind 侧边栏）——命中 ≥2 条且能组成一个列表时采用；
 *  2. 站点配置的 `listSelectors`（老式 a[href] / 固定类名）；
 *  3. 结构兜底：类名全改、配置全废时，用「当前页面的会话路由形状」把会话链接捞回来。
 *
 * 早先 1、2 是互斥的（`trustIdPass ? idNodes : configured`）：一旦页面里恰好多出
 * 两个带 `data-session-id` 的无关节点，配置选择器就被整个丢掉，侧边栏认成 0 条。
 */
export function collectRows(doc: ParentNode, q: RowQuery): SidebarRow[] {
  const ownerDoc = (doc.nodeType === 9 ? doc : doc.ownerDocument) as Document | null;
  const accountTitles = pageAccountTitles(doc);
  const query: RowQuery = {
    ...q,
    excludeTitles: [...(q.excludeTitles ?? []), ...accountTitles],
  };

  const idNodes = outermost(safeQueryAll(doc, ROW_ID_SELECTORS.join(','))).filter(plausibleRowNode);
  const configured = outermost(nodesFromGroup(doc, q.listSelectors ?? []));

  // 零散的 data-*id 不能采信：≥2 条必须能组成一个列表，单独一条只有在没有配置选择器时才用
  const idTrust =
    (idNodes.length >= 2 && looksLikeList(idNodes)) || (idNodes.length === 1 && !configured.length);
  const confTrust = configured.length > 0 && looksLikeList(configured);

  const passes: Element[][] = [];
  if (idTrust && confTrust) passes.push(idNodes, configured);
  else if (idTrust) passes.push(idNodes);
  else if (configured.length) passes.push(configured); // 老行为：配置命中就尊重它

  let rows = mergeRows(passes.map((nodes) => toRows(nodes, query)));

  // 只认出零星几条（<3）时继续兜底：这往往意味着配置通道命中的其实是导航链接
  // ——智谱 / MiniMax / ima 的侧边栏是「div + onClick」，配置里的 `nav a[href]`
  // 只能捞到「设置 / 用户 / 置顶」，真正的会话一条都没进来。停在 1 条上，
  // 用户看到的就是「只有一个对话」。
  if (rows.length < 3 && ownerDoc) {
    rows = mergeRows([rows, discoverRowsByUrl(ownerDoc, q.pageUrl)]);
  }
  // 还是没有像样的列表：可能是「div + onClick」的侧边栏，按同构可点兄弟节点再猜一次
  if (rows.length < 3 && ownerDoc) {
    rows = mergeRows([rows, discoverRowsByStructure(ownerDoc)]);
  }

  // 结构兜底不经过 toRows，这里再统一剔一次账号名/分组词
  const banned = new Set(query.excludeTitles ?? []);
  rows = rows.filter((r) => {
    const key = r.title.replace(/\s+/g, '').trim();
    if (banned.has(key)) return false;
    return !isNonChatRow(r.node, r.title);
  });

  return rows;
}

/** 节点组 → 行（取标题、剔掉通知类入口） */
function toRows(nodes: Element[], q: RowQuery): SidebarRow[] {
  const banned = (q.excludeTitles ?? []).map((t) => t.replace(/\s+/g, '').trim()).filter(Boolean);
  const rows: SidebarRow[] = [];
  for (const node of inDocOrder(nodes)) {
    const title = rowTitleOf(node, q.listTitleSelectors ?? []);
    if (!title) continue;
    // 账号名 / 用户昵称：跟会话行同级、同样可点，但不是会话
    if (banned.length && banned.includes(title.replace(/\s+/g, '').trim())) continue;
    // 通知中心/服务通知这类固定入口跟会话同级出现，但不是对话，直接丢掉
    if (isNonChatRow(node, title)) continue;
    const href = hrefOf(node);
    // 链接只指向 `/chat` 这种「新建」页：标题可能被 icon 化（只剩一个加号），
    // 但 href 不会骗人
    if (href && isNewChatHref(href)) continue;
    const when = rowTimeOf(node);
    rows.push({ node, id: rowIdOf(node), href, title, ...(when ? { lastMessageAt: when } : {}) });
  }
  return rows;
}

/** 合并多趟结果：同一行可能既是 `data-*id` 节点、又命中配置选择器 / 又是个会话链接 */
function mergeRows(passes: SidebarRow[][]): SidebarRow[] {
  const out: SidebarRow[] = [];
  const byNode = new Set<Element>();
  const byKey = new Map<string, number>();
  /** 一行「更有身份」：有链接 > 有 id > 只有标题 */
  const rank = (r: SidebarRow): number => (r.href ? 2 : r.id ? 1 : 0);
  for (const rows of passes) {
    for (const row of rows) {
      if (byNode.has(row.node)) continue;
      // href 优先做身份（行容器和它内部的 <a> 会给出同一个 href）；
      // 没有链接时退到标题 —— 侧边栏里同名会话极少。
      // 用 routeKeyOf 而不是「去掉 #」：hash 路由站点的会话 id 就在 hash 里，
      // 去掉之后几十条会话会互相去重成一条。
      const key = row.href ? `h:${routeKeyOf(row.href)}` : `t:${titleKeyOf(row.title)}`;
      const at = byKey.get(key);
      if (at !== undefined) {
        /**
         * 同一行在页面里可能有多份渲染（响应式副本 / 悬停卡片）：标题一样，
         * 身份却不一样 —— 先出现的那份常常只有标题，后面那份才带 `data-lid`。
         * 以前「先到先得」会把有 id 的那份丢掉，行没有 id 就只能靠点击，
         * 侧边栏一收起整批就停在当前页。这里换成「身份更全的那份胜出」。
         */
        const prev = out[at];
        if (prev && rank(row) > rank(prev)) {
          byNode.delete(prev.node);
          byNode.add(row.node);
          out[at] = row;
        }
        continue;
      }
      byNode.add(row.node);
      byKey.set(key, out.length);
      out.push(row);
    }
  }
  // 多趟结果按文档顺序排（视觉顺序 = 用户看到的顺序）
  return out.sort((a, b) =>
    a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
}

function titleKeyOf(raw: string): string {
  return cleanRowTitle(raw)
    .replace(/[…\.·]+$/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/* ────────────────────── 结构兜底：按会话链接形状找行 ────────────────────── */

/** 会话路由前缀（当前页 URL 的第一段），`/chat/{id}`、`/c/{id}` 这类 */
const CONV_ROUTE_RE = /^\/(chat|chats|c|conversation|conversations|chatbot|app|assistant|agent)\//i;

/** 路径末段是这些词时不是会话（新建/设置/登录…固定入口） */
const NON_CONV_SEGMENT =
  /^(new|create|login|logout|signin|signup|settings?|pricing|download|help|about|explore|discover|market|index|home|share|invite)([\s_-]|$)/i;

/** 这些容器里的链接是正文里的「相关对话」，不是侧边栏 */
const NON_SIDEBAR_SCOPE =
  'article,[class*="markdown" i],[class*="prose" i],[class*="message-" i],[class*="msg-" i],[class*="bubble" i],[class*="chat-content" i],[class*="answer" i]';

function convRoutePrefix(pageUrl?: URL): string | null {
  if (!pageUrl) return null;
  const hit = routePathOf(pageUrl).match(CONV_ROUTE_RE);
  return hit ? `/${hit[1]}/` : null;
}

function idLikeSegment(seg: string): string | null {
  if (!seg || seg.length < 6 || seg.length > 128) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(seg)) return null;
  if (NON_CONV_SEGMENT.test(seg)) return null;
  // 「几个小写单词用连字符连起来」是功能页 slug（`browser-plugin-download`、
  // `pricing-plans-compare`），不是会话 id：讯飞星火侧边的「星火插件」就是这么被
  // 当成会话的，批量采集点开它之后就停住了（后面没有会话可点）。
  if (/^[a-z]+(?:-[a-z]+){2,}$/.test(seg)) return null;
  return seg;
}

/**
 * 不依赖站点配置，按「当前页 URL 的形状」拼出另一条会话的地址。
 *
 * 侧边栏是 `div` + onClick 的站点（文心一言 / MiniMax / 星火）行上没有 `<a href>`，
 * 批量采集只能靠点击；侧边栏收起或虚拟列表没渲染时点不动，整批就报
 * 「未能打开目标会话」。有了这个模板，只要行上有 id 就能直接导航过去：
 *   `/search/{id}`、`/chat/general/{id}`、`/mavis?id=…`、`/desk?chatId=…` 都成立。
 * 拼不出来（URL 里本来就没有 id 形状）返回空串，绝不瞎猜。
 */
export function convUrlFromTemplate(id: string, pageUrl: URL): string {
  if (!id) return '';
  try {
    const u = new URL(pageUrl.href);
    const segs = u.pathname.split('/').filter(Boolean);
    const last = segs[segs.length - 1] ?? '';
    if (last && idLikeSegment(last) === last) {
      segs[segs.length - 1] = encodeURIComponent(id);
      return `${u.origin}/${segs.join('/')}${u.search}`;
    }
    for (const key of ID_QUERY_KEYS) {
      if (!u.searchParams.has(key)) continue;
      u.searchParams.set(key, id);
      return u.href;
    }
    return '';
  } catch {
    return '';
  }
}

/** 从会话链接的 pathname 里取会话 id（取最后一段，`/chat/bot/chat/{id}` 也成立） */
export function convIdFromPath(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const segs = pathname.slice(prefix.length).split('/').filter(Boolean);
  for (let i = segs.length - 1; i >= 0; i--) {
    const id = idLikeSegment(segs[i]!);
    if (id) return id;
  }
  return null;
}

/** 任意「会话型路由」前缀（不需要知道当前页用的是哪一个） */
const ANY_CONV_ROUTE =
  /^\/(?:chat|chats|c|conversation|conversations|chatbot|app|apps|assistant|agent|session|sessions|thread|threads|workspace|knowledge)\//i;

/** 会话 id 常见的查询参数名（hash 路由 + query 路由的站点用） */
const ID_QUERY_KEYS = [
  'chatId',
  'chat_id',
  'chatid',
  'conversationId',
  'conversation_id',
  'conversationid',
  'sessionId',
  'session_id',
  'sessionid',
  'dialogId',
  'dialog_id',
  'threadId',
  'thread_id',
  'convId',
  'conv_id',
  'cid',
  // MiniMax 的会话页是 `agent.minimax.cn/mavis?id=467066892829060`：只有 `id`。
  // 放在最后 —— 它太通用，前两轮（路径 / hash 路由）都拿不到时才会走这里。
  'id',
];

/**
 * 不依赖站点配置，从 URL 里认会话 id：路径 → hash 路由 → 查询参数。
 *
 * 有的站点（ima / MiniMax / 文心一言的某些版本）把会话放在 `#/chat/{id}` 或
 * `?chatId=...` 里，只读 pathname 等于永远读不到 —— 于是所有会话共用一个身份，
 * 互相覆盖，侧边栏也「只认出一条」。
 */
export function convIdFromAnywhere(u: URL): string | null {
  const viaPath = convIdFromUrlPath(u.pathname);
  if (viaPath) return viaPath;
  const viaHash = hashRoutePath(u.href);
  if (viaHash) {
    const id = convIdFromUrlPath(viaHash);
    if (id) return id;
  }
  for (const key of ID_QUERY_KEYS) {
    const v = u.searchParams.get(key) ?? hashQueryOf(u).get(key);
    const id = v ? idLikeSegment(v.trim()) : null;
    if (id) return id;
  }
  return null;
}

/** hash 里的查询串（`#/chat?id=xxx`）—— `u.searchParams` 读不到它 */
function hashQueryOf(u: URL): URLSearchParams {
  const i = u.hash.indexOf('?');
  return i >= 0 ? new URLSearchParams(u.hash.slice(i + 1)) : new URLSearchParams();
}

function convIdFromUrlPath(path: string): string | null {
  if (!ANY_CONV_ROUTE.test(path)) return null;
  const segs = path.split('/').filter(Boolean);
  // 跳过路由首段本身（chat / conversation …）
  for (let i = segs.length - 1; i >= 1; i--) {
    const id = idLikeSegment(segs[i]!);
    if (id) return id;
  }
  return null;
}

function insideSidebarScope(el: Element): boolean {
  try {
    if (el.closest(NON_SIDEBAR_SCOPE)) return false;
  } catch {
    /* 选择器异常当作不在正文里 */
  }
  return true;
}

function anchorTitleOf(a: Element): string {
  const attr = cleanRowTitle(a.getAttribute('title') ?? '');
  if (attr) return attr;
  const own = cleanRowTitle(textOf(a));
  if (own) return own;
  // 有的行把文字放在 <a> 的兄弟节点里（<a> 只包住图标）
  let p: Element | null = a.parentElement;
  for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
    const t = cleanRowTitle(textOf(p));
    if (t) return t.length <= 160 ? t : '';
  }
  return '';
}

/**
 * 结构兜底：不依赖任何类名，靠「当前页的会话路由形状」找侧边栏行。
 *
 * 约束三条，避免把正文里的「相关对话」「推荐问题」当成会话：
 *  1. 同源、路径以当前页的路由前缀开头、末段是 id 形状；
 *  2. 不在 markdown / 消息气泡等正文容器里；
 *  3. 行文本非空且不超过 120 字（会话标题就是这个量级）。
 */
export function discoverRowsByUrl(doc: Document, pageUrl?: URL): SidebarRow[] {
  const prefix = convRoutePrefix(pageUrl);
  if (!prefix || !pageUrl) return [];

  const rows: SidebarRow[] = [];
  const seen = new Set<string>();
  let anchors: HTMLAnchorElement[] = [];
  try {
    anchors = Array.from(doc.querySelectorAll('a[href]')) as HTMLAnchorElement[];
  } catch {
    return [];
  }

  for (const a of anchors) {
    let url: URL;
    try {
      url = new URL(a.getAttribute('href') ?? '', pageUrl.href);
    } catch {
      continue;
    }
    if (url.origin !== pageUrl.origin) continue;
    const id = convIdFromPath(routePathOf(url), prefix);
    if (!id) continue;
    if (!insideSidebarScope(a)) continue;

    const key = routeKeyOf(url.href);
    if (seen.has(key)) continue;

    const title = anchorTitleOf(a);
    if (!title || title.length > 120) continue;

    seen.add(key);
    rows.push({ node: a, id: null, href: url.href, title });
  }
  return rows;
}

/** 诊断用：页面里「像会话链接」的数量（和最终认出的行数对照，能区分「没链接」和「有链接没认出」） */
export function countChatAnchors(doc: ParentNode): number {
  try {
    return Array.from(doc.querySelectorAll('a[href]')).filter((a) => {
      const h = a.getAttribute('href') ?? '';
      if (/\/chat\//.test(h) || /^\/(c|conversation)\//.test(h)) return true;
      // hash 路由：`#/chat/{id}`、`#!/conversation/{id}`
      return Boolean(hashRoutePath(h));
    }).length;
  } catch {
    return 0;
  }
}

/* ─────────────── 结构兜底 ②：只有点击、没有链接的侧边栏 ─────────────── */

/**
 * 侧边栏（或导航栏）容器。元宝/豆包这类站点的会话行有两种写法：
 *  `<a href="/chat/{id}">`（上一条通道能覆盖）和 `<div onClick>`（没有任何链接），
 * 后者类名一哈希化就彻底认不出来，只能靠「一撮长得一样的可点兄弟节点」判断。
 */
const NAV_SCOPE_SELECTOR = [
  'nav',
  'aside',
  '[role="navigation"]',
  // 类名提示一律带 `i` 标志：CSS 属性选择器默认**区分大小写**，
  // 而组件库的类名常是 PascalCase/camelCase —— ima 的
  // `_expandableSidebarPanel_1o789_1` 就因为是大写 S，旧选择器一条都不命中，
  // 于是「未解析到会话列表」。
  '[class*="side" i]',
  '[class*="sidebar" i]',
  '[class*="nav" i]',
  '[class*="history" i]',
  '[class*="conv" i]',
  '[class*="session" i]',
  '[class*="thread" i]',
].join(',');

/** 整行就是一个文件名（附件区的文件 chip 会成组出现，别当成会话） */
const FILE_ROW_TITLE =
  /\.(pdf|docx?|xlsx?|pptx?|txt|csv|tsv|md|json|zip|rar|7z|png|jpe?g|gif|webp|mp3|mp4)$/i;

/** 导航/菜单里的固定词：出现这些说明这一撮是站点导航，不是会话列表 */
const NAV_JUNK =
  /^(首页|主页|产品|功能|价格|定价|文档|帮助|下载|设置|升级|会员|登录|注册|关于|联系我们|隐私|条款|更多|全部|展开|折叠|新建|搜索|发现|广场|智能体|应用|工作台|Home|Products?|Pricing|Docs?|Help|Download|Settings|Upgrade|Login|Sign|About|Terms|Privacy|More|New|Search|Explore|Apps?)$/i;

function looksClickable(el: Element): boolean {
  if (
    el.matches(
      'a[href],button,[role="button"],[role="link"],[role="tab"],[onclick],[data-href],[data-url],[tabindex]:not([tabindex="-1"])',
    )
  ) {
    return true;
  }
  try {
    return Boolean(el.querySelector('a[href],button,[role="button"],[onclick]'));
  } catch {
    return false;
  }
}

function rowTextRangeIn(el: Element): number {
  return textOf(el).replace(/\s+/g, ' ').trim().length;
}

/**
 * 结构兜底：从「一撮同构的可点兄弟节点」里认出侧边栏会话行。
 *
 * 只在链接通道一条都没拿到时才跑（有链接就说明站点结构没变，不必猜）。
 * 保守起见要求：≥3 行、每行有 2–80 字文本、文本互不相同、至少两行标题像人写的，
 * 且容器是 nav/aside/侧栏语义。伪命中最多带来几条失败记录，不会污染已有会话。
 */
export function discoverRowsByStructure(doc: Document): SidebarRow[] {
  let scopes: Element[] = [];
  try {
    scopes = Array.from(doc.querySelectorAll(NAV_SCOPE_SELECTOR)).slice(0, 40);
  } catch {
    scopes = [];
  }

  let best: { rows: SidebarRow[]; score: number } | null = null;
  for (const scope of scopes) {
    if (scope === doc.body || scope === doc.documentElement) continue;
    // 正文里的推荐问题/相关阅读也会成组，先排掉
    if (insideSidebarScope(scope) === false) continue;
    if (!scopePassesGeometry(scope)) continue;
    const hit = scanScope(scope, 400);
    if (hit && (!best || hit.score > best.score)) best = hit;
  }

  /**
   * 一条都没找到时整页扫一遍。
   *
   * ima / MiniMax 这类站点的 class 全哈希化（`index-module__xxx`），既没有
   * nav/aside，也没有 side/history/conv 语义 —— 按 scope 找一个都找不到，
   * 于是「未解析到会话列表」。会话行真正的不变量跟 class 无关：左侧竖排、
   * 每行短文本、成组、可点。所以最后按整页扫，靠几何和分组把关。
   */
  if (!best && doc.body) {
    const hit = scanScope(doc.body, 1200, true);
    if (hit) best = hit;
  }

  // 分数太低说明只是「一堆可点文字」，宁可不认
  if (best && best.score >= 14) return best.rows;
  // 单会话站点只有 2 行：放宽到 2 行 + 高分才认（批量时也就这一条）
  if (best && best.rows.length >= 2 && best.score >= 22) return best.rows;
  return [];
}

/**
 * 侧边栏的几何特征：靠左、竖长，或者类名里带侧栏语义。
 * 顶部导航栏是「宽而矮」，正文是「居中 + 很宽」，都不会命中。
 */
function scopePassesGeometry(scope: Element): boolean {
  const rect = (scope as HTMLElement).getBoundingClientRect?.();
  if (!rect || rect.width <= 0 || rect.height <= 0) return true; // jsdom：没有布局信息
  const cls = typeof scope.className === 'string' ? scope.className : '';
  const sideShaped = rect.left < window.innerWidth * 0.4 && rect.height > 40;
  const sideNamed = /(side|nav|history|conv|session|thread|menu|list|left|drawer)/i.test(cls);
  return sideShaped || sideNamed;
}

/** 结构兜底的一个候选行组（诊断用：能看出「有节点但被打分挡掉」） */
export interface RowGroupCandidate {
  parent: string;
  count: number;
  score: number;
  titles: string[];
}

/**
 * 诊断：列出「结构兜底看到的所有候选行组」，不管分数够不够。
 *
 * 侧边栏认出 0 条时，用户导出的快照里只有 `count: 0`，看不出是页面里
 * 根本没有成组的行，还是有行但被导航词/几何校验打掉 —— 这里把两者分开。
 */
export function diagnoseRowGroups(doc: Document, limit = 5): RowGroupCandidate[] {
  const sink: RowGroupCandidate[] = [];
  let scopes: Element[] = [];
  try {
    scopes = Array.from(doc.querySelectorAll(NAV_SCOPE_SELECTOR)).slice(0, 20);
  } catch {
    scopes = [];
  }
  for (const scope of scopes) {
    if (scope === doc.body || scope === doc.documentElement) continue;
    if (!scopePassesGeometry(scope)) continue;
    scanScope(scope, 300, false, sink);
  }
  if (!sink.length && doc.body) scanScope(doc.body, 900, false, sink);
  return sink.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** 在一段范围里找「一撮同构的可点兄弟节点」 */
function scanScope(
  scope: Element,
  maxNodes: number,
  strictGeometry = false,
  sink?: RowGroupCandidate[],
): { rows: SidebarRow[]; score: number } | null {
  const scopeCls = typeof scope.className === 'string' ? scope.className : '';
  let best: { rows: SidebarRow[]; score: number } | null = null;
  let scanned = 0;

  for (const parent of Array.from(scope.querySelectorAll('*'))) {
    if (++scanned > maxNodes) break;
    const children = Array.from(parent.children);
    // 2 个也可能是一个侧边栏（ima 只有「测试 / 你好」两条会话）：
    // 以前要求 ≥3，两条会话的站点永远认不出列表
    if (children.length < 2) continue;

    // 正文里的段落组 / 推荐问题不是会话列表
    try {
      if (
        parent.closest(
          'article,[class*="markdown" i],[class*="message-" i],[class*="bubble" i],[class*="chat-content" i],[class*="chat-qa" i],[data-qa-pair-id],[data-conversation-role],[class*="question-flow" i]',
        )
      ) {
        continue;
      }
    } catch {
      /* ignore */
    }

    const groups = new Map<string, Element[]>();
    for (const child of children) {
      const sig = `${child.tagName}.${typeof child.className === 'string' ? child.className.trim().slice(0, 60) : ''}`;
      const arr = groups.get(sig);
      if (arr) arr.push(child);
      else groups.set(sig, [child]);
    }

    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const rows: SidebarRow[] = [];
      const titles = new Set<string>();
      let junk = 0;
      let clickable = 0;

      for (const el of group) {
        const len = rowTextRangeIn(el);
        if (len < 2 || len > 120) continue;
        if (looksClickable(el)) clickable++;
        const title = cleanRowTitle(textOf(el));
        if (!title) continue;
        if (NAV_JUNK.test(title) || isChromeTitle(title)) {
          junk++;
          continue;
        }
        const key = title.replace(/\s+/g, '').toLowerCase();
        if (titles.has(key)) continue;
        titles.add(key);
        const when = rowTimeOf(el);
        rows.push({
          node: el,
          id: rowIdOf(el),
          href: hrefOf(el),
          title,
          ...(when ? { lastMessageAt: when } : {}),
        });
      }

      // 正常侧边栏至少 3 条；容器本身带侧栏语义时放宽到 2 条（单会话站点）
      const scopeNamed = /(side|nav|history|conv|session|thread)/i.test(scopeCls);
      const minRows = scopeNamed ? 2 : group.length >= 3 ? 3 : 2;
      if (rows.length < minRows || titles.size < minRows) continue;
      if (junk >= rows.length) continue;
      // 「div + onClick」的侧边栏（ima 的 `_expandableSidebarPanel`）里一行都不是
      // a/button/tabindex —— 旧规则要求 60% 可点，于是整块被丢掉，用户看到
      // 「未解析到会话列表」。容器本身是侧栏语义时不再强制可点。
      if (!scopeNamed && clickable < Math.ceil(group.length * 0.6)) continue;
      if (scopeNamed) {
        if (rows.filter((r) => r.title.length >= 2).length < 2) continue;
      } else if (rows.filter((r) => r.title.length >= 4).length < 2) continue;
      // 附件区也会形成「几个同构可点兄弟」：整组都是文件名 → 不是会话
      if (rows.filter((r) => FILE_ROW_TITLE.test(r.title)).length >= Math.ceil(rows.length / 2)) continue;

      const cls = typeof parent.className === 'string' ? parent.className : '';
      let score = rows.length * 2 + Math.min(6, clickable);
      if (/(side|nav|history|conv|session|thread)/i.test(`${cls} ${scopeCls}`)) score += 6;
      if (scopeNamed) score += 4;
      if (clickable === rows.length) score += 4;
      // 行上带会话 id（`data-session-id` / `data-lid`…）是最硬的证据：
      // MiniMax 的功能区标签（插件・技能 / 定时 / 远程）和真会话行同分，
      // 有 id 的那一组才该赢
      const idN = rows.filter((r) => r.id).length;
      if (idN) score += 3 + Math.min(6, idN);
      if (parent !== scope) score += 2;
      // hash 路由：行上有 `#/chat/xxx` 这类链接，是会话的强证据
      if (rows.some((r) => r.href && hashRoutePath(r.href))) score += 6;

      // 几何校验：竖排 + 靠左，是「侧边栏列表」而不是「顶部导航/卡片墙」
      const rect = (parent as HTMLElement).getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0) {
        const left = rect.left < window.innerWidth * 0.4;
        const tall = rect.height > 80;
        const narrow = rect.width < window.innerWidth * 0.6;
        let stacked = true;
        let prevTop = -Infinity;
        for (const el of group) {
          const r = (el as HTMLElement).getBoundingClientRect?.();
          if (!r || r.height === 0) {
            stacked = false;
            break;
          }
          if (r.top < prevTop - 1) {
            stacked = false;
            break;
          }
          prevTop = r.top;
        }
        if (left && narrow && tall) score += 8;
        if (stacked) score += 4;
        if (strictGeometry && !(left && narrow)) continue;
      } else if (strictGeometry) {
        // 整页兜底时没有布局信息（jsdom / 隐藏标签）：只接受类名带侧栏语义的
        if (!/(side|nav|history|conv|session|thread|list|menu|left)/i.test(`${cls} ${scopeCls}`)) continue;
      }

      if (sink && rows.length >= 2) {
        const pcls = typeof parent.className === 'string' ? parent.className.trim().split(/\s+/)[0] ?? '' : '';
        sink.push({
          parent: `${parent.tagName.toLowerCase()}.${pcls}`,
          count: rows.length,
          score: Math.round(score),
          titles: rows.slice(0, 6).map((r) => r.title.slice(0, 24)),
        });
      }

      if (!best || score > best.score) best = { rows, score };
    }
  }
  return best;
}



const STATE_ATTRS = [
  'data-session-active',
  // 豆包：条目用 data-conversation-active="true" 标记当前会话，
  // 不认它就会去拿 document.title（「豆包 - 你的 AI 助手」）当对话标题
  'data-conversation-active',
  'data-active',
  'data-selected',
  'data-state',
  'aria-current',
  'aria-selected',
];

/**
 * 行是否处于选中态（当前打开的会话）。
 *
 * 只认行自己身上的标记：批量采集拿它判断「已经站在这一条上，不用再点」，
 * 判宽了就会把别的会话当成当前会话（整批安静地采同一条）。
 * 需要「宽松一点、只为找标题」时用 `isRowActiveLoose`。
 */
export function isRowActive(node: Element | null | undefined): boolean {
  if (!node) return false;
  return hasActiveMark(node);
}

/**
 * 宽松版：高亮不一定挂在行容器上。
 *
 * 文心一言把选中态挂在行**里面**的一层壳上，豆包/智谱把 `aria-current` 放在
 * 包裹层 —— 只查行自己会把真正打开的那条漏掉。这个版本只给「找会话标题」用，
 * 不参与「要不要点击」的决策。
 */
export function isRowActiveLoose(node: Element | null | undefined): boolean {
  if (!node) return false;
  if (hasActiveMark(node)) return true;
  let inner: Element[] = [];
  try {
    inner = Array.from(node.querySelectorAll(
      '[aria-current],[aria-selected],[data-active],[data-selected],[data-conversation-active],[data-state],[class*="active"],[class*="selected"],[class*="current"]',
    )).slice(0, 12);
  } catch {
    inner = [];
  }
  if (inner.some((el) => hasActiveMark(el))) return true;
  const up = node.parentElement;
  return Boolean(up && hasActiveMark(up) && textOf(up).length <= textOf(node).length + 40);
}

/** 节点自己身上有没有「选中」标记 */
function hasActiveMark(node: Element): boolean {
  for (const attr of STATE_ATTRS) {
    const v = node.getAttribute(attr);
    if (!v) continue;
    if (attr === 'aria-current') {
      if (v !== 'false') return true;
    } else if (/^(true|active|selected|on|page|open)$/i.test(v)) {
      return true;
    }
  }
  const cls = typeof node.className === 'string' ? node.className : '';
  return /(^|[\s_-])(active|selected|current)([\s_-]|$)/i.test(cls);
}

export function activeRow(doc: ParentNode, q: RowQuery): SidebarRow | null {
  const rows = collectRows(doc, q);
  return rows.find((r) => isRowActive(r.node)) ?? null;
}

/**
 * 合成点击：补一串**带真实坐标**的指针/鼠标事件，最后再 click。
 *
 * 为什么不再用 `el.click()`：
 *  1. `click()` 打出来的事件 `detail = 0`、`clientX/clientY = 0`。有的列表项
 *     （文心一言的历史条目就是）在 handler 里按坐标算「点的是不是标题」，
 *     坐标全 0 时直接 return —— 点了等于没点，批量采集于是整批「无法打开会话」。
 *  2. 有些行外面还套了一层透明遮罩/滚动容器，真正吃到事件的是**视口最上层**
 *     的那个元素。`elementFromPoint` 拿到的就是它，点击目标跟真人一致。
 *  3. 先补 `pointerover/mouseover/mousemove`：不少侧边栏在 hover 时才挂上
 *     onClick（懒绑定），少了这几步，第一下永远是空点。
 */
export function clickRow(node: Element): void {
  const el = node as HTMLElement;
  let cx = 0;
  let cy = 0;
  let target: Element = el;
  let hasLayout = false;
  try {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      hasLayout = true;
      cx = Math.round(rect.left + rect.width / 2);
      cy = Math.round(rect.top + rect.height / 2);
      const hit = el.ownerDocument?.elementFromPoint(cx, cy) ?? null;
      // 命中点落在这一行里才用它（更接近真人点到的那个子元素）；
      // 落到行外说明被弹层/遮罩盖着，别去点别人的东西
      if (hit && (hit === el || el.contains(hit))) target = hit;
    }
  } catch {
    /* 没有布局信息（jsdom）时按 0,0 点元素本身 */
  }

  const base: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: cx,
    clientY: cy,
    detail: 1,
  };
  const pointer = {
    ...base,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    width: 1,
    height: 1,
    pressure: 0.5,
  } as PointerEventInit;

  const seq: Array<[string, EventInit]> = [
    ['pointerover', pointer],
    ['mouseover', base],
    ['mousemove', base],
    ['pointerdown', pointer],
    ['mousedown', base],
    ['pointerup', { ...pointer, buttons: 0 }],
    ['mouseup', { ...base, buttons: 0 }],
  ];
  for (const [type, init] of seq) {
    try {
      if (type.startsWith('pointer') && typeof PointerEvent === 'function') {
        target.dispatchEvent(new PointerEvent(type, init));
      } else {
        target.dispatchEvent(new MouseEvent(type, init));
      }
    } catch {
      /* 老内核不支持 pointer* */
    }
  }
  /**
   * 最后这一下分两条路：
   *  - 有布局信息（真实浏览器）：派发带坐标、`detail: 1` 的 click。
   *    有的站点在 handler 里按坐标/`detail` 判「是不是真的点了」，`click()`
   *    打出来的 `detail = 0` 会被直接忽略。
   *  - 没有布局（jsdom / 隐藏标签页）：退回原生 `click()`，这条路上
   *    jsdom 也好、老内核也好，行为最稳。
   */
  if (hasLayout) {
    for (const t of target === el ? [el] : [target, el]) {
      try {
        t.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
      } catch {
        /* ignore */
      }
    }
  } else {
    try {
      el.click();
    } catch {
      try {
        el.dispatchEvent(new MouseEvent('click', base));
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * 同一行在页面里的**多份渲染**（响应式副本 / 悬停卡片 / 打印版）。
 *
 * 文心的历史列表在 DOM 里会出现 2~3 份，标题一模一样，只有其中一份是「活的」。
 * `collectRows` 按标题去重后只留第一份 —— 如果第一份是死副本，点击就完全没有反应，
 * 批量采集表现为「点了但打不开」。这里把同构容器里的同名行都找出来，逐个试。
 */
export function rowCopies(node: Element, limit = 4): Element[] {
  const out: Element[] = [node];
  const parent = node.parentElement;
  const gp = parent?.parentElement;
  if (!parent || !gp) return out;
  const sigOf = (el: Element): string => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] ?? '' : '';
    return `${el.tagName}.${cls}`;
  };
  const sig = sigOf(parent);
  const key = titleKeyOf(textOf(node));
  if (!key) return out;
  let groups: Element[] = [];
  try {
    groups = Array.from(gp.children).filter((c) => c !== parent && sigOf(c) === sig);
  } catch {
    return out;
  }
  for (const g of groups) {
    let hit: Element | null = null;
    try {
      hit =
        Array.from(g.children).find((c) => titleKeyOf(textOf(c)) === key) ??
        (titleKeyOf(textOf(g)) === key ? g : null);
    } catch {
      hit = null;
    }
    if (hit && !out.includes(hit)) out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * 一行的可点目标：行容器 → 真正显示标题的那个叶子节点 → 行内链接 / 按钮 → 包裹层。
 *
 * 「真正显示标题的叶子节点」很关键：真人点的是标题文字，站点也常把 onClick
 * 挂在这一层（`<span class="history-chat-title">`）。只点行容器时，事件从容器
 * 冒泡**向上**，挂在子节点上的处理函数永远收不到 —— 点了等于没点。
 */
export function rowClickCandidates(node: Element): Element[] {
  const out: Element[] = [node];
  const titleKey = titleKeyOf(textOf(node));
  /** 行内最像「标题文字」的叶子元素（无子元素、文本非空） */
  let leaf: Element | null = null;
  let leafScore = Infinity;
  try {
    const all = Array.from(node.querySelectorAll('*')).slice(0, 40);
    for (const el of all) {
      if (el.children.length) continue;
      const t = titleKeyOf(textOf(el));
      if (!t) continue;
      // 与整行标题等长的优先；否则取最长的那个（`+时间` 这类尾巴会被排除）
      const score = t === titleKey ? 0 : Math.abs(t.length - (titleKey.length || t.length));
      if (score < leafScore) {
        leafScore = score;
        leaf = el;
      }
      if (score === 0) break;
    }
  } catch {
    leaf = null;
  }
  if (leaf && leaf !== node) out.push(leaf);

  const anchor = node.matches('a[href]') ? node : node.querySelector('a[href]');
  if (anchor && anchor !== node && !out.includes(anchor)) out.push(anchor);
  // role=button/link 的壳（有的站点把它套在标题外面，点击逻辑挂在这层）
  const roleBtn = node.matches('[role="button"],[role="link"]')
    ? null
    : node.querySelector('[role="button"],[role="link"]');
  if (roleBtn && !out.includes(roleBtn)) out.push(roleBtn);
  for (const sel of TITLE_FALLBACK_SELECTORS.slice(0, 4)) {
    const el = safeQuery(node, sel);
    if (el && el !== node && !out.includes(el)) {
      out.push(el);
      break;
    }
  }
  /**
   * 有的站点把 onClick 挂在行的**包裹层**上（标题壳只是展示），合成点击打在内层
   * 不冒泡到 React 的处理函数。只在「包裹层文本仍然接近这一行」时补一个候选，
   * 避免把整张列表当成目标点掉。
   */
  const up = node.parentElement;
  if (up && !out.includes(up) && textOf(up).length <= textOf(node).length + 80) out.push(up);
  return out;
}

/** 「历史会话」面板的入口文案 */
const HISTORY_TOGGLE_LABELS =
  '对话历史|历史对话|历史记录|会话列表|对话列表|聊天记录|全部对话|所有对话|最近对话|最近的对话|更多的对话|历史会话|History|Chat history|Recent|Recent chats';

const HISTORY_TOGGLE_TITLE = new RegExp(`^(?:${HISTORY_TOGGLE_LABELS})$`, 'i');

/**
 * 把「历史会话」面板重新打开。
 *
 * 文心的浏览器侧边栏版（`?enter_type=sidebar_dialog`）是「对话 + 历史」二选一：
 * 历史面板在对话视图里是收起的。收起时行**还在 DOM 里**，但既没有 `data-lid`、
 * 也没有高亮，点了也没有任何反应 —— 批量采集于是整批报「未能打开目标会话」。
 * 所以「行看起来没用」（无 id / 无链接 / 无高亮）时也要试着把面板点开。
 *
 * 按文案找入口（`对话历史` / `Chat history` 这类），且只点「小节点」：
 * 标题栏/大容器点了会把页面弄乱。
 */
export function revealHistoryPanel(doc: Document): boolean {
  let nodes: Element[] = [];
  try {
    nodes = Array.from(
      doc.querySelectorAll('button,[role="button"],a,[aria-label],[title],[class*="history" i]'),
    ).slice(0, 900);
  } catch {
    return false;
  }
  for (const el of nodes) {
    const texts = [textOf(el), el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? ''];
    const hit = texts.some((t) => {
      const flat = t.replace(/\s+/g, ' ').trim();
      if (!flat || flat.length > 16) return false;
      return HISTORY_TOGGLE_TITLE.test(flat) || HISTORY_TOGGLE_TITLE.test(flat.replace(/\s+/g, ''));
    });
    if (!hit) continue;
    // 大容器（整块侧栏/正文）不点：命中它多半是祖先节点把标题文字包进来了
    if (el.children.length > 3) continue;
    if (textOf(el).length > 16) continue;
    /**
     * 入口常常只是个 `<span>对话历史</span>`（文心就是 `span.history-chat-title`），
     * onClick 挂在它的外面两三层。点自己没反应时，往上找一个「像按钮」的祖先再点。
     */
    const targets = [el, clickableAncestorOf(el)].filter((x): x is Element => Boolean(x));
    for (const target of targets) {
      try {
        clickRow(target);
        return true;
      } catch {
        /* 点不动就换下一个 */
      }
    }
  }
  return false;
}

/** 往上找「像按钮」的祖先：有 role/button 语义、带 onClick 常见类名，或本身就是 button */
function clickableAncestorOf(el: Element, maxDepth = 3): Element | null {
  let cur: Element | null = el.parentElement;
  for (let i = 0; i < maxDepth && cur; i++, cur = cur.parentElement) {
    if (cur.tagName === 'BUTTON' || cur.tagName === 'A') return cur;
    if ((cur.getAttribute('role') ?? '') === 'button') return cur;
    const cls = typeof cur.className === 'string' ? cur.className : '';
    if (/(btn|button|toggle|trigger|entry|item|header|title)/i.test(cls) && cur.children.length <= 4) return cur;
    if (cur === el.ownerDocument.body) return null;
  }
  return null;
}

/**
 * 这个元素现在点得动吗？
 *
 * 侧边栏抽屉收起时行还在 DOM 里，但零尺寸 / `pointer-events:none` ——
 * 合成点击不会有任何反应。这时应该交给上层「直接导航到会话地址」，
 * 而不是在这里干等三秒再失败。
 */
export function isClickableNow(el: Element): boolean {
  const doc = el.ownerDocument;
  let laidOut = false;
  try {
    laidOut = (doc?.documentElement?.getClientRects().length ?? 0) > 0;
  } catch {
    laidOut = false;
  }
  // jsdom / 隐藏标签页：没有布局信息，也无从判断，按「能点」处理（保持旧行为）
  if (!laidOut) return true;
  try {
    if (!el.getClientRects().length) return false;
  } catch {
    return true;
  }
  try {
    if (getComputedStyle(el as HTMLElement).pointerEvents === 'none') return false;
  } catch {
    /* 老内核 */
  }
  return true;
}

/** 从行往上找可滚动容器（侧边栏虚拟滚动时用来翻页） */
export function findScrollableAncestor(el: Element, maxDepth = 6): HTMLElement | null {
  let cur: Element | null = el.parentElement;
  for (let i = 0; i < maxDepth && cur; i++, cur = cur.parentElement) {
    const box = cur as HTMLElement;
    if (box.scrollHeight > box.clientHeight + 24) return box;
    let overflow = '';
    try {
      overflow = getComputedStyle(box).overflowY;
    } catch {
      overflow = '';
    }
    if (/(auto|scroll|overlay)/.test(overflow) && box.scrollHeight > box.clientHeight + 24) return box;
  }
  return null;
}

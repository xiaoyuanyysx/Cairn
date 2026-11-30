/**
 * 账号身份识别（昵称 + 登录态）。
 *
 * 「已经登录了却显示未识别」几乎都出在这两件事上：
 *
 *  1. **昵称取不到**。原来只用 `[class*="user-name"]` 这几个类名，只有 5 个站点配了
 *     专属选择器；其余站点是哈希类名，一律取不到 → 适配器退回「未知账号」→ 被
 *     占位名口径过滤掉 → 站点管理显示「未识别」。
 *  2. **登录态判反了**。原来只要页面上有一个 `a[href*="login"]` 且文本写着「登录」
 *     就判成未登录 —— 页脚链接、切换账号弹窗、隐藏的登录框全会命中。
 *
 * 这里改成「先找已登录证据，再找未登录证据」：只有**看得见**的登录按钮，
 * 且没有任何已登录证据时，才算未登录。昵称候选也扩到「头像 alt / 菜单按钮
 * 的 aria-label、title / 各种账号容器」，取不到就诚实返回 null，
 * 由上层存成「已登录 · 昵称未识别」，而不是当成没登录。
 */

export interface AccountIdentity {
  /** 昵称；null = 页面上没有任何可信来源 */
  name: string | null;
  /** 是否已登录 */
  loggedIn: boolean;
  avatarUrl?: string;
}

/** 昵称容器：从最可信到最宽，逐层放宽 */
const NAME_SELECTORS = [
  '[data-testid*="account"] [class*="name"]',
  '[data-testid*="user"] [class*="name"]',
  '[data-testid="user-menu"]',
  '[data-testid*="profile"]',
  '[class*="user-name"]',
  '[class*="userName"]',
  '[class*="username"]',
  '[class*="userNickname"]',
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
];

/**
 * 头像后面紧跟的那块文本（`<img class="xxx"><div class="yyy">昵称</div>`）。
 * 类名全是哈希时只有这个位置能拿到昵称，但它也很容易命中「头像 + 模型名」，
 * 所以单独一步、加更严的长度与结构校验。
 */
const NEXT_TO_AVATAR = [
  '[class*="avatar"] + *',
  'img[class*="avatar"] + *',
  '[class*="user"] img + *',
];

/** 昵称常常只存在于头像的 alt 里（类名是哈希的站点尤其如此） */
const AVATAR_ALT_SELECTORS = [
  'img[class*="avatar"][alt]',
  '[class*="avatar"] img[alt]',
  '[class*="user"] img[alt]',
  'button[class*="user"] img[alt]',
  'header img[alt]',
];

/** 用户菜单按钮上的 aria-label / title 也常写昵称 */
const LABEL_SELECTORS = [
  '[class*="user-menu"]',
  '[class*="userMenu"]',
  '[class*="user-info"]',
  '[class*="userInfo"]',
  '[class*="avatar"]',
  'button[class*="user"]',
  'button[class*="account"]',
  '[data-testid*="account"]',
  '[data-testid*="user"]',
];

const AVATAR_SELECTORS = [
  'img[class*="avatar"]',
  '[class*="avatar"] img',
  '[data-testid*="avatar"] img',
  'button[class*="user"] img',
  '[class*="user"] img[class*="avatar"]',
];

/** 可见头像 / 用户菜单 = 已登录 */
const LOGGED_IN_SELECTORS = [
  '[class*="avatar"] img',
  '[class*="avatar"][style*="background-image"]',
  '[data-testid*="avatar"]',
  '[class*="user-avatar"]',
  '[class*="userAvatar"]',
  '[class*="user-menu"]',
  '[class*="userMenu"]',
  '[data-testid="accounts-profile-button"]',
];

const PLACEHOLDER_ALT = /^(avatar|头像|用户头像|用户|账号|account|user|profile|image|img|图片|默认头像)$/i;
const URL_LIKE = /^(https?:|data:|blob:|chrome-extension:)/i;

/**
 * 整串就是导航/按钮文案才算 UI 标签。
 * 早先用的是「包含」匹配，「会员」「升级」这类词会把「VIP会员小明」这种真昵称也筛掉。
 */
const UI_LABEL =
  /^(登录|立即登录|免费登录|去登录|注册|登录\s*\/\s*注册|注册\s*\/\s*登录|退出|退出登录|登出|注销|设置|账户设置|账号设置|个人中心|账号管理|账户管理|切换账号|添加账号|帮助|反馈|更多|菜单|主页|首页|log\s?in|sign\s?in|sign\s?up|log\s?out|sign\s?out|account|account\s?settings|settings|profile|menu|more)$/i;

const LOGOUT_TEXT = /^(退出登录|退出|登出|注销|退出账号|log\s?out|sign\s?out)$/i;
const LOGIN_TEXT =
  /^(登录|立即登录|免费登录|去登录|注册|登录\s*\/\s*注册|注册\s*\/\s*登录|log\s?in|sign\s?in|sign\s?up)$/i;

/** 消息正文里的「用户名样式」不是账号区（很多站点把发言人名字也渲染成 name 容器） */
const IN_CONTENT =
  'article,[class*="markdown"],[class*="message-"],[class*="msg-"],[class*="bubble"],[class*="chat-item"],[class*="conversation-item"]';

/** 会话行/链接里的 user* 节点也不是账号区 */
const IN_ROW = '[data-session-id],[data-conversation-id],a[href*="/chat/"],a[href^="/c/"]';

/** 昵称一般都在这几个区域 */
const REGION_SELECTORS = [
  'header',
  'nav',
  'aside',
  '[class*="sidebar"]',
  '[class*="side-bar"]',
  '[class*="header"]',
  '[class*="topbar"]',
  '[class*="top-bar"]',
  '[class*="nav"]',
];

function visible(el: Element | null | undefined): boolean {
  if (!el) return false;
  let cur: Element | null = el;
  for (let i = 0; cur && i < 8; i++, cur = cur.parentElement) {
    if (cur.hasAttribute('hidden')) return false;
    if ((cur.getAttribute('aria-hidden') ?? '').toLowerCase() === 'true') return false;
    const style = (cur.getAttribute('style') ?? '').replace(/\s+/g, '').toLowerCase();
    if (style.includes('display:none') || style.includes('visibility:hidden')) return false;
  }
  // jsdom 没有布局信息（getClientRects 一律为空），此时只能信 DOM
  const doc = el.ownerDocument;
  const hasLayout = Boolean(doc?.documentElement && doc.documentElement.getClientRects().length);
  if (!hasLayout) return true;
  try {
    return el.getClientRects().length > 0;
  } catch {
    return true;
  }
}

/** aria-label / title 里带这些词才可能是账号入口（"小明 的账号菜单"） */
const ACCOUNT_HINT = /账号|账户|个人中心|头像|用户中心|account|profile/i;

/** aria-label / title 常写成「张小明 的账号菜单」，把后缀剥掉 */
const LABEL_SUFFIX =
  /\s*(的个人中心|的账号菜单|的账户菜单|的用户菜单|的菜单|的头像|账号菜单|账户菜单|用户菜单|'s\s+account\s+menu|account\s+menu)$/i;

/** 文本归一：只取第一行，压平空白 —— 容器里常常是「昵称 \n 设置 \n 退出登录」 */
function normalizeName(raw: string | null | undefined): string | null {
  const text = (raw ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) return null;
  const first = text
    .split('\n')
    .map((s) => s.replace(/[\s\u00a0]+/g, ' ').trim())
    .find(Boolean);
  if (!first) return null;
  const name = first.replace(/^[@＠]\s*/, '').replace(LABEL_SUFFIX, '').trim();
  if (!name || name.length > 30) return null;
  if (URL_LIKE.test(name)) return null;
  if (PLACEHOLDER_ALT.test(name)) return null;
  if (UI_LABEL.test(name)) return null;
  // 按钮组文案（"登录 / 注册"）与退出提示不是昵称
  if (/退出登录|登录\s*\/\s*注册|注册\s*\/\s*登录/.test(name)) return null;
  // 至少得有一个字母/数字/汉字
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  // 纯数字/纯符号（时间、计数、图标）
  if (/^[\d\s.,:;·|/\\_-]+$/.test(name)) return null;
  return name;
}

function nameFromNode(el: Element | null | undefined): string | null {
  if (!el || !visible(el)) return null;
  try {
    if (el.closest(IN_CONTENT) || el.closest(IN_ROW)) return null;
  } catch {
    /* 选择器不支持 closest 时放行 */
  }
  // innerText 会跳过隐藏子节点；jsdom 里没有 innerText，退回 textContent
  const raw = (el as HTMLElement).innerText ?? el.textContent ?? '';
  return normalizeName(raw);
}

function nameFromAttr(el: Element, attr: 'alt' | 'title' | 'aria-label'): string | null {
  if (!visible(el)) return null;
  const v = el.getAttribute(attr);
  // alt/title 常写成「用户头像」「打开设置」这类说明，normalizeName 会按 UI 标签筛掉
  return normalizeName(v);
}

/**
 * 昵称候选。两遍：先在页头/侧栏里找（可信度最高），再全页找。
 */
export function pickAccountName(doc: Document, extra: string[] = []): string | null {
  const regions = Array.from(doc.querySelectorAll(REGION_SELECTORS.join(','))).slice(0, 8);

  const scan = (roots: ParentNode[]): string | null => {
    // 1. 站点配置 + 通用昵称容器
    for (const sel of [...extra, ...NAME_SELECTORS]) {
      for (const root of roots) {
        let els: Element[] = [];
        try {
          els = Array.from(root.querySelectorAll(sel)).slice(0, 6);
        } catch {
          continue;
        }
        for (const el of els) {
          const name = nameFromNode(el);
          if (name) return name;
        }
      }
    }
    // 2. 头像 alt
    for (const sel of AVATAR_ALT_SELECTORS) {
      for (const root of roots) {
        let els: Element[] = [];
        try {
          els = Array.from(root.querySelectorAll(sel)).slice(0, 6);
        } catch {
          continue;
        }
        for (const el of els) {
          const name = nameFromAttr(el, 'alt');
          if (name) return name;
        }
      }
    }
    // 3. 头像后面紧跟的文本块（结构要足够简单，否则多半是「头像 + 一列菜单」）
    for (const sel of NEXT_TO_AVATAR) {
      for (const root of roots) {
        let els: Element[] = [];
        try {
          els = Array.from(root.querySelectorAll(sel)).slice(0, 6);
        } catch {
          continue;
        }
        for (const el of els) {
          if (el.children.length > 2) continue;
          if (el.querySelector('img,button,a,ul,ol')) continue;
          const name = nameFromNode(el);
          if (name && name.length <= 20) return name;
        }
      }
    }
    // 4. 菜单按钮的 aria-label / title（"张小明 的账号菜单"）
    for (const sel of LABEL_SELECTORS) {
      for (const root of roots) {
        let els: Element[] = [];
        try {
          els = Array.from(root.querySelectorAll(sel)).slice(0, 6);
        } catch {
          continue;
        }
        for (const el of els) {
          for (const attr of ['aria-label', 'title'] as const) {
            const name = nameFromAttr(el, attr);
            if (name) return name;
          }
        }
      }
    }
    // 5. 任意按钮/链接上的 aria-label —— 只认明确写着「账号 / 账户 / 个人中心 / 头像」的，
    //    否则「关闭」「新建对话」这类动作名会被当成昵称
    for (const root of roots) {
      let els: Element[] = [];
      try {
        els = Array.from(root.querySelectorAll('[aria-label],[title]')).slice(0, 200);
      } catch {
        continue;
      }
      for (const el of els) {
        for (const attr of ['aria-label', 'title'] as const) {
          const raw = el.getAttribute(attr) ?? '';
          if (!ACCOUNT_HINT.test(raw)) continue;
          const name = nameFromAttr(el, attr);
          if (name) return name;
        }
      }
    }
    return null;
  };

  return scan(regions.length ? regions : [doc]) ?? scan([doc]);
}

export function pickAvatarUrl(doc: Document): string | undefined {
  for (const sel of AVATAR_SELECTORS) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(sel)).slice(0, 4);
    } catch {
      continue;
    }
    for (const el of els) {
      // `img.src` 是解析过的绝对地址，CDN 相对路径也能拿到；懒加载的站点先看 data-src
      const src =
        (el as HTMLImageElement).src ||
        el.getAttribute('data-src') ||
        el.getAttribute('src') ||
        '';
      if (/^(https?:|data:image\/)/i.test(src)) return src;
    }
  }
  return undefined;
}

/**
 * 可见的按钮/链接里有没有某个文案。
 * 只扫按钮和链接：正文里的「登录」字样不该影响登录态判断。
 */
function hasVisibleAction(doc: Document, pattern: RegExp): boolean {
  let els: Element[] = [];
  try {
    els = Array.from(doc.querySelectorAll('a[href],button,[role="button"]')).slice(0, 800);
  } catch {
    return false;
  }
  for (const el of els) {
    const raw = ((el as HTMLElement).innerText ?? el.textContent ?? '').trim();
    // 按钮文案都很短；长文本里带「登录」的是介绍文案
    if (!raw || raw.length > 12) continue;
    if (!pattern.test(raw.replace(/\s+/g, ' '))) continue;
    if (!visible(el)) continue;
    try {
      if (el.closest(IN_CONTENT)) continue;
    } catch {
      /* ignore */
    }
    return true;
  }
  return false;
}

/**
 * 登录态：先找已登录证据（退出登录文案 / 可见头像 / 认出昵称），
 * 都没有才看可见的登录按钮；连登录按钮也没有就按「已登录」处理
 * （未登录的站点通常都会渲染一个明显的登录入口，保持原有的乐观默认）。
 */
export function detectLoggedIn(doc: Document, hint?: { name?: string | null }): boolean {
  if (hasVisibleAction(doc, LOGOUT_TEXT)) return true;

  for (const sel of LOGGED_IN_SELECTORS) {
    let els: Element[] = [];
    try {
      els = Array.from(doc.querySelectorAll(sel)).slice(0, 4);
    } catch {
      continue;
    }
    if (els.some((el) => visible(el))) return true;
  }

  if (hint?.name) return true;

  const hasLoginBtn = hasVisibleAction(doc, LOGIN_TEXT);
  return !hasLoginBtn;
}

export function readIdentity(doc: Document, extra: string[] = []): AccountIdentity {
  const name = pickAccountName(doc, extra);
  const avatarUrl = pickAvatarUrl(doc);
  return {
    name,
    loggedIn: detectLoggedIn(doc, { name }),
    ...(avatarUrl ? { avatarUrl } : {}),
  };
}

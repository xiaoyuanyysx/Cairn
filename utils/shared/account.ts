/**
 * 账号展示口径。
 *
 * 各站账号识别是启发式的：昵称取不到时适配器会退回「未知账号」，没登录时
 * 也会拼一个「X 默认账号」。这些占位符一旦当成身份展示，站点管理里就全是
 * 「误报账号」；可如果直接丢掉，用户明明登录了却看到「未识别」。
 *
 * 所以分成两级：
 *  - **已识别**：已登录 + 真实昵称 → 展示昵称，计入「识别到账号」；
 *  - **已登录但昵称未识别**：已登录 + 只有占位名 → 展示「已登录（昵称未识别）」，
 *    不计入账号数（避免虚增），但也不再说「未识别」（登录态是确认过的）。
 */

export const UNKNOWN_ACCOUNT_NAME = '未知账号';

/** 适配器/采集兜底拼出来的名字，都不是真实身份 */
const PLACEHOLDER_NAME = /^(未知账号|未知用户|未登录|游客|unknown|guest|anonymous)$/i;

/**
 * 整串就是导航/按钮文案才算 UI 标签。
 * 必须是「整串匹配」：早先用的是「包含」匹配，「会员」「升级」这类词会把
 * 「VIP会员小明」这种真昵称也筛成占位名，账号就再也显示不出来。
 */
const UI_LABEL =
  /^(登录|立即登录|免费登录|去登录|注册|登录\s*\/\s*注册|注册\s*\/\s*登录|退出|退出登录|登出|注销|设置|账户设置|账号设置|个人中心|账号管理|账户管理|切换账号|添加账号|帮助|反馈|更多|菜单|主页|首页|log\s?in|sign\s?in|sign\s?up|log\s?out|sign\s?out|account|account\s?settings|settings|profile|menu|more)$/i;

export function isPlaceholderAccountName(name?: string | null): boolean {
  const n = (name ?? '').trim();
  if (!n) return true;
  if (PLACEHOLDER_NAME.test(n)) return true;
  if (UI_LABEL.test(n)) return true;
  // 「DeepSeek 默认账号」这类是采集兜底拼出来的，不是真实身份
  if (/默认账号$/.test(n)) return true;
  // 昵称不会这么长：多半把整段菜单/说明文本抓进来了
  return n.length > 30;
}

export interface AccountLike {
  displayName: string;
  isLoggedIn: boolean;
  lastSeenAt: string;
  /** 适配器明说「登录态确认过，但昵称没取到」 */
  nameUncertain?: boolean;
  site?: string;
}

/** 真正识别出了身份：已登录 + 有真实昵称（昵称未识别的不算，避免虚增账号数） */
export function isIdentifiedAccount(a: AccountLike): boolean {
  return a.isLoggedIn && !a.nameUncertain && !isPlaceholderAccountName(a.displayName);
}

/** 账号在界面上的显示文本 */
export function accountLabel(a: AccountLike): string {
  return isIdentifiedAccount(a) ? a.displayName : '已登录（昵称未识别）';
}

/**
 * 站点管理展示用：只留「已登录」的行；同名视为同一个人
 * （id 里混了头像 hash，换个头像就会多出一个 id）。
 *
 * 昵称未识别的行会保留，但同站点只要认出过真实昵称就不显示 —— 那种占位行
 * 通常是旧头像 hash 留下的同名记录。
 */
export function visibleAccounts<T extends AccountLike>(list: T[]): T[] {
  const sorted = [...list].sort((x, y) => y.lastSeenAt.localeCompare(x.lastSeenAt));
  const identified = new Map<string, T>();
  const uncertain = new Map<string, T>();
  for (const a of sorted) {
    if (!a.isLoggedIn) continue;
    if (isIdentifiedAccount(a)) {
      const key = `${a.site ?? ''}|${a.displayName.trim().toLowerCase()}`;
      if (!identified.has(key)) identified.set(key, a);
    } else {
      const key = `${a.site ?? ''}|?`;
      if (!uncertain.has(key)) uncertain.set(key, a);
    }
  }
  const out = [...identified.values()];
  if (!identified.size) out.push(...uncertain.values());
  return out.sort((x, y) => y.lastSeenAt.localeCompare(x.lastSeenAt));
}

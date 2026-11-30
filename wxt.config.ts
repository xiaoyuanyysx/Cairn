import { defineConfig } from 'wxt';
import { HOST_PERMISSIONS } from './utils/shared/constants';

/** 注入到宿主页面、需要 web_accessible_resources 的资源 */
const PUBLIC_RESOURCES = ['sidepanel.html', 'icon/32.png', 'icon/48.png'];

// Side panel 在 Chrome/Edge 用 sidePanel，Firefox 用 sidebar_action（ARCHITECTURE §12.1）。
export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    return {
      // 文案走 _locales（public/_locales/zh_CN/messages.json），WXT 只复制 public/ 下的静态资源。
      // 若改成硬编码中文，必须同时删掉 default_locale，否则 Chrome 报
      // "Default locale was specified, but _locales subtree is missing"。
      name: '__MSG_extName__',
      description: '__MSG_extDesc__',
      default_locale: 'zh_CN',
      permissions: [
        'storage',
        'unlimitedStorage',
        'downloads',
        'tabs',
        'scripting',
        'notifications',
        ...(isFirefox ? [] : ['sidePanel']),
      ],
      // 与 SITE_TABLE 同源：站点表加域名 → 权限自动跟随（ARCHITECTURE §12.1）
      host_permissions: HOST_PERMISSIONS,
      // 页面内小窗由 Content Script 以 iframe 复用 sidepanel.html，
      // 悬浮球图标也用 runtime.getURL 加载 → 这些资源必须 web accessible。
      ...(isFirefox
        ? { web_accessible_resources: PUBLIC_RESOURCES }
        : {
            web_accessible_resources: [{ resources: PUBLIC_RESOURCES, matches: HOST_PERMISSIONS }],
          }),
      ...(isFirefox
        ? {
            sidebar_action: {
              default_panel: 'sidepanel.html',
              default_title: 'AI 对话沉淀助手',
            },
          }
        : { side_panel: { default_path: 'sidepanel.html' } }),
      action: { default_title: 'AI 对话沉淀助手' },
      options_ui: { page: 'settings.html', open_in_tab: true },
      icons: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
        96: 'icon/96.png',
        128: 'icon/128.png',
      },
      content_security_policy: {
        extension_pages: "script-src 'self'; object-src 'self'",
      },
      ...(isFirefox ? {} : { minimum_chrome_version: '114' }),
    };
  },
});

/**
 * 看板路由：hash 模式（扩展页面无服务端，与 PRD 6.3 的跳转规范一致）
 */
import { createRouter, createWebHashHistory } from 'vue-router';
import { useUiStore } from '@/stores/ui';
import Overview from './views/Overview.vue';
import Usage from './views/Usage.vue';
import Content from './views/Content.vue';
import Trends from './views/Trends.vue';
import Health from './views/Health.vue';
import AiInsight from './views/AiInsight.vue';
import Classify from './views/Classify.vue';
import Sites from './views/Sites.vue';
import Library from './views/Library.vue';
import Settings from './views/Settings.vue';

export const NAV = [
  { path: '/overview', label: '总量概览', icon: '◔' },
  { path: '/usage', label: '使用习惯', icon: '◑' },
  { path: '/content', label: '内容分析', icon: '◕' },
  { path: '/trends', label: '时间趋势', icon: '↗' },
  { path: '/health', label: '采集健康', icon: '✚' },
  { path: '/ai', label: 'AI 沉淀', icon: '✦' },
  { path: '/classify', label: '分类管理', icon: '▦' },
  { path: '/sites', label: '站点管理', icon: '⊕' },
  { path: '/library', label: '本地文档', icon: '▤' },
  { path: '/settings', label: '设置', icon: '⚙' },
];

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/overview' },
    { path: '/overview', component: Overview },
    { path: '/usage', component: Usage },
    { path: '/content', component: Content },
    { path: '/trends', component: Trends },
    { path: '/health', component: Health },
    { path: '/ai', component: AiInsight },
    { path: '/classify', component: Classify },
    { path: '/sites', component: Sites },
    { path: '/library', component: Library },
    { path: '/settings', component: Settings },
    { path: '/:pathMatch(.*)*', redirect: '/overview' },
  ],
});

// 深链定位（FR-S4）：把小窗传来的 query 写进 ui store，目标组件 onMounted 读取
router.beforeEach((to) => {
  const ui = useUiStore();
  const filters: Record<string, string> = {};
  for (const [k, v] of Object.entries(to.query)) {
    if (typeof v === 'string') filters[k] = v;
  }
  ui.setFocus(to.path.replace(/^\//, ''), filters);
  return true;
});

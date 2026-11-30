/**
 * Options 入口：直接复用看板的设置页
 *
 * 目录句柄必须在扩展页面创建（ADR-03），options 与 dashboard 都是合格上下文，
 * 因此这里不另写一套表单，直接把 Settings 视图挂进来。
 */
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createRouter, createWebHashHistory } from 'vue-router';
import '@/assets/app.css';
import App from './App.vue';
import Settings from '../dashboard/views/Settings.vue';

const router = createRouter({
  history: createWebHashHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: Settings }],
});

createApp(App).use(createPinia()).use(router).mount('#app');

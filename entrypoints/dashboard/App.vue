<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { NAV } from './router';
import { useUiStore } from '@/stores/ui';
import { useSettingsStore } from '@/stores/settings';
import { installAutoAuthorize } from '@/utils/fs/authorize';

const route = useRoute();
const ui = useUiStore();
const settings = useSettingsStore();

const current = computed(() => route.path);

/** 看板一打开就探一次目录权限：未授权则在第一次点击时静默补一次 */
let disposeAuth: (() => void) | null = null;

onMounted(() => {
  if (!settings.settings) void settings.load();
  disposeAuth = installAutoAuthorize();
});

onUnmounted(() => disposeAuth?.());
</script>

<template>
  <div class="shell">
    <aside class="side">
      <div class="logo">
        <div class="logo-mark">AI</div>
        <div>
          <div class="logo-title">对话沉淀助手</div>
          <div class="logo-sub">本地 Markdown 知识库</div>
        </div>
      </div>

      <nav class="nav">
        <RouterLink
          v-for="item in NAV"
          :key="item.path"
          :to="item.path"
          class="nav-item"
          :class="{ active: current === item.path }"
        >
          <span class="ico">{{ item.icon }}</span>
          <span>{{ item.label }}</span>
        </RouterLink>
      </nav>

      <div class="side-foot small muted">
        数据只存在本机<br />
        唯一外发是你配置的 AI 服务
      </div>
    </aside>

    <main class="main scroll">
      <RouterView />
    </main>

    <div v-if="ui.toast" class="toast" :class="ui.toast.kind">{{ ui.toast.text }}</div>
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 216px minmax(0, 1fr);
  height: 100vh;
}
.side {
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  padding: 16px 12px;
}
.logo {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 2px 6px 14px;
}
.logo-mark {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: linear-gradient(135deg, #4f46e5, #7c3aed);
  color: #fff;
  font-weight: 700;
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.logo-title {
  font-weight: 650;
  font-size: 13px;
}
.logo-sub {
  font-size: 11px;
  color: var(--muted);
}
.nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  border-radius: 8px;
  color: var(--text-2);
  font-size: 12.5px;
}
.nav-item:hover {
  background: var(--surface-2);
  color: var(--text);
}
.nav-item.active {
  background: var(--brand-weak);
  color: var(--brand);
  font-weight: 600;
}
.ico {
  width: 16px;
  text-align: center;
  font-size: 13px;
}
.side-foot {
  border-top: 1px solid var(--border);
  padding-top: 10px;
  line-height: 1.5;
}
.main {
  overflow-y: auto;
  height: 100vh;
}
.toast {
  position: fixed;
  right: 20px;
  bottom: 20px;
  background: #1b2330;
  color: #fff;
  padding: 8px 14px;
  border-radius: 8px;
  font-size: 12.5px;
  box-shadow: var(--shadow);
  max-width: 380px;
}
.toast.error {
  background: var(--danger);
}
</style>

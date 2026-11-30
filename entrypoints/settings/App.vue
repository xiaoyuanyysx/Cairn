<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import { browser } from 'wxt/browser';
import { installAutoAuthorize } from '@/utils/fs/authorize';

function openDashboard(hash = '#/overview') {
  void browser.tabs.create({ url: browser.runtime.getURL(`/dashboard.html${hash}`) });
}

/** 设置页同样先探一次目录权限，未授权则在第一次点击时补一次 */
let disposeAuth: (() => void) | null = null;
onMounted(() => {
  disposeAuth = installAutoAuthorize();
});
onUnmounted(() => disposeAuth?.());
</script>

<template>
  <div class="wrap">
    <header class="bar">
      <div class="row" style="gap: 10px">
        <div class="logo-mark">AI</div>
        <div>
          <div class="logo-title">AI 对话沉淀助手</div>
          <div class="small muted">扩展设置</div>
        </div>
      </div>
      <button class="btn btn-primary" @click="openDashboard()">打开完整看板</button>
    </header>

    <main>
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.wrap {
  max-width: 1080px;
  margin: 0 auto;
  padding: 0 12px 48px;
}
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 4px;
}
.logo-mark {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: linear-gradient(135deg, #4f46e5, #7c3aed);
  color: #fff;
  font-weight: 700;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.logo-title {
  font-weight: 650;
  font-size: 13px;
}
</style>

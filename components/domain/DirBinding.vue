<script setup lang="ts">
/**
 * 保存位置卡片：看板设置与侧边栏共用。
 * compact 用于侧边栏窄窗口，隐藏解释文字、按钮更紧凑。
 */
import { onMounted, ref } from 'vue';
import { useDirectoryBinding } from '@/composables/useDirectoryBinding';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const emit = defineEmits<{ (e: 'changed'): void }>();

const {
  busy,
  subdir,
  notice,
  canFsa,
  bound,
  pathText,
  badgeText,
  badgeClass,
  hint,
  needsAuth,
  status,
  refresh,
  chooseDir,
  useDownloads,
  reauthorize,
  unbind,
} = useDirectoryBinding();

onMounted(refresh);

async function onChoose() {
  if (await chooseDir()) emit('changed');
}

async function onDownloads() {
  if (await useDownloads()) emit('changed');
}

async function onReauth() {
  await reauthorize();
}

/**
 * 不用 window.confirm：侧边栏等窄上下文中模态框可能被拦，表现为「点了没反应」。
 * 改成按钮二次确认，4 秒内再点一次才执行。
 */
const confirming = ref(false);
let confirmTimer: ReturnType<typeof setTimeout> | null = null;

async function onUnbind() {
  if (!confirming.value) {
    confirming.value = true;
    confirmTimer = setTimeout(() => {
      confirming.value = false;
      confirmTimer = null;
    }, 4000);
    return;
  }
  if (confirmTimer) clearTimeout(confirmTimer);
  confirming.value = false;
  if (await unbind()) emit('changed');
}
</script>

<template>
  <div class="dir-binding" :class="{ compact }">
    <div class="head">
      <span class="title">保存位置</span>
      <span class="badge" :class="badgeClass">{{ badgeText }}</span>
    </div>

    <div class="path" :title="pathText">{{ pathText }}</div>

    <div v-if="needsAuth" class="notice warn small">
      写权限待授权：点「授权写入」并在浏览器提示里允许一次，之后采集不再询问。
    </div>

    <div class="actions">
      <button
        v-if="canFsa"
        class="btn btn-sm btn-primary"
        :disabled="!!busy"
        @click="onChoose"
      >
        {{ busy === 'fsa' ? '选择中…' : bound ? '更换文件夹' : '选择文件夹' }}
      </button>
      <button class="btn btn-sm" :disabled="!!busy" @click="onDownloads">
        {{ busy === 'downloads' ? '切换中…' : '用下载目录' }}
      </button>
      <button
        v-if="bound && status?.channel === 'fsa'"
        class="btn btn-sm"
        :class="needsAuth ? 'btn-primary' : 'btn-ghost'"
        :disabled="!!busy"
        @click="onReauth"
      >
        {{ busy === 'auth' ? '授权中…' : needsAuth ? '授权写入' : '重新授权' }}
      </button>
      <button v-if="bound" class="btn btn-sm btn-ghost" :disabled="!!busy" @click="onUnbind">
        {{ confirming ? '确认解绑' : '解绑' }}
      </button>
    </div>

    <div v-if="!bound || status?.channel === 'downloads'" class="row subdir-row">
      <input v-model="subdir" placeholder="下载子目录名" />
      <span class="small muted">仅「下载目录」模式使用</span>
    </div>

    <div v-if="!compact" class="hint small muted">{{ hint }}</div>

    <div v-if="notice" class="notice small" :class="notice.kind">{{ notice.text }}</div>
  </div>
</template>

<style scoped>
.dir-binding {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.title {
  font-weight: 600;
}
.path {
  font-size: 12.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.subdir-row {
  gap: 8px;
  align-items: center;
}
.subdir-row input {
  max-width: 180px;
}
.notice {
  border-radius: 8px;
  padding: 6px 9px;
  background: var(--ok-weak);
  color: var(--ok);
}
.notice.error {
  background: var(--danger-weak);
  color: var(--danger);
}
.notice.warn {
  background: var(--warn-weak);
  color: var(--warn);
}
.compact .path {
  font-size: 12px;
}
.compact .actions .btn {
  flex: 1;
  min-width: 96px;
}
</style>

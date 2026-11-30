<script setup lang="ts">
import type { ConversationSummary } from '@/utils/shared/types';
import { siteDisplayName } from '@/utils/shared/constants';
import { toDateOnly } from '@/utils/shared/util';

const props = defineProps<{
  conv: ConversationSummary;
  selected?: boolean;
  selectable?: boolean;
  /** 文档体检：字数不足（异常，多为采集不完整） */
  incomplete?: boolean;
  /** 文档体检：重复角色（母 / 子 / 重复），有值就打标 */
  duplicate?: string;
}>();

const emit = defineEmits<{
  (e: 'toggle', id: string): void;
  (e: 'open', id: string): void;
}>();

const siteName = (s: ConversationSummary['site']) => siteDisplayName(s);
</script>

<template>
  <div class="conv-row">
    <input
      v-if="selectable"
      type="checkbox"
      :checked="selected"
      style="width: auto; flex: 0 0 auto"
      @change="emit('toggle', conv.id)"
    />
    <div class="main" @click="emit('open', conv.id)">
      <div class="title">{{ conv.title }}</div>
      <div class="meta small muted">
        <span class="badge">{{ siteName(conv.site) }}</span>
        <span>{{ toDateOnly(conv.lastMessageAt) }}</span>
        <span>{{ conv.messageCount }} 条</span>
        <span>{{ conv.charCount.toLocaleString() }} 字</span>
        <span v-if="conv.sourceDeleted" class="badge danger">原站已删</span>
        <span v-if="incomplete" class="badge danger" title="字数太少，可能是异常文档">异常</span>
        <span v-if="duplicate" class="badge warn" title="与其他文档重复">重复·{{ duplicate }}</span>
      </div>
    </div>
    <div class="tags">
      <span
        v-for="c in conv.categories"
        :key="c.id || 'unassigned'"
        class="badge"
        :style="c.id ? { background: `${c.color}18`, color: c.color } : {}"
      >
        {{ c.name }}
      </span>
      <span v-if="conv.locked" class="badge">🔒</span>
      <span class="badge" :class="conv.exported ? 'ok' : ''">{{ conv.exported ? '已落盘' : '未落盘' }}</span>
    </div>
  </div>
</template>

<style scoped>
.conv-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 6px;
  border-bottom: 1px solid var(--border);
}
.conv-row:last-child {
  border-bottom: none;
}
.main {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}
.title {
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.meta {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 2px;
}
.tags {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  justify-content: flex-end;
  max-width: 46%;
}
</style>

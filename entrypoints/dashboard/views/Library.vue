<script setup lang="ts">
/**
 * 本地文档库（PRD §6.3-9）
 * 会话检索、详情预览、落盘与清理
 */
import { computed, onMounted, ref, watch } from 'vue';
import { rpc } from '@/utils/messaging/client';
import type {
  ConvFilter,
  ConvGetResult,
  DirStatus,
  DocIssueReport,
  SyncResult,
} from '@/utils/shared/api-types';
import type { Attachment, ConversationSummary, SiteKey } from '@/utils/shared/types';
import { describeError } from '@/utils/shared/errors';
import ConvRow from '@/components/domain/ConvRow.vue';
import EmptyState from '@/components/base/EmptyState.vue';
import { SITE_META_LIST, siteDisplayName } from '@/utils/shared/constants';
import { dateTimeMinute, toDateOnly } from '@/utils/shared/util';
import { useSchemeStore } from '@/stores/scheme';
import { useUiStore } from '@/stores/ui';
import { handlePermission } from '@/utils/fs/handleStore';
import { getDirHandle } from '@/utils/db/repos/exportState';

const ui = useUiStore();
const scheme = useSchemeStore();

const items = ref<ConversationSummary[]>([]);
const cursor = ref<string | null>(null);
const total = ref<number | undefined>(undefined);
const loading = ref(false);
const picked = ref<string[]>([]);
const detail = ref<ConvGetResult | null>(null);
const dir = ref<DirStatus | null>(null);
const busy = ref('');
/** 最近一次磁盘同步结果：用来告诉用户「库里 12 条 / 磁盘 10 个文件」 */
const sync = ref<SyncResult | null>(null);
const syncedAt = ref('');

/**
 * 某条消息自己的附件。
 *
 * 详情页以前把附件统一列在顶部，正文只剩空 pre —— 「用户只发了一张图」的会话
 * 点开就是一片空白，看不出发生过什么。现在按 messageId 跟着消息走。
 */
function filesOf(messageId: string): Attachment[] {
  return (detail.value?.attachments ?? []).filter((a) => a.messageId === messageId);
}

/** 能直接预览的图片（blob:/相对路径在详情里已经失效，只给文件名） */
const canPreview = (a: Attachment): boolean =>
  /^image\//i.test(a.mime) && !!a.sourceUrl && /^https?:/i.test(a.sourceUrl);

const keyword = ref('');
const siteFilter = ref<'' | SiteKey>('');
/** 空串=全部；`__none__`=未分配（ConvFilter 里 categoryId:'' 才表示未分配） */
const NONE = '__none__';
const categoryFilter = ref('');
const onlyDeleted = ref(false);
const onlyExported = ref(false);
const sort = ref<'lastMessageAt' | 'charCount' | 'capturedAt'>('lastMessageAt');
/** 排序方向：新→旧（默认）/ 旧→新 */
const order = ref<'desc' | 'asc'>('desc');

function buildFilter(): ConvFilter {
  const f: ConvFilter = { sort: sort.value, order: order.value };
  if (scheme.activeId) f.schemeId = scheme.activeId;
  if (keyword.value.trim()) f.keyword = keyword.value.trim();
  if (siteFilter.value) f.site = [siteFilter.value];
  if (categoryFilter.value === NONE) f.categoryId = '';
  else if (categoryFilter.value) f.categoryId = categoryFilter.value;
  if (onlyDeleted.value) f.sourceDeleted = true;
  if (onlyExported.value) f.exported = true;
  return f;
}

async function load(reset = true) {
  loading.value = true;
  try {
    if (reset) {
      cursor.value = null;
      items.value = [];
    }
    const res = await rpc('conv.list', {
      filter: buildFilter(),
      limit: 50,
      cursor: cursor.value,
    });
    items.value = reset ? res.items : [...items.value, ...res.items];
    cursor.value = res.nextCursor;
    total.value = res.total;
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    loading.value = false;
  }
}

async function loadMore() {
  if (!cursor.value || loading.value) return;
  await load(false);
}

async function loadDir() {
  try {
    let st = await rpc('export.dir.status');
    // SW 与页面各有一套权限视图：页面这边能看到 granted 就按可写处理，
    // 否则明明已授权却显示「待授权」，同步也会被误判为不可用。
    if (st.bound && st.channel === 'fsa' && st.permission !== 'granted') {
      const s = await rpc('settings.get').catch(() => null);
      const key = s?.directory.handleKey;
      if (key) {
        const rec = await getDirHandle(key).catch(() => null);
        const h = rec?.handle as FileSystemDirectoryHandle | undefined;
        if (h) {
          const local = await handlePermission(h);
          if (local === 'granted') st = { ...st, permission: 'granted' };
        }
      }
    }
    dir.value = st;
  } catch {
    dir.value = null;
  }
}

function summarizeSync(r: SyncResult): string {
  if (!r.supported) return '当前是下载目录通道，浏览器不提供目录句柄，无法核对磁盘';
  if (r.permission !== 'granted') return '目录尚未授权，无法核对磁盘';
  const parts: string[] = [];
  if (r.missing) parts.push(`${r.missing} 个文件已不在磁盘（重置为待落盘）`);
  if (r.relocated) parts.push(`${r.relocated} 个文件位置已更新`);
  if (r.renamed) parts.push(`${r.renamed} 个文件已按新名称重写`);
  if (r.adopted) parts.push(`${r.adopted} 个文件已重新登记`);
  if (r.imported) parts.push(`${r.imported} 个文件已恢复到库`);
  if (r.importFailed) parts.push(`${r.importFailed} 个文件无法还原`);
  if (r.orphaned) parts.push(`${r.orphaned} 个文件已跳过（非本插件导出或重复副本）`);
  return parts.length ? parts.join('，') : `磁盘与索引一致（${r.scanned} 个文件）`;
}

/**
 * 磁盘 ↔ 索引同步。
 * 自动同步失败不打扰用户（比如刚好没授权），手动点才报错。
 */
async function syncDisk(manual = true) {
  if (busy.value) return;
  busy.value = 'sync';
  try {
    const res = await rpc('export.sync', { assumeGranted: dir.value?.permission === 'granted' });
    sync.value = res;
    syncedAt.value = dateTimeMinute(new Date().toISOString());
    const changed = res.missing + res.relocated + res.renamed + res.adopted + res.imported > 0;
    if (manual || changed) {
      ui.showToast(
        `${manual ? '同步完成' : '已自动同步磁盘'}：${summarizeSync(res)}`,
        res.supported && res.permission === 'granted' && !res.missing ? 'ok' : 'error',
      );
    }
    if (changed) await load();
  } catch (e) {
    if (manual) ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

onMounted(async () => {
  if (!scheme.loaded) await scheme.load();
  await Promise.all([load(), loadDir(), loadAudit()]);
  // 打开页面先核对一次磁盘：只有已绑定的指定目录才做，未授权时只显示状态、不弹框
  const d = dir.value;
  if (d?.bound && d.channel === 'fsa') void syncDisk(false);
  const deep = ui.focus?.filters?.conv;
  if (deep) void open(deep);
});

watch(
  () => scheme.activeId,
  () => void load(),
);

function toggle(id: string) {
  const i = picked.value.indexOf(id);
  if (i >= 0) picked.value.splice(i, 1);
  else picked.value.push(id);
}

async function open(id: string) {
  try {
    detail.value = await rpc('conv.get', { id, withMessages: true });
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function exportPicked(force = false) {
  if (!picked.value.length) {
    ui.showToast('先勾选要落盘的会话', 'error');
    return;
  }
  busy.value = 'export';
  try {
    const res = await rpc('export.conv', { convIds: [...picked.value], force });
    ui.showToast(`写入 ${res.written} 个文件，跳过 ${res.skipped}，失败 ${res.failed.length}`);
    picked.value = [];
    await Promise.all([load(), loadDir()]);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function exportPending() {
  busy.value = 'pending';
  try {
    const pending = await rpc('export.pending', { limit: 200 });
    if (!pending.items.length) {
      ui.showToast('没有待落盘会话');
      return;
    }
    const res = await rpc('export.conv', { convIds: pending.items.map((i) => i.id) });
    ui.showToast(`补写 ${res.written} 个文件（共 ${pending.total} 条待处理）`);
    await Promise.all([load(), loadDir()]);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function refreshFrontMatter() {
  if (!picked.value.length) {
    ui.showToast('先勾选会话', 'error');
    return;
  }
  busy.value = 'fm';
  try {
    const res = await rpc('export.refreshFrontMatter', { convIds: [...picked.value] });
    ui.showToast(`已更新 ${res.updated} 个文件的 front matter`);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function rebuildManifest() {
  busy.value = 'manifest';
  try {
    const res = await rpc('export.rebuildManifest');
    ui.showToast(`索引已重建：${res.total} 条，${(res.bytes / 1024).toFixed(1)} KB`);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function markDeleted() {
  if (!picked.value.length) return;
  try {
    const res = await rpc('conv.markSourceDeleted', { ids: [...picked.value] });
    ui.showToast(`已标记 ${res.updated} 条`);
    picked.value = [];
    await load();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function remove(deleteFiles: boolean) {
  if (!picked.value.length) return;
  const msg = deleteFiles
    ? `从库里删除 ${picked.value.length} 条会话，并尽力删除对应 Markdown 文件。不可恢复，继续？`
    : `从库里删除 ${picked.value.length} 条会话（文件保留）。不可恢复，继续？`;
  if (!window.confirm(msg)) return;
  busy.value = 'delete';
  try {
    const res = await rpc('conv.delete', { ids: [...picked.value], deleteFiles });
    ui.showToast(`已删除 ${res.deleted} 条${res.fileErrors ? `，${res.fileErrors} 个文件删除失败` : ''}`);
    picked.value = [];
    detail.value = null;
    await load();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

const dirLabel = computed(() => {
  if (!dir.value) return '未检测';
  if (!dir.value.bound) return '未绑定目录';
  return `${dir.value.displayPath} · ${dir.value.permission === 'granted' ? '已授权' : dir.value.permission === 'denied' ? '权限失效' : '待授权'}`;
});

const siteName = (s: SiteKey) => siteDisplayName(s);

/* ──────────────────── 文档体检标注（内容分析页的同一份结果） ──────────────────── */

const audit = ref<DocIssueReport | null>(null);

/** id → 重复角色：列表与详情都靠它打「重复」标 */
const dupRole = computed(() => {
  const m = new Map<string, string>();
  for (const g of audit.value?.duplicateGroups ?? []) {
    for (const it of g.items) m.set(it.id, it.role ?? '重复');
  }
  return m;
});

const incompleteThreshold = computed(() => audit.value?.threshold ?? 100);

/** 残缺直接按字数判：报告可能是缓存的，字数口径不会变 */
function isIncomplete(c: { charCount: number }): boolean {
  return c.charCount <= incompleteThreshold.value;
}

async function loadAudit() {
  try {
    audit.value = await rpc('docs.audit', {}, { timeoutMs: 30_000 });
  } catch {
    audit.value = null;
  }
}

const issueCount = computed(
  () => (audit.value?.incompleteCount ?? 0) + (audit.value?.duplicateCount ?? 0),
);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>本地文档库</h1>
        <div class="sub">{{ dirLabel }}</div>
      </div>
      <div class="row">
        <RouterLink
          v-if="issueCount"
          class="badge warn"
          to="/content"
          title="去「内容分析 → 文档体检」批量删除或保留"
        >
          体检：异常 {{ audit?.incompleteCount ?? 0 }} · 重复 {{ audit?.duplicateCount ?? 0 }}
        </RouterLink>
        <button class="btn" :disabled="!!busy" :title="'核对索引与磁盘上的文件'" @click="syncDisk()">
          {{ busy === 'sync' ? '同步中…' : '同步磁盘' }}
        </button>
        <button class="btn" :disabled="!!busy" @click="exportPending">补落盘</button>
        <button class="btn" :disabled="!!busy" @click="rebuildManifest">重建索引</button>
        <RouterLink class="btn" to="/settings">目录设置</RouterLink>
      </div>
    </div>

    <div v-if="sync" class="card sync-bar">
      <span class="small">
        索引 {{ sync.checked }} 条 · 磁盘 {{ sync.scanned }} 个文件
        <template v-if="sync.missing"> · <b class="warn">{{ sync.missing }} 个缺失</b></template>
        <template v-if="sync.relocated"> · {{ sync.relocated }} 个已移动</template>
        <template v-if="sync.renamed"> · {{ sync.renamed }} 个已改名</template>
        <template v-if="sync.adopted"> · {{ sync.adopted }} 个已登记</template>
        <template v-if="sync.imported"> · {{ sync.imported }} 个已恢复</template>
        <template v-if="sync.orphaned"> · {{ sync.orphaned }} 个已跳过</template>
      </span>
      <span class="small muted">
        {{ summarizeSync(sync) }}
        <template v-if="syncedAt"> · {{ syncedAt }}</template>
        <RouterLink v-if="sync.supported && sync.permission !== 'granted'" to="/settings">
          去授权
        </RouterLink>
      </span>
    </div>

    <div class="card" style="margin-bottom: 12px">
      <div class="row" style="flex-wrap: wrap; gap: 8px">
        <input
          v-model="keyword"
          placeholder="搜索标题关键词"
          style="flex: 1; min-width: 180px"
          @keyup.enter="load()"
        />
        <select v-model="siteFilter" style="width: auto; min-width: 110px" @change="load()">
          <option value="">全部站点</option>
          <option v-for="s in SITE_META_LIST" :key="s.key" :value="s.key">{{ s.name }}</option>
        </select>
        <select v-model="categoryFilter" style="width: auto; min-width: 120px" @change="load()">
          <option value="">全部分类</option>
          <option :value="NONE">未分配</option>
          <option v-for="c in scheme.categories" :key="c.id" :value="c.id">{{ c.name }}</option>
        </select>
        <select v-model="sort" style="width: auto" @change="load()">
          <option value="lastMessageAt">按消息时间</option>
          <option value="capturedAt">按采集时间</option>
          <option value="charCount">按字数</option>
        </select>
        <select
          v-model="order"
          style="width: auto"
          title="排序方向：倒序（新→旧）/ 正序（旧→新）"
          @change="load()"
        >
          <option value="desc">倒序（新→旧）</option>
          <option value="asc">正序（旧→新）</option>
        </select>
        <label class="row small muted" style="cursor: pointer">
          <input v-model="onlyDeleted" type="checkbox" style="width: auto" @change="load()" />
          仅原站已删
        </label>
        <label class="row small muted" style="cursor: pointer">
          <input v-model="onlyExported" type="checkbox" style="width: auto" @change="load()" />
          仅已落盘（磁盘上真有文件）
        </label>
        <button class="btn" :disabled="loading" @click="load()">查询</button>
      </div>

      <div class="row" style="margin-top: 8px; flex-wrap: wrap">
        <span class="small muted">已选 {{ picked.length }} 条 · 共 {{ total ?? items.length }} 条</span>
        <button class="btn btn-sm" :disabled="busy === 'export'" @click="exportPicked(false)">落盘</button>
        <button class="btn btn-sm" :disabled="busy === 'export'" @click="exportPicked(true)">强制重写</button>
        <button class="btn btn-sm" :disabled="busy === 'fm'" @click="refreshFrontMatter">刷新元信息</button>
        <button class="btn btn-sm" @click="markDeleted">标记原站已删</button>
        <button class="btn btn-sm btn-danger" @click="remove(false)">删库</button>
        <button class="btn btn-sm btn-danger" @click="remove(true)">删库并删文件</button>
      </div>
    </div>

    <div class="layout">
      <div class="card list-card">
        <div v-if="items.length" class="scroll list">
          <ConvRow
            v-for="c in items"
            :key="c.id"
            :conv="c"
            selectable
            :selected="picked.includes(c.id)"
            :incomplete="isIncomplete(c)"
            :duplicate="dupRole.get(c.id)"
            @toggle="toggle"
            @open="open"
          />
        </div>
        <EmptyState v-else icon="▤" text="没有匹配的会话" hint="换个关键词，或先去侧边栏采集" />
        <div v-if="cursor" class="more">
          <button class="btn btn-sm" :disabled="loading" @click="loadMore">
            {{ loading ? '加载中…' : '加载更多' }}
          </button>
        </div>
      </div>

      <div class="card detail-card">
        <template v-if="detail">
          <div class="card-title">
            <h2>{{ detail.conv.title }}</h2>
            <button class="btn btn-sm btn-ghost" @click="detail = null">关闭</button>
          </div>
          <div class="small muted" style="margin-bottom: 8px">
            <span class="badge">{{ siteName(detail.conv.site) }}</span>
            <span v-if="detail.conv.snapshot" class="badge" title="结构化解析失败，已保底保存页面全文">
              文本快照
            </span>
            <span
              v-else-if="detail.conv.recovered"
              class="badge"
              title="站点结构对不上适配器，本次按同级块自动切分；角色可能是猜的"
            >
              降级解析
            </span>
            <span v-if="isIncomplete(detail.conv)" class="badge danger" title="字数太少，可能是异常文档">
              异常
            </span>
            <span v-if="dupRole.get(detail.conv.id)" class="badge warn" title="与其他文档重复">
              重复·{{ dupRole.get(detail.conv.id) }}
            </span>
            <span> {{ detail.conv.messageCount }} 条 · {{ detail.conv.charCount.toLocaleString() }} 字</span>
            <span> · 采集 {{ toDateOnly(detail.conv.capturedAt) }}</span>
          </div>
          <div class="small" style="margin-bottom: 8px">
            <template v-if="detail.exportState">
              <span class="muted">文件：</span>
              <code class="path">{{ detail.exportState.filePath }}</code>
              <span v-if="detail.exportState.exportedAt" class="muted">
                · {{ dateTimeMinute(detail.exportState.exportedAt) }} 写入
              </span>
            </template>
            <span v-else class="muted">尚未落盘：勾选后点「落盘」才会写到保存目录</span>
          </div>
          <div v-if="detail.attachments.length" class="small muted" style="margin-bottom: 8px">
            共 {{ detail.attachments.length }} 个附件（已在各自消息下显示）
          </div>
          <div class="scroll msgs">
            <div v-for="m in detail.messages" :key="m.id" class="msg" :class="m.role">
              <div class="msg-head small muted">
                {{ m.role === 'user' ? '我' : 'AI' }}
                <span v-if="m.createdAt"> · {{ dateTimeMinute(m.createdAt) }}</span>
              </div>
              <details v-if="m.thinking" class="thinking">
                <summary class="small muted">思考过程</summary>
                <pre>{{ m.thinking }}</pre>
              </details>
              <pre v-if="m.content.trim()" class="msg-body">{{ m.content }}</pre>
              <div v-else-if="filesOf(m.id).length" class="small muted">（这条消息只有附件）</div>
              <pre v-else class="msg-body">（空）</pre>
              <div v-if="filesOf(m.id).length" class="msg-files">
                <template v-for="f in filesOf(m.id)" :key="f.id">
                  <figure v-if="canPreview(f)" class="msg-img">
                    <img :src="f.sourceUrl" :alt="f.name" loading="lazy" />
                    <figcaption class="small muted">{{ f.name }}</figcaption>
                  </figure>
                  <a
                    v-else-if="f.sourceUrl"
                    :href="f.sourceUrl"
                    target="_blank"
                    rel="noreferrer"
                    class="small msg-file"
                  >
                    {{ f.name }}
                  </a>
                  <span v-else class="small muted">{{ f.name }}</span>
                </template>
              </div>
            </div>
          </div>
        </template>
        <EmptyState v-else icon="▤" text="选择左侧会话查看正文" hint="正文只存在本机 IndexedDB" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}
@media (max-width: 1100px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.list {
  max-height: 620px;
}
.more {
  padding-top: 10px;
  text-align: center;
}
.sync-bar {
  margin-bottom: 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 12px;
}
.sync-bar .warn {
  color: var(--danger);
}
.path {
  font-size: 12px;
  background: var(--surface-2);
  padding: 1px 5px;
  border-radius: 4px;
  word-break: break-all;
}
.msgs {
  max-height: 560px;
}
.msg {
  border-bottom: 1px solid var(--border);
  padding: 8px 0;
}
.msg:last-child {
  border-bottom: none;
}
.msg-body {
  white-space: pre-wrap;
  font-family: inherit;
  font-size: 12.5px;
  margin: 4px 0 0;
  line-height: 1.7;
}
.msg.user .msg-body {
  color: var(--text);
}
/* 附件跟着消息：图片直接给缩略图，「只发了张图」时不再是一片空白 */
.msg-files {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
}
.msg-img {
  margin: 0;
}
.msg-img img {
  max-width: 100%;
  max-height: 260px;
  border-radius: 8px;
  border: 1px solid var(--border);
  display: block;
}
.msg-img figcaption {
  margin-top: 2px;
  word-break: break-all;
}
.msg-file {
  word-break: break-all;
  color: var(--brand);
}
.thinking pre {
  white-space: pre-wrap;
  font-size: 12px;
  color: var(--text-2);
  background: var(--surface-2);
  padding: 8px;
  border-radius: 8px;
}
</style>

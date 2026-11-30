<script setup lang="ts">
/**
 * 分类管理（PRD §6.3-7）
 *
 * 这里是分类的唯一入口：方案 / 词条的增删改、AI 分类与分类建议、
 * 以及「点文档上的词条直接归档」——不再需要先勾选、再选目标、再点追加。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { rpc } from '@/utils/messaging/client';
import type { AiJob, Category, CategoryRef, ConversationSummary, Scheme } from '@/utils/shared/types';
import { UNASSIGNED } from '@/utils/shared/types';
import type { ContentStats, ConvFilter } from '@/utils/shared/api-types';
import { siteDisplayName } from '@/utils/shared/constants';
import { describeError } from '@/utils/shared/errors';
import { dateTimeMinute, toDateOnly } from '@/utils/shared/util';
import { toggleCategoryIds } from '@/utils/services/classify/assignment';
import EmptyState from '@/components/base/EmptyState.vue';
import SchemeSwitcher from '@/components/domain/SchemeSwitcher.vue';
import { useSchemeStore } from '@/stores/scheme';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';

/** 视图：全部 / 未分类 / 某个词条 */
const ALL = '__all__';
const NONE = '__none__';

const router = useRouter();
const scheme = useSchemeStore();
const ui = useUiStore();
const settings = useSettingsStore();

const filter = ref<string>(NONE);
const keyword = ref('');
const docs = ref<ConversationSummary[]>([]);
const cursor = ref<string | null>(null);
const loading = ref(false);
const counts = ref<Record<string, number>>({});
const picked = ref<string[]>([]);
const target = ref('');
const busy = ref('');
const pendingIds = ref<string[]>([]);
const draftName = ref('');
const draftNote = ref('');
const editingId = ref('');
const editNote = ref('');
const savingDetail = ref(false);
const draftColor = ref('#4f46e5');
const newSchemeName = ref('');
const suggestions = ref<{ name: string; note?: string }[]>([]);
const suggestBusy = ref(false);
const jobs = ref<AiJob[]>([]);

const unassignedCount = computed(() => counts.value[UNASSIGNED.id] ?? 0);
const filterLabel = computed(() => {
  if (filter.value === ALL) return '全部文档';
  if (filter.value === NONE) return '未分类文档';
  return `「${scheme.categoryById.get(filter.value)?.name ?? '分类'}」中的文档`;
});
const aiReady = computed(() => {
  const s = settings.settings;
  return Boolean(s?.ai.providers.some((p) => p.hasKey) || s?.ai.providers.some((p) => p.kind === 'ollama'));
});
const aiJobs = computed(() => jobs.value.slice(0, 4));

/* ──────────────────────────── 读取 ──────────────────────────── */

async function loadDocs(reset = true) {
  if (!scheme.activeId) {
    docs.value = [];
    return;
  }
  if (loading.value) return;
  loading.value = true;
  try {
    const f: ConvFilter = { schemeId: scheme.activeId, sort: 'lastMessageAt', order: 'desc' };
    if (filter.value === NONE) f.categoryId = '';
    else if (filter.value !== ALL) f.categoryId = filter.value;
    const kw = keyword.value.trim();
    if (kw) f.keyword = kw;

    const res = await rpc('conv.list', {
      limit: 50,
      filter: f,
      ...(reset || !cursor.value ? {} : { cursor: cursor.value }),
    });
    docs.value = reset ? res.items : [...docs.value, ...res.items];
    cursor.value = res.nextCursor ?? null;
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    loading.value = false;
  }
}

async function loadCounts() {
  if (!scheme.activeId) return;
  try {
    const s: ContentStats = await rpc('stats.content', { schemeId: scheme.activeId });
    counts.value = Object.fromEntries(s.categories.map((c) => [c.id, c.count]));
  } catch {
    counts.value = {};
  }
}

async function loadSuggestions() {
  if (!scheme.activeId) {
    suggestions.value = [];
    return;
  }
  try {
    const res = await rpc('ai.suggest.list', { schemeId: scheme.activeId });
    // 已经建过的词条不再重复提示（缓存里还留着上次的建议）
    const existing = new Set(scheme.categories.map((c) => c.name));
    suggestions.value = res.items.filter((s) => !existing.has(s.name));
  } catch {
    suggestions.value = [];
  }
}

async function loadJobs() {
  try {
    const res = await rpc('ai.job.list', { limit: 20 });
    jobs.value = res.items.filter((j) => j.type === 'classify' || j.type === 'suggestCategories');
  } catch {
    jobs.value = [];
  }
}

async function refresh() {
  picked.value = [];
  cursor.value = null;
  await Promise.all([loadDocs(true), loadCounts(), loadJobs()]);
}

/* ──────────────────────────── 筛选 ──────────────────────────── */

function setFilter(v: string) {
  if (filter.value === v) return;
  filter.value = v;
  picked.value = [];
  cursor.value = null;
  void loadDocs(true);
}

let kwTimer: ReturnType<typeof setTimeout> | null = null;
watch(keyword, () => {
  if (kwTimer) clearTimeout(kwTimer);
  kwTimer = setTimeout(() => {
    cursor.value = null;
    void loadDocs(true);
  }, 260);
});

function toggle(id: string) {
  const i = picked.value.indexOf(id);
  if (i >= 0) picked.value.splice(i, 1);
  else picked.value.push(id);
}

function hasCat(c: ConversationSummary, catId: string): boolean {
  return c.categories.some((x) => x.id === catId);
}

function openDoc(id: string) {
  // 深链到「本地文档」直接看原文（路由守卫会把 conv 写进 focus）
  void router.push({ path: '/library', query: { conv: id } });
}

/* ──────────────────────────── 单个文档：点词条即归档 ──────────────────────────── */

function setRowCats(c: ConversationSummary, ids: string[]) {
  const refs: CategoryRef[] = ids
    .map((id) => scheme.categoryById.get(id))
    .filter((x): x is Category => Boolean(x))
    .map((x) => ({ id: x.id, name: x.name, color: x.color }));
  c.categories = refs.length ? refs : [{ ...UNASSIGNED }];
}

/**
 * 点文档上的词条：已在该词条下就取消，否则归档过去。
 * 单分类方案里点第二个词条会顶掉原来的（和方案口径一致）。
 */
async function quickAssign(c: ConversationSummary, cat: Category) {
  if (!scheme.activeId || pendingIds.value.includes(c.id)) return;
  const current = c.categories.map((x) => x.id).filter(Boolean);
  const next = toggleCategoryIds(current, cat.id, scheme.allowMulti);
  const prevCats = c.categories;
  const prevLocked = c.locked;

  // 先本地生效：点一下必须立刻变色，不等后台往返
  pendingIds.value.push(c.id);
  setRowCats(c, next);
  c.locked = true;
  bumpCounts(current, next);

  try {
    await rpc('assign.set', {
      schemeId: scheme.activeId,
      convIds: [c.id],
      categoryIds: next,
      mode: 'replace',
    });
    // 当前视图已经装不下这条了（未分类视图归档了 / 词条视图里被移出）
    const leavesView =
      (filter.value === NONE && next.length > 0) ||
      (filter.value !== ALL && filter.value !== NONE && !next.includes(filter.value));
    if (leavesView) {
      docs.value = docs.value.filter((x) => x.id !== c.id);
      picked.value = picked.value.filter((x) => x !== c.id);
    }
    // 计数先本地加减，整库统计延后合并成一次，连点不会卡
    scheduleCounts();
  } catch (e) {
    c.categories = prevCats;
    c.locked = prevLocked;
    bumpCounts(next, current);
    ui.showToast(describeError(e), 'error');
  } finally {
    pendingIds.value = pendingIds.value.filter((x) => x !== c.id);
  }
}

/** 计数跟着点选立即变；真正的整库统计交给 scheduleCounts 合并 */
function bumpCounts(before: string[], after: string[]) {
  const a = new Set(before.filter(Boolean));
  const b = new Set(after.filter(Boolean));
  for (const id of a) {
    if (!b.has(id)) counts.value[id] = Math.max(0, (counts.value[id] ?? 0) - 1);
  }
  for (const id of b) {
    if (!a.has(id)) counts.value[id] = (counts.value[id] ?? 0) + 1;
  }
  if (!a.size && b.size) counts.value[UNASSIGNED.id] = Math.max(0, unassignedCount.value - 1);
  if (a.size && !b.size) counts.value[UNASSIGNED.id] = unassignedCount.value + 1;
}

let countsTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleCounts() {
  if (countsTimer) clearTimeout(countsTimer);
  countsTimer = setTimeout(() => void loadCounts(), 1200);
}

/* ──────────────────────────── 批量归档 ──────────────────────────── */

async function assign(mode: 'replace' | 'add' | 'remove') {
  if (!scheme.activeId || !picked.value.length) {
    ui.showToast('先勾选会话', 'error');
    return;
  }
  if (mode !== 'remove' && !target.value) {
    ui.showToast('先选目标分类', 'error');
    return;
  }
  busy.value = mode;
  try {
    const res = await rpc('assign.set', {
      schemeId: scheme.activeId,
      convIds: [...picked.value],
      categoryIds: target.value ? [target.value] : [],
      mode,
    });
    ui.showToast(`已更新 ${res.updated} 条`);
    await refresh();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function unlockPicked() {
  if (!scheme.activeId || !picked.value.length) return;
  try {
    const res = await rpc('assign.unlock', { schemeId: scheme.activeId, convIds: [...picked.value] });
    ui.showToast(`已解锁 ${res.updated} 条`);
    await refresh();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

/* ──────────────────────────── 词条 / 方案 ──────────────────────────── */

async function createCategory() {
  if (!scheme.activeId || !draftName.value.trim()) return;
  busy.value = 'create';
  try {
    await rpc('category.create', {
      schemeId: scheme.activeId,
      name: draftName.value.trim(),
      color: draftColor.value,
      ...(draftNote.value.trim() ? { note: draftNote.value.trim() } : {}),
    });
    draftName.value = '';
    draftNote.value = '';
    await scheme.loadCategories();
    await loadCounts();
    ui.showToast('分类已创建');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

/** 打开 / 收起某个词条的详情编辑 */
function editDetail(c: Category) {
  if (editingId.value === c.id) {
    editingId.value = '';
    return;
  }
  editingId.value = c.id;
  editNote.value = c.note ?? '';
}

async function saveDetail(c: Category) {
  savingDetail.value = true;
  try {
    await rpc('category.update', { id: c.id, note: editNote.value.trim() });
    await scheme.loadCategories();
    editingId.value = '';
    ui.showToast('详情已保存，下次 AI 分类会按它判断');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    savingDetail.value = false;
  }
}

async function renameCategory(c: Category) {
  const name = window.prompt('分类名称', c.name)?.trim();
  if (!name || name === c.name) return;
  try {
    await rpc('category.update', { id: c.id, name });
    await scheme.loadCategories();
    await loadCounts();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function recolor(c: Category) {
  try {
    await rpc('category.update', { id: c.id, color: draftColor.value });
    await scheme.loadCategories();
    await loadCounts();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function removeCategory(c: Category) {
  try {
    const impact = await rpc('category.impact', { id: c.id });
    const ok = window.confirm(
      `删除「${c.name}」会影响 ${impact.affected} 条会话的归档，会话本身不会删除。继续？`,
    );
    if (!ok) return;
    await rpc('category.delete', { id: c.id });
    await scheme.loadCategories();
    if (filter.value === c.id) filter.value = NONE;
    await refresh();
    ui.showToast('分类已删除');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function createScheme() {
  if (!newSchemeName.value.trim()) return;
  try {
    await rpc('scheme.create', { name: newSchemeName.value.trim() });
    newSchemeName.value = '';
    await scheme.load();
    onSchemeChange();
    ui.showToast('方案已创建');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function removeScheme(sc: Scheme) {
  if (scheme.schemes.length <= 1) {
    ui.showToast('至少保留一个方案', 'error');
    return;
  }
  if (!window.confirm(`删除方案「${sc.name}」及其分类与归档记录？会话本身不受影响。`)) return;
  try {
    await rpc('scheme.delete', { id: sc.id, confirm: true });
    await scheme.load();
    onSchemeChange();
    ui.showToast('方案已删除');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function onSchemeChange() {
  picked.value = [];
  target.value = '';
  filter.value = NONE;
  cursor.value = null;
  suggestions.value = [];
  await Promise.all([loadDocs(true), loadCounts(), loadSuggestions(), loadJobs()]);
}

/* ──────────────────────────── AI 分类 ──────────────────────────── */

async function runAi(scope: 'unassigned' | 'all') {
  if (!scheme.activeId) return;
  busy.value = 'ai';
  try {
    const { jobId } = await rpc('ai.job.start', { type: 'classify', schemeId: scheme.activeId, scope });
    ui.showToast(`已启动 AI 分类（${jobId.slice(0, 8)}）`);
    await loadJobs();
    ensurePoll();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function control(j: AiJob, action: 'pause' | 'resume' | 'cancel') {
  try {
    if (action === 'pause') await rpc('ai.job.pause', { jobId: j.id });
    else if (action === 'resume') await rpc('ai.job.resume', { jobId: j.id });
    else await rpc('ai.job.cancel', { jobId: j.id });
    await loadJobs();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function startSuggest() {
  if (!scheme.activeId) return;
  suggestBusy.value = true;
  try {
    const { jobId } = await rpc('ai.job.start', {
      type: 'suggestCategories',
      schemeId: scheme.activeId,
      sampleSize: 40,
    });
    await loadJobs();
    ensurePoll();
    void pollSuggest(jobId);
  } catch (e) {
    suggestBusy.value = false;
    ui.showToast(describeError(e), 'error');
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 建议是一次性任务：等它落库再取结果，别让用户自己点刷新 */
async function pollSuggest(jobId: string) {
  for (let i = 0; i < 40 && alive; i++) {
    await sleep(2500);
    if (!alive) return;
    const j = await rpc('ai.job.status', { jobId }).catch(() => null);
    if (j && (j.status === 'completed' || j.status === 'failed')) {
      await loadSuggestions();
      suggestBusy.value = false;
      if (j.status === 'failed') ui.showToast(j.error?.message ?? '分类建议失败', 'error');
      return;
    }
  }
  if (alive) suggestBusy.value = false;
}

async function adopt(s: { name: string; note?: string }) {
  if (!scheme.activeId) return;
  if (scheme.categories.some((c) => c.name === s.name)) {
    suggestions.value = suggestions.value.filter((x) => x.name !== s.name);
    ui.showToast(`「${s.name}」已存在`);
    return;
  }
  try {
    await rpc('category.create', { schemeId: scheme.activeId, name: s.name, note: s.note });
    suggestions.value = suggestions.value.filter((x) => x.name !== s.name);
    await Promise.all([scheme.loadCategories(), loadCounts()]);
    ui.showToast(`已创建分类「${s.name}」`);
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function adoptAll() {
  for (const s of [...suggestions.value]) await adopt(s);
}

/** 后台任务跑着的时候轻量轮询：分类落库后文档与计数要跟着变 */
let poll: ReturnType<typeof setInterval> | null = null;

function stopPoll() {
  if (!poll) return;
  clearInterval(poll);
  poll = null;
}

function ensurePoll() {
  if (poll) return;
  poll = setInterval(async () => {
    await loadJobs();
    const live = jobs.value.some((j) => j.status === 'running' || j.status === 'queued');
    if (!live) {
      stopPoll();
      await Promise.all([loadCounts(), loadDocs(true)]);
      return;
    }
    await Promise.all([loadCounts(), loadDocs(true)]);
  }, 4000);
}

/* ──────────────────────────── 生命周期 ──────────────────────────── */

const jobTypeLabel: Record<string, string> = {
  classify: 'AI 批量分类',
  suggestCategories: '分类建议',
};
const statusText = (s: AiJob['status']) =>
  ({ queued: '排队中', running: '进行中', paused: '已暂停', completed: '已完成', failed: '失败', cancelled: '已取消' })[
    s
  ] ?? s;
const statusBadge = (s: AiJob['status']) =>
  s === 'completed' ? 'ok' : s === 'failed' ? 'danger' : s === 'running' ? 'brand' : s === 'paused' ? 'warn' : '';
const pct = (j: AiJob) => `${j.total ? Math.round((j.done / j.total) * 100) : 0}%`;

let alive = true;

onMounted(async () => {
  if (!scheme.loaded) await scheme.load();
  if (!settings.settings) await settings.load();
  await Promise.all([loadDocs(true), loadCounts(), loadSuggestions(), loadJobs()]);
  ensurePoll();
});

onUnmounted(() => {
  alive = false;
  stopPoll();
  if (kwTimer) clearTimeout(kwTimer);
  if (countsTimer) clearTimeout(countsTimer);
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>分类管理</h1>
        <div class="sub">点文档上的词条即可归档；手工归档会锁定，AI 不会覆盖</div>
      </div>
      <div class="row">
        <SchemeSwitcher @change="onSchemeChange" />
      </div>
    </div>

    <!-- AI 分类 -->
    <div class="card" style="margin-bottom: 12px">
      <div class="card-title">
        <div class="row" style="gap: 8px">
          <h2>AI 分类</h2>
          <span class="badge" :class="aiReady ? 'ok' : 'danger'">{{ aiReady ? '模型已配置' : '未配置模型' }}</span>
        </div>
        <span class="small muted">{{ unassignedCount }} 条未分类</span>
      </div>

      <div class="row" style="flex-wrap: wrap">
        <button
          class="btn btn-sm btn-primary"
          :disabled="!!busy || !unassignedCount"
          @click="runAi('unassigned')"
        >
          {{ busy === 'ai' && !suggestBusy ? '启动中…' : `分类未分类（${unassignedCount}）` }}
        </button>
        <button class="btn btn-sm" :disabled="!!busy" @click="runAi('all')">全部重新分类</button>
        <button class="btn btn-sm" :disabled="suggestBusy" @click="startSuggest">
          {{ suggestBusy ? '生成中…' : '生成分类建议' }}
        </button>
        <span class="small muted">
          {{ aiReady ? '词条详情会一起发给模型；可随时暂停' : '未配置模型：去「设置 → AI 服务」填一个' }}
        </span>
      </div>

      <div v-if="suggestions.length" class="suggest">
        <div class="row-between">
          <span class="small"><strong>建议的词条</strong><span class="muted"> · 采纳后就能给文档点选</span></span>
          <div class="row">
            <button class="btn btn-sm" @click="adoptAll">全部采纳</button>
            <button class="btn btn-sm btn-ghost" @click="suggestions = []">忽略</button>
          </div>
        </div>
        <div class="chips">
          <span v-for="s in suggestions" :key="s.name" class="suggest-chip" :title="s.note">
            <span>{{ s.name }}</span>
            <button class="mini" @click="adopt(s)">采纳</button>
          </span>
        </div>
      </div>

      <div v-if="aiJobs.length" class="stack" style="gap: 8px; margin-top: 12px">
        <div v-for="j in aiJobs" :key="j.id" class="job">
          <div class="row-between">
            <div class="row" style="gap: 6px">
              <span class="badge" :class="statusBadge(j.status)">{{ statusText(j.status) }}</span>
              <strong class="small">{{ jobTypeLabel[j.type] ?? j.type }}</strong>
              <span class="small muted">{{ j.done }} / {{ j.total }}</span>
            </div>
            <div class="row" style="gap: 4px">
              <button v-if="j.status === 'running'" class="btn btn-sm" @click="control(j, 'pause')">暂停</button>
              <button v-if="j.status === 'paused'" class="btn btn-sm" @click="control(j, 'resume')">继续</button>
              <button
                v-if="j.status === 'running' || j.status === 'paused' || j.status === 'queued'"
                class="btn btn-sm btn-danger"
                @click="control(j, 'cancel')"
              >
                取消
              </button>
            </div>
          </div>
          <div class="bar" style="margin: 6px 0"><i :style="{ width: pct(j) }" /></div>
          <div class="small muted">
            {{ dateTimeMinute(j.startedAt) }} · {{ j.model }} · ¥{{ j.costEst.toFixed(4) }}
            <span v-if="j.error" class="error-text"> · {{ j.error.message }}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="grid main-grid">
      <!-- 左：分类与方案 -->
      <div class="stack" style="gap: 12px">
        <div class="card">
          <div class="card-title">
            <h2>分类</h2>
            <span class="small muted">{{ scheme.categories.length }} 个 · 点一行筛文档</span>
          </div>

          <div class="cat-list">
            <button class="cat-row pick" :class="{ on: filter === ALL }" @click="setFilter(ALL)">
              <span class="dot" style="background: var(--text-2)" />
              <span class="cat-name">全部文档</span>
            </button>
            <button class="cat-row pick" :class="{ on: filter === NONE }" @click="setFilter(NONE)">
              <span class="dot" :style="{ background: UNASSIGNED.color }" />
              <span class="cat-name">未分类</span>
              <span class="badge" :class="unassignedCount ? 'warn' : ''">{{ unassignedCount }}</span>
            </button>

            <template v-for="c in scheme.categories" :key="c.id">
              <div class="cat-row pick" :class="{ on: filter === c.id }" @click="setFilter(c.id)">
                <span class="dot" :style="{ background: c.color }" />
                <div class="cat-name">
                  <div>{{ c.name }}</div>
                  <div v-if="c.note" class="small muted ellipsis" :title="c.note">{{ c.note }}</div>
                </div>
                <span class="badge">{{ counts[c.id] ?? 0 }}</span>
                <button
                  class="btn btn-sm btn-ghost detail-btn"
                  :class="{ on: editingId === c.id }"
                  title="写清这个词条收什么，AI 分类会按它判断"
                  @click.stop="editDetail(c)"
                >
                  详情
                </button>
                <span class="cat-ops">
                  <button class="btn btn-sm btn-ghost" @click.stop="renameCategory(c)">改名</button>
                  <button class="btn btn-sm btn-ghost" @click.stop="recolor(c)">换色</button>
                  <button class="btn btn-sm btn-ghost" @click.stop="removeCategory(c)">删除</button>
                </span>
              </div>

              <div v-if="editingId === c.id" class="detail-editor" @click.stop>
                <textarea
                  v-model="editNote"
                  rows="3"
                  maxlength="200"
                  placeholder="写清这个词条收什么、不收什么。例：项目排期、会议纪要、工作沟通；闲聊与学习笔记不收。"
                />
                <div class="row-between" style="margin-top: 6px">
                  <span class="hint">这段说明会随词表一起发给 AI，最多 200 字</span>
                  <div class="row">
                    <button class="btn btn-sm" @click="editingId = ''">取消</button>
                    <button class="btn btn-sm btn-primary" :disabled="savingDetail" @click="saveDetail(c)">
                      {{ savingDetail ? '保存中…' : '保存' }}
                    </button>
                  </div>
                </div>
              </div>
            </template>
          </div>

          <EmptyState
            v-if="!scheme.categories.length"
            icon="▦"
            text="这个方案还没有分类"
            hint="先建 3–8 个互斥词条，或让上面的 AI 给建议"
          />

          <div class="row" style="margin-top: 12px">
            <input v-model="draftName" placeholder="新分类名称" style="flex: 1" @keyup.enter="createCategory" />
            <input v-model="draftColor" type="color" style="width: 38px; padding: 2px" />
            <button class="btn btn-primary" :disabled="busy === 'create'" @click="createCategory">新建</button>
          </div>
          <input
            v-model="draftNote"
            class="draft-note"
            maxlength="200"
            placeholder="详情（可选）：这个词条收什么、不收什么"
            @keyup.enter="createCategory"
          />

          <div class="hint" style="margin-top: 10px">
            点「详情」写清这个词条收什么、不收什么，它会随词表一起发给 AI；有多分类方案时，一个文档可归多个词条，单分类方案点第二个会顶掉原来那个。
          </div>
        </div>

        <div class="card">
          <div class="card-title">
            <h2>分类方案</h2>
            <span class="small muted">切换后左右两侧一起换</span>
          </div>
          <div v-for="sc in scheme.schemes" :key="sc.id" class="scheme-row">
            <span :class="{ bold: sc.id === scheme.activeId }">{{ sc.name }}</span>
            <span class="badge">{{ sc.allowMulti ? '多分类' : '单分类' }}</span>
            <span v-if="sc.id === scheme.activeId" class="badge brand">当前</span>
            <button v-if="sc.id !== scheme.activeId" class="btn btn-sm" @click="scheme.activate(sc.id).then(onSchemeChange)">
              切换
            </button>
            <button class="btn btn-sm btn-danger" @click="removeScheme(sc)">删除</button>
          </div>
          <div class="row" style="margin-top: 8px">
            <input
              v-model="newSchemeName"
              placeholder="新方案名称"
              style="max-width: 200px"
              @keyup.enter="createScheme"
            />
            <button class="btn" @click="createScheme">新建方案</button>
          </div>
        </div>
      </div>

      <!-- 右：文档 -->
      <div class="card">
        <div class="card-title">
          <div>
            <h2>{{ filterLabel }}</h2>
            <span class="small muted">
              已加载 {{ docs.length }} 条 · 点一行选中，点词条直接归档
            </span>
          </div>
          <div class="row">
            <input v-model="keyword" placeholder="搜标题…" style="width: 130px" />
            <button class="btn btn-sm" @click="refresh">刷新</button>
          </div>
        </div>

        <div class="row batch" style="flex-wrap: wrap">
          <span class="small muted">已选 {{ picked.length }}</span>
          <select v-model="target" style="width: auto; min-width: 120px">
            <option value="">选择分类…</option>
            <option v-for="c in scheme.categories" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
          <button class="btn btn-sm" :disabled="!!busy" @click="assign('add')">追加</button>
          <button class="btn btn-sm" :disabled="!!busy" @click="assign('replace')">替换</button>
          <button class="btn btn-sm" :disabled="!!busy" @click="assign('remove')">移出</button>
          <button class="btn btn-sm btn-ghost" :disabled="!!busy" @click="unlockPicked">解锁</button>
          <button v-if="picked.length" class="btn btn-sm btn-ghost" @click="picked = []">清空</button>
        </div>

        <div v-if="docs.length" class="list scroll">
          <div v-for="c in docs" :key="c.id" class="doc" :class="{ picked: picked.includes(c.id) }" @click="toggle(c.id)">
            <input
              type="checkbox"
              :checked="picked.includes(c.id)"
              style="width: auto; flex: 0 0 auto"
              @click.stop
              @change="toggle(c.id)"
            />
            <div class="doc-main">
              <div class="doc-title" :title="c.title">{{ c.title }}</div>
              <div class="doc-meta small muted">
                <span class="badge">{{ siteDisplayName(c.site) }}</span>
                <span>{{ toDateOnly(c.lastMessageAt) }}</span>
                <span>{{ c.messageCount }} 条</span>
                <span>{{ c.charCount.toLocaleString() }} 字</span>
                <span v-if="c.locked" class="badge">🔒 已锁定</span>
                <span v-if="c.sourceDeleted" class="badge danger">原站已删</span>
                <button class="link" @click.stop="openDoc(c.id)">打开原文 ↗</button>
              </div>
              <div class="doc-chips" @click.stop>
                <span v-if="!c.categories.some((x) => x.id)" class="small muted unassigned-tip">未分类</span>
                <button
                  v-for="cat in scheme.categories"
                  :key="cat.id"
                  class="chip"
                  :class="{ on: hasCat(c, cat.id) }"
                  :style="
                    hasCat(c, cat.id)
                      ? { background: `${cat.color}1f`, borderColor: `${cat.color}66`, color: cat.color }
                      : undefined
                  "
                  :disabled="pendingIds.includes(c.id)"
                  :title="cat.note || cat.name"
                  @click.stop="quickAssign(c, cat)"
                >
                  <span class="chip-dot" :style="{ background: cat.color }" />
                  {{ cat.name }}
                </button>
                <span v-if="!scheme.categories.length" class="small muted">先在左边建词条</span>
              </div>
            </div>
          </div>
        </div>
        <EmptyState v-else-if="loading" icon="◌" text="加载中…" />
        <EmptyState
          v-else
          icon="✓"
          :text="filter === NONE ? '没有未分类的文档' : '这个视图里没有文档'"
          hint="换个分类看看，或先在「本地文档」里采集"
        />

        <div v-if="cursor" class="more">
          <button class="btn btn-sm" :disabled="loading" @click="loadDocs(false)">
            {{ loading ? '加载中…' : '加载更多' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.main-grid {
  grid-template-columns: 330px minmax(0, 1fr);
  align-items: start;
}
@media (max-width: 900px) {
  .main-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.cat-list {
  display: flex;
  flex-direction: column;
}
.cat-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 6px;
  border: none;
  border-bottom: 1px solid var(--border);
  background: transparent;
  text-align: left;
  width: 100%;
  border-radius: 6px;
}
.cat-row:last-child {
  border-bottom: none;
}
.cat-row.pick {
  cursor: pointer;
}
.cat-row.pick:hover {
  background: var(--surface-2);
}
.cat-row.on {
  background: var(--brand-weak);
}
.cat-row.on .cat-name {
  font-weight: 600;
}
.cat-name {
  flex: 1;
  min-width: 0;
}
.ellipsis {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cat-ops {
  display: none;
  gap: 2px;
}
.cat-row:hover .cat-ops {
  display: inline-flex;
}
.detail-btn {
  padding: 1px 5px;
  font-size: 11.5px;
  color: var(--muted);
}
.detail-btn:hover,
.detail-btn.on {
  color: var(--brand);
}
.detail-editor {
  margin: 2px 0 8px 14px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-left: 2px solid var(--brand);
  border-radius: 8px;
  background: var(--surface-2);
}
.detail-editor textarea {
  width: 100%;
  resize: vertical;
}
.draft-note {
  width: 100%;
  margin-top: 8px;
}
.scheme-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
}
.scheme-row:last-of-type {
  border-bottom: none;
}
.batch {
  margin-bottom: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
}
.list {
  max-height: 560px;
}
.doc {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 4px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  border-radius: 6px;
}
.doc:hover {
  background: var(--surface-2);
}
.doc.picked {
  background: var(--brand-weak);
}
.doc:last-child {
  border-bottom: none;
}
.doc-main {
  flex: 1;
  min-width: 0;
}
.doc-title {
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.link {
  border: none;
  background: transparent;
  color: var(--brand);
  padding: 0;
  font-size: 11.5px;
}
.link:hover {
  text-decoration: underline;
}
.doc-meta {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 2px;
}
.doc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  font-size: 11.5px;
  line-height: 1.7;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text-2);
  transition: background 0.12s ease, border-color 0.12s ease;
}
.chip:hover {
  border-color: var(--brand);
  color: var(--brand);
}
.chip.on {
  font-weight: 500;
}
.chip:disabled {
  opacity: 0.6;
  cursor: progress;
}
.chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: 0 0 auto;
}
.unassigned-tip {
  align-self: center;
  margin-right: 2px;
}
.more {
  margin-top: 8px;
  text-align: center;
}
.suggest {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface-2);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.suggest-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px 2px 9px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 12px;
}
.mini {
  border: none;
  background: var(--brand-weak);
  color: var(--brand);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 11px;
}
.job {
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 8px 10px;
}
.muted {
  color: var(--muted);
}
.bold {
  font-weight: 600;
}
</style>

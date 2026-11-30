<script setup lang="ts">
/**
 * 站点管理（PRD §6.3-8）
 * 支持站点开关、账号识别、批量采集任务
 */
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { rpc } from '@/utils/messaging/client';
import type { SiteRow } from '@/utils/shared/types';
import { describeError, errorText } from '@/utils/shared/errors';
import EmptyState from '@/components/base/EmptyState.vue';
import StatCard from '@/components/base/StatCard.vue';
import { accountLabel, isIdentifiedAccount } from '@/utils/shared/account';
import { useJobStore } from '@/stores/job';
import { useUiStore } from '@/stores/ui';
import { dateTimeMinute } from '@/utils/shared/util';

const ui = useUiStore();
const job = useJobStore();

const sites = ref<SiteRow[]>([]);
const sort = ref<'fixed' | 'recent'>('fixed');
const mode = ref<'full' | 'since'>('since');
const sinceDays = ref(30);
const busy = ref('');

async function load() {
  sites.value = (await rpc('sites.list', { sort: sort.value })).items;
}

onMounted(async () => {
  await load();
  job.attach();
  await job.refreshCapture();
});

onUnmounted(() => job.detach());

const enabledSites = computed(() => sites.value.filter((s) => s.enabled));
/**
 * 只数「已登录 + 真实昵称」的账号。
 * 已登录但昵称没识别出来的会显示在站点行里（「已登录（昵称未识别）」），
 * 但不计入这个数字，否则又会变回「账号数量虚高」。
 */
const accountCount = computed(() =>
  sites.value.reduce((n, s) => n + s.accounts.filter(isIdentifiedAccount).length, 0),
);
const unnamedCount = computed(() =>
  sites.value.reduce((n, s) => n + s.accounts.filter((a) => !isIdentifiedAccount(a)).length, 0),
);
/**
 * 要展示的任务：运行中的全部 + （没有运行中时）最近一次。
 * 以前这里只看「唯一那个任务」，多任务并行后会把别的任务藏起来。
 */
const shownJobs = computed(() => (job.captures.length ? job.captures : job.latest ? [job.latest] : []));
const runningCount = computed(() => job.captures.length);
/** 后端 MAX_PARALLEL_JOBS：并发任务上限，超了就不让再建 */
const JOB_LIMIT = 3;

async function toggle(s: SiteRow) {
  busy.value = s.key;
  try {
    await rpc('sites.enabled.set', { site: s.key, enabled: !s.enabled });
    await load();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function probe(s: SiteRow) {
  busy.value = s.key;
  try {
    const res = await rpc('sites.account.probe', { site: s.key });
    ui.showToast(
      res.loggedIn
        ? `${s.name}：${res.accounts.map(accountLabel).join('、') || '已登录'}`
        : `${s.name}：未检测到登录态`,
      res.loggedIn ? 'ok' : 'error',
    );
    await load();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function startJob(strategy: 'sync' | 'recapture') {
  busy.value = 'start';
  try {
    const { jobId } = await rpc('capture.job.start', {
      scope: 'all',
      mode: mode.value,
      strategy,
      ...(mode.value === 'since' ? { sinceDays: sinceDays.value } : {}),
    });
    ui.showToast(`已启动采集（${jobId.slice(0, 8)}）`);
    await job.refreshCapture();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

/** 只控制指定任务：多任务并行时不能拿「当前展示的那个」当目标 */
async function control(jobId: string, action: 'pause' | 'resume' | 'cancel') {
  try {
    if (action === 'pause') await rpc('capture.job.pause', { jobId });
    else if (action === 'resume') await rpc('capture.job.resume', { jobId });
    else await rpc('capture.job.cancel', { jobId });
    await job.refreshCapture();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function retryFailed(jobId: string) {
  try {
    await rpc('capture.job.retryFailed', { jobId });
    ui.showToast('已重试失败项');
    await job.refreshCapture();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

async function changeSort() {
  await load();
}

function pctOf(j: { done: number; total: number }): number {
  if (!j.total) return 0;
  return Math.min(100, Math.round((j.done / j.total) * 100));
}

function isActive(j: { status: string }): boolean {
  return j.status === 'running' || j.status === 'queued';
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>站点管理</h1>
        <div class="sub">停用站点不再采集，历史数据保留</div>
      </div>
      <select v-model="sort" style="width: auto" @change="changeSort">
        <option value="fixed">按固定顺序</option>
        <option value="recent">按最近活跃</option>
      </select>
    </div>

    <div class="grid grid-3" style="margin-bottom: 12px">
      <StatCard label="已启用" :value="`${enabledSites.length} / ${sites.length}`" foot="支持站点" />
      <StatCard
        label="识别到账号"
        :value="accountCount"
        :foot="unnamedCount ? `另 ${unnamedCount} 个已登录但昵称未识别` : '已登录的站点身份'"
      />
      <StatCard
        label="最近采集"
        :value="sites.filter((s) => s.lastCaptureAt).length"
        foot="有采集记录的站点数"
      />
    </div>

    <div class="card">
      <div class="card-title">
        <h2>批量采集</h2>
        <div class="row">
          <select v-model="mode" style="width: auto">
            <option value="since">近 N 天</option>
            <option value="full">全量历史</option>
          </select>
          <input
            v-if="mode === 'since'"
            v-model.number="sinceDays"
            type="number"
            min="1"
            max="3650"
            style="width: 72px"
          />
          <button
            class="btn btn-primary"
            :disabled="busy === 'start' || runningCount >= JOB_LIMIT"
            title="只抓库里还没有的会话（已有记录直接跳过，不动旧数据）"
            @click="startJob('sync')"
          >
            {{ runningCount ? `同步新增（${runningCount}/${JOB_LIMIT}）` : '同步抓取' }}
          </button>
          <button
            class="btn"
            :disabled="busy === 'start' || runningCount >= JOB_LIMIT"
            title="清单里每一条都重新抓一遍并覆盖旧记录，耗时 = 全量"
            @click="startJob('recapture')"
          >
            重新抓取
          </button>
        </div>
      </div>

      <div class="small muted" style="margin-bottom: 10px">
        <b>同步抓取</b>只抓库里没有的（以及上次只抓了半截的）；<b>重新抓取</b>会把清单里每条都重来一遍。
        多个任务可以同时跑：每个任务独占自己的标签页/窗口，并行度在「设置 → 采集」里调。
      </div>

      <div v-for="j in shownJobs" :key="j.jobId" class="stack job-block" style="gap: 6px">
        <div class="row-between small">
          <span>
            <span class="badge" :class="j.status === 'completed' ? 'ok' : j.status === 'failed' ? 'danger' : 'brand'">
              {{ j.status }}
            </span>
            <span class="badge">{{ j.strategy === 'sync' ? '同步' : '重抓' }}</span>
            <span class="muted"> {{ j.scope === 'all' ? '全部启用站点' : j.sites.join('、') }}</span>
            <span class="muted mono"> · {{ j.jobId.slice(0, 8) }}</span>
          </span>
          <span class="muted mono">{{ j.done }} / {{ j.total }}</span>
        </div>
        <div class="bar"><i :style="{ width: `${pctOf(j)}%` }" /></div>
        <!-- 任务暂停/熔断的原因：不显示的话用户只会看到状态停在 paused，不知道为什么 -->
        <div v-if="j.message" class="small" style="color: var(--warn, #b45309)">
          {{ j.message }}
        </div>
        <div class="row-between small muted">
          <span>
            {{ j.currentSite ?? '' }}
            <span v-if="j.currentConvTitle">· {{ j.currentConvTitle }}</span>
          </span>
          <span>{{ dateTimeMinute(j.updatedAt) }}</span>
        </div>
        <div class="row" style="gap: 4px">
          <button v-if="j.status === 'running'" class="btn btn-sm" @click="control(j.jobId, 'pause')">暂停</button>
          <button v-if="j.status === 'paused'" class="btn btn-sm" @click="control(j.jobId, 'resume')">继续</button>
          <button
            v-if="isActive(j) || j.status === 'paused'"
            class="btn btn-sm btn-danger"
            @click="control(j.jobId, 'cancel')"
          >
            取消
          </button>
          <button v-if="j.failed.length" class="btn btn-sm" @click="retryFailed(j.jobId)">
            重试失败（{{ j.failed.length }}）
          </button>
        </div>
        <div v-if="j.failed.length" class="fails scroll">
          <div v-for="(f, i) in j.failed" :key="`${f.site}-${f.remoteId}-${i}`" class="small">
            <!-- 只显示 E_XXX 的话用户没法判断是「站点改版」还是「没打开」，
                 代码留作 tooltip，正文给具体原因（没有就用错误码对应的中文短句） -->
            <span class="badge danger" :title="f.code">{{ f.message || errorText(f.code) }}</span>
            <span class="muted"> {{ f.site }} · {{ f.title }}</span>
          </div>
        </div>
      </div>
      <EmptyState
        v-if="!shownJobs.length"
        icon="⊕"
        text="还没有采集任务"
        hint="支持站点会依次打开会话页，需保持浏览器窗口即可"
      />
    </div>

    <div class="card" style="margin-top: 12px">
      <div class="card-title">
        <h2>站点列表</h2>
        <span class="small muted">账号识别依赖各站 DOM，失败时可手动确认</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>站点</th>
            <th>账号</th>
            <th style="text-align: right">适配器</th>
            <th>最近采集</th>
            <th style="text-align: right">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in sites" :key="s.key" :class="{ disabled: !s.enabled }">
            <td>
              <a :href="s.url" target="_blank" rel="noreferrer">{{ s.name }}</a>
              <div class="small muted mono">{{ s.url.replace(/^https?:\/\//, '').replace(/\/$/, '') }}</div>
            </td>
            <td class="small">
              <template v-if="s.accounts.length">
                <span
                  v-for="(a, i) in s.accounts"
                  :key="a.id"
                  :class="{ muted: !isIdentifiedAccount(a) }"
                  :title="isIdentifiedAccount(a) ? a.displayName : '登录态已确认，但站点页面没有渲染昵称'"
                >{{ i ? '、' : '' }}{{ accountLabel(a) }}</span>
              </template>
              <span v-else class="muted">未识别</span>
            </td>
            <td style="text-align: right" class="mono small">v{{ s.adapterVersion }}</td>
            <td class="small muted">{{ s.lastCaptureAt ? dateTimeMinute(s.lastCaptureAt) : '—' }}</td>
            <td style="text-align: right">
              <div class="row" style="justify-content: flex-end; gap: 4px">
                <button class="btn btn-sm" :disabled="busy === s.key" @click="probe(s)">识别账号</button>
                <button class="btn btn-sm" :disabled="busy === s.key" @click="toggle(s)">
                  {{ s.enabled ? '停用' : '启用' }}
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState v-if="!sites.length" icon="⊕" text="站点表为空" hint="重载扩展后自动初始化 11 个站点" />
    </div>
  </div>
</template>

<style scoped>
.disabled td {
  opacity: 0.5;
}
.fails {
  max-height: 140px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
/* 多个任务同时在跑：块之间留一条虚线，别糊成一坨 */
.job-block + .job-block {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--line, #e5e7eb);
}
</style>

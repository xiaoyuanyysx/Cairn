<script setup lang="ts">
/**
 * 采集健康（PRD §6.3-5）
 * 站点状态、连续空采告警、存储占用、最近采集日志
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { rpc } from '@/utils/messaging/client';
import type { HealthStats } from '@/utils/shared/api-types';
import type { CaptureLog, SiteKey, SiteRow } from '@/utils/shared/types';
import { describeError, toApiError } from '@/utils/shared/errors';
import type { ApiError } from '@/utils/shared/types';
import StatCard from '@/components/base/StatCard.vue';
import EmptyState from '@/components/base/EmptyState.vue';
import { siteDisplayName } from '@/utils/shared/constants';
import { accountLabel } from '@/utils/shared/account';
import { dateTimeMinute } from '@/utils/shared/util';
import { useUiStore } from '@/stores/ui';
import { useJobStore } from '@/stores/job';

const ui = useUiStore();
const job = useJobStore();
const data = ref<HealthStats | null>(null);
const logs = ref<CaptureLog[]>([]);
const error = ref<ApiError | null>(null);
const busy = ref<string>('');

async function load() {
  error.value = null;
  try {
    data.value = await rpc('stats.health');
    logs.value = (await rpc('capture.log.recent', { limit: 30 })).items;
  } catch (e) {
    error.value = toApiError(e);
  }
}

onMounted(async () => {
  await load();
  job.attach();
  await job.refreshCapture();
});

onUnmounted(() => job.detach());

// 批量导出完成后刷新健康数据
watch(
  () => job.capture?.status,
  (status, prev) => {
    if (prev && status !== prev && (status === 'completed' || status === 'failed' || status === 'cancelled')) {
      void load();
    }
  },
);

const sites = computed(() => data.value?.sites ?? []);
const alerts = computed(() => data.value?.alerts ?? []);
const storage = computed(() => data.value?.storage);

const healthBadge = (h: SiteRow['health']) =>
  h === 'normal' ? { cls: 'ok', text: '正常' } : h === 'warning' ? { cls: 'warn', text: '异常' } : { cls: '', text: '已停用' };

const healthWarnings = computed(() => sites.value.filter((s) => s.health === 'warning').length);

async function toggleSite(s: SiteRow) {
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

async function reset(s: SiteRow) {
  busy.value = s.key;
  try {
    await rpc('sites.health.reset', { site: s.key });
    ui.showToast(`${s.name} 健康计数已重置`);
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
        ? `${s.name} 已登录：${res.accounts.map(accountLabel).join('、') || '昵称未识别'}`
        : `${s.name} 未检测到登录态`,
      res.loggedIn ? 'ok' : 'error',
    );
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

/** 批量导出：后台会打开站点页面并立即启动该站点的采集任务 */
async function batchExport(s: SiteRow) {
  busy.value = s.key;
  try {
    const res = await rpc('sites.batchExport', { site: s.key, mode: 'full' });
    ui.showToast(`已打开 ${s.name} 并启动批量导出（${res.jobId.slice(0, 6)}）`);
    await job.refreshCapture();
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  } finally {
    busy.value = '';
  }
}

async function cancelExport() {
  const j = job.capture;
  if (!j) return;
  try {
    await rpc('capture.job.cancel', { jobId: j.jobId });
    await job.refreshCapture();
    ui.showToast('已取消批量导出');
  } catch (e) {
    ui.showToast(describeError(e), 'error');
  }
}

const bytes = (n: number) => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
};

const logBadge = (r: CaptureLog['result']) =>
  r === 'success' ? 'ok' : r === 'partial' ? 'warn' : r === 'skipped' ? '' : 'danger';

const siteName = (k: SiteKey) => siteDisplayName(k);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>采集健康</h1>
        <div class="sub">连续空采达阈值即告警，通常是站点改版</div>
      </div>
      <button class="btn" @click="load">刷新</button>
    </div>

    <div v-if="error" class="card error-text" style="margin-bottom: 12px">{{ describeError(error) }}</div>

    <div class="grid grid-3" style="margin-bottom: 12px">
      <StatCard label="异常站点" :value="healthWarnings" foot="需检查选择器或登录态" />
      <StatCard
        label="库占用"
        :value="storage ? bytes(storage.usageBytes) : '—'"
        :foot="storage ? `配额 ${bytes(storage.quotaBytes)} · ${storage.pct.toFixed(1)}%` : ''"
      />
      <StatCard
        label="日志条数"
        :value="logs.length"
        :foot="logs[0] ? `最近 ${dateTimeMinute(logs[0].at)}` : '暂无'"
      />
    </div>

    <div v-if="alerts.length" class="card" style="margin-bottom: 12px; border-color: #f3d9b3">
      <div class="card-title">
        <h2>待排查</h2>
        <span class="badge warn">{{ alerts.length }}</span>
      </div>
      <div v-for="a in alerts" :key="a.site" class="alert-row">
        <div>
          <strong>{{ siteName(a.site) }}</strong>
          <span class="small muted"> 连续 {{ a.consecutiveEmpty }} 次空采 · 适配器 v{{ a.adapterVersion }}</span>
          <div class="small muted">{{ a.hint }}</div>
        </div>
        <div class="small muted nowrap">
          {{ a.lastSuccessAt ? `上次成功 ${dateTimeMinute(a.lastSuccessAt)}` : '从未成功' }}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <h2>站点状态</h2>
        <span class="small muted">{{ sites.length }} 个支持站点 · 批量导出会打开站点页并逐个抓取</span>
      </div>

      <div v-if="job.capture" class="batch-strip">
        <span class="badge" :class="job.capture.status === 'running' ? 'brand' : 'ok'">
          {{ job.capture.status === 'running' ? '批量导出中' : job.capture.status }}
        </span>
        <span class="small muted">
          {{ job.capture.currentSite ?? '' }}
          <template v-if="job.capture.currentConvTitle">· {{ job.capture.currentConvTitle }}</template>
        </span>
        <span class="small mono muted" style="margin-left: auto">
          {{ job.capture.done }} / {{ job.capture.total }}
        </span>
        <button
          v-if="job.capture.status === 'running'"
          class="btn btn-sm"
          @click="cancelExport"
        >
          取消
        </button>
      </div>
      <table>
        <thead>
          <tr>
            <th>站点</th>
            <th>状态</th>
            <th style="text-align: right">成功 / 失败</th>
            <th style="text-align: right">连续空采</th>
            <th>最近采集</th>
            <th style="text-align: right">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in sites" :key="s.key">
            <td>
              <a :href="s.url" target="_blank" rel="noreferrer">{{ s.name }}</a>
              <span class="small muted mono"> v{{ s.adapterVersion }}</span>
              <div v-if="s.accounts.length" class="small muted">
                {{ s.accounts.map((a) => a.displayName).join('、') }}
              </div>
            </td>
            <td>
              <span class="badge" :class="healthBadge(s.health).cls">{{ healthBadge(s.health).text }}</span>
            </td>
            <td style="text-align: right">{{ s.successCount }} / {{ s.failCount }}</td>
            <td style="text-align: right">
              <span :class="s.consecutiveEmpty >= 3 ? 'badge danger' : ''">{{ s.consecutiveEmpty }}</span>
            </td>
            <td class="small muted">{{ s.lastCaptureAt ? dateTimeMinute(s.lastCaptureAt) : '—' }}</td>
            <td style="text-align: right">
              <div class="row" style="justify-content: flex-end; gap: 4px">
                <button class="btn btn-sm btn-primary" :disabled="busy === s.key" @click="batchExport(s)">
                  批量导出
                </button>
                <button class="btn btn-sm" :disabled="busy === s.key" @click="probe(s)">检测登录</button>
                <button class="btn btn-sm" :disabled="busy === s.key" @click="reset(s)">重置</button>
                <button class="btn btn-sm" :disabled="busy === s.key" @click="toggleSite(s)">
                  {{ s.enabled ? '停用' : '启用' }}
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState v-if="!sites.length" icon="✚" text="站点表尚未初始化" hint="重载扩展后会自动写入" />
    </div>

    <div class="grid grid-2" style="margin-top: 12px; align-items: start">
      <div class="card">
        <div class="card-title"><h2>存储占用</h2></div>
        <template v-if="storage">
          <div class="bar" style="height: 8px">
            <i :style="{ width: `${Math.min(100, storage.pct)}%` }" />
          </div>
          <div class="row-between small muted" style="margin-top: 6px">
            <span>{{ bytes(storage.usageBytes) }} / {{ bytes(storage.quotaBytes) }}</span>
            <span>{{ storage.pct.toFixed(2) }}%</span>
          </div>
          <table style="margin-top: 10px">
            <tbody>
              <tr>
                <td>消息正文</td>
                <td style="text-align: right">{{ bytes(storage.breakdown.messages) }}</td>
              </tr>
              <tr>
                <td>索引开销</td>
                <td style="text-align: right">{{ bytes(storage.breakdown.indexes) }}</td>
              </tr>
              <tr>
                <td>派生缓存</td>
                <td style="text-align: right">{{ bytes(storage.breakdown.cache) }}</td>
              </tr>
            </tbody>
          </table>
        </template>
        <EmptyState v-else icon="◌" text="无法读取存储估算" />
      </div>

      <div class="card">
        <div class="card-title">
          <h2>最近采集日志</h2>
          <span class="small muted">最多 30 条</span>
        </div>
        <div v-if="logs.length" class="logs scroll">
          <div v-for="l in logs" :key="l.id" class="log-row">
            <span class="badge" :class="logBadge(l.result)">{{ l.result }}</span>
            <span class="small">{{ siteName(l.site) }}</span>
            <span class="small muted nowrap" style="margin-left: auto">{{ dateTimeMinute(l.at) }}</span>
            <span class="small muted mono nowrap">{{ l.durationMs }}ms</span>
            <span v-if="l.errorCode" class="small error-text nowrap">{{ l.errorCode }}</span>
          </div>
        </div>
        <EmptyState v-else icon="▤" text="还没有采集记录" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.alert-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
}
.batch-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  margin-bottom: 8px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  border-radius: 8px;
}
.alert-row:last-child {
  border-bottom: none;
}
.logs {
  max-height: 300px;
}
.log-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px solid var(--border);
}
.log-row:last-child {
  border-bottom: none;
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps<{
  items: { term: string; weight: number; count: number }[];
}>();

const emit = defineEmits<{ (e: 'select', term: string): void }>();

const COLORS = ['#4f46e5', '#0ea5e9', '#14b8a6', '#d97706', '#dc2626', '#7c3aed', '#475569'];

const PAD = 8;
/** 空态框的高度（能放下提示语） */
const EMPTY_HEIGHT = 116;

/**
 * 按容器实际宽度排，而不是固定 680。
 *
 * 以前 viewBox 写死 680×260、外层 `width:100%` —— 卡片实际 1100px 宽时整张图被放大 1.6 倍，
 * 字号跟着放大、每行能放下的词反而更少；而关键词只有十几二十个时，260 的高度又空出半张卡。
 * 现在量一次容器宽度 1:1 排版，词用真实字号，高度也由内容决定（排完多高就是多高）。
 */
const host = ref<HTMLElement | null>(null);
const width = ref(680);
let ro: ResizeObserver | null = null;

onMounted(() => {
  const measure = () => {
    const w = host.value?.clientWidth ?? 0;
    if (w > 160) width.value = w;
  };
  measure();
  if (typeof ResizeObserver === 'undefined' || !host.value) return;
  ro = new ResizeObserver(measure);
  ro.observe(host.value);
});

onBeforeUnmount(() => {
  ro?.disconnect();
  ro = null;
});

/** 行式布局：按权重降序，估算字宽后折行，避免重叠 */
const layout = computed(() => {
  const items = props.items.slice(0, 60);
  if (!items.length) return [];
  const box = width.value - PAD * 2;

  const maxW = Math.max(...items.map((i) => i.weight), 1);
  const minW = Math.min(...items.map((i) => i.weight));
  const span = Math.max(1e-6, maxW - minW);

  const out: { term: string; x: number; y: number; size: number; color: string; count: number }[] = [];
  let x = PAD;
  let y = PAD;
  let rowH = 0;

  items.forEach((item, idx) => {
    const t = (item.weight - minW) / span;
    const size = 12 + t * 16;
    const cjk = /[\u4e00-\u9fa5]/.test(item.term);
    const w = item.term.length * size * (cjk ? 1 : 0.62);

    if (x + w > PAD + box && x > PAD) {
      x = PAD;
      y += rowH + 10;
      rowH = 0;
    }

    out.push({
      term: item.term,
      x,
      y: y + size,
      size,
      color: COLORS[idx % COLORS.length]!,
      count: item.count,
    });
    x += w + 12;
    rowH = Math.max(rowH, size);
  });

  return out;
});

/** 内容实际高度：最后一行基线 + 下行空间 */
const height = computed(() => {
  if (!layout.value.length) return EMPTY_HEIGHT;
  const bottom = Math.max(...layout.value.map((w) => w.y));
  return Math.max(48, Math.round(bottom + PAD));
});
</script>

<template>
  <div ref="host" class="cloud-host">
    <svg :viewBox="`0 0 ${width} ${height}`" class="cloud" role="img" aria-label="高频关键词词云">
      <text
        v-for="w in layout"
        :key="w.term"
        :x="w.x"
        :y="w.y"
        :font-size="w.size"
        :fill="w.color"
        class="word"
        @click="emit('select', w.term)"
      >
        {{ w.term }}
        <title>{{ w.term }} · {{ w.count }} 次</title>
      </text>
      <text v-if="!layout.length" :x="width / 2" :y="height / 2" text-anchor="middle" class="hint">
        暂无关键词，采集几条会话后自动生成
      </text>
    </svg>
  </div>
</template>

<style scoped>
.cloud-host {
  width: 100%;
}
.cloud {
  width: 100%;
  height: auto;
  display: block;
  overflow: visible;
}
.word {
  cursor: pointer;
  font-weight: 600;
  transition: opacity 0.15s;
}
.word:hover {
  opacity: 0.65;
}
.hint {
  fill: #8a94a6;
  font-size: 12px;
}
</style>

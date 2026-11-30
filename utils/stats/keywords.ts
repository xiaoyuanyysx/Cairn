/**
 * L2 · 本地分词与关键词（Intl.Segmenter + 停用词 + TF-IDF）
 * 纯本地，不上传（ContentStats 明确标注）。
 */

const STOPWORDS = new Set<string>([
  '的', '了', '是', '在', '我', '有', '和', '就', '不', '人', '都', '一', '一个', '上', '也', '很', '到', '说', '要', '去', '你',
  '会', '着', '没有', '看', '好', '自己', '这', '那', '这个', '那个', '这些', '那些', '什么', '怎么', '为什么', '如何', '可以',
  '应该', '还有', '但是', '因为', '所以', '如果', '然后', '现在', '已经', '需要', '可能', '一下', '一些', '这样', '那样',
  '我们', '你们', '他们', '它', '吗', '呢', '吧', '啊', '把', '被', '让', '给', '对', '从', '以', '及', '与', '或', '而', '其',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'is', 'are', 'was', 'were', 'be', 'been', 'it', 'this', 'that', 'with',
  'for', 'on', 'at', 'as', 'by', 'from', 'but', 'if', 'then', 'so', 'can', 'will', 'would', 'should', 'could', 'do', 'does',
  'did', 'not', 'you', 'i', 'we', 'they', 'he', 'she', 'my', 'your', 'our', 'their', 'what', 'how', 'why', 'when', 'which',
]);

const PUNCT_ONLY = /^[\p{P}\p{S}\s\d]+$/u;

interface SegmenterLike {
  segment(input: string): Iterable<{ segment: string; isWordLike?: boolean }>;
}

function getSegmenter(): SegmenterLike | null {
  const Seg = (Intl as unknown as { Segmenter?: new (locale?: string, opts?: object) => SegmenterLike }).Segmenter;
  if (!Seg) return null;
  try {
    return new Seg('zh', { granularity: 'word' });
  } catch {
    return null;
  }
}

const segmenter = getSegmenter();

/** 分词：中文按词、英文按单词；去停用词/纯符号/过短词 */
export function tokenize(text: string): string[] {
  if (!text) return [];
  const raw: string[] = [];
  if (segmenter) {
    for (const part of segmenter.segment(text.toLowerCase())) {
      if (part.isWordLike === false) continue;
      raw.push(part.segment);
    }
  } else {
    raw.push(...text.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  }

  const out: string[] = [];
  for (const t of raw) {
    const w = t.trim().toLowerCase();
    if (!w || STOPWORDS.has(w) || PUNCT_ONLY.test(w)) continue;
    const isLatin = /^[a-z][a-z0-9+#.-]*$/i.test(w);
    if (isLatin ? w.length < 2 : w.length < 2) continue;
    out.push(w);
  }
  return out;
}

export interface KeywordDoc {
  id: string;
  text: string;
  /** 标题等短文本可提高权重 */
  boost?: number;
}

export interface KeywordScore {
  term: string;
  weight: number;
  count: number;
}

/** TF-IDF，Top N */
export function extractKeywords(docs: KeywordDoc[], topN = 60): KeywordScore[] {
  const n = docs.length || 1;
  const df = new Map<string, number>();
  const tf = new Map<string, number>();
  const perDoc = docs.map((d) => {
    const tokens = tokenize(d.text);
    const counts = new Map<string, number>();
    for (const t of tokens) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
      tf.set(t, (tf.get(t) ?? 0) + 1);
    }
    for (const t of counts.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    void d.boost;
    return { id: d.id, counts, size: Math.max(1, tokens.length) };
  });

  const scores = new Map<string, number>();
  for (const doc of perDoc) {
    for (const [term, c] of doc.counts) {
      const termFreq = c / doc.size;
      const idf = Math.log((n + 1) / ((df.get(term) ?? 0) + 1)) + 1;
      scores.set(term, (scores.get(term) ?? 0) + termFreq * idf);
    }
  }

  return [...scores.entries()]
    .map(([term, weight]) => ({ term, weight: Math.round(weight * 10_000) / 10_000, count: tf.get(term) ?? 0 }))
    .filter((s) => s.count > 1 && s.term.length <= 12)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, topN);
}

export { STOPWORDS };

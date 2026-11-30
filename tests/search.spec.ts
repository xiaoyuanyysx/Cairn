import { describe, expect, it } from 'vitest';
import { buildTerms, queryTerms, snippetOf, toSearchTerms } from '@/utils/stats/search';
import { extractKeywords, tokenize } from '@/utils/stats/keywords';

describe('tokenize', () => {
  it('空串返回空数组', () => {
    expect(tokenize('')).toEqual([]);
  });

  it('英文统一小写并保留下划线以外的标识符', () => {
    expect(tokenize('DeepSeek')).toEqual(['deepseek']);
  });

  it('过滤停用词与纯符号', () => {
    expect(tokenize('的 了 是')).toEqual([]);
    expect(tokenize('—— 、 。')).toEqual([]);
  });
});

describe('buildTerms', () => {
  const terms = buildTerms({
    convId: 'c1',
    title: '扩展打包与上架',
    firstQuery: '怎么打包扩展',
    contents: ['用 wxt build 生成产物，再上传到商店。'],
  });

  it('标题词权重最高', () => {
    const map = new Map(terms.map((t) => [t.term, t.weight]));
    const titleTerm = [...map.keys()].find((k) => '扩展打包与上架'.includes(k));
    expect(titleTerm).toBeTruthy();
    expect(map.get(titleTerm!)).toBe(3);
  });

  it('正文词权重最低但存在', () => {
    const weights = new Set(terms.map((t) => t.weight));
    expect(weights.has(1)).toBe(true);
  });

  it('同一词取最高权重，不重复', () => {
    const all = terms.map((t) => t.term);
    expect(new Set(all).size).toBe(all.length);
  });

  it('词条数量有上限', () => {
    const many = buildTerms({
      convId: 'c2',
      title: '标题',
      contents: Array.from({ length: 200 }, (_, i) => `内容片段${i} 关键词${i * 7}`),
    });
    expect(many.length).toBeLessThanOrEqual(120);
  });

  it('toSearchTerms 带上 convId', () => {
    const rows = toSearchTerms({ convId: 'c9', title: '打包' });
    expect(rows.every((r) => r.convId === 'c9')).toBe(true);
  });
});

describe('queryTerms', () => {
  it('最多返回 10 个词', () => {
    const q = Array.from({ length: 20 }, (_, i) => `词${i}`).join(' ');
    expect(queryTerms(q).length).toBeLessThanOrEqual(10);
  });

  it('中文整句会切词，而不是当成一个长串（RAG 召回的根因）', () => {
    const terms = queryTerms('为什么我抓不到数据');
    expect(terms.length).toBeGreaterThan(1);
    expect(terms).not.toContain('为什么我抓不到数据');
  });

  it('查询切出的词能命中同一套分词建出来的索引词条', () => {
    const indexed = new Set(
      buildTerms({
        convId: 'c1',
        title: '抓取失败排查',
        firstQuery: '为什么抓不到数据',
        contents: ['千问页面是虚拟列表，只挂载首屏，需要往上翻屏。'],
      }).map((t) => t.term),
    );
    const terms = queryTerms('为什么我抓不到数据');
    expect(terms.some((t) => indexed.has(t))).toBe(true);
  });
});

describe('snippetOf', () => {
  it('命中词时截取命中附近并加省略号', () => {
    const text = `${'前'.repeat(80)}关键词落地在这里${'后'.repeat(80)}`;
    const s = snippetOf(text, ['关键词'], 40);
    expect(s).toContain('关键词');
    expect(s.startsWith('…')).toBe(true);
  });

  it('未命中时取开头', () => {
    const s = snippetOf('完全无关的一段文字', ['关键词'], 10);
    expect(s.length).toBeLessThanOrEqual(11);
  });

  it('空文本返回空串', () => {
    expect(snippetOf('', ['a'])).toBe('');
  });
});

describe('extractKeywords', () => {
  it('按 TF-IDF 排序，稀有词权重更高', () => {
    const docs = [
      { id: '1', text: '扩展 打包 打包 打包' },
      { id: '2', text: '扩展 上架' },
      { id: '3', text: '扩展 审核' },
    ];
    const out = extractKeywords(docs, 10);
    expect(out.length).toBeGreaterThan(0);
    // 权重单调不增
    for (let i = 1; i < out.length; i++) {
      expect(out[i - 1]!.weight).toBeGreaterThanOrEqual(out[i]!.weight);
    }
  });

  it('空文档返回空数组', () => {
    expect(extractKeywords([], 10)).toEqual([]);
  });
});

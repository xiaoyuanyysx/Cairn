import { describe, expect, it } from 'vitest';
import {
  dateRange,
  deltaPct,
  pct,
  median,
  sanitizeFileName,
  tokenEstimate,
  truncateGrapheme,
  sha256Hex,
  encodeCursor,
  decodeCursor,
  weekStart,
  ymd,
  toDateOnly,
  normalizeTitle,
  daysBetween,
} from '@/utils/shared/util';

describe('hash', () => {
  it('sha256Hex 与已知向量一致', async () => {
    expect(await sha256Hex('a')).toBe('ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
    expect(await sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('deltaPct', () => {
  it('上期为 0 时返回 null（UI 显示 —）', () => {
    expect(deltaPct(10, 0)).toBeNull();
    expect(deltaPct(0, 0)).toBeNull();
  });

  it('正常计算增减', () => {
    expect(deltaPct(15, 10)).toBe(50);
    expect(deltaPct(5, 10)).toBe(-50);
    expect(deltaPct(10, 10)).toBe(0);
  });
});

describe('比例与中位数', () => {
  it('pct 保留一位小数，分母为 0 时返回 0', () => {
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(0, 0)).toBe(0);
  });

  it('median 处理奇偶长度', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it('tokenEstimate 按 1.5 字/token 向上取整', () => {
    expect(tokenEstimate(3)).toBe(2);
    expect(tokenEstimate(0)).toBe(0);
  });
});

describe('文件名与标题清洗', () => {
  it('sanitizeFileName 把非法字符换成空格并折叠', () => {
    expect(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j', 60)).toBe('a b c d e f g h i j');
    expect(sanitizeFileName('  多   空格  ', 60)).toBe('多 空格');
    expect(sanitizeFileName('', 60)).toBe('未命名会话');
  });

  it('截断到指定长度且不超长', () => {
    const out = sanitizeFileName('一二三四五六七八九十', 5);
    expect(Array.from(out).length).toBeLessThanOrEqual(5);
  });

  it('truncateGrapheme 不切坏 emoji', () => {
    // 家庭 emoji 是单个 grapheme：截 1 个字符后应保留完整字素并补省略号
    expect(truncateGrapheme('👨‍👩‍👧abc', 1)).toBe('👨‍👩‍👧…');
  });

  it('normalizeTitle 兜底空标题', () => {
    expect(normalizeTitle('   ')).toBe('未命名会话');
    expect(normalizeTitle(undefined)).toBe('未命名会话');
  });
});

describe('日期', () => {
  it('ymd 输出本地日期', () => {
    expect(ymd(new Date(2025, 10, 20, 23, 59))).toBe('2025-11-20');
  });

  it('toDateOnly 取 ISO 的日期部分', () => {
    expect(toDateOnly('2025-11-20T10:00:00.000+08:00')).toBe('2025-11-20');
    expect(toDateOnly(undefined)).toBe('');
  });

  it('weekStart 落在周一', () => {
    const start = weekStart(new Date(2025, 10, 20));
    expect(start.getDay()).toBe(1);
  });

  it('dateRange 闭区间逐日展开', () => {
    expect(dateRange('2025-11-01', '2025-11-05')).toEqual([
      '2025-11-01',
      '2025-11-02',
      '2025-11-03',
      '2025-11-04',
      '2025-11-05',
    ]);
  });

  it('daysBetween 计跨日', () => {
    expect(daysBetween('2025-11-01', '2025-11-05')).toBe(4);
  });
});

describe('游标编解码', () => {
  it('往返一致', () => {
    const c = encodeCursor('2025-11-20T00:00:00.000Z', 'abc');
    expect(decodeCursor(c)).toEqual(['2025-11-20T00:00:00.000Z', 'abc']);
  });
});

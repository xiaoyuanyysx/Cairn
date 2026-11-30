/**
 * L3 · 适配器引用缓存（system.reloadAdapters 的落点）
 * 静态注册表本身不可热替换，这里清空「已知适配器版本」缓存并重新计数，
 * 语义是「下一次 cs.ping 会重新上报版本」，避免 UI 显示过期版本号。
 */
let stamp = 0;

export function invalidateAdapterCache(): void {
  stamp = Date.now();
}

export function adapterStamp(): number {
  return stamp;
}

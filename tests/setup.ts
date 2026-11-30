/**
 * 测试环境补丁
 *
 * - fake-indexeddb：让 repo 单测能跑真事务
 * - WebCrypto：jsdom 不带 subtle，用 Node 的实现顶上（sha256Hex 依赖它）
 */
import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

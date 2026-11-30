/**
 * 账号身份识别：已登录却显示「未识别」的几个真实成因。
 *
 * 1. 页面上只要有一个写着「登录」的链接就判成未登录（页脚 / 切换账号弹窗 / 隐藏的登录框）；
 * 2. 昵称只在头像 alt、菜单按钮 title 里，类名是哈希的站点取不到；
 * 3. 昵称容器里混着「设置 / 退出登录」，整段被当成昵称后被占位名口径筛掉。
 */
import { describe, expect, it } from 'vitest';
import { detectLoggedIn, pickAccountName, readIdentity } from '@/utils/adapters/identity';

function mount(html: string): Document {
  document.body.innerHTML = html;
  return document;
}

describe('detectLoggedIn', () => {
  it('页脚有「登录」链接，但页头有头像 → 已登录', () => {
    const doc = mount(`
      <header>
        <img class="user-avatar" src="https://cdn.example.com/a.png" alt="" />
        <span class="user-name">张小明</span>
      </header>
      <footer><a href="/login">登录</a></footer>
    `);
    expect(detectLoggedIn(doc)).toBe(true);
  });

  it('隐藏的登录弹窗不算未登录', () => {
    const doc = mount(`
      <div style="display: none"><button>登录</button></div>
      <div class="avatar"><img src="https://cdn.example.com/a.png" alt="" /></div>
    `);
    expect(detectLoggedIn(doc)).toBe(true);
  });

  it('只有可见的登录按钮 → 未登录', () => {
    const doc = mount(`
      <header><button class="login-btn">登录</button></header>
    `);
    expect(detectLoggedIn(doc)).toBe(false);
  });

  it('「退出登录」文案本身就是已登录证据', () => {
    const doc = mount(`<div class="menu"><button>退出登录</button></div>`);
    expect(detectLoggedIn(doc)).toBe(true);
  });

  it('没有任何线索时保持乐观默认（和旧行为一致）', () => {
    const doc = mount(`<main><p>随便一段正文</p></main>`);
    expect(detectLoggedIn(doc)).toBe(true);
  });
});

describe('pickAccountName', () => {
  it('从账号容器里取昵称', () => {
    const doc = mount(`<aside><div class="user-name">李雷</div></aside>`);
    expect(pickAccountName(doc)).toBe('李雷');
  });

  it('容器里混着菜单文案时只取第一行', () => {
    const doc = mount(`
      <nav>
        <div class="user-info">
          <div class="name">韩梅梅</div>
          <button>设置</button>
          <button>退出登录</button>
        </div>
      </nav>
    `);
    expect(pickAccountName(doc)).toBe('韩梅梅');
  });

  it('类名全是哈希时用头像 alt 兜底', () => {
    const doc = mount(`
      <header><button class="a1b2c3"><img src="https://cdn.example.com/a.png" alt="王小虎" /></button></header>
    `);
    expect(pickAccountName(doc)).toBe('王小虎');
  });

  it('头像后面紧跟的文本块也算昵称（哈希类名站点的常见结构）', () => {
    const doc = mount(`
      <aside>
        <img class="avatar y2c4" src="https://cdn.example.com/a.png" alt="" />
        <div class="z7d8">赵四</div>
      </aside>
    `);
    expect(pickAccountName(doc)).toBe('赵四');
  });

  it('菜单按钮的 aria-label 去掉「的账号菜单」后缀', () => {
    const doc = mount(`
      <header><button class="a1" aria-label="孙七 的账号菜单"><svg></svg></button></header>
    `);
    expect(pickAccountName(doc)).toBe('孙七');
  });

  it('昵称里带「会员」不会被当成导航文案', () => {
    const doc = mount(`<div class="user-name">VIP会员小明</div>`);
    expect(pickAccountName(doc)).toBe('VIP会员小明');
  });

  it('消息区里的发言人名字不算站点账号', () => {
    const doc = mount(`
      <article class="message"><span class="user-name">提问的人</span></article>
    `);
    expect(pickAccountName(doc)).toBeNull();
  });

  it('导航文案不会被当成昵称', () => {
    const doc = mount(`<header><div class="user-name">个人中心</div></header>`);
    expect(pickAccountName(doc)).toBeNull();
  });
});

describe('readIdentity', () => {
  it('登录了但站点不渲染昵称：登录态为真、昵称为空（上层存成「昵称未识别」）', () => {
    const doc = mount(`
      <header><div class="avatar"><img src="https://cdn.example.com/a.png" alt="" /></div></header>
    `);
    const id = readIdentity(doc);
    expect(id.loggedIn).toBe(true);
    expect(id.name).toBeNull();
  });

  it('昵称与头像一起返回', () => {
    const doc = mount(`
      <header>
        <img class="avatar" src="https://cdn.example.com/u.png" alt="" />
        <span class="nickname">kevin</span>
      </header>
    `);
    const id = readIdentity(doc);
    expect(id.name).toBe('kevin');
    expect(id.avatarUrl).toBe('https://cdn.example.com/u.png');
  });
});

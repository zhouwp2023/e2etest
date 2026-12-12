'use strict';

/**
 * U-1 回归：任何设置了 `hidden` 的元素，其 display 计算值必须为 none（且不误伤「显示态」）。
 *
 * **这是降级证据**：本环境没有 chromium/firefox/playwright/puppeteer（已实测），
 * 无法用 getComputedStyle 得到浏览器计算值，也不会做布局高度/390 溢出测量。
 * 这里按 CSS 级联规则（!important > 特异性 > 出现顺序）对 public/styles.css + public/index.html
 * 求 display 声明值，见 scripts/css-cascade.js 的能力边界说明。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const cascade = require('../scripts/css-cascade');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

test('U-1：index.html 中带 hidden 的元素 display 计算值为 none', () => {
  const items = cascade.inspectPublicStyles(PUBLIC_DIR);
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  for (const id of ['banner', 'modeBadge', 'connPill', 'modalMask']) {
    assert.ok(byId[id] && byId[id].found, `index.html 中找不到 #${id}`);
    assert.strictEqual(byId[id].hidden, true, `#${id} 初始应为 hidden`);
    assert.strictEqual(byId[id].displayWhenHidden, 'none', `#${id} 带 hidden 时 display 必须为 none（实际 ${byId[id].displayWhenHidden}）`);
  }
});

test('U-1：隐藏态为 none 不是靠删掉「显示态」实现（打开/展示仍为 flex）', () => {
  const byId = Object.fromEntries(cascade.inspectPublicStyles(PUBLIC_DIR).map((i) => [i.id, i]));
  assert.strictEqual(byId.modalMask.displayWhenVisible, 'flex', '模态框打开时必须是 flex（K-4）');
  assert.strictEqual(byId.banner.displayWhenVisible, 'flex', '横幅展示时必须是 flex');
  assert.strictEqual(byId.modeBadge.displayWhenVisible, 'inline-flex', '模式徽标展示时必须是 inline-flex');
  assert.strictEqual(byId.connPill.displayWhenVisible, 'inline-flex', '连接胶囊展示时必须是 inline-flex');
});

test('U-1：新增 hidden 元素自动被兜底规则覆盖（不依赖逐条列举）', () => {
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'styles.css'), 'utf8');
  const probe = { tag: 'div', id: 'futureHiddenThing', classes: ['kb-card'], attrs: ['hidden'] };
  assert.strictEqual(cascade.computeDisplay(css, probe), 'none');
  // 去掉 hidden 后回到作者声明的 display（.kb-card{display:flex}）——证明没有误伤展示态
  assert.strictEqual(cascade.computeDisplay(css, cascade.withHidden(probe, false)), 'flex');

  // 未声明 display 的元素在去掉 hidden 后保持「无 author 声明」，不产生副作用
  const plain = { tag: 'span', id: 'futurePlainThing', classes: ['cell-sub'], attrs: [] };
  assert.strictEqual(cascade.computeDisplay(css, plain), null);
});

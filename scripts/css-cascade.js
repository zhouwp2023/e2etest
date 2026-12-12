'use strict';

const fs = require('node:fs');

/**
 * 零依赖的「极小 CSS 级联求值」：只求 display 的计算值。
 *
 * 用途：本环境没有浏览器（无 chromium/firefox/playwright/puppeteer），U-1 的
 * 「hidden 元素不得参与布局」无法用 getComputedStyle 验收，因此退化为
 * 「按 CSS 级联规则（!important > 特异性 > 出现顺序）求 display 声明」。
 *
 * 明确的能力边界（不夸大）：
 * - 只解析顶层样式规则，@media/@supports 等 at-rule 整块跳过；
 * - 只支持简单选择器（tag / .class / #id / [attr]）与其复合，含后代/子代等
 *   组合符的选择器一律跳过（当前 styles.css 中不存在对目标元素设 display 的组合选择器）；
 * - 不做布局计算（不判断「是否占据高度」），也不模拟 UA 默认样式：
 *   未命中任何 author display 声明时返回 null（调用方应视为「作者未声明」）。
 */

function stripComments(css) {
  return String(css).replace(/\/\*[\s\S]*?\*\//g, '');
}

/** 把样式表拆成顶层规则；at-rule 块（含花括号）整块丢弃。 */
function parseRules(css) {
  const text = stripComments(css);
  const rules = [];
  let buffer = '';
  let order = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '{') {
      let depth = 1;
      let j = i + 1;
      let body = '';
      while (j < text.length && depth > 0) {
        if (text[j] === '{') depth += 1;
        else if (text[j] === '}') {
          depth -= 1;
          if (depth === 0) break;
        }
        body += text[j];
        j += 1;
      }
      const head = buffer.trim();
      if (head && !head.startsWith('@')) {
        rules.push({ selector: head, body, order: order++ });
      }
      buffer = '';
      i = j + 1;
      continue;
    }
    if (ch === '}') {
      buffer = '';
      i += 1;
      continue;
    }
    buffer += ch;
    i += 1;
  }
  return rules;
}

/** 解析单个复合选择器；含组合符时返回 null（不支持）。 */
function parseCompound(selector) {
  const sel = String(selector).trim();
  if (!sel) return null;
  if (/[\s>+~]/.test(sel)) return null;
  const compound = { tag: null, id: null, classes: [], attrs: [] };
  const token = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:[~|^$*]?=[^\]]*)?\]|\*/y;
  let index = 0;
  while (index < sel.length) {
    token.lastIndex = index;
    const m = token.exec(sel);
    if (!m) {
      // 伪类/伪元素等：本求值器不建模，视为不可判定
      if (sel[index] === ':') return null;
      return null;
    }
    if (m[1]) compound.tag = m[1].toLowerCase();
    else if (m[2]) compound.id = m[2];
    else if (m[3]) compound.classes.push(m[3]);
    else if (m[4]) compound.attrs.push(m[4].toLowerCase());
    index = token.lastIndex;
  }
  return compound;
}

function specificityOf(compound) {
  const a = compound.id ? 1 : 0;
  const b = compound.classes.length + compound.attrs.length;
  const c = compound.tag ? 1 : 0;
  return [a, b, c];
}

function compareSpecificity(x, y) {
  for (let i = 0; i < 3; i += 1) {
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return 0;
}

function matches(element, compound) {
  if (!compound) return false;
  if (compound.tag && compound.tag !== element.tag) return false;
  if (compound.id && compound.id !== element.id) return false;
  for (const cls of compound.classes) {
    if (!element.classes.includes(cls)) return false;
  }
  for (const attr of compound.attrs) {
    if (!element.attrs.includes(attr)) return false;
  }
  return true;
}

/** 从 index.html 里解析出带 id 的元素（含 class / hidden 属性）。 */
function parseElements(html) {
  const elements = [];
  const openTag = /<([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)\/?>/g;
  let m = openTag.exec(html);
  while (m) {
    const tag = m[1].toLowerCase();
    const rawAttrs = m[2] || '';
    const idMatch = /\bid\s*=\s*"([^"]*)"/.exec(rawAttrs);
    if (idMatch) {
      const classMatch = /\bclass\s*=\s*"([^"]*)"/.exec(rawAttrs);
      const classes = classMatch ? classMatch[1].split(/\s+/).filter(Boolean) : [];
      const hasHidden = /(^|\s)hidden(\s|=|$)/.test(rawAttrs.trim()) && !/\bhidden\s*=/.test(rawAttrs);
      elements.push({ tag, id: idMatch[1], classes, attrs: hasHidden ? ['hidden'] : [] });
    }
    m = openTag.exec(html);
  }
  return elements;
}

/** 计算某元素的 display 计算值；无 author 声明时返回 null。 */
function computeDisplay(cssText, element) {
  const rules = parseRules(cssText);
  let winner = null;
  for (const rule of rules) {
    const selectors = rule.selector.split(',');
    for (const selector of selectors) {
      const compound = parseCompound(selector);
      if (!compound) continue;
      if (!matches(element, compound)) continue;
      for (const decl of rule.body.split(';')) {
        const idx = decl.indexOf(':');
        if (idx === -1) continue;
        const prop = decl.slice(0, idx).trim().toLowerCase();
        if (prop !== 'display') continue;
        let value = decl.slice(idx + 1).trim();
        const important = /!important/i.test(value);
        value = value.replace(/!important/i, '').trim().toLowerCase();
        const candidate = {
          important,
          specificity: specificityOf(compound),
          order: rule.order,
          value,
        };
        if (!winner) {
          winner = candidate;
          continue;
        }
        if (candidate.important !== winner.important) {
          if (candidate.important) winner = candidate;
          continue;
        }
        const cmp = compareSpecificity(candidate.specificity, winner.specificity);
        if (cmp > 0 || (cmp === 0 && candidate.order > winner.order)) winner = candidate;
      }
    }
  }
  return winner ? winner.value : null;
}

function withHidden(element, hidden) {
  const attrs = element.attrs.filter((a) => a !== 'hidden');
  return { ...element, attrs: hidden ? [...attrs, 'hidden'] : attrs };
}

/** 读取仓库 public/ 下的 index.html + styles.css，返回目标元素的 display 计算值。 */
function inspectPublicStyles(publicDir) {
  const html = fs.readFileSync(`${publicDir}/index.html`, 'utf8');
  const css = fs.readFileSync(`${publicDir}/styles.css`, 'utf8');
  const elements = parseElements(html);
  const targets = ['banner', 'modeBadge', 'connPill', 'modalMask'];
  return targets.map((id) => {
    const element = elements.find((e) => e.id === id);
    if (!element) return { id, found: false };
    return {
      id,
      found: true,
      hidden: element.attrs.includes('hidden'),
      displayWhenHidden: computeDisplay(css, withHidden(element, true)),
      displayWhenVisible: computeDisplay(css, withHidden(element, false)),
    };
  });
}

module.exports = {
  parseRules,
  parseCompound,
  parseElements,
  computeDisplay,
  withHidden,
  inspectPublicStyles,
};

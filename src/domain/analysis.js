'use strict';

/**
 * 初步分析引擎（design.md §7 / requirement.md FR-08）。
 * 纯函数：无 IO、无 Date.now()、无随机；同一输入必得同一输出。
 */

const ANALYZER_VERSION = 'analyzer-v1';

const DEFAULTS = {
  maxChunkChars: 2000,
  dupRatio: 0.2,
  ctrlRatio: 0.01,
  foreignRatio: 0.4,
};

const RULE_TITLES = {
  R1: '解析结果为空',
  R3: '超长分块',
  R5: '重复分块',
  R6: '乱码/不可读',
  R9: '摘要缺失',
  R10: '多媒体块异常',
};

const RULE_ACTIONS = {
  R1: '重新解析后复核；仍为 0 块时联系上传者更换文件',
  R3: '考虑调整分块配置或重新解析，避免单块过长影响检索粒度',
  R5: '核对重复内容，在源文档中删除重复段落后重新解析',
  R6: '重新解析（可能是编码/字体问题）或编辑该分块后审核',
  R9: '仅提示：不影响通过，可接受无摘要分块',
  R10: '核对图片 OCR 结果，必要时重新解析或联系上传者',
};

function round4(n) {
  return Number((Number.isFinite(n) ? n : 0).toFixed(4));
}

/** trim → 连续空白折叠 → 全角转半角 → 小写 */
function normalizeContent(input) {
  return String(input == null ? '' : input)
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .toLowerCase();
}

function isTargetChar(code) {
  if (code >= 0x4e00 && code <= 0x9fff) return true; // CJK 统一表意
  if (code >= 0x20 && code <= 0x7e) return true; // ASCII 可见
  if (code >= 0x3000 && code <= 0x303f) return true; // CJK 标点
  if (code >= 0xff00 && code <= 0xffef) return true; // 全角
  if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20) return true;
  return false;
}

function isControlChar(code) {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  return (code >= 0x00 && code <= 0x1f) || code === 0x7f;
}

/** 逐字符统计：控制字符占比、非目标字符占比、是否含替换符 */
function textMetrics(text) {
  const s = String(text == null ? '' : text);
  let total = 0;
  let ctrl = 0;
  let foreign = 0;
  let nonSpace = 0;
  let hasReplacement = false;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    total += 1;
    if (code === 0xfffd) hasReplacement = true;
    if (isControlChar(code)) ctrl += 1;
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      nonSpace += 1;
      if (!isTargetChar(code)) foreign += 1;
    }
  }
  return {
    length: total,
    ctrlRatio: total ? ctrl / total : 0,
    foreignRatio: nonSpace ? foreign / nonSpace : 0,
    hasReplacement,
  };
}

function sample(text, max = 80) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
}

function sortChunks(chunks) {
  return [...chunks].sort((a, b) => {
    const ai = Number(a.index);
    const bi = Number(b.index);
    if (Number.isFinite(ai) && Number.isFinite(bi) && ai !== bi) return ai - bi;
    return String(a.id).localeCompare(String(b.id));
  });
}

/**
 * @param {object} input
 * @param {object} input.remote  {parseStatus, errorMessage, fileSize, fileType}
 * @param {Array}  input.chunks  [{id,index,type,content,isEnabled,indexStatus}]
 * @param {number} input.total   远端总分块数
 * @param {number} input.fetched 本次实际拉取数
 * @param {object} input.limits  {fetchCapChunks, riskCapCoverage, approveCoverageMin, maxChunkChars?, dupRatio?}
 */
function analyze(input = {}) {
  const remote = input.remote || {};
  const limits = input.limits || {};
  const cfg = {
    maxChunkChars: limits.maxChunkChars || DEFAULTS.maxChunkChars,
    dupRatio: limits.dupRatio || DEFAULTS.dupRatio,
    ctrlRatio: limits.ctrlRatio || DEFAULTS.ctrlRatio,
    foreignRatio: limits.foreignRatio || DEFAULTS.foreignRatio,
  };
  const total = Number.isFinite(input.total) ? input.total : (input.chunks || []).length;
  const chunks = sortChunks(input.chunks || []);
  const fetched = Number.isFinite(input.fetched) ? input.fetched : chunks.length;

  // 统计
  const byType = {};
  let totalChars = 0;
  let maxLen = 0;
  let maxLenChunk = null;
  let disabledCount = 0;
  let notReadyCount = 0;
  const duplicates = [];
  const seen = new Map();
  const garbled = [];
  const emptyImageOcr = [];

  for (const chunk of chunks) {
    const type = chunk.type || 'text';
    byType[type] = (byType[type] || 0) + 1;
    const content = String(chunk.content == null ? '' : chunk.content);
    const len = content.length;
    totalChars += len;
    if (len > maxLen) {
      maxLen = len;
      maxLenChunk = chunk;
    }
    if (chunk.isEnabled === false) disabledCount += 1;
    if (chunk.indexStatus && chunk.indexStatus !== 'ready') notReadyCount += 1;

    const norm = normalizeContent(content);
    if (norm) {
      if (seen.has(norm)) duplicates.push({ id: chunk.id, index: chunk.index, sample: chunk.id });
      else seen.set(norm, chunk.id);
    }

    const metrics = textMetrics(content);
    if (metrics.hasReplacement || metrics.ctrlRatio > cfg.ctrlRatio || metrics.foreignRatio > cfg.foreignRatio) {
      if (garbled.length < 3) {
        garbled.push({
          chunkId: chunk.id,
          index: chunk.index,
          sample: sample(content),
          reason: metrics.hasReplacement
            ? 'replacement_char'
            : metrics.ctrlRatio > cfg.ctrlRatio
              ? 'control_chars'
              : 'foreign_chars',
        });
      }
    }

    if (type === 'image_ocr' && content.trim() === '' && emptyImageOcr.length < 5) {
      emptyImageOcr.push(chunk.id);
    }
  }

  const sortedTypes = {};
  for (const key of Object.keys(byType).sort()) sortedTypes[key] = byType[key];

  const stats = {
    chunkCount: total,
    fetchedCount: fetched,
    totalChars,
    avgLen: chunks.length ? round4(totalChars / chunks.length) : 0,
    maxLen,
    byType: sortedTypes,
    disabledCount,
    notReadyCount,
    dupRatio: chunks.length ? round4(duplicates.length / chunks.length) : 0,
  };

  // 规则（求值顺序固定：R1 → R6 → R3 → R5 → R9 → R10）
  const findings = [];

  if (remote.parseStatus === 'completed' && total === 0) {
    findings.push({
      ruleId: 'R1',
      severity: 'blocker',
      title: RULE_TITLES.R1,
      evidence: { chunkCount: 0 },
      action: RULE_ACTIONS.R1,
      chunkRef: null,
    });
  }

  if (garbled.length > 0) {
    findings.push({
      ruleId: 'R6',
      severity: 'blocker',
      title: RULE_TITLES.R6,
      evidence: {
        count: garbled.length,
        samples: garbled.map((g) => ({ chunkId: g.chunkId, sample: g.sample, reason: g.reason })),
      },
      chunkRef: { id: garbled[0].chunkId, index: garbled[0].index },
      action: RULE_ACTIONS.R6,
    });
  }

  if (maxLenChunk && maxLen > cfg.maxChunkChars) {
    findings.push({
      ruleId: 'R3',
      severity: 'warning',
      title: RULE_TITLES.R3,
      evidence: { chunkId: maxLenChunk.id, length: maxLen, threshold: cfg.maxChunkChars },
      chunkRef: { id: maxLenChunk.id, index: maxLenChunk.index },
      action: RULE_ACTIONS.R3,
    });
  }

  if (chunks.length > 0 && duplicates.length / chunks.length > cfg.dupRatio) {
    findings.push({
      ruleId: 'R5',
      severity: 'warning',
      title: RULE_TITLES.R5,
      evidence: {
        duplicated: duplicates.length,
        ratio: round4(duplicates.length / chunks.length),
        sampleChunkIds: duplicates.slice(0, 2).map((d) => d.id),
      },
      chunkRef: { id: duplicates[0].id, index: duplicates[0].index },
      action: RULE_ACTIONS.R5,
    });
  }

  if (!chunks.some((c) => (c.type || 'text') === 'summary')) {
    findings.push({
      ruleId: 'R9',
      severity: 'info',
      title: RULE_TITLES.R9,
      evidence: { summaryChunks: 0 },
      action: RULE_ACTIONS.R9,
      chunkRef: null,
    });
  }

  if (emptyImageOcr.length > 0) {
    findings.push({
      ruleId: 'R10',
      severity: 'info',
      title: RULE_TITLES.R10,
      evidence: { chunkIds: emptyImageOcr },
      chunkRef: { id: emptyImageOcr[0] },
      action: RULE_ACTIONS.R10,
    });
  }

  const coverageRatio = total > 0 ? round4(fetched / total) : 0;
  const coverage = { fetched, total, ratio: coverageRatio };

  const blockerCount = findings.filter((f) => f.severity === 'blocker').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  let risk = 'low';
  if (blockerCount > 0) risk = 'high';
  else if (warningCount >= 2) risk = 'medium';

  const riskCap = Number.isFinite(limits.riskCapCoverage) ? limits.riskCapCoverage : 80;
  if (coverageRatio * 100 < riskCap && risk !== 'high') risk = 'medium';

  return {
    docId: input.docId || null,
    knowledgeId: input.knowledgeId || null,
    analyzerVersion: ANALYZER_VERSION,
    analyzedAt: input.analyzedAt || null,
    status: 'done',
    risk,
    coverage,
    stats,
    findings,
    blockers: blockerCount,
    warnings: warningCount,
    blockerRules: findings.filter((f) => f.severity === 'blocker').map((f) => f.ruleId),
  };
}

module.exports = {
  ANALYZER_VERSION,
  DEFAULTS,
  RULE_TITLES,
  normalizeContent,
  textMetrics,
  analyze,
  round4,
};

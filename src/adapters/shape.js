'use strict';

/** 远端字段 → 规范化对象。real 与 mock 共用，保证上层只有一套业务逻辑（AC-R48）。 */

const { AppError } = require('../domain/errors');

const PARSE_STATUSES = ['pending', 'processing', 'finalizing', 'completed', 'failed', 'cancelled', 'deleting'];
const MOVE_STATUSES = ['pending', 'processing', 'completed', 'failed'];
const KB_TYPES = ['document', 'faq', 'wiki'];

const DOCUMENT_FIELDS = [
  'id',
  'kbId',
  'title',
  'fileName',
  'fileType',
  'fileSize',
  'parseStatus',
  'errorMessage',
  'stallState',
  'lastActivityAt',
  'processedAt',
  'pendingSubtasksCount',
  'chunkCount',
  'createdAt',
];

const KB_FIELDS = ['id', 'name', 'description', 'type', 'embeddingModelId', 'documentCount', 'updatedAt', 'productionKbId'];

const CHUNK_FIELDS = ['id', 'knowledgeId', 'index', 'type', 'content', 'length', 'isEnabled', 'indexStatus'];

const MOVE_TASK_FIELDS = ['id', 'status', 'progress', 'total', 'processed', 'failed', 'error', 'createdAt', 'updatedAt', 'targetKnowledgeId'];

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function toNumber(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeParseStatus(raw) {
  return oneOf(raw, PARSE_STATUSES, 'pending');
}

function normalizeKb(raw = {}) {
  return {
    id: String(raw.id || raw.kb_id || ''),
    name: String(raw.name || '未命名知识库'),
    description: raw.description || '',
    type: oneOf(raw.type, KB_TYPES, 'document'),
    embeddingModelId: raw.embedding_model_id || raw.embeddingModelId || null,
    documentCount: toNumber(raw.knowledge_count ?? raw.document_count ?? raw.documentCount, null),
    updatedAt: raw.updated_at || raw.updatedAt || null,
    productionKbId: raw.production_kb_id || raw.productionKbId || null,
  };
}

function normalizeDocument(raw = {}) {
  const title =
    (raw.custom_metadata && raw.custom_metadata.title) ||
    raw.file_name ||
    raw.title ||
    raw.name ||
    '未命名';
  return {
    id: String(raw.id || raw.knowledge_id || ''),
    kbId: String(raw.knowledge_base_id || raw.kb_id || raw.kbId || ''),
    title: String(title),
    fileName: raw.file_name || null,
    fileType: raw.file_type || null,
    fileSize: toNumber(raw.file_size, null),
    parseStatus: normalizeParseStatus(raw.parse_status),
    errorMessage: raw.error_message || null,
    stallState: raw.stall_state || null,
    lastActivityAt: raw.last_activity_at || raw.updated_at || null,
    processedAt: raw.processed_at || null,
    pendingSubtasksCount: toNumber(raw.pending_subtasks_count, 0),
    chunkCount: toNumber(raw.chunk_count ?? raw.chunkCount, null),
    createdAt: raw.created_at || null,
  };
}

function normalizeChunk(raw = {}) {
  const content = String(raw.content == null ? '' : raw.content);
  return {
    id: String(raw.id || ''),
    knowledgeId: String(raw.knowledge_id || raw.knowledgeId || ''),
    index: toNumber(raw.chunk_index ?? raw.index, 0),
    type: raw.chunk_type || raw.type || 'text',
    content,
    length: content.length,
    isEnabled: raw.is_enabled !== false,
    indexStatus: raw.index_status || raw.indexStatus || 'ready',
  };
}

function normalizeMoveTask(raw = {}) {
  const total = toNumber(raw.total, 1) || 1;
  const processed = toNumber(raw.processed, 0);
  const progress = toNumber(raw.progress, Math.round((processed / total) * 100));
  return {
    id: String(raw.id || raw.task_id || ''),
    status: oneOf(raw.status, MOVE_STATUSES, 'pending'),
    progress: Math.max(0, Math.min(100, progress)),
    total,
    processed,
    failed: toNumber(raw.failed, 0),
    error: raw.error || null,
    createdAt: raw.created_at || null,
    updatedAt: raw.updated_at || null,
    // 目标侧文档 id（B-2/D4）：只认显式字段。
    // 绝不把 `knowledge_ids` 当目标 id —— 那是「待移动的源 id」（src/adapters/real.js 的 move 请求体），
    // 上游若在任务/进度响应里回显它，拿它去 getDocument 会把源文档当成目标文档核对（N-1）。
    targetKnowledgeId: raw.target_knowledge_id || raw.targetKnowledgeId || null,
  };
}

/** 契约校验：文档必须带 id（缺失视为契约违例，不伪造；M-3：必须可被归一为 502 E_CONTRACT_INVALID）。 */
function assertDocumentContract(doc) {
  if (!doc || !doc.id) {
    throw new AppError('E_CONTRACT_INVALID', {
      message: '远端文档缺少 id（契约违例，已拒绝继续）',
      detail: { reason: 'missing_field:id' },
    });
  }
  return doc;
}

module.exports = {
  PARSE_STATUSES,
  MOVE_STATUSES,
  KB_TYPES,
  DOCUMENT_FIELDS,
  KB_FIELDS,
  CHUNK_FIELDS,
  MOVE_TASK_FIELDS,
  normalizeKb,
  normalizeDocument,
  normalizeChunk,
  normalizeMoveTask,
  normalizeParseStatus,
  assertDocumentContract,
};

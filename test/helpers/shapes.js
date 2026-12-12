'use strict';

const assert = require('node:assert');
const {
  DOCUMENT_FIELDS,
  KB_FIELDS,
  CHUNK_FIELDS,
  MOVE_TASK_FIELDS,
  PARSE_STATUSES,
  MOVE_STATUSES,
  KB_TYPES,
} = require('../../src/adapters/shape');

/** mock 与 real 共用的同构断言（AC-R48）：两个适配器的输出必须同时通过这些断言。 */
function assertFields(obj, fields, label) {
  for (const field of fields) {
    assert.ok(Object.prototype.hasOwnProperty.call(obj, field), `${label} 缺少字段 ${field}`);
  }
  const extra = Object.keys(obj).filter((k) => !fields.includes(k));
  assert.deepStrictEqual(extra, [], `${label} 出现未约定字段：${extra.join(',')}`);
}

function assertDocumentShape(doc) {
  assertFields(doc, DOCUMENT_FIELDS, 'Document');
  assert.strictEqual(typeof doc.id, 'string');
  assert.ok(doc.id.length > 0, 'Document.id 不能为空');
  assert.strictEqual(typeof doc.kbId, 'string');
  assert.strictEqual(typeof doc.title, 'string');
  assert.ok(PARSE_STATUSES.includes(doc.parseStatus), `非法 parseStatus: ${doc.parseStatus}`);
  assert.ok(doc.fileSize === null || typeof doc.fileSize === 'number');
  assert.ok(doc.chunkCount === null || typeof doc.chunkCount === 'number');
  assert.ok(doc.errorMessage === null || typeof doc.errorMessage === 'string');
  assert.ok(doc.stallState === null || typeof doc.stallState === 'string');
  return doc;
}

function assertKbShape(kb) {
  assertFields(kb, KB_FIELDS, 'KnowledgeBase');
  assert.strictEqual(typeof kb.id, 'string');
  assert.ok(kb.id.length > 0);
  assert.ok(KB_TYPES.includes(kb.type));
  return kb;
}

function assertChunkShape(chunk) {
  assertFields(chunk, CHUNK_FIELDS, 'Chunk');
  assert.ok(chunk.id.length > 0);
  assert.strictEqual(typeof chunk.content, 'string');
  assert.strictEqual(chunk.length, chunk.content.length);
  assert.strictEqual(typeof chunk.isEnabled, 'boolean');
  return chunk;
}

function assertMoveTaskShape(task) {
  assertFields(task, MOVE_TASK_FIELDS, 'MoveTask');
  assert.ok(MOVE_STATUSES.includes(task.status), `非法 move status: ${task.status}`);
  assert.ok(task.progress >= 0 && task.progress <= 100);
  assert.ok(task.total >= 1);
  return task;
}

module.exports = { assertDocumentShape, assertKbShape, assertChunkShape, assertMoveTaskShape };

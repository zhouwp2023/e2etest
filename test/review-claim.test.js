'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { startServer, fileForm, ADMIN, OPERATOR } = require('./helpers/server');

const ALICE = { name: 'Alice 审核员', role: 'reviewer' };
const BOB = { name: 'Bob 审核员', role: 'reviewer' };

async function awaitingDoc(s) {
  const kb = await s.api('POST', '/api/knowledge-bases', { body: { name: `claim-${Date.now()}` }, actor: ADMIN });
  assert.strictEqual(kb.status, 201, JSON.stringify(kb.json));
  const up = await s.api('POST', `/api/knowledge-bases/${kb.data.id}/documents/file`, {
    form: fileForm({}, `claim-${Date.now()}.txt`, '审核领取演示文本。'),
    actor: OPERATOR,
  });
  assert.strictEqual(up.status, 200, JSON.stringify(up.json));
  await s.api('POST', '/api/mock/advance', { body: { docId: up.data.id, steps: 99 }, actor: OPERATOR });
  const refreshed = await s.api('POST', `/api/documents/${up.data.id}/refresh`, { actor: OPERATOR });
  assert.strictEqual(refreshed.data.state, 'awaiting_review', JSON.stringify(refreshed.json));
  return up.data.id;
}

test('双会话：A 领取后 B 只读，A 提交结论后释放', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const docId = await awaitingDoc(s);

  const claim = await s.api('POST', `/api/documents/${docId}/claim-review`, { actor: ALICE });
  assert.strictEqual(claim.status, 200, JSON.stringify(claim.json));
  assert.strictEqual(claim.data.reviewLock.by, ALICE.name);
  assert.strictEqual(claim.data.reviewLock.mine, true);

  const bView = await s.api('GET', `/api/documents/${docId}`, { actor: BOB });
  assert.strictEqual(bView.data.reviewLock.by, ALICE.name);
  assert.strictEqual(bView.data.reviewLock.mine, false);
  assert.strictEqual(bView.data.reviewClaimable, false);
  assert.strictEqual(bView.data.reviewReleasable, false);
  const approve = bView.data.allowedActions.find((a) => a.action === 'approve');
  assert.strictEqual(approve.enabled, false);
  assert.strictEqual(approve.reasonCode, 'E_REVIEW_CLAIMED');

  const denied = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'approve' }, actor: BOB,
  });
  assert.strictEqual(denied.status, 409);
  assert.strictEqual(denied.error.code, 'E_REVIEW_CLAIMED');

  const approved = await s.api('POST', `/api/documents/${docId}/review`, {
    body: { decision: 'approve', note: 'Alice 审核通过' }, actor: ALICE,
  });
  assert.strictEqual(approved.status, 200, JSON.stringify(approved.json));
  assert.strictEqual(approved.data.state, 'approved');
  assert.strictEqual(approved.data.reviewLock, null);

  const audit = await s.api('GET', `/api/audit?docId=${docId}&view=raw&pageSize=100`, { actor: ADMIN });
  assert.ok(audit.data.items.some((item) => item.action === 'review.claim'));
  assert.ok(audit.data.items.some((item) => item.action === 'review.approve'));
});

test('领取超时会自动释放并记录审计', async (t) => {
  const s = await startServer({ REVIEW_LOCK_MS: '120' });
  t.after(() => s.close());
  const docId = await awaitingDoc(s);
  const claim = await s.api('POST', `/api/documents/${docId}/claim-review`, { actor: ALICE });
  assert.strictEqual(claim.status, 200, JSON.stringify(claim.json));
  await new Promise((resolve) => setTimeout(resolve, 180));

  const view = await s.api('GET', `/api/documents/${docId}`, { actor: BOB });
  assert.strictEqual(view.data.reviewLock.active, false);
  assert.strictEqual(view.data.reviewClaimable, true);
  const bobClaim = await s.api('POST', `/api/documents/${docId}/claim-review`, { actor: BOB });
  assert.strictEqual(bobClaim.status, 200, JSON.stringify(bobClaim.json));
  assert.strictEqual(bobClaim.data.reviewLock.by, BOB.name);
  const audit = await s.api('GET', `/api/audit?docId=${docId}&view=raw&pageSize=100`, { actor: ADMIN });
  assert.ok(audit.data.items.some((item) => item.action === 'review.claim_expired'));
});

test('Admin 可强制释放他人领取，普通 reviewer 不可', async (t) => {
  const s = await startServer();
  t.after(() => s.close());
  const docId = await awaitingDoc(s);
  await s.api('POST', `/api/documents/${docId}/claim-review`, { actor: ALICE });

  const bobRelease = await s.api('POST', `/api/documents/${docId}/release-review`, { body: { force: true }, actor: BOB });
  assert.strictEqual(bobRelease.status, 403);
  const forced = await s.api('POST', `/api/documents/${docId}/release-review`, { body: { force: true }, actor: ADMIN });
  assert.strictEqual(forced.status, 200, JSON.stringify(forced.json));
  assert.strictEqual(forced.data.reviewLock, null);
  const audit = await s.api('GET', `/api/audit?docId=${docId}&view=raw&pageSize=100`, { actor: ADMIN });
  assert.ok(audit.data.items.some((item) => item.action === 'review.release' && item.detail && item.detail.forced === true));
});

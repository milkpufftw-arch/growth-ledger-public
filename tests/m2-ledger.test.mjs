import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInContext } from 'node:vm';
import { createTemplateHarness, m1Source } from './helpers/m1-sheets.mjs';

// 載入 M2 與 Guard 到 M1 harness context（虛構資料 only）
function harness(options = {}) {
  const h = createTemplateHarness(options);
  for (const name of ['Guard.gs', 'M2.gs']) {
    runInContext(readFileSync(new URL(name, m1Source), 'utf8'), h.context, { filename: name });
  }
  if (!options.skipInit) {
    const init = h.context.initializeM1_(h.spreadsheet);
    assert.equal(init.ok, true, JSON.stringify(init));
  }
  return h;
}
const F = () => ({
  adult: '00000000-0000-4000-8000-000000000201',
  child: '00000000-0000-4000-8000-000000000202',
  account: '00000000-0000-4000-8000-000000000203',
  now: '2026-01-01T00:00:00.000Z'
});
function seed(h) {
  const f = F();
  const actor = { id: f.adult, role: 'owner', status: 'active', childIds: [f.child] };
  assert.equal(h.context.ensureM2Record_(h.spreadsheet, 'adults', {
    id: f.adult, display_name: '虛構成人甲', status: 'active', created_at: f.now, updated_at: f.now
  }).ok, true);
  assert.equal(h.context.ensureM2Record_(h.spreadsheet, 'children', {
    id: f.child, display_name: '虛構兒少甲', status: 'active', created_at: f.now, updated_at: f.now
  }).ok, true);
  assert.equal(h.context.ensureAllowanceAccount_(h.spreadsheet, actor, {
    id: f.account, childId: f.child, now: f.now
  }).ok, true);
  return { f, actor };
}
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function request(h, actor, f, id, direction, amountMinor) {
  // M9：支出須附想要／必要分類，否則核心層拒絕。
  const extra = direction === 'debit' ? { wantNeed: 'need' } : {};
  return h.context.createMoneyRequest_(h.spreadsheet, actor, {
    id, childId: f.child, accountId: f.account, direction, amountMinor,
    ...extra, now: f.now
  });
}

test('M2 情境：存入、支出、重放、沖正、目標、對帳、拒絕，餘額可核對', () => {
  const h = harness();
  const result = h.context.runM2FixtureScenario_(h.spreadsheet);
  assert.deepEqual({ ok: result.ok, code: result.code, balanceMinor: result.balanceMinor, ledgerCount: result.ledgerCount },
    { ok: true, code: 'M2_VERIFIED', balanceMinor: 10000, ledgerCount: 3 });
  // 冪等重跑
  const again = h.context.runM2FixtureScenario_(h.spreadsheet);
  assert.equal(again.ok, true);
  assert.equal(again.ledgerCount, 3);
});

test('核准防重：同一 requestId 重放不重複入帳，衝突內容拒絕', () => {
  const h = harness(); const { f, actor } = seed(h);
  assert.equal(request(h, actor, f, uuid(301), 'credit', 5000).ok, true);
  const approve = { requestId: uuid(302), moneyRequestId: uuid(301), now: f.now };
  assert.equal(h.context.approveMoneyRequest_(h.spreadsheet, actor, approve).code, 'APPROVED');
  assert.equal(h.context.approveMoneyRequest_(h.spreadsheet, actor, approve).code, 'DUPLICATE');
  assert.equal(h.context.moneyBalance_(h.spreadsheet, actor, f.child, f.account).balanceMinor, 5000);
  // 同 requestId 用在另一筆申請 = 衝突
  assert.equal(request(h, actor, f, uuid(303), 'credit', 100).ok, true);
  assert.equal(h.context.approveMoneyRequest_(h.spreadsheet, actor,
    { requestId: uuid(302), moneyRequestId: uuid(303), now: f.now }).code, 'RECORD_CONFLICT');
});

test('支出不可超扣，核准後餘額正確', () => {
  const h = harness(); const { f, actor } = seed(h);
  request(h, actor, f, uuid(311), 'debit', 100);
  assert.equal(h.context.approveMoneyRequest_(h.spreadsheet, actor,
    { requestId: uuid(312), moneyRequestId: uuid(311), now: f.now }).code, 'INSUFFICIENT');
  request(h, actor, f, uuid(313), 'credit', 1000);
  h.context.approveMoneyRequest_(h.spreadsheet, actor, { requestId: uuid(314), moneyRequestId: uuid(313), now: f.now });
  assert.equal(h.context.approveMoneyRequest_(h.spreadsheet, actor,
    { requestId: uuid(312), moneyRequestId: uuid(311), now: f.now }).code, 'APPROVED');
  assert.equal(h.context.moneyBalance_(h.spreadsheet, actor, f.child, f.account).balanceMinor, 900);
});

test('沖正不修改原流水，已沖正與沖正沖正紀錄皆拒絕', () => {
  const h = harness(); const { f, actor } = seed(h);
  request(h, actor, f, uuid(321), 'credit', 2000);
  const approved = h.context.approveMoneyRequest_(h.spreadsheet, actor,
    { requestId: uuid(322), moneyRequestId: uuid(321), now: f.now });
  const before = h.context.readM1Record_(h.spreadsheet, 'money_ledger', approved.entryId).record;
  const reversed = h.context.reverseMoneyEntry_(h.spreadsheet, actor,
    { requestId: uuid(323), entryId: approved.entryId, now: f.now });
  assert.equal(reversed.code, 'REVERSED');
  assert.deepEqual(h.context.readM1Record_(h.spreadsheet, 'money_ledger', approved.entryId).record, before);
  assert.equal(h.context.moneyBalance_(h.spreadsheet, actor, f.child, f.account).balanceMinor, 0);
  assert.equal(h.context.reverseMoneyEntry_(h.spreadsheet, actor,
    { requestId: uuid(324), entryId: approved.entryId, now: f.now }).code, 'ALREADY_REVERSED');
  assert.equal(h.context.reverseMoneyEntry_(h.spreadsheet, actor,
    { requestId: uuid(325), entryId: reversed.entryId, now: f.now }).code, 'INVALID');
  assert.equal(h.context.reverseMoneyEntry_(h.spreadsheet, actor,
    { requestId: uuid(323), entryId: approved.entryId, now: f.now }).code, 'DUPLICATE');
});

test('角色與孩子範圍：無權限、跨孩子、停用、孩子獨立登入皆拒絕', () => {
  const h = harness(); const { f, actor } = seed(h);
  request(h, actor, f, uuid(331), 'credit', 1000);
  for (const bad of [
    { ...actor, role: 'child_independent' },
    { ...actor, role: 'developer' },
    { ...actor, status: 'suspended' },
    { ...actor, childIds: [uuid(999)] },
    { ...actor, role: 'org_admin' },
    null
  ]) {
    assert.equal(h.context.approveMoneyRequest_(h.spreadsheet, bad,
      { requestId: uuid(332), moneyRequestId: uuid(331), now: f.now }).ok, false);
  }
  assert.equal(h.context.moneyBalance_(h.spreadsheet, actor, f.child, f.account).balanceMinor, 0);
});

test('client 夾帶 role/user_id 或浮點金額一律拒絕', () => {
  const h = harness(); const { f, actor } = seed(h);
  assert.equal(h.context.createMoneyRequest_(h.spreadsheet, actor, {
    id: uuid(341), childId: f.child, accountId: f.account, direction: 'credit',
    amountMinor: 100, now: f.now, role: 'owner'
  }).ok, false);
  assert.equal(request(h, actor, f, uuid(342), 'credit', 10.5).ok, false);
  assert.equal(request(h, actor, f, uuid(343), 'credit', 0).ok, false);
  assert.equal(request(h, actor, f, uuid(344), 'credit', -100).ok, false);
});

test('拒絕申請後不可核准，拒絕重放冪等', () => {
  const h = harness(); const { f, actor } = seed(h);
  request(h, actor, f, uuid(351), 'credit', 1000);
  assert.equal(h.context.rejectMoneyRequest_(h.spreadsheet, actor,
    { moneyRequestId: uuid(351), now: f.now }).code, 'REJECTED');
  assert.equal(h.context.rejectMoneyRequest_(h.spreadsheet, actor,
    { moneyRequestId: uuid(351), now: f.now }).code, 'DUPLICATE');
  assert.equal(h.context.approveMoneyRequest_(h.spreadsheet, actor,
    { requestId: uuid(352), moneyRequestId: uuid(351), now: f.now }).code, 'NOT_PENDING');
});

test('儲蓄目標進度與對帳相符／不符', () => {
  const h = harness(); const { f, actor } = seed(h);
  request(h, actor, f, uuid(361), 'credit', 8000);
  h.context.approveMoneyRequest_(h.spreadsheet, actor, { requestId: uuid(362), moneyRequestId: uuid(361), now: f.now });
  assert.equal(h.context.createSavingsGoal_(h.spreadsheet, actor, {
    id: uuid(363), childId: f.child, accountId: f.account,
    displayName: '虛構目標', targetAmountMinor: 8000, now: f.now
  }).ok, true);
  assert.equal(h.context.savingsGoalProgress_(h.spreadsheet, actor, uuid(363)).reached, true);
  assert.equal(h.context.reconcileAccount_(h.spreadsheet, actor, {
    id: uuid(364), childId: f.child, accountId: f.account, observedAmountMinor: 8000, now: f.now
  }).code, 'MATCHED');
  assert.equal(h.context.reconcileAccount_(h.spreadsheet, actor, {
    id: uuid(365), childId: f.child, accountId: f.account, observedAmountMinor: 7000, now: f.now
  }).code, 'DISCREPANCY');
});

test('併行鎖忙碌時情境拒絕且不寫入', () => {
  const h = harness({ lockAcquired: false, skipInit: true });
  const result = h.context.runM2FixtureScenario_(h.spreadsheet);
  assert.equal(result.code, 'BUSY');
});

test('公開入口不接受參數且未驗證擁有者拒絕', () => {
  const h = harness({ activeEmail: 'other@example.invalid', effectiveEmail: 'other@example.invalid' });
  assert.equal(h.context.runM2SandboxCheck().code, 'DENIED');
  const h2 = harness();
  assert.equal(h2.context.runM2SandboxCheck({ role: 'owner' }).code, 'DENIED');
});

test('跨孩子帳戶不可申請或查餘額', () => {
  const h = harness(); const { f, actor } = seed(h);
  const otherChild = uuid(401);
  h.context.ensureM2Record_(h.spreadsheet, 'children', {
    id: otherChild, display_name: '虛構兒少乙', status: 'active', created_at: f.now, updated_at: f.now
  });
  const actor2 = { ...actor, childIds: [f.child, otherChild] };
  assert.equal(h.context.createMoneyRequest_(h.spreadsheet, actor2, {
    id: uuid(402), childId: otherChild, accountId: f.account,
    direction: 'credit', amountMinor: 100, now: f.now
  }).ok, false);
  assert.equal(h.context.moneyBalance_(h.spreadsheet, actor2, otherChild, f.account).ok, false);
});

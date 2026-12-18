import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInContext } from 'node:vm';
import { createTemplateHarness, m1Source } from './helpers/m1-sheets.mjs';

function harness(options = {}) {
  const h = createTemplateHarness({ title: 'Growth Ledger M4 Sandbox',
    properties: { M4_SPREADSHEET_ID: 'fictional-spreadsheet-id-0001' }, ...options });
  for (const name of ['Guard.gs', 'M2.gs', 'M3.gs', 'M4.gs', 'M9.gs']) {
    runInContext(readFileSync(new URL(name, m1Source), 'utf8'), h.context, { filename: name });
  }
  return h;
}
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sheetReads = (h, from, to) => h.calls.slice(from, to)
  .filter(([name]) => name === 'getValues' || name === 'getFormulas').length;

// 修正前後呼叫數（harness calls，同一支量測程式 /tmp/profile-m4.mjs）：
//   修正前：成人首次載入 809、成人重載 55、孩子載入 37、
//           m4Action 送出 23、動作＋重載一個循環 78。
//   修正後：成人首次載入 773、成人重載 19、孩子載入 19、
//           m4Action 送出（含新狀態）41，且不再需要重載。
// M9：狀態新增 wallets、transfers、vault_interest_rules、savings_goals
// 四張表，每表仍只讀一次；重載改為 13 張表 × 2 次表格讀取＋1 次 openById＝27。
// 表格讀取正好 26 次，符合每表只讀一次；openById 是每次 RPC 開啟
// 試算表的固定成本，批次讀取無法再省，因此總呼叫數上限寫 27。
test('M8 批次讀取：成人總覽重載的 Sheets 呼叫大幅下降', () => {
  const h = harness(); const c = h.context;
  const first = c.m4GetState({ mode: 'adult' });
  assert.equal(first.ok, true);
  const firstCalls = h.calls.length;
  const changesBeforeSecond = h.changes.length;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  const secondCalls = h.calls.length - firstCalls;
  const secondReads = sheetReads(h, firstCalls, h.calls.length);
  assert.ok(secondReads <= 26, `second load used ${secondReads} sheet reads`);
  assert.ok(secondCalls <= 27, `second load used ${secondCalls} calls`);
  assert.ok(secondCalls < firstCalls / 2,
    `second load used ${secondCalls} calls vs first ${firstCalls}`);
  assert.equal(h.changes.length, changesBeforeSecond, 'second load must not write');
  const childMark = h.calls.length;
  const child = c.m4GetState({ mode: 'child', childId: first.children[0].id });
  assert.equal(child.ok, true);
  assert.ok(h.calls.length - childMark <= 27, 'child load should also be batched');
});

test('M8 餘額與修正前一致：完整流程後金錢 8000、點數 40、預留 0', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  assert.equal(JSON.stringify(
    adult.children.map(x => [x.moneyMinor, x.availablePoints, x.reservedPoints])),
    JSON.stringify([[10000, 60, 0], [5000, 20, 0]]));
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(601),
    childId: child.id, direction: 'debit', amountMinor: 2000,
    wantNeed: 'need' }).code, 'CREATED');
  let s = c.m4GetState({ mode: 'adult' });
  const moneyId = s.children[0].pendingMoney[0].id;
  assert.equal(c.m4Action({ action: 'approveMoney', requestId: uuid(602),
    targetId: moneyId }).code, 'APPROVED');
  assert.equal(c.m4Action({ action: 'submitTaskReport', requestId: uuid(603),
    childId: child.id, targetId: s.tasks[0].id }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'approveTaskReport', requestId: uuid(604),
    targetId: s.children[0].pendingReports[0].id }).code, 'APPROVED');
  assert.equal(c.m4Action({ action: 'submitRedemption', requestId: uuid(605),
    childId: child.id, targetId: s.rewards[0].id }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  const redemptionId = s.children[0].redemptions[0].id;
  assert.equal(c.m4Action({ action: 'reserveRedemption', requestId: uuid(606),
    targetId: redemptionId }).code, 'RESERVED');
  assert.equal(c.m4Action({ action: 'deliverRedemption', requestId: uuid(607),
    targetId: redemptionId }).code, 'DELIVERED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].moneyMinor, 8000);
  assert.equal(s.children[0].availablePoints, 40);
  assert.equal(s.children[0].reservedPoints, 0);
  // 孩子模式看到的同一組數字必須一致。
  const childState = c.m4GetState({ mode: 'child', childId: child.id });
  assert.equal(childState.children[0].moneyMinor, 8000);
  assert.equal(childState.children[0].availablePoints, 40);
  assert.equal(childState.children[0].reservedPoints, 0);
});

test('M8 孩子隔離：批次讀取不把另一位孩子的資料帶進孩子回應', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const [a, b] = adult.children;
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(611),
    childId: a.id, direction: 'debit', amountMinor: 2000,
    wantNeed: 'need' }).code, 'CREATED');
  assert.equal(c.m4Action({ action: 'submitTaskReport', requestId: uuid(612),
    childId: a.id, targetId: adult.tasks[0].id }).code, 'CREATED');
  const childA = c.m4GetState({ mode: 'child', childId: a.id });
  assert.equal(childA.children.length, 1);
  const textA = JSON.stringify(childA);
  assert.ok(!textA.includes(b.id) && !textA.includes(b.name));
  assert.equal(childA.children[0].pendingMoney.length, 1);
  assert.equal(childA.children[0].pendingReports.length, 1);
  const childB = c.m4GetState({ mode: 'child', childId: b.id });
  assert.equal(childB.children.length, 1);
  assert.equal(childB.children[0].moneyMinor, 5000);
  assert.equal(childB.children[0].availablePoints, 20);
  assert.equal(childB.children[0].pendingMoney.length, 0);
  assert.equal(childB.children[0].pendingReports.length, 0);
  assert.equal(childB.children[0].redemptions.length, 0);
  const textB = JSON.stringify(childB);
  assert.ok(!textB.includes(a.id) && !textB.includes(a.name));
});

test('M8 m4Action 回傳新狀態，不必再發 m4GetState', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  const before = h.calls.length;
  const r = c.m4Action({ action: 'submitMoney', requestId: uuid(621),
    childId: child.id, direction: 'debit', amountMinor: 2000, wantNeed: 'want' });
  const actionCalls = h.calls.length - before;
  assert.equal(r.ok, true);
  assert.ok(r.state && r.state.ok, 'm4Action should return fresh state');
  assert.equal(r.state.mode, 'child');
  assert.equal(r.state.children.length, 1);
  assert.equal(r.state.children[0].pendingMoney.length, 1);
  assert.equal(r.state.children[0].pendingMoney[0].amountMinor, 2000);
  // 修正前一次「動作＋重載」要 78 次呼叫（動作 23＋重載 55）；
  // 修正後單次 m4Action 含新狀態為 41 次，且前端不再重載。
  assert.ok(actionCalls < 78, `action with state used ${actionCalls} calls`);
  const s = c.m4GetState({ mode: 'child', childId: child.id });
  assert.equal(JSON.stringify(s.children), JSON.stringify(r.state.children));
  // 成人核准動作回傳成人總覽新狀態：待核准清空、餘額已更新。
  const moneyId = s.children[0].pendingMoney[0].id;
  const approved = c.m4Action({ action: 'approveMoney', requestId: uuid(622),
    targetId: moneyId });
  assert.equal(approved.ok, true);
  assert.equal(approved.state.mode, 'adult');
  assert.equal(approved.state.children[0].pendingMoney.length, 0);
  assert.equal(approved.state.children[0].moneyMinor, 8000);
});

test('M8 介面：載入骨架、無障礙狀態、觸控目標與孩子模式標示', () => {
  const html = readFileSync(new URL('Index.html', m1Source), 'utf8');
  assert.match(html, /id="skeleton"/);
  assert.match(html, /class="spinner"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /button\{[^}]*min-height:3rem/);
  assert.match(html, /id="childBadge" class="child-badge">孩子模式</);
  assert.match(html, /mode-adult/);
  assert.match(html, /mode-child/);
  assert.match(html, /#475853/);
  assert.match(html, /actionBusy/);
  assert.match(html, /setActionBusy\(true\)/);
  assert.match(html, /disabled=busy/);
  assert.match(html, /<label class="field-label" for="taskName">/);
  assert.match(html, /<label class="field-label" for="moneyAmount">/);
  assert.match(html, /r\.state&&r\.state\.ok/);
  assert.doesNotMatch(html, /innerHTML/);
});

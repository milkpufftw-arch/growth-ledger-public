import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInContext } from 'node:vm';
import { createTemplateHarness, m1Source } from './helpers/m1-sheets.mjs';

function harness(options = {}) {
  const h = createTemplateHarness(options);
  for (const name of ['Guard.gs', 'M2.gs', 'M3.gs']) {
    runInContext(readFileSync(new URL(name, m1Source), 'utf8'), h.context, { filename: name });
  }
  if (!options.skipInit) {
    assert.equal(h.context.initializeM1_(h.spreadsheet).ok, true);
  }
  return h;
}
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-01-01T00:00:00.000Z';
function seed(h, points = 100) {
  const f = { adult: uuid(501), child: uuid(502), account: uuid(503), task: uuid(504), reward: uuid(505) };
  const actor = { id: f.adult, role: 'owner', status: 'active', childIds: [f.child] };
  const c = h.context;
  assert.equal(c.ensureM2Record_(h.spreadsheet, 'adults', { id: f.adult, display_name: '虛構成人甲', status: 'active', created_at: NOW, updated_at: NOW }).ok, true);
  assert.equal(c.ensureM2Record_(h.spreadsheet, 'children', { id: f.child, display_name: '虛構兒少甲', status: 'active', created_at: NOW, updated_at: NOW }).ok, true);
  assert.equal(c.ensurePointAccount_(h.spreadsheet, actor, { id: f.account, childId: f.child, now: NOW }).ok, true);
  assert.equal(c.createTask_(h.spreadsheet, actor, { id: f.task, displayName: '虛構任務', points, now: NOW }).ok, true);
  return { f, actor };
}
function award(h, actor, f, reportN, requestN) {
  const c = h.context;
  assert.equal(c.createTaskReport_(h.spreadsheet, actor, { id: uuid(reportN), childId: f.child, taskId: f.task, now: NOW }).ok, true);
  return c.approveTaskReport_(h.spreadsheet, actor, { requestId: uuid(requestN), taskReportId: uuid(reportN), accountId: f.account, now: NOW });
}
function balance(h, actor, f) {
  return h.context.pointsBalance_(h.spreadsheet, actor, f.child, f.account);
}

test('M3 情境：核發、預留、交付、取消返還、沖正，點數可核對且冪等', () => {
  const h = harness();
  const r = h.context.runM3FixtureScenario_(h.spreadsheet);
  assert.deepEqual({ ok: r.ok, code: r.code, a: r.availablePoints, res: r.reservedPoints, n: r.ledgerCount },
    { ok: true, code: 'M3_VERIFIED', a: 10, res: 0, n: 7 });
  const again = h.context.runM3FixtureScenario_(h.spreadsheet);
  assert.equal(again.ok, true);
  assert.equal(again.ledgerCount, 7);
});

test('點數核准防重：重放不重複核發，衝突與換 requestId 重核皆拒絕', () => {
  const h = harness(); const { f, actor } = seed(h, 50);
  assert.equal(award(h, actor, f, 511, 512).code, 'APPROVED');
  assert.equal(h.context.approveTaskReport_(h.spreadsheet, actor,
    { requestId: uuid(512), taskReportId: uuid(511), accountId: f.account, now: NOW }).code, 'DUPLICATE');
  assert.equal(h.context.approveTaskReport_(h.spreadsheet, actor,
    { requestId: uuid(513), taskReportId: uuid(511), accountId: f.account, now: NOW }).code, 'NOT_PENDING');
  assert.equal(balance(h, actor, f).availablePoints, 50);
  h.context.createTaskReport_(h.spreadsheet, actor, { id: uuid(514), childId: f.child, taskId: f.task, now: NOW });
  assert.equal(h.context.approveTaskReport_(h.spreadsheet, actor,
    { requestId: uuid(512), taskReportId: uuid(514), accountId: f.account, now: NOW }).code, 'RECORD_CONFLICT');
});

test('預留不超扣，交付消耗預留，取消返還，皆防重', () => {
  const h = harness(); const { f, actor } = seed(h, 80);
  award(h, actor, f, 521, 522);
  const c = h.context;
  c.createReward_(h.spreadsheet, actor, { id: f.reward, displayName: '虛構獎勵', points: 60, now: NOW });
  c.createRedemption_(h.spreadsheet, actor, { id: uuid(523), childId: f.child, accountId: f.account, rewardId: f.reward, now: NOW });
  assert.equal(c.reserveRedemption_(h.spreadsheet, actor, { requestId: uuid(524), redemptionId: uuid(523), now: NOW }).code, 'RESERVED');
  assert.deepEqual([balance(h, actor, f).availablePoints, balance(h, actor, f).reservedPoints], [20, 60]);
  assert.equal(c.reserveRedemption_(h.spreadsheet, actor, { requestId: uuid(524), redemptionId: uuid(523), now: NOW }).code, 'DUPLICATE');
  // 第二筆 60 點可用僅 20，不可超扣
  c.createRedemption_(h.spreadsheet, actor, { id: uuid(525), childId: f.child, accountId: f.account, rewardId: f.reward, now: NOW });
  assert.equal(c.reserveRedemption_(h.spreadsheet, actor, { requestId: uuid(526), redemptionId: uuid(525), now: NOW }).code, 'INSUFFICIENT');
  assert.equal(c.deliverRedemption_(h.spreadsheet, actor, { requestId: uuid(527), redemptionId: uuid(523), now: NOW }).code, 'DELIVERED');
  assert.deepEqual([balance(h, actor, f).availablePoints, balance(h, actor, f).reservedPoints], [20, 0]);
  assert.equal(c.deliverRedemption_(h.spreadsheet, actor, { requestId: uuid(527), redemptionId: uuid(523), now: NOW }).code, 'DUPLICATE');
  assert.equal(c.cancelRedemption_(h.spreadsheet, actor, { requestId: uuid(528), redemptionId: uuid(523), now: NOW }).ok, false);
  // 取消已預留返還
  c.createReward_(h.spreadsheet, actor, { id: uuid(529), displayName: '虛構小獎勵', points: 20, now: NOW });
  c.createRedemption_(h.spreadsheet, actor, { id: uuid(530), childId: f.child, accountId: f.account, rewardId: uuid(529), now: NOW });
  c.reserveRedemption_(h.spreadsheet, actor, { requestId: uuid(531), redemptionId: uuid(530), now: NOW });
  assert.equal(balance(h, actor, f).availablePoints, 0);
  assert.equal(c.cancelRedemption_(h.spreadsheet, actor, { requestId: uuid(532), redemptionId: uuid(530), now: NOW }).code, 'CANCELED');
  assert.equal(c.cancelRedemption_(h.spreadsheet, actor, { requestId: uuid(532), redemptionId: uuid(530), now: NOW }).code, 'DUPLICATE');
  assert.deepEqual([balance(h, actor, f).availablePoints, balance(h, actor, f).reservedPoints], [20, 0]);
});

test('拒絕回報與兌換：pending 不寫流水，reserved 拒絕返還', () => {
  const h = harness(); const { f, actor } = seed(h, 50);
  award(h, actor, f, 541, 542);
  const c = h.context;
  c.createTaskReport_(h.spreadsheet, actor, { id: uuid(543), childId: f.child, taskId: f.task, now: NOW });
  assert.equal(c.rejectTaskReport_(h.spreadsheet, actor, { taskReportId: uuid(543), now: NOW }).code, 'REJECTED');
  assert.equal(c.rejectTaskReport_(h.spreadsheet, actor, { taskReportId: uuid(543), now: NOW }).code, 'DUPLICATE');
  assert.equal(c.approveTaskReport_(h.spreadsheet, actor,
    { requestId: uuid(544), taskReportId: uuid(543), accountId: f.account, now: NOW }).code, 'NOT_PENDING');
  c.createReward_(h.spreadsheet, actor, { id: f.reward, displayName: '虛構獎勵', points: 50, now: NOW });
  c.createRedemption_(h.spreadsheet, actor, { id: uuid(545), childId: f.child, accountId: f.account, rewardId: f.reward, now: NOW });
  c.reserveRedemption_(h.spreadsheet, actor, { requestId: uuid(546), redemptionId: uuid(545), now: NOW });
  assert.equal(balance(h, actor, f).availablePoints, 0);
  assert.equal(c.rejectRedemption_(h.spreadsheet, actor, { requestId: uuid(547), redemptionId: uuid(545), now: NOW }).code, 'REJECTED');
  assert.deepEqual([balance(h, actor, f).availablePoints, balance(h, actor, f).reservedPoints], [50, 0]);
});

test('沖正核發不修改原流水，餘額不足與重複沖正拒絕', () => {
  const h = harness(); const { f, actor } = seed(h, 50);
  const approved = award(h, actor, f, 551, 552);
  const c = h.context;
  const before = c.readM1Record_(h.spreadsheet, 'point_ledger', approved.entryId).record;
  const reversed = c.reversePointEntry_(h.spreadsheet, actor, { requestId: uuid(553), entryId: approved.entryId, now: NOW });
  assert.equal(reversed.code, 'REVERSED');
  assert.deepEqual(c.readM1Record_(h.spreadsheet, 'point_ledger', approved.entryId).record, before);
  assert.equal(balance(h, actor, f).availablePoints, 0);
  assert.equal(c.reversePointEntry_(h.spreadsheet, actor, { requestId: uuid(554), entryId: approved.entryId, now: NOW }).code, 'ALREADY_REVERSED');
  assert.equal(c.reversePointEntry_(h.spreadsheet, actor, { requestId: uuid(555), entryId: reversed.entryId, now: NOW }).code, 'INVALID');
  // 已預留使可用不足時不可沖正核發
  const h2 = harness(); const s2 = seed(h2, 50);
  const a2 = award(h2, s2.actor, s2.f, 561, 562);
  h2.context.createReward_(h2.spreadsheet, s2.actor, { id: s2.f.reward, displayName: '虛構獎勵', points: 50, now: NOW });
  h2.context.createRedemption_(h2.spreadsheet, s2.actor, { id: uuid(563), childId: s2.f.child, accountId: s2.f.account, rewardId: s2.f.reward, now: NOW });
  h2.context.reserveRedemption_(h2.spreadsheet, s2.actor, { requestId: uuid(564), redemptionId: uuid(563), now: NOW });
  assert.equal(h2.context.reversePointEntry_(h2.spreadsheet, s2.actor,
    { requestId: uuid(565), entryId: a2.entryId, now: NOW }).code, 'INSUFFICIENT');
});

test('角色與孩子範圍、client 夾帶欄位、浮點點數皆拒絕', () => {
  const h = harness(); const { f, actor } = seed(h, 50);
  const c = h.context;
  c.createTaskReport_(h.spreadsheet, actor, { id: uuid(571), childId: f.child, taskId: f.task, now: NOW });
  for (const bad of [
    { ...actor, role: 'child_independent' }, { ...actor, role: 'developer' },
    { ...actor, status: 'suspended' }, { ...actor, childIds: [uuid(999)] },
    { ...actor, role: 'org_admin' }, null
  ]) {
    assert.equal(c.approveTaskReport_(h.spreadsheet, bad,
      { requestId: uuid(572), taskReportId: uuid(571), accountId: f.account, now: NOW }).ok, false);
  }
  assert.equal(c.createTask_(h.spreadsheet, actor,
    { id: uuid(573), displayName: '虛構任務', points: 10, now: NOW, role: 'owner' }).ok, false);
  assert.equal(c.createTask_(h.spreadsheet, actor,
    { id: uuid(574), displayName: '虛構任務', points: 10.5, now: NOW }).ok, false);
  assert.equal(c.createRedemption_(h.spreadsheet, actor,
    { id: uuid(575), childId: f.child, accountId: f.account, rewardId: f.reward, now: NOW, points: 1 }).ok, false);
  assert.equal(balance(h, actor, f).availablePoints, 0);
});

test('封存任務/獎勵後不可回報或兌換，跨孩子帳戶拒絕', () => {
  const h = harness(); const { f, actor } = seed(h, 50);
  const c = h.context;
  assert.equal(c.archiveTask_(h.spreadsheet, actor, { id: f.task, now: NOW }).code, 'ARCHIVED');
  assert.equal(c.createTaskReport_(h.spreadsheet, actor,
    { id: uuid(581), childId: f.child, taskId: f.task, now: NOW }).ok, false);
  c.createReward_(h.spreadsheet, actor, { id: f.reward, displayName: '虛構獎勵', points: 10, now: NOW });
  c.archiveReward_(h.spreadsheet, actor, { id: f.reward, now: NOW });
  assert.equal(c.createRedemption_(h.spreadsheet, actor,
    { id: uuid(582), childId: f.child, accountId: f.account, rewardId: f.reward, now: NOW }).ok, false);
  const other = uuid(583);
  c.ensureM2Record_(h.spreadsheet, 'children', { id: other, display_name: '虛構兒少乙', status: 'active', created_at: NOW, updated_at: NOW });
  const actor2 = { ...actor, childIds: [f.child, other] };
  assert.equal(c.pointsBalance_(h.spreadsheet, actor2, other, f.account).ok, false);
});

test('併行鎖忙碌與公開入口身分/參數拒絕', () => {
  const h = harness({ lockAcquired: false, skipInit: true });
  assert.equal(h.context.runM3FixtureScenario_(h.spreadsheet).code, 'BUSY');
  const h2 = harness({ activeEmail: 'other@example.invalid', effectiveEmail: 'other@example.invalid' });
  assert.equal(h2.context.runM3SandboxCheck().code, 'DENIED');
  const h3 = harness();
  assert.equal(h3.context.runM3SandboxCheck({ role: 'owner' }).code, 'DENIED');
});

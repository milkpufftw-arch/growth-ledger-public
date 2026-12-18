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

test('M4 沙盒種子與成人總覽：兩位虛構孩子餘額正確且冪等', () => {
  const h = harness();
  assert.equal(h.context.runM4SandboxCheck().code, 'M4_VERIFIED');
  assert.equal(h.context.runM4SandboxCheck().code, 'M4_VERIFIED');
  const s = h.context.m4GetState({ mode: 'adult' });
  assert.equal(s.children.length, 2);
  assert.equal(JSON.stringify(s.children.map(c => [c.moneyMinor, c.availablePoints])),
    JSON.stringify([[10000, 60], [5000, 20]]));
  assert.ok(s.tasks.length >= 2 && s.rewards.length >= 2);
});

test('回歸：種子只跑一次，成人總覽重載不重跑初始化與種子', () => {
  const h = harness();
  assert.equal(h.context.m4GetState({ mode: 'adult' }).ok, true);
  const firstCalls = h.calls.length;
  const changesAfterFirst = h.changes.length;
  assert.equal(h.context.m4GetState({ mode: 'adult' }).ok, true);
  const secondCalls = h.calls.length - firstCalls;
  assert.ok(secondCalls < firstCalls / 2,
    `second load used ${secondCalls} calls vs first ${firstCalls}`);
  assert.equal(h.changes.length, changesAfterFirst);
});

test('孩子受控模式只回傳該孩子，不洩漏另一位孩子', () => {
  const h = harness();
  const adult = h.context.m4GetState({ mode: 'adult' });
  const [a, b] = adult.children;
  const child = h.context.m4GetState({ mode: 'child', childId: a.id });
  assert.equal(child.children.length, 1);
  assert.equal(child.children[0].id, a.id);
  const text = JSON.stringify(child);
  assert.ok(!text.includes(b.id) && !text.includes(b.name));
});

test('核心流程：孩子送申請、成人核准，任務與兌換全程可操作', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(601),
    childId: child.id, direction: 'debit', amountMinor: 2000,
    wantNeed: 'need' }).code, 'CREATED');
  let s = c.m4GetState({ mode: 'adult' });
  const moneyId = s.children[0].pendingMoney[0].id;
  assert.equal(c.m4Action({ action: 'approveMoney', requestId: uuid(602),
    targetId: moneyId }).code, 'APPROVED');
  assert.equal(c.m4Action({ action: 'approveMoney', requestId: uuid(602),
    targetId: moneyId }).code, 'DUPLICATE');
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
});

test('成人新增任務與獎勵，孩子模式看得到', () => {
  const h = harness(); const c = h.context;
  assert.equal(c.m4Action({ action: 'createTask', requestId: uuid(611),
    displayName: '澆花', points: 5 }).ok, true);
  assert.equal(c.m4Action({ action: 'createReward', requestId: uuid(612),
    displayName: '多讀一本故事', points: 15 }).ok, true);
  const adult = c.m4GetState({ mode: 'adult' });
  const child = c.m4GetState({ mode: 'child', childId: adult.children[1].id });
  assert.ok(child.tasks.some(t => t.name === '澆花'));
  assert.ok(child.rewards.some(r => r.name === '多讀一本故事'));
});

test('RPC 守衛：未驗證擁有者、白名單外欄位、假角色與浮點金額皆拒絕', () => {
  const denied = harness({ activeEmail: 'other@example.invalid' });
  assert.equal(denied.context.m4GetState({ mode: 'adult' }).code, 'DENIED');
  assert.equal(denied.context.m4Action({ action: 'createTask', requestId: uuid(621),
    displayName: 'x', points: 1 }).code, 'DENIED');
  const h = harness(); const c = h.context;
  const childId = c.m4GetState({ mode: 'adult' }).children[0].id;
  for (const bad of [
    { action: 'submitMoney', requestId: uuid(622), childId, direction: 'credit',
      amountMinor: 1000, role: 'owner' },
    { action: 'submitMoney', requestId: uuid(623), childId, direction: 'credit',
      amountMinor: 10.5 },
    { action: 'submitMoney', requestId: uuid(624), childId: uuid(999),
      direction: 'credit', amountMinor: 1000 },
    { action: 'unknown', requestId: uuid(625) },
    { action: 'createTask', requestId: uuid(626), displayName: '=公式', points: 1 },
  ]) assert.equal(c.m4Action(bad).ok, false);
  assert.equal(c.m4GetState({ mode: 'child', childId, role: 'child' }).code, 'DENIED');
  assert.equal(c.m4GetState().code, 'DENIED');
  assert.equal(c.runM4SandboxCheck({}).code, 'DENIED');
});

test('介面：繁中響應式、孩子模式清除與閒置鎖定、驗證按鈕保留', () => {
  const html = readFileSync(new URL('Index.html', m1Source), 'utf8');
  assert.match(html, /<html lang="zh-Hant">/);
  assert.match(html, /成人代管/);
  assert.match(html, /不是孩子獨立登入/);
  assert.match(html, /結束孩子模式（清除畫面）/);
  assert.match(html, /clearChild/);
  assert.match(html, /5\*60\*1000/);
  assert.match(html, /id="m4"/);
  assert.doesNotMatch(html, /innerHTML/);
});

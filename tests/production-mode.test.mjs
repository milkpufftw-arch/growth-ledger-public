import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInContext } from 'node:vm';
import { createTemplateHarness, m1Source } from './helpers/m1-sheets.mjs';

const SCRIPTS = ['Code.gs', 'ProbeSheet.gs', 'Guard.gs', 'M2.gs', 'M3.gs', 'M4.gs',
  'M6.gs', 'M9.gs', 'Production.gs'];

function productionHarness(options = {}) {
  const h = createTemplateHarness({ title: 'Growth Ledger 家庭正式',
    properties: { M4_SPREADSHEET_ID: 'fictional-spreadsheet-id-0001',
      M0_OWNER_EMAIL: 'fictional-owner@example.invalid',
      PRODUCTION_MODE: 'true' }, ...options });
  for (const name of SCRIPTS) {
    runInContext(readFileSync(new URL(name, m1Source), 'utf8'), h.context, { filename: name });
  }
  return h;
}

function sandboxHarness(options = {}) {
  const h = createTemplateHarness({ title: 'Growth Ledger M4 Sandbox',
    properties: { M4_SPREADSHEET_ID: 'fictional-spreadsheet-id-0001',
      M0_OWNER_EMAIL: 'fictional-owner@example.invalid' }, ...options });
  for (const name of SCRIPTS) {
    runInContext(readFileSync(new URL(name, m1Source), 'utf8'), h.context, { filename: name });
  }
  return h;
}

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const setValuesText = h => JSON.stringify(
  h.changes.filter(([name]) => name === 'setValues').map(([, , , , values]) => values));

// ---- 正式模式：第一次開頁只建空表，不寫虛構資料 ----

test('生產模式：第一次開頁無指標時自動建立家庭正式工作簿並回空總覽', () => {
  const h = productionHarness({ properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid', PRODUCTION_MODE: 'true' } });
  const c = h.context;
  const props = c.PropertiesService.getScriptProperties();
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), null);
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, true);
  assert.equal(s.production, true);
  assert.equal(s.children.length, 0);
  assert.equal(JSON.stringify(s).includes('虛構'), false);
  // 只建了一次工作簿，名稱為家庭正式，指標已設定為新建工作簿。
  assert.deepEqual(h.calls.filter(([name]) => name === 'createSpreadsheet'),
    [['createSpreadsheet', 'Growth Ledger 家庭正式']]);
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  // 重載不重建工作簿。
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 0);
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 1);
});

// 線上已發生的情況：PR #18 的自動建簿已建立正式工作簿、指標已設定，
// 但建簿時沒有改名，工作簿至今只有一個空白分頁「工作表1」，且從未
// 初始化（標記未設定）。合併後重新開頁走的是「指標已設定」的路，不會
// 再建簿，所以只修建簿時改名不夠，第一次開頁也要把這種工作簿的唯一
// 空白分頁改名為哨兵分頁，初始化才能繼續。
test('生產模式：已建立但未初始化的正式工作簿，唯一空白分頁自動改名為哨兵分頁', () => {
  const h = productionHarness({ sheetNames: ['工作表1'] });
  const c = h.context;
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, true);
  assert.equal(s.production, true);
  assert.equal(s.children.length, 0);
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 0);
  const names = h.spreadsheet.getSheets().map(sh => sh.getName());
  assert.equal(names.includes('M1_空白沙盒'), true);
  assert.equal(names.includes('工作表1'), false);
  assert.equal(names.length, 24);
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 0);
});

test('生產模式：指標已設定時不重建工作簿', () => {
  const h = productionHarness(); const c = h.context;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 0);
});

// 真實的 SpreadsheetApp.create 回傳的新工作簿只有一個預設分頁「工作表1」
// （不是哨兵分頁 M1_空白沙盒）；2026-12-13 線上第一次開頁就是卡在這裡：
// 建簿成功、指標已設定，但 initializeM1_ 的 fresh 路徑找不到哨兵分頁，
// 回光禿的 CONFIGURATION（無 step），成人總覽每次載入都失敗。
test('生產模式：新建工作簿的預設分頁須改名為哨兵分頁，否則第一次開頁失敗', () => {
  const h = productionHarness({ createdSheetName: '工作表1', properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid', PRODUCTION_MODE: 'true' } });
  const c = h.context;
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, true);
  assert.equal(s.production, true);
  assert.equal(s.children.length, 0);
  assert.equal(h.createdSpreadsheets.length, 1);
  const createdNames = h.createdSpreadsheets[0].getSheets().map(sh => sh.getName());
  assert.equal(createdNames.includes('M1_空白沙盒'), true);
  assert.equal(createdNames.includes('工作表1'), false);
  assert.equal(createdNames.length, 24);
  // 重載不重建工作簿。
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 0);
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 1);
});

test('沙盒模式：無指標時不自動建簿，仍回 no-workbook', () => {
  const h = sandboxHarness({ properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid' } });
  const s = h.context.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, false);
  assert.equal(s.code, 'CONFIGURATION');
  assert.equal(s.step, 'no-workbook');
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 0);
});

test('生產模式：第一次開頁成人總覽為空，沒有任何虛構孩子', () => {
  const h = productionHarness(); const c = h.context;
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, true);
  assert.equal(s.production, true);
  assert.equal(s.children.length, 0);
  assert.equal(JSON.stringify(s).includes('虛構'), false);
  // 沒有任何寫入包含虛構種子資料。
  assert.equal(setValuesText(h).includes('虛構兒少'), false);
  assert.equal(setValuesText(h).includes('虛構種子任務'), false);
  // 空狀態重載仍為空，不寫入。
  const changes = h.changes.length;
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 0);
  assert.equal(h.changes.length, changes);
});

test('生產模式：工作簿名稱必須是家庭正式，沙盒工作簿被拒', () => {
  const h = productionHarness({ title: 'Growth Ledger M4 Sandbox' });
  const s = h.context.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, false);
  assert.equal(s.code, 'CONFIGURATION');
});

test('生產模式：建立孩子後三錢包與點數皆從 0 開始', () => {
  const h = productionHarness(); const c = h.context;
  const r = c.createProductionChild({ displayName: '大寶', requestId: uuid(701) });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'CREATED');
  assert.ok(r.childId);
  assert.ok(r.state && r.state.ok);
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children.length, 1);
  const child = s.children[0];
  assert.equal(child.name, '大寶');
  assert.equal(child.moneyMinor, 0);
  assert.equal(child.totalMinor, 0);
  assert.equal(child.availablePoints, 0);
  assert.equal(child.reservedPoints, 0);
  assert.equal(JSON.stringify(child.wallets),
    JSON.stringify({ pocket: 0, dream: 0, vault: 0 }));
  assert.equal(child.dreams.length, 0);
  assert.ok(child.walletIds.pocket && child.walletIds.vault);
});

test('生產模式：同一 requestId 重建孩子不會建出第二個', () => {
  const h = productionHarness(); const c = h.context;
  assert.equal(c.createProductionChild({ displayName: '大寶', requestId: uuid(711) }).code, 'CREATED');
  const again = c.createProductionChild({ displayName: '大寶', requestId: uuid(711) });
  assert.equal(again.ok, true);
  assert.equal(again.code, 'ALREADY_PRESENT');
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 1);
});

test('生產模式：兩位孩子互相隔離，孩子模式只看得到自己', () => {
  const h = productionHarness(); const c = h.context;
  c.createProductionChild({ displayName: '大寶', requestId: uuid(721) });
  c.createProductionChild({ displayName: '二寶', requestId: uuid(722) });
  const adult = c.m4GetState({ mode: 'adult' });
  assert.equal(adult.children.length, 2);
  const [a, b] = adult.children;
  const childA = c.m4GetState({ mode: 'child', childId: a.id });
  assert.equal(childA.children.length, 1);
  assert.equal(childA.children[0].id, a.id);
  const textA = JSON.stringify(childA);
  assert.ok(!textA.includes(b.id) && !textA.includes(b.name));
  const childB = c.m4GetState({ mode: 'child', childId: b.id });
  assert.equal(childB.children.length, 1);
  assert.ok(!JSON.stringify(childB).includes(a.id));
  // 不存在的孩子 id 回 NOT_FOUND。
  assert.equal(c.m4GetState({ mode: 'child', childId: uuid(799) }).code, 'NOT_FOUND');
});

test('生產模式：核心流程可用——存入、支出、任務點數、夢想', () => {
  const h = productionHarness(); const c = h.context;
  c.createProductionChild({ displayName: '大寶', requestId: uuid(731) });
  let s = c.m4GetState({ mode: 'adult' });
  const child = s.children[0];
  // 存入 100 元到隨身錢包，核准後餘額 100 元。
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(732),
    childId: child.id, direction: 'credit', amountMinor: 10000 }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'approveMoney', requestId: uuid(733),
    targetId: s.children[0].pendingMoney[0].id }).code, 'APPROVED');
  // 支出 20 元（必要），核准後餘額 80 元。
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(734),
    childId: child.id, direction: 'debit', amountMinor: 2000,
    wantNeed: 'need', expenseCategory: 'school', expenseDescription: '上課用筆記本' }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].pendingMoney[0].expenseCategory, 'school');
  assert.equal(s.children[0].pendingMoney[0].expenseDescription, '上課用筆記本');
  assert.equal(c.m4Action({ action: 'approveMoney', requestId: uuid(735),
    targetId: s.children[0].pendingMoney[0].id }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].moneyMinor, 8000);
  assert.equal(s.children[0].totalMinor, 8000);
  assert.equal(s.children[0].wantNeed.needMinor, 2000);
  assert.equal(s.children[0].wantNeed.wantMinor, 0);
  // 任務：成人新增、孩子回報、成人核准，點數 10 點。
  assert.equal(c.m4Action({ action: 'createTask', requestId: uuid(736),
    displayName: '整理書包', points: 10 }).ok, true);
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'submitTaskReport', requestId: uuid(737),
    childId: child.id, targetId: s.tasks[0].id }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'approveTaskReport', requestId: uuid(738),
    targetId: s.children[0].pendingReports[0].id }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].availablePoints, 10);
  // 夢想：建立後出現一個夢想倉庫，總資產不變。
  assert.equal(c.m4Action({ action: 'createDream', requestId: uuid(739),
    childId: child.id, displayName: '腳踏車', targetAmountMinor: 50000 }).ok, true);
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].dreams.length, 1);
  assert.equal(s.children[0].dreams[0].name, '腳踏車');
  assert.equal(s.children[0].totalMinor, 8000);
});

// ---- 正式模式：沙盒入口一律拒絕 ----

test('生產模式：沙盒驗證、五步流程與診斷一律拒絕且不寫資料', () => {
  const h = productionHarness(); const c = h.context;
  assert.equal(c.runM4SandboxCheck().code, 'DENIED');
  assert.equal(c.runM9SandboxCheck().code, 'DENIED');
  assert.equal(c.runM9Diagnose().code, 'DENIED');
  assert.equal(c.runM9FreshStep1Create().code, 'DENIED');
  assert.equal(c.runM9FreshStep2Init().code, 'DENIED');
  assert.equal(c.runM9FreshStep3Seed().code, 'DENIED');
  assert.equal(c.runM9FreshStep4Verify().code, 'DENIED');
  assert.equal(c.runM9FreshStep5Switch().code, 'DENIED');
  assert.equal(c.runM6SandboxCheck().code, 'DENIED');
  assert.equal(c.runSheetProbe().code, 'DENIED');
  assert.equal(c.runM1SandboxCheck().code, 'DENIED');
  assert.equal(c.runM2SandboxCheck().code, 'DENIED');
  assert.equal(c.runM3SandboxCheck().code, 'DENIED');
  assert.equal(c.initializeM1Sandbox().code, 'DENIED');
  // 拒絕後成人總覽仍為空，沒有任何虛構資料被寫入。
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 0);
  assert.equal(setValuesText(h).includes('虛構'), false);
});

test('生產模式：建立孩子的輸入守衛——未驗證、壞名字、壞 requestId 皆拒絕', () => {
  const denied = productionHarness({ activeEmail: 'other@example.invalid' });
  assert.equal(denied.context.createProductionChild(
    { displayName: '大寶', requestId: uuid(751) }).code, 'DENIED');
  const h = productionHarness(); const c = h.context;
  for (const bad of [
    { displayName: '', requestId: uuid(752) },
    { displayName: '   ', requestId: uuid(753) },
    { displayName: '=公式', requestId: uuid(754) },
    { displayName: '大寶', requestId: 'not-a-uuid' },
    { displayName: '大寶' },
    { displayName: '大寶', requestId: uuid(755), role: 'owner' },
    { displayName: 'x'.repeat(41), requestId: uuid(756) },
  ]) assert.equal(c.createProductionChild(bad).ok, false);
  assert.equal(c.createProductionChild().ok, false);
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 0);
});

// ---- 沙盒模式：行為完全不變 ----

test('回歸：沙盒模式仍跑虛構種子，建立孩子被拒，M4 驗證通過', () => {
  const h = sandboxHarness(); const c = h.context;
  assert.equal(c.runM4SandboxCheck().code, 'M4_VERIFIED');
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.production, undefined);
  assert.equal(s.children.length, 2);
  assert.equal(JSON.stringify(s.children.map(x => [x.moneyMinor, x.availablePoints])),
    JSON.stringify([[10000, 60], [5000, 20]]));
  assert.equal(c.createProductionChild(
    { displayName: '大寶', requestId: uuid(761) }).code, 'DENIED');
  assert.equal(c.m4GetState({ mode: 'adult' }).children.length, 2);
});

// ---- 介面 ----

test('介面：正式模式有建立孩子、隱藏沙盒驗證的接線，沙盒文字保留', () => {
  const html = readFileSync(new URL('Index.html', m1Source), 'utf8');
  assert.match(html, /id="createChildBox"/);
  assert.match(html, /id="addChild"/);
  assert.match(html, /id="sandboxDetails"/);
  assert.match(html, /id="modeNote"/);
  assert.match(html, /createProductionChild/);
  assert.match(html, /production = !!result\.production/);
  assert.match(html, /家庭正式/);
  assert.match(html, /成人代管/);
  assert.match(html, /不是孩子獨立登入/);
  assert.match(html, /id="m4"/);
  assert.doesNotMatch(html, /innerHTML/);
});

// ---- 正式模式診斷：第一次開頁 no-workbook 的唯讀診斷 ----

test('正式模式診斷：無指標時回報開關、指標、建簿錯誤與身分，試建成功即刪除且不動指標', () => {
  const h = productionHarness({ properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid', PRODUCTION_MODE: 'true' } });
  const c = h.context;
  const props = c.PropertiesService.getScriptProperties();
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), null);
  const d = c.runProductionDiagnosis();
  assert.equal(d.ok, true);
  assert.equal(d.code, 'PRODUCTION_DIAGNOSED');
  assert.equal(d.production, true);
  assert.equal(d.productionRaw, 'true');
  assert.equal(d.productionRawLength, 4);
  assert.equal(d.ownerEmailSet, true);
  assert.equal(d.ownerVerified, true);
  assert.equal(d.pointerSet, false);
  assert.equal(d.pointerOpens, false);
  assert.equal(d.pointerName, null);
  assert.equal(d.bootstrapError, '');
  // 試建用正式名稱、成功、立刻刪除；診斷本身不設定正式指標。
  assert.equal(d.trialCreate.attempted, true);
  assert.equal(d.trialCreate.created, true);
  assert.equal(d.trialCreate.deleted, true);
  assert.equal(d.trialCreate.trialId, 'fictional-spreadsheet-id-0001');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), null);
  assert.deepEqual(h.calls.filter(([name]) => name === 'createSpreadsheet'),
    [['createSpreadsheet', 'Growth Ledger 家庭正式']]);
  assert.deepEqual(h.calls.filter(([name]) => name === 'trashFile'),
    [['trashFile', 'fictional-spreadsheet-id-0001', true]]);
  // 診斷後第一次開頁仍可正常自動建簿（診斷沒有消耗建簿）。
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, true);
  assert.equal(s.children.length, 0);
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 2);
});

test('正式模式診斷：建簿失敗時錯誤會被記錄，診斷讀得到', () => {
  const h = productionHarness({ properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid', PRODUCTION_MODE: 'true' } });
  const c = h.context;
  h.failOn('createSpreadsheet');
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, false);
  assert.equal(s.code, 'CONFIGURATION');
  assert.equal(s.step, 'no-workbook');
  const d = c.runProductionDiagnosis();
  assert.equal(d.production, true);
  assert.equal(d.pointerSet, false);
  assert.equal(d.bootstrapError, '僅供模擬的私密服務錯誤');
  // 診斷自己的試建走同一支呼叫，失敗已消耗，試建成功且已刪除。
  assert.equal(d.trialCreate.attempted, true);
  assert.equal(d.trialCreate.created, true);
  assert.equal(d.trialCreate.deleted, true);
});

test('正式模式診斷：指標已設定但工作簿名稱不符時，指出開啟失敗與實際名稱', () => {
  const h = productionHarness({ title: 'Growth Ledger M4 Sandbox' });
  const c = h.context;
  const s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.ok, false);
  assert.equal(s.code, 'CONFIGURATION');
  const d = c.runProductionDiagnosis();
  assert.equal(d.production, true);
  assert.equal(d.pointerSet, true);
  assert.equal(d.pointerOpens, false);
  assert.equal(d.pointerName, 'Growth Ledger M4 Sandbox');
  assert.equal(d.pointerOwnerMatches, true);
  assert.equal(d.bootstrapError, '');
});

test('正式模式診斷：Drive 未授權時試建跳過，不留測試檔', () => {
  const h = productionHarness({ driveAppFails: true, properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid', PRODUCTION_MODE: 'true' } });
  const c = h.context;
  const d = c.runProductionDiagnosis();
  assert.equal(d.production, true);
  assert.equal(d.pointerSet, false);
  assert.equal(d.trialCreate.attempted, false);
  assert.equal(d.trialCreate.reason, 'DRIVE_DELETE_UNAVAILABLE');
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 0);
  assert.equal(c.PropertiesService.getScriptProperties()
    .getProperty('M4_SPREADSHEET_ID'), null);
});

test('正式模式診斷：試建刪除失敗時回報並留下可追蹤的試建 ID', () => {
  const h = productionHarness({ properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid', PRODUCTION_MODE: 'true' } });
  const c = h.context;
  h.failOn('trashFile');
  const d = c.runProductionDiagnosis();
  assert.equal(d.trialCreate.attempted, true);
  assert.equal(d.trialCreate.created, true);
  assert.equal(d.trialCreate.deleted, false);
  assert.equal(d.trialCreate.deleteError, '僅供模擬的私密服務錯誤');
  assert.equal(d.trialCreate.trialId, 'fictional-spreadsheet-id-0001');
  assert.equal(d.trialCreate.trialName, 'Growth Ledger 家庭正式');
  assert.equal(c.PropertiesService.getScriptProperties()
    .getProperty('M4_SPREADSHEET_ID'), null);
});

test('沙盒模式診斷：不試建、不洩漏正式資訊', () => {
  const h = sandboxHarness({ properties: {
    M0_OWNER_EMAIL: 'fictional-owner@example.invalid' } });
  const c = h.context;
  const d = c.runProductionDiagnosis();
  assert.equal(d.ok, true);
  assert.equal(d.production, false);
  assert.equal(d.productionRaw, null);
  assert.equal(d.productionRawLength, 0);
  assert.equal(d.pointerSet, false);
  assert.equal(d.trialCreate.attempted, false);
  assert.equal(d.trialCreate.reason, 'SKIPPED_NOT_PRODUCTION');
  assert.equal(h.calls.filter(([name]) => name === 'createSpreadsheet').length, 0);
  assert.equal(JSON.stringify(d).includes('家庭正式'), false);
});

test('正式模式診斷：未驗證身分時被拒', () => {
  const h = productionHarness({ activeEmail: 'other@example.invalid' });
  assert.equal(h.context.runProductionDiagnosis().code, 'DENIED');
});

test('介面：診斷正式模式按鈕接線', () => {
  const html = readFileSync(new URL('Index.html', m1Source), 'utf8');
  assert.match(html, /id="proddiag"/);
  assert.match(html, /診斷正式模式狀態（唯讀）/);
  assert.match(html, /runProductionDiagnosis/);
  assert.match(html, /proddiag\.addEventListener\('click'/);
  assert.doesNotMatch(html, /innerHTML/);
});

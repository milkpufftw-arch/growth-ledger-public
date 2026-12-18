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
const NOW = '2026-01-01T00:00:00.000Z';
const sheetReads = (h, from, to) => h.calls.slice(from, to)
  .filter(([name]) => name === 'getValues' || name === 'getFormulas').length;

// 以 v1 版面手動搭一個舊工作簿：20 張表、ready:1 標記、一筆舊收支申請與流水。
function v1Harness() {
  const h = createTemplateHarness();
  const c = h.context;
  for (const name of ['Guard.gs', 'M2.gs']) {
    runInContext(readFileSync(new URL(name, m1Source), 'utf8'), h.context, { filename: name });
  }
  const added = {
    money_requests: ['wallet_id', 'want_need'],
    money_ledger: ['wallet_id', 'task_report_id'],
    tasks: ['reward_type', 'reward_amount_minor', 'reward_wallet', 'proposed_by_child_id'],
  };
  const schema = runInContext('M1_SCHEMA', h.context);
  for (const [key, def] of Object.entries(schema)) {
    if (['wallets', 'transfers', 'vault_interest_rules'].includes(key)) continue;
    const oldColumns = def.columns.filter(col => !(added[key] || []).includes(col.name));
    const sheet = h.spreadsheet.insertSheet(def.name);
    sheet.getRange(1, 1, 1, oldColumns.length)
      .setValues([oldColumns.map(col => col.name)]);
    sheet.setFrozenRows(1);
  }
  h.seedMetadata('GROWTH_LEDGER_M1_SCHEMA', 'ready:1');
  // 舊版表頭與新 schema 不符，不能用 appendM1Record_ 寫入，改以整列直接寫入。
  h.sheets.get('兒少名冊').getRange(2, 1, 1, 5).setValues(
    [[uuid(1), '虛構兒少甲', 'active', NOW, NOW]]);
  h.sheets.get('收支申請').getRange(2, 1, 1, 10).setValues(
    [[uuid(2), uuid(1), uuid(3), 'adult', uuid(4), 'credit', 5000, 'approved', NOW, NOW]]);
  return { h, c };
}

// ---- M9 重做（2026-12-12）：就地 v1→v2 遷移已刪除 ----
// 2026-12-12 實測證實舊版遷移會把 money_requests 整列搬移兩欄
//（wallet_id 吃舊 status、want_need 吃舊 created_at、status 吃舊
// updated_at 時間戳、created_at 空白），且標記 ready:2 後修復邏輯
// 永遠不跑。以下測試用 v1Harness 的真實 v1 資料列（含一筆使用者
// 操作紀錄：已核准的支出申請與入帳流水）證明：新程式見到 v1 工作簿
// 只拒絕、不動任何儲存格、不寫標記。
test('M9 重做：既有 v1 工作簿絕不就地遷移——回 VERSION_MISMATCH、資料原封不動', () => {
  const { h, c } = v1Harness();
  // 再加一筆使用者操作紀錄（v1 版面）：孩子送出的支出申請已核准，
  // 與一筆對應的入帳流水——正是 2026-12-12 實測時舊沙盒裡有的那類列。
  h.sheets.get('收支申請').getRange(3, 1, 1, 10).setValues(
    [[uuid(5), uuid(1), uuid(3), 'child', uuid(1), 'debit', 2000, 'approved', NOW, NOW]]);
  h.sheets.get('金錢流水').getRange(2, 1, 1, 10).setValues(
    [[uuid(6), uuid(1), uuid(3), uuid(2), uuid(7), 'credit', 5000, '', uuid(4), NOW]]);
  const before = h.sheets.get('收支申請').getRange(2, 1, 2, 10).getValues();
  const refused = c.initializeM1_(h.spreadsheet);
  assert.deepEqual(structuredClone(refused), { ok: false, code: 'VERSION_MISMATCH' });
  const [marker] = h.spreadsheet.getDeveloperMetadata();
  assert.equal(marker.getValue(), 'ready:1');
  // 兩列 v1 資料原封不動：第 2 列 status 仍在第 8 欄、第 3 列亦然。
  const after = h.sheets.get('收支申請').getRange(2, 1, 2, 10).getValues();
  assert.deepEqual(structuredClone(after), structuredClone(before));
  assert.equal(after[0][7], 'approved');
  assert.equal(after[1][7], 'approved');
  // 沒有建出任何 v2 新表，遷移函式根本不存在。
  assert.equal(h.spreadsheet.getSheetByName('錢包'), null);
  assert.equal(h.spreadsheet.getSheetByName('轉帳申請'), null);
  assert.equal(h.spreadsheet.getSheetByName('金庫利息規則'), null);
  assert.equal(typeof c.migrateM1V1ToV2_, 'undefined');
  assert.equal(typeof c.repairM1V2HeadersV1Rows_, 'undefined');
  assert.equal(typeof c.migrateLegacyPocket_, 'undefined');
  assert.equal(typeof c.runM9RecoveryCheck, 'undefined');
  assert.equal(typeof c.runM9RepairMoneyRequests, 'undefined');
  assert.equal(typeof c.runM9RepairTimestamps, 'undefined');
});

test('M9 重做：表頭已是 v2 但資料仍是 v1 時也不遷移——同樣拒絕、不寫標記', () => {
  const { h, c } = v1Harness();
  // 模擬第一次遷移寫完表頭後中斷的狀態：表頭已是 v2，資料列仍是 v1 版面。
  // 舊版遷移見表頭已是 v2 就直接跳過、標記 ready:2；重做版一律拒絕。
  const schema = runInContext('M1_SCHEMA', h.context);
  const def = schema.money_requests;
  h.sheets.get('收支申請').getRange(1, 1, 1, def.columns.length)
    .setValues([def.columns.map(col => col.name)]);
  const refused = c.initializeM1_(h.spreadsheet);
  assert.deepEqual(structuredClone(refused), { ok: false, code: 'VERSION_MISMATCH' });
  const [marker] = h.spreadsheet.getDeveloperMetadata();
  assert.equal(marker.getValue(), 'ready:1');
  // 資料列仍是 v1 版面（第 8 格仍是 status 值 'approved'），未被重搬。
  assert.equal(h.sheets.get('收支申請').getRange(2, 8, 1, 1).getValues()[0][0], 'approved');
});

test('M9 重做：v1 資料列本身損毀時也不遷移、不標記、不寫入', () => {
  const { h, c } = v1Harness();
  // 第 2 列金額壞掉：舊版遷移會搬移後驗證失敗才擋下；重做版在搬移前就拒絕。
  h.sheets.get('收支申請').seed(2, 7, 'abc');
  const refused = c.initializeM1_(h.spreadsheet);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'VERSION_MISMATCH');
  const [marker] = h.spreadsheet.getDeveloperMetadata();
  assert.equal(marker.getValue(), 'ready:1');
  assert.equal(h.sheets.get('收支申請').getRange(2, 7, 1, 1).getValues()[0][0], 'abc');
  assert.equal(h.sheets.get('收支申請').getRange(2, 8, 1, 1).getValues()[0][0], 'approved');
});

test('M9 全新 v2 種子：隨身錢包直接入帳、不寫遷移沖抵分錄', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const [a, b] = adult.children;
  // 種子已直接入帳隨身錢包：每位孩子總資產等於種子餘額。
  assert.deepEqual([a.totalMinor, a.wallets.pocket, a.wallets.dream, a.wallets.vault],
    [10000, 10000, 0, 0]);
  assert.deepEqual([b.totalMinor, b.wallets.pocket, b.wallets.dream, b.wallets.vault],
    [5000, 5000, 0, 0]);
  // 種子入帳申請的流水直接帶 wallet_id＝隨身錢包（第 2 列 money_requests
  // 的 status 在第 10 欄、wallet_id 在第 8 欄，v2 版面一次寫對）。
  const requests = c.readAllM2Records_(h.spreadsheet, 'money_requests').records;
  const seedRequest = requests.find(r => r.child_id === a.id && r.direction === 'credit');
  assert.equal(seedRequest.wallet_id, a.walletIds.pocket);
  assert.equal(seedRequest.status, 'approved');
  assert.equal(seedRequest.want_need, '');
  const ledger = c.readAllM2Records_(h.spreadsheet, 'money_ledger').records;
  const seedEntry = ledger.find(e => e.money_request_id === seedRequest.id);
  assert.equal(seedEntry.wallet_id, a.walletIds.pocket);
  assert.equal(seedEntry.amount_minor, 10000);
  // 沒有任何遷移沖抵分錄：舊版借／貸 request_id 查不到。
  assert.equal(c.findLedgerByRequestId_(h.spreadsheet,
    c.deriveM2Uuid_('00000000-0000-4000-8000-000000000404', 'b')).code,
    'NOT_FOUND');
  assert.equal(c.findLedgerByRequestId_(h.spreadsheet,
    c.deriveM2Uuid_(a.id, 'c')).code, 'NOT_FOUND');
  assert.equal(c.moneyBalance_(h.spreadsheet,
    { id: '00000000-0000-4000-8000-000000000401', role: 'owner', status: 'active',
      childIds: [a.id, b.id] }, a.id, '00000000-0000-4000-8000-000000000404')
    .balanceMinor, 10000);
  // 種子重跑冪等：不新增流水、不改餘額。
  const before = ledger.length;
  assert.equal(c.seedM4_(h.spreadsheet).ok, true);
  assert.equal(c.readAllM2Records_(h.spreadsheet, 'money_ledger').records.length, before);
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].totalMinor, 10000);
});

test('支出明細：只對應自己的申請、舊申請相容、原表頭不變', () => {
  const h = harness(), c = h.context;
  const [child, other] = c.m4GetState({ mode: 'adult' }).children;
  const originalSheet = h.sheets.get('收支申請');
  const header = originalSheet.getRange(1, 1, 1, originalSheet.getLastColumn()).getValues();
  const payment = { action: 'submitMoney', direction: 'debit', wantNeed: 'need',
    childId: child.id, amountMinor: 1500 };
  assert.equal(c.m4Action({ ...payment, requestId: uuid(801) }).code, 'CREATED');
  assert.equal(h.sheets.has('支出明細'), false);
  const detailed = { ...payment, requestId: uuid(802), expenseCategory: 'school', expenseDescription: '筆記本' };
  assert.equal(c.m4Action(detailed).code, 'CREATED');
  assert.equal(c.m4Action(detailed).code, 'ALREADY_PRESENT');
  assert.equal(c.m4Action({ ...detailed, expenseDescription: '其他用途' }).code, 'RECORD_CONFLICT');
  const pending = c.m4GetState({ mode: 'adult' }).children[0].pendingMoney;
  assert.equal(pending[0].expenseCategory, undefined);
  assert.equal(pending[1].expenseCategory, 'school');
  assert.equal(pending[1].expenseDescription, '筆記本');
  assert.equal(c.m4GetState({ mode: 'child', childId: child.id }).children[0].pendingMoney[1].expenseDescription, '筆記本');
  assert.equal(c.m4GetState({ mode: 'child', childId: other.id }).children[0].pendingMoney.length, 0);
  assert.deepEqual(originalSheet.getRange(1, 1, 1, originalSheet.getLastColumn()).getValues(), header);
  assert.equal(c.checkM1Schema_(h.spreadsheet).ok, true);
});

test('支出明細：拒絕未定義類型、公式、控制字元、過長內容與存入明細', () => {
  const h = harness(), c = h.context;
  const child = c.m4GetState({ mode: 'adult' }).children[0];
  const payment = { action: 'submitMoney', direction: 'debit', wantNeed: 'need',
    requestId: uuid(803), childId: child.id, amountMinor: 1500 };
  for (const invalid of [
    { expenseCategory: 'unknown' }, { expenseDescription: '  =SUM(A1)' },
    { expenseDescription: '第一行\n第二行' }, { expenseDescription: '字'.repeat(121) },
    { direction: 'credit', wantNeed: undefined, expenseCategory: 'food' },
    { action: 'createReward', displayName: '獎勵', points: 1, expenseDescription: '無關的明細' }
  ]) assert.equal(c.m4Action({ ...payment, ...invalid }).ok, false);
  assert.equal(h.sheets.has('支出明細'), false);
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].pendingMoney.length, 0);
});

test('支出明細：寫入中斷時無待核准申請，用同一 ID 重試只建一筆', () => {
  const h = harness(), c = h.context;
  const child = c.m4GetState({ mode: 'adult' }).children[0];
  const payment = { action: 'submitMoney', direction: 'debit', wantNeed: 'want',
    requestId: uuid(804), childId: child.id, amountMinor: 1200, expenseCategory: 'food' };
  // 分頁表頭及明細已寫入，第三次 setValues 為新增收支申請。
  h.failOn('setValues', 3);
  assert.equal(c.m4Action(payment).code, 'M4_FAILED');
  assert.equal(h.sheets.get('支出明細').getLastRow(), 2);
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].pendingMoney.length, 0);
  assert.equal(c.m4Action({ ...payment, expenseCategory: 'other' }).code, 'RECORD_CONFLICT');
  assert.equal(c.m4Action(payment).code, 'CREATED');
  assert.equal(h.sheets.get('支出明細').getLastRow(), 2);
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].pendingMoney.length, 1);
});

test('M9 轉帳：孩子申請、成人核准才動錢，總資產不變、重放防重、不可透支', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  const dreamWallet = child.dreams[0].walletId;
  assert.equal(c.m4Action({ action: 'submitTransfer', requestId: uuid(701),
    childId: child.id, fromWallet: child.walletIds.pocket, toWallet: dreamWallet,
    amountMinor: 2000 }).code, 'CREATED');
  // 核准前錢不動。
  let s = c.m4GetState({ mode: 'adult' });
  assert.deepEqual([s.children[0].wallets.pocket, s.children[0].wallets.dream], [10000, 0]);
  assert.equal(s.children[0].pendingTransfers.length, 1);
  const transferId = s.children[0].pendingTransfers[0].id;
  assert.equal(c.m4Action({ action: 'approveTransfer', requestId: uuid(702),
    targetId: transferId }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.deepEqual([s.children[0].wallets.pocket, s.children[0].wallets.dream,
    s.children[0].totalMinor], [8000, 2000, 10000]);
  assert.equal(s.children[0].pendingTransfers.length, 0);
  // 同一核准 requestId 重放：DUPLICATE，不再動錢。
  assert.equal(c.m4Action({ action: 'approveTransfer', requestId: uuid(702),
    targetId: transferId }).code, 'DUPLICATE');
  s = c.m4GetState({ mode: 'adult' });
  assert.deepEqual([s.children[0].wallets.pocket, s.children[0].wallets.dream], [8000, 2000]);
  // 透支轉帳：申請可建，核准拒絕。
  assert.equal(c.m4Action({ action: 'submitTransfer', requestId: uuid(703),
    childId: child.id, fromWallet: child.walletIds.pocket, toWallet: dreamWallet,
    amountMinor: 900000 }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  const bigId = s.children[0].pendingTransfers[0].id;
  assert.equal(c.m4Action({ action: 'approveTransfer', requestId: uuid(704),
    targetId: bigId }).code, 'INSUFFICIENT');
  // 同一錢包、跨孩子錢包皆拒絕。
  assert.equal(c.m4Action({ action: 'submitTransfer', requestId: uuid(705),
    childId: child.id, fromWallet: child.walletIds.pocket,
    toWallet: child.walletIds.pocket, amountMinor: 100 }).ok, false);
  const other = adult.children[1];
  assert.equal(c.m4Action({ action: 'submitTransfer', requestId: uuid(706),
    childId: child.id, fromWallet: child.walletIds.pocket,
    toWallet: other.walletIds.pocket, amountMinor: 100 }).ok, false);
});

test('M9 金庫提前轉出也要成人核准：待核准時錢不動', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  // 先發一筆零用金進金庫。
  assert.equal(c.m4Action({ action: 'issueAllowance', requestId: uuid(711),
    childId: child.id, walletId: child.walletIds.vault,
    amountMinor: 5000 }).code, 'APPROVED');
  let s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].wallets.vault, 5000);
  assert.equal(c.m4Action({ action: 'submitTransfer', requestId: uuid(712),
    childId: child.id, fromWallet: child.walletIds.vault,
    toWallet: child.walletIds.pocket, amountMinor: 2000 }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.deepEqual([s.children[0].wallets.vault, s.children[0].wallets.pocket], [5000, 10000]);
  const transferId = s.children[0].pendingTransfers[0].id;
  assert.equal(c.m4Action({ action: 'approveTransfer', requestId: uuid(713),
    targetId: transferId }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.deepEqual([s.children[0].wallets.vault, s.children[0].wallets.pocket,
    s.children[0].totalMinor], [3000, 12000, 15000]);
});

test('M9 想要／必要：支出缺分類或分類無效拒絕，統計成人與孩子都看得到', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(721),
    childId: child.id, direction: 'debit', amountMinor: 1000 }).ok, false);
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(722),
    childId: child.id, direction: 'debit', amountMinor: 1000,
    wantNeed: 'maybe' }).ok, false);
  // 存入帶分類也拒絕。
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(723),
    childId: child.id, direction: 'credit', amountMinor: 1000,
    wantNeed: 'want' }).ok, false);
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(724),
    childId: child.id, direction: 'debit', amountMinor: 2000,
    wantNeed: 'want' }).code, 'CREATED');
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(725),
    childId: child.id, direction: 'debit', amountMinor: 1000,
    wantNeed: 'need' }).code, 'CREATED');
  let s = c.m4GetState({ mode: 'adult' });
  const pendings = s.children[0].pendingMoney;
  assert.equal(pendings.length, 2);
  assert.equal(c.m4Action({ action: 'approveMoney', requestId: uuid(726),
    targetId: pendings[0].id }).ok, true);
  assert.equal(c.m4Action({ action: 'approveMoney', requestId: uuid(727),
    targetId: pendings[1].id }).ok, true);
  s = c.m4GetState({ mode: 'adult' });
  // 狀態物件建在 vm context，deepEqual 須先 structuredClone 回主 realm。
  assert.deepEqual(structuredClone(s.children[0].wantNeed),
    { wantMinor: 2000, needMinor: 1000 });
  const childState = c.m4GetState({ mode: 'child', childId: child.id });
  assert.deepEqual(structuredClone(childState.children[0].wantNeed),
    { wantMinor: 2000, needMinor: 1000 });
  // 支出不能從夢想倉庫扣：伺服器端拒絕。
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(728),
    childId: child.id, direction: 'debit', amountMinor: 100,
    wantNeed: 'want', walletId: child.dreams[0].walletId }).ok, false);
});

test('M9 金庫利息：到期只提醒、不自動結算，核准才發放、重放防重', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  assert.equal(c.m4Action({ action: 'createVaultInterestRule', requestId: uuid(731),
    childId: child.id, walletId: child.walletIds.vault,
    dueAt: '2026-01-02T00:00:00.000Z', amountMinor: 5000 }).code, 'CREATED');
  // 未到期規則列入 upcoming，不列入 due。
  assert.equal(c.m4Action({ action: 'createVaultInterestRule', requestId: uuid(732),
    childId: child.id, walletId: child.walletIds.vault,
    dueAt: '2999-01-01T00:00:00.000Z', amountMinor: 100 }).code, 'CREATED');
  let s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].interestDue.length, 1);
  assert.equal(s.children[0].interestUpcoming.length, 1);
  assert.equal(s.children[0].wallets.vault, 0);
  // 到期未核准：金庫餘額不變，證明沒有自動結算。
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].wallets.vault, 0);
  const ruleId = s.children[0].interestDue[0].ruleId;
  assert.equal(c.m4Action({ action: 'approveVaultInterest', requestId: uuid(733),
    targetId: ruleId }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].wallets.vault, 5000);
  assert.equal(s.children[0].interestDue.length, 0);
  assert.equal(c.m4Action({ action: 'approveVaultInterest', requestId: uuid(733),
    targetId: ruleId }).code, 'DUPLICATE');
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].wallets.vault, 5000);
});

test('M9 任務獎勵：金錢進指定錢包、點數不動；孩子自創提案待核准', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  assert.equal(c.m4Action({ action: 'createTask', requestId: uuid(741),
    displayName: '倒垃圾', rewardType: 'money', rewardAmountMinor: 5000,
    rewardWallet: 'vault' }).ok, true);
  let s = c.m4GetState({ mode: 'adult' });
  const moneyTask = s.tasks.find(t => t.name === '倒垃圾');
  assert.equal(moneyTask.rewardType, 'money');
  assert.equal(moneyTask.rewardAmountMinor, 5000);
  assert.equal(c.m4Action({ action: 'submitTaskReport', requestId: uuid(742),
    childId: child.id, targetId: moneyTask.id }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'approveTaskReport', requestId: uuid(743),
    targetId: s.children[0].pendingReports[0].id }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].wallets.vault, 5000);
  assert.equal(s.children[0].availablePoints, 60);
  // 孩子自創金錢任務提案：成人核准後成為正式任務，再回報領錢進隨身錢包。
  assert.equal(c.m4Action({ action: 'createTaskProposal', requestId: uuid(744),
    childId: child.id, displayName: '幫忙洗碗', rewardType: 'money',
    rewardAmountMinor: 2000, rewardWallet: 'pocket' }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].pendingTaskProposals.length, 1);
  const proposalId = s.children[0].pendingTaskProposals[0].id;
  assert.equal(c.m4Action({ action: 'approveTaskProposal', requestId: uuid(745),
    targetId: proposalId }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  const proposed = s.tasks.find(t => t.name === '幫忙洗碗');
  assert.ok(proposed);
  assert.equal(c.m4Action({ action: 'submitTaskReport', requestId: uuid(746),
    childId: child.id, targetId: proposed.id }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'approveTaskReport', requestId: uuid(747),
    targetId: s.children[0].pendingReports[0].id }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].wallets.pocket, 12000);
  assert.equal(s.children[0].availablePoints, 60);
  // 點數任務語意不變：核准仍發點數。
  assert.equal(c.m4Action({ action: 'submitTaskReport', requestId: uuid(748),
    childId: child.id, targetId: s.tasks[0].id }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'approveTaskReport', requestId: uuid(749),
    targetId: s.children[0].pendingReports[0].id }).code, 'APPROVED');
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].availablePoints, 70);
});

test('M9 發放零用金可指定錢包，預設隨身錢包', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  assert.equal(c.m4Action({ action: 'issueAllowance', requestId: uuid(751),
    childId: child.id, amountMinor: 3000 }).code, 'APPROVED');
  let s = c.m4GetState({ mode: 'adult' });
  assert.deepEqual([s.children[0].wallets.pocket, s.children[0].totalMinor], [13000, 13000]);
  assert.equal(c.m4Action({ action: 'issueAllowance', requestId: uuid(752),
    childId: child.id, walletId: child.walletIds.vault,
    amountMinor: 2000 }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  assert.deepEqual([s.children[0].wallets.pocket, s.children[0].wallets.vault,
    s.children[0].totalMinor], [13000, 2000, 15000]);
  // 同一發放 requestId 重放：DUPLICATE，不重複入帳。
  assert.equal(c.m4Action({ action: 'issueAllowance', requestId: uuid(752),
    childId: child.id, walletId: child.walletIds.vault,
    amountMinor: 2000 }).code, 'DUPLICATE');
  assert.equal(c.m4GetState({ mode: 'adult' }).children[0].totalMinor, 15000);
});

test('M9 夢想清單：一目標一倉庫，進度與達成標示正確', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  assert.equal(c.m4Action({ action: 'createDream', requestId: uuid(761),
    childId: child.id, displayName: '新書包', targetAmountMinor: 3000 }).code, 'CREATED');
  let s = c.m4GetState({ mode: 'adult' });
  assert.equal(s.children[0].dreams.length, 2);
  const dream = s.children[0].dreams.find(d => d.name === '新書包');
  assert.equal(dream.savedMinor, 0);
  assert.equal(dream.reached, false);
  assert.equal(c.m4Action({ action: 'submitTransfer', requestId: uuid(762),
    childId: child.id, fromWallet: child.walletIds.pocket, toWallet: dream.walletId,
    amountMinor: 3000 }).code, 'CREATED');
  s = c.m4GetState({ mode: 'adult' });
  assert.equal(c.m4Action({ action: 'approveTransfer', requestId: uuid(763),
    targetId: s.children[0].pendingTransfers[0].id }).code, 'APPROVED');
  s = c.m4GetState({ mode: 'adult' });
  const done = s.children[0].dreams.find(d => d.name === '新書包');
  assert.equal(done.savedMinor, 3000);
  assert.equal(done.reached, true);
  assert.equal(s.children[0].totalMinor, 10000);
});

test('M9 孩子隔離：孩子模式只有自己的錢包、夢想、轉帳與統計', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const [a, b] = adult.children;
  assert.equal(c.m4Action({ action: 'submitTransfer', requestId: uuid(771),
    childId: a.id, fromWallet: a.walletIds.pocket, toWallet: a.dreams[0].walletId,
    amountMinor: 1000 }).code, 'CREATED');
  assert.equal(c.m4Action({ action: 'submitMoney', requestId: uuid(772),
    childId: a.id, direction: 'debit', amountMinor: 500,
    wantNeed: 'want' }).code, 'CREATED');
  const childA = c.m4GetState({ mode: 'child', childId: a.id });
  assert.equal(childA.children.length, 1);
  assert.equal(childA.children[0].pendingTransfers.length, 1);
  assert.equal(childA.children[0].pendingMoney.length, 1);
  assert.equal(childA.children[0].dreams.length, 1);
  const textA = JSON.stringify(childA);
  assert.ok(!textA.includes(b.id) && !textA.includes(b.name));
  assert.ok(!textA.includes(b.walletIds.pocket) && !textA.includes(b.walletIds.vault));
  const childB = c.m4GetState({ mode: 'child', childId: b.id });
  assert.equal(childB.children.length, 1);
  assert.equal(childB.children[0].totalMinor, 5000);
  assert.equal(childB.children[0].pendingTransfers.length, 0);
  assert.equal(childB.children[0].pendingMoney.length, 0);
  const textB = JSON.stringify(childB);
  assert.ok(!textB.includes(a.id) && !textB.includes(a.name));
  assert.ok(!textB.includes(a.walletIds.pocket) && !textB.includes(a.dreams[0].walletId));
});

// ---- M9 重做：全新工作簿拆步流程 ----
// 舊版 runM9RecoveryCheck 在一次 RPC 裡做建簿＋初始化＋種子＋完整驗證
// ＋切換，上千次 Sheets 呼叫，手機端以「操作失敗，請稍後重試」逾時。
// 以下測試用第二個 mock 試算表模擬全新工作簿（真實環境
// SpreadsheetApp.create 會建全新空白工作簿；mock 預設 create 回傳
// 同一本，故在此改派）。
function freshHarness() {
  const h = harness(); const c = h.context;
  const h2 = createTemplateHarness({ title: 'Growth Ledger M9 Sandbox' });
  h2.spreadsheet.getId = () => 'fictional-fresh-id-0002';
  h.context.SpreadsheetApp.create = () => h2.spreadsheet;
  h.context.SpreadsheetApp.openById = id =>
    (id === 'fictional-fresh-id-0002' ? h2.spreadsheet : h.spreadsheet);
  return { h, h2, c };
}

test('M9 拆步：第 1→5 步依序建簿、初始化、種子、驗證、切換，指標只在驗證後設定', () => {
  const { h, h2, c } = freshHarness();
  const props = c.PropertiesService.getScriptProperties();
  // 切換前指標仍是舊工作簿（harness 預設的 M4 工作簿）。
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  assert.equal(c.runM9FreshStatus().step, 'not-started');
  // 第 1 步：建簿。
  const created = c.runM9FreshStep1Create();
  assert.equal(created.ok, true);
  assert.equal(created.code, 'CREATED');
  assert.equal(props.getProperty('M9_FRESH_SPREADSHEET_ID'), 'fictional-fresh-id-0002');
  assert.equal(c.runM9FreshStatus().step, 'created');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  // 第 2 步：初始化——23 張表、ready:2 標記寫在全新工作簿上。
  const initialized = c.runM9FreshStep2Init();
  assert.equal(initialized.ok, true);
  assert.equal(initialized.tableCount, 23);
  assert.equal(c.runM9FreshStatus().step, 'initialized');
  assert.equal(h2.spreadsheet.getDeveloperMetadata()[0].getValue(), 'ready:2');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  // 第 3 步：種子——甲 100 元／60 點、乙 50 元／20 點，夢想各一個。
  const seeded = c.runM9FreshStep3Seed();
  assert.equal(seeded.ok, true);
  assert.equal(seeded.code, 'SEEDED');
  assert.equal(c.runM9FreshStatus().step, 'seeded');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  // 第 4 步：驗證——轉帳來回淨零、利息核准發放，甲總資產 10500。
  const verified = c.runM9FreshStep4Verify();
  assert.equal(verified.ok, true);
  assert.equal(verified.code, 'M9_VERIFIED');
  assert.equal(verified.totalMinor, 10500);
  assert.equal(props.getProperty('M9_FRESH_VERIFIED'), 'true');
  assert.equal(c.runM9FreshStatus().step, 'verified');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  // 第 5 步：切換——舊指標存入備份，成人總覽從全新工作簿載入。
  const switched = c.runM9FreshStep5Switch();
  assert.equal(switched.ok, true);
  assert.equal(switched.code, 'M9_SWITCHED');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-fresh-id-0002');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID_BACKUP'), 'fictional-spreadsheet-id-0001');
  assert.equal(c.runM9FreshStatus().pointerIsFresh, true);
  const after = c.m4GetState({ mode: 'adult' });
  assert.equal(after.ok, true);
  assert.deepEqual([after.children[0].totalMinor, after.children[1].totalMinor], [10500, 5000]);
  assert.equal(c.runM9SandboxCheck().code, 'M9_VERIFIED');
  assert.equal(c.runM9FreshStep5Switch().code, 'ALREADY_SWITCHED');
});

test('M9 拆步：順序錯誤拒絕——未建簿就初始化、未驗證就切換，指標不動', () => {
  const h = harness(); const c = h.context;
  const props = c.PropertiesService.getScriptProperties();
  assert.deepEqual(structuredClone(c.runM9FreshStep2Init()),
    { ok: false, code: 'STEP_ORDER', step: 'need:created' });
  assert.deepEqual(structuredClone(c.runM9FreshStep3Seed()),
    { ok: false, code: 'STEP_ORDER', step: 'need:initialized' });
  assert.deepEqual(structuredClone(c.runM9FreshStep4Verify()),
    { ok: false, code: 'STEP_ORDER', step: 'need:seeded' });
  const notVerified = c.runM9FreshStep5Switch();
  assert.equal(notVerified.ok, false);
  assert.equal(notVerified.code, 'NOT_VERIFIED');
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  assert.equal(c.runM9FreshStatus().step, 'not-started');
});

test('M9 拆步：驗證失敗時不切換——全新工作簿損毀，指標仍指舊工作簿', () => {
  const { h, h2, c } = freshHarness();
  const props = c.PropertiesService.getScriptProperties();
  assert.equal(c.runM9FreshStep1Create().ok, true);
  assert.equal(c.runM9FreshStep2Init().ok, true);
  assert.equal(c.runM9FreshStep3Seed().ok, true);
  // 全新工作簿損毀：隨身錢包超額扣款，成人總覽打不開。
  const adultBefore = c.m4GetState({ mode: 'adult' });
  assert.equal(adultBefore.ok, true);
  assert.equal(c.appendM1Record_(h2.spreadsheet, 'money_ledger', {
    id: uuid(901), child_id: adultBefore.children[0].id,
    account_id: '00000000-0000-4000-8000-000000000404',
    money_request_id: '', request_id: uuid(902), direction: 'debit',
    amount_minor: 20000,
    wallet_id: adultBefore.children[0].walletIds.pocket, task_report_id: '',
    reverses_entry_id: '', posted_by_adult_id: uuid(401), created_at: NOW }).ok, true);
  const verified = c.runM9FreshStep4Verify();
  assert.equal(verified.ok, false);
  assert.equal(props.getProperty('M9_FRESH_VERIFIED'), 'false');
  const switched = c.runM9FreshStep5Switch();
  assert.equal(switched.ok, false);
  assert.equal(switched.code, 'NOT_VERIFIED');
  // 指標未動：舊工作簿成人總覽仍可載入。
  assert.equal(props.getProperty('M4_SPREADSHEET_ID'), 'fictional-spreadsheet-id-0001');
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
});

test('M9 拆步：每步可重跑——建簿、初始化、種子重跑皆冪等，不重複寫入', () => {
  const { h, h2, c } = freshHarness();
  assert.equal(c.runM9FreshStep1Create().code, 'CREATED');
  assert.equal(c.runM9FreshStep1Create().code, 'ALREADY_CREATED');
  assert.equal(c.runM9FreshStep2Init().code, 'INITIALIZED');
  assert.equal(c.runM9FreshStep2Init().code, 'ALREADY_INITIALIZED');
  assert.equal(c.runM9FreshStep3Seed().code, 'SEEDED');
  const ledgerBefore = c.readAllM2Records_(h2.spreadsheet, 'money_ledger').records.length;
  assert.equal(c.runM9FreshStep3Seed().code, 'SEEDED');
  assert.equal(c.readAllM2Records_(h2.spreadsheet, 'money_ledger').records.length, ledgerBefore);
  const adult = c.m4GetState({ mode: 'adult' });
  assert.equal(adult.ok, true);
  assert.deepEqual([adult.children[0].totalMinor, adult.children[1].totalMinor], [10000, 5000]);
});

test('M9 沙盒檢查：冪等重跑皆通過', () => {
  const h = harness();
  assert.equal(h.context.runM9SandboxCheck().code, 'M9_VERIFIED');
  assert.equal(h.context.runM9SandboxCheck().code, 'M9_VERIFIED');
});

test('M9 速度：批次讀取維持每表一次，成人重載不超過 27 次呼叫', () => {
  const h = harness(); const c = h.context;
  const first = c.m4GetState({ mode: 'adult' });
  assert.equal(first.ok, true);
  const firstCalls = h.calls.length;
  const changesBeforeSecond = h.changes.length;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  const secondCalls = h.calls.length - firstCalls;
  const secondReads = sheetReads(h, firstCalls, h.calls.length);
  // 13 張表 × 2 次表格讀取（值＋公式）＋ 1 次 openById。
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

test('M9 m4Action 回傳新狀態：轉帳核准後錢包與總資產即時更新', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  const child = adult.children[0];
  const r = c.m4Action({ action: 'submitTransfer', requestId: uuid(781),
    childId: child.id, fromWallet: child.walletIds.pocket,
    toWallet: child.dreams[0].walletId, amountMinor: 2000 });
  assert.equal(r.ok, true);
  assert.ok(r.state && r.state.ok, 'm4Action should return fresh state');
  assert.equal(r.state.mode, 'child');
  assert.equal(r.state.children[0].pendingTransfers.length, 1);
  const transferId = r.state.children[0].pendingTransfers[0].id;
  const approved = c.m4Action({ action: 'approveTransfer', requestId: uuid(782),
    targetId: transferId });
  assert.equal(approved.ok, true);
  assert.equal(approved.state.mode, 'adult');
  assert.equal(approved.state.children[0].wallets.pocket, 8000);
  assert.equal(approved.state.children[0].wallets.dream, 2000);
  assert.equal(approved.state.children[0].totalMinor, 10000);
});

test('M9 介面：總資產、錢包卡片、想要／必要、轉帳與利息元素齊全', () => {
  const html = readFileSync(new URL('Index.html', m1Source), 'utf8');
  assert.match(html, /id="childTotal"/);
  assert.match(html, /id="childWallets"/);
  assert.match(html, /id="childWantNeed"/);
  assert.match(html, /id="childDreams"/);
  assert.match(html, /id="moneyWantNeed"/);
  assert.match(html, /id="transferFrom"/);
  assert.match(html, /id="transferTo"/);
  assert.match(html, /id="submitTransfer"/);
  assert.match(html, /id="proposalName"/);
  assert.match(html, /id="submitProposal"/);
  assert.match(html, /id="taskRewardType"/);
  assert.match(html, /id="m9"/);
  assert.match(html, /runM9SandboxCheck/);
  assert.match(html, /id="m9diag"/);
  assert.match(html, /runM9Diagnose/);
  assert.match(html, /id="m9s1"/);
  assert.match(html, /runM9FreshStep1Create/);
  assert.match(html, /id="m9s2"/);
  assert.match(html, /runM9FreshStep2Init/);
  assert.match(html, /id="m9s3"/);
  assert.match(html, /runM9FreshStep3Seed/);
  assert.match(html, /id="m9s4"/);
  assert.match(html, /runM9FreshStep4Verify/);
  assert.match(html, /id="m9s5"/);
  assert.match(html, /runM9FreshStep5Switch/);
  assert.match(html, /id="m9fresh"/);
  assert.match(html, /runM9FreshStatus/);
  assert.doesNotMatch(html, /runM9RepairTimestamps/);
  assert.doesNotMatch(html, /runM9RepairMoneyRequests/);
  assert.doesNotMatch(html, /runM9RecoveryCheck/);
  assert.match(html, /想要花了 /);
  assert.match(html, /生錢金庫/);
  assert.match(html, /夢想倉庫/);
  assert.match(html, /核准發放利息/);
  assert.match(html, /發放零用金/);
  assert.doesNotMatch(html, /innerHTML/);
});

test('M9 診斷：失敗帶步驟——負餘額在成人狀態探測中指名錢包', () => {
  const h = harness(); const c = h.context;
  const adult = c.m4GetState({ mode: 'adult' });
  assert.equal(adult.ok, true);
  const childA = adult.children[0];
  // 直接追加一筆超額扣款（真實環境才會出現的髒資料，mock 種子不會產生）：
  // 隨身錢包 -10000，成人總覽應回 CONFIGURATION 並指名 negative-balance。
  assert.equal(c.appendM1Record_(h.spreadsheet, 'money_ledger', {
    id: uuid(901), child_id: childA.id, account_id: '00000000-0000-4000-8000-000000000404',
    money_request_id: '', request_id: uuid(902), direction: 'debit',
    amount_minor: 20000, wallet_id: childA.walletIds.pocket, task_report_id: '',
    reverses_entry_id: '', posted_by_adult_id: uuid(401), created_at: NOW }).ok, true);
  const failed = c.m4GetState({ mode: 'adult' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'CONFIGURATION');
  assert.match(failed.step, /^negative-balance:pocket=-10000/);
  const diag = c.runM9Diagnose();
  assert.equal(diag.ok, true);
  assert.equal(diag.adultState.ok, false);
  assert.equal(diag.adultState.code, 'CONFIGURATION');
  assert.match(diag.adultState.step, /^negative-balance/);
  assert.equal(diag.initCode, 'ALREADY_INITIALIZED');
});

test('M9 診斷：表頭損毀時指名讀表步驟', () => {
  const h = harness(); const c = h.context;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  h.sheets.get('金錢流水').seed(1, 1, 'xxx');
  const failed = c.m4GetState({ mode: 'adult' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'CONFIGURATION');
  // seed 標記已寫，m4Context_ 不再跑初始化檢查，故由批次讀表指名出錯的表；
  // 診斷直接跑初始化檢查時則回報版面不符。
  assert.match(failed.step, /^read-table:money_ledger:header:col1$/);
  const diag = c.runM9Diagnose();
  assert.equal(diag.initCode, 'CONFIGURATION');
});

test('M9 診斷：健康狀態全部通過', () => {
  const h = harness(); const c = h.context;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  const diag = c.runM9Diagnose();
  assert.equal(diag.ok, true);
  assert.equal(diag.adultState.ok, true);
  assert.equal(diag.adultState.children.length, 2);
  assert.ok(Object.values(diag.tables).every(t => t.ok));
});

test('M9 時間型別：時間欄位被讀成 Date 物件時成人總覽仍可載入', () => {
  const h = harness(); const c = h.context;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  // 模擬真實試算表行為：created_at／updated_at 欄位是「通用」格式時，
  // setValues 寫入的 ISO 時間字串會被試算表解析成 Date 物件；之後每次
  // getValues 都回傳 Date，不再是字串。
  // （mock 本身不會解析日期，故直接把時間格種成 Date 物件。）
  const when = new Date(NOW);
  for (const row of [2, 3]) {
    h.sheets.get('收支申請').seed(row, 11, when);
    h.sheets.get('收支申請').seed(row, 12, when);
  }
  h.sheets.get('金錢流水').seed(2, 12, when);
  h.sheets.get('任務設定').seed(2, 9, when);
  h.sheets.get('任務設定').seed(2, 10, when);
  const adult = c.m4GetState({ mode: 'adult' });
  assert.equal(adult.ok, true);
  assert.deepEqual([adult.children[0].totalMinor, adult.children[1].totalMinor],
    [10000, 5000]);
  // 讀回的紀錄應已正規化回 ISO 字串，而非 Date 物件。
  const requests = c.readAllM2Records_(h.spreadsheet, 'money_requests').records;
  assert.equal(requests[0].created_at, NOW);
  assert.equal(typeof requests[0].created_at, 'string');
  assert.equal(c.runM9SandboxCheck().code, 'M9_VERIFIED');
});

test('M9 重做：全新初始化欄位順序一次寫對——money_requests 第 2 列 status 在第 10 欄', () => {
  const h = harness(); const c = h.context;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  // v2 表頭順序：wallet_id（第 8 欄）、want_need（第 9 欄）在 status
  //（第 10 欄）之前——正是舊版遷移錯位的插入點。全新初始化一次寫對，
  // 不經重排，就沒有錯位空間。
  const headers = h.sheets.get('收支申請').getRange(1, 1, 1, 12).getValues()[0];
  assert.deepEqual(structuredClone(headers),
    ['id', 'child_id', 'account_id', 'submitted_by_type', 'submitted_by_id',
     'direction', 'amount_minor', 'wallet_id', 'want_need', 'status',
     'created_at', 'updated_at']);
  // 種子第 2 列（甲的入帳申請）：status 在第 10 欄是 approved，
  // wallet_id 在第 8 欄是隨身錢包，created_at 在第 11 欄是種子時間。
  const row2 = h.sheets.get('收支申請').getRange(2, 1, 1, 12).getValues()[0];
  assert.equal(row2[7], c.m4GetState({ mode: 'adult' }).children[0].walletIds.pocket);
  assert.equal(row2[8], '');
  assert.equal(row2[9], 'approved');
  assert.equal(row2[10], NOW);
  const record = c.readM1Record_(h.spreadsheet, 'money_requests', row2[0]);
  assert.equal(record.ok, true);
  assert.equal(record.record.status, 'approved');
  assert.equal(record.record.created_at, NOW);
});

test('M9 診斷指名欄位：money_requests 金額無效時回報列與欄位', () => {
  const h = harness(); const c = h.context;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  h.sheets.get('收支申請').seed(2, 7, 'abc');
  const failed = c.m4GetState({ mode: 'adult' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'CONFIGURATION');
  assert.match(failed.step, /^read-table:money_requests:row2:amount_minor:string:"abc"$/);
  const diag = c.runM9Diagnose();
  assert.equal(diag.ok, true);
  assert.equal(diag.tables.money_requests.ok, false);
  assert.deepEqual(structuredClone(diag.tables.money_requests.firstBad),
    { row: 2, field: 'amount_minor', type: 'string', value: '"abc"' });
});

// ---- 讀取正規化（唯讀，M9 重做後修復函式已刪除）----
// 2026-12-12 實測：money_requests 第 2 列 status 是字串卻不在枚舉裡。
// 讀取端仍容忍舊值變體（空白、大小寫、中文狀態），成人總覽直接載入；
// 儲存格本身不再由程式改寫——壞值屬於損毀的舊工作簿，重做只走全新工作簿。
test('M9 讀取正規化：status 帶空白／大寫／中文時成人總覽直接載入', () => {
  const h = harness(); const c = h.context;
  assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
  const sheet = h.sheets.get('收支申請');
  for (const variant of ['approved ', 'APPROVED', '已核准']) {
    sheet.seed(2, 10, variant);
    assert.equal(c.m4GetState({ mode: 'adult' }).ok, true);
    const record = c.readM1Record_(h.spreadsheet, 'money_requests',
      sheet.getRange(2, 1, 1, 1).getValues()[0][0]);
    assert.equal(record.ok, true);
    assert.equal(record.record.status, 'approved');
  }
  // 不明字串仍讀不到：診斷指名列與欄位，不硬猜。
  sheet.seed(2, 10, '2026-01-01T00:00:00.000Z');
  const failed = c.m4GetState({ mode: 'adult' });
  assert.equal(failed.ok, false);
  assert.match(failed.step,
    /^read-table:money_requests:row2:status:string:"2026-01-01T00:00:00\.000Z"$/);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createTemplateHarness, m1Source } from './helpers/m1-sheets.mjs';

const tableNames = [
  '設定', '兒少名冊', '成人成員', '照顧授權', '使用授權',
  '零用錢帳戶', '收支申請', '金錢流水', '儲蓄目標', '帳務核對',
  '任務設定', '任務回報', '點數帳戶', '點數流水', '獎勵目錄', '兌換申請',
  '錢包', '轉帳申請', '金庫利息規則',
  '審核紀錄', '操作日誌', '登入與授權', '資料維護',
];
const markerKey = 'GROWTH_LEDGER_M1_SCHEMA';
const blankSheet = 'M1_空白沙盒';
const childSheet = '兒少名冊';
const child = {
  id: '00000000-0000-4000-8000-000000000001',
  display_name: '虛構兒少甲',
  status: 'active',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function verify(result, expected) {
  assert.deepEqual(structuredClone(result), expected);
}

function setupInitialized() {
  const setup = createTemplateHarness();
  verify(setup.context.initializeM1Sandbox(), { ok: true, code: 'INITIALIZED', tableCount: 23 });
  setup.resetEvents();
  return setup;
}

test('從全空白沙盒建立 23 張模板、表頭、欄位驗證及版本標記', () => {
  const { context, sheets, changes, spreadsheet } = createTemplateHarness();
  verify(context.initializeM1Sandbox(), { ok: true, code: 'INITIALIZED', tableCount: 23 });
  assert.deepEqual(new Set(sheets.keys()), new Set([blankSheet, ...tableNames]));
  assert.equal(sheets.get(blankSheet).getLastRow(), 0);
  for (const name of tableNames) {
    const sheet = sheets.get(name);
    assert.equal(sheet.getLastRow(), 1);
    const width = sheet.getLastColumn();
    const [header] = sheet.getRange(1, 1, 1, width).getValues();
    assert.equal(header[0], 'id');
    assert.ok(header.every(value => typeof value === 'string' && value.length > 0));
    assert.equal(new Set(header).size, width);
    assert.equal(changes.filter(([op, target]) => op === 'setDataValidation' && target === name).length, width);
  }
  const [metadata] = spreadsheet.getDeveloperMetadata();
  assert.equal(metadata.getKey(), markerKey);
  assert.equal(metadata.getValue(), 'ready:2');
  const childHeader = sheets.get(childSheet).getRange(1, 1, 1, 5).getValues()[0];
  assert.deepEqual(childHeader, Object.keys(child));
  const statusValidation = changes.find(([op, name, row, col]) =>
    op === 'setDataValidation' && name === childSheet && row === 2 && col === 3
  );
  assert.deepEqual(statusValidation, ['setDataValidation', childSheet, 2, 3, 49, 1, {
    allowInvalid: false, type: 'enum', values: ['active', 'inactive'], showDropdown: true,
  }]);
  assert.ok(changes.some(([op, name, row, col, , , format]) =>
    op === 'setNumberFormat' && name === childSheet && row === 2 && col === 1 && format === '@'
  ));
});

test('初始化重試保留虛構資料與已建立的工作表', () => {
  const { context, sheets, changes, resetEvents } = setupInitialized();
  verify(context.runM1SandboxCheck(), { ok: true, code: 'FIXTURE_VERIFIED', written: true });
  const snapshot = sheets.get(childSheet).getRange(2, 1, 1, 5).getValues();
  resetEvents();
  verify(context.initializeM1Sandbox(), { ok: true, code: 'ALREADY_INITIALIZED', tableCount: 23 });
  assert.deepEqual(sheets.get(childSheet).getRange(2, 1, 1, 5).getValues(), snapshot);
  assert.deepEqual(changes, []);
});

test('初始化服務中斷後，只補齊同版本且保留合法的部分成果', () => {
  const setup = createTemplateHarness();
  const { context, sheets, spreadsheet, changes } = setup;
  setup.failOn('insertSheet', 3);
  verify(context.initializeM1Sandbox(), { ok: false, code: 'INITIALIZATION_FAILED' });
  const [metadata] = spreadsheet.getDeveloperMetadata();
  assert.equal(metadata.getValue(), 'initializing:2');
  const savedChildTab = sheets.get(childSheet);
  assert.ok(savedChildTab);
  verify(context.runM1SandboxCheck(), { ok: false, code: 'VERSION_MISMATCH' });
  setup.resetEvents();
  verify(context.initializeM1Sandbox(), { ok: true, code: 'INITIALIZED', tableCount: 23 });
  assert.equal(sheets.get(childSheet), savedChildTab);
  assert.ok(!changes.some(([op, name, row]) => op === 'setValues' && name === childSheet && row === 1));
  assert.equal(metadata.getValue(), 'ready:2');
});

test('基底資料、額外分頁及壞掉的表頭會阻擋初始化和讀寫', async t => {
  await t.test('全新沙盒有資料', () => {
    const { context, changes, sheets } = createTemplateHarness();
    sheets.get(blankSheet).seed(1, 1, '其他虛構測試');
    verify(context.initializeM1Sandbox(),
      { ok: false, code: 'CONFIGURATION', step: 'layout-fresh' });
    assert.deepEqual(changes, []);
  });
  await t.test('全新沙盒有多餘的分頁', () => {
    const { context, changes } = createTemplateHarness({ sheetNames: [blankSheet, '來源不明的分頁'] });
    verify(context.initializeM1Sandbox(),
      { ok: false, code: 'CONFIGURATION', step: 'layout-fresh' });
    assert.deepEqual(changes, []);
  });
  await t.test('已就緒的模板表頭格式不符', () => {
    const { context, changes, sheets } = setupInitialized();
    sheets.get(childSheet).seed(1, 1, 'id', '=T("id")');
    verify(context.initializeM1Sandbox(),
      { ok: false, code: 'CONFIGURATION', step: 'layout-ready' });
    verify(context.runM1SandboxCheck(),
      { ok: false, code: 'CONFIGURATION', step: 'layout-ready' });
    assert.deepEqual(changes, []);
  });
});

test('未知、重複或缺失的版本標記不會觸發遷移或資料寫入', async t => {
  for (const [label, marks, expected] of [
    ['未知版本', ['ready:3'], { ok: false, code: 'VERSION_MISMATCH' }],
    ['同名標記重複', ['ready:1', 'ready:1'],
      { ok: false, code: 'CONFIGURATION', step: 'multiple-markers' }],
    ['尚未初始化', [], { ok: false, code: 'VERSION_MISMATCH' }],
  ]) {
    await t.test(label, () => {
      const { context, seedMetadata, changes } = createTemplateHarness();
      for (const mark of marks) seedMetadata(markerKey, mark);
      if (marks.length > 0) verify(context.initializeM1Sandbox(), expected);
      verify(context.runM1SandboxCheck(), expected);
      assert.deepEqual(changes, []);
    });
  }
});

test('公開選單操作要求目前登入、執行及檔案擁有者為同一個已辨識帳號', async t => {
  const visitor = 'fictional-visitor@example.invalid';
  for (const [label, config, expected = { ok: false, code: 'DENIED' }] of [
    ['不存在可識別的登入者', { activeEmail: '' }],
    ['Apps Script 執行身分不同', { effectiveEmail: visitor }],
    ['帳號以自身執行但非目前檔案擁有者', { activeEmail: visitor, effectiveEmail: visitor }],
    ['檔案沒有個別擁有者', { spreadsheetOwner: null },
      { ok: false, code: 'CONFIGURATION', step: 'no-workbook' }],
    ['目前工作簿名稱與 M1 沙盒不符', { title: '其他虛構工作簿' },
      { ok: false, code: 'CONFIGURATION', step: 'no-workbook' }],
  ]) {
    await t.test(label, () => {
      const { context, calls, changes } = createTemplateHarness(config);
      verify(context.initializeM1Sandbox(), expected);
      verify(context.runM1SandboxCheck(), expected);
      assert.deepEqual(changes, []);
      assert.ok(!calls.some(([name]) => name === 'tryLock'));
    });
  }
});

test('角色、試算表及兒少等輸入無法改變已繫結目標', () => {
  const { context, changes, calls } = createTemplateHarness();
  const client = {
    email: 'fictional-visitor@example.invalid',
    role: 'owner',
    spreadsheetId: 'fictional-target-id',
    childId: child.id,
  };
  verify(context.initializeM1Sandbox(client), { ok: false, code: 'DENIED' });
  verify(context.runM1SandboxCheck(client), { ok: false, code: 'DENIED' });
  assert.deepEqual(changes, []);
  assert.ok(!calls.some(([name]) => name === 'getActiveSpreadsheet'));
});

test('鎖忙碌時初始化和虛構讀寫皆回傳可重試狀態', () => {
  const { context, calls, changes } = createTemplateHarness({ lockAcquired: false });
  verify(context.initializeM1Sandbox(), { ok: false, code: 'BUSY' });
  verify(context.runM1SandboxCheck(), { ok: false, code: 'BUSY' });
  const lockCalls = calls.filter(([name]) => ['tryLock', 'releaseLock'].includes(name));
  assert.deepEqual(lockCalls, [['tryLock', 5000], ['tryLock', 5000]]);
  assert.deepEqual(changes, []);
});

test('僅寫入一筆固定虛構資料，讀回及重試維持相同結果', () => {
  const { context, spreadsheet, sheets, changes, calls, resetEvents } = setupInitialized();
  verify(context.runM1SandboxCheck(), { ok: true, code: 'FIXTURE_VERIFIED', written: true });
  verify(context.readM1Record_(spreadsheet, 'children', child.id), { ok: true, code: 'FOUND', record: child });
  assert.deepEqual(sheets.get(childSheet).getRange(2, 1, 1, 5).getValues(), [Object.values(child)]);
  assert.deepEqual(changes, [['setValues', childSheet, 2, 1, [Object.values(child)]]]);
  assert.ok(calls.findIndex(([name]) => name === 'tryLock') < calls.findIndex(([name]) => name === 'setValues'));
  assert.ok(calls.findIndex(([name]) => name === 'flush') < calls.findIndex(([name]) => name === 'releaseLock'));
  resetEvents();
  verify(context.runM1SandboxCheck(), { ok: true, code: 'FIXTURE_VERIFIED', written: false });
  assert.deepEqual(changes, []);
  assert.equal(sheets.get(childSheet).getLastRow(), 2);
});

test('資料存取層拒絕無效 enum、ID、時間、公式型文字及未知欄位', () => {
  const { context, spreadsheet, changes } = setupInitialized();
  for (const fields of [
    { status: 'owner' },
    { id: '00000000-0000-0000-0000-000000000001' },
    { id: '00000000-0000-4000-8000-00000000000F' },
    { id: '' },
    { created_at: '2026-02-30T00:00:00.000Z' },
    { display_name: '  =1+1' },
    { role: 'owner' },
  ]) {
    verify(context.appendM1Record_(spreadsheet, 'children', { ...child, ...fields }), { ok: false, code: 'INVALID_RECORD' });
  }
  verify(context.appendM1Record_(spreadsheet, 'unknown', child), { ok: false, code: 'INVALID_RECORD' });
  for (const id of ['bad-id', '00000000-0000-0000-0000-000000000001', '00000000-0000-4000-8000-00000000000F']) {
    verify(context.readM1Record_(spreadsheet, 'children', id), { ok: false, code: 'INVALID_RECORD' });
  }
  verify(context.readM1Record_(spreadsheet, 'children', child.id), { ok: false, code: 'NOT_FOUND' });
  assert.deepEqual(changes, []);
});

test('型別驗證接受整數上限及未填選填欄位，拒絕小數、字串與超界值', () => {
  const { context } = createTemplateHarness();
  const timestamps = { created_at: child.created_at, updated_at: child.updated_at };
  const record = {
    id: '00000000-0000-4000-8000-000000000002',
    child_id: child.id,
    account_id: '00000000-0000-4000-8000-000000000003',
    submitted_by_type: 'adult',
    submitted_by_id: '00000000-0000-4000-8000-000000000004',
    direction: 'credit',
    amount_minor: 999999999999999,
    status: 'pending',
    ...timestamps,
  };
  assert.equal(context.validateM1Record_('money_requests', record), true);
  for (const amount_minor of [0, 0.5, '100', 1000000000000000]) {
    assert.equal(context.validateM1Record_('money_requests', { ...record, amount_minor }), false);
  }
  const grant = {
    id: '00000000-0000-4000-8000-000000000005',
    child_id: child.id,
    adult_id: record.submitted_by_id,
    granted_by_adult_id: record.submitted_by_id,
    status: 'active',
    ...timestamps,
  };
  assert.equal(context.validateM1Record_('care_grants', grant), true);
  assert.equal(context.validateM1Record_('care_grants', { ...grant, expires_at: '' }), true);
  assert.equal(context.validateM1Record_('care_grants', { ...grant, expires_at: '2026-02-30T00:00:00.000Z' }), false);
});

test('查詢與追加遇到毀損、重複及同 ID 異值時拒絕覆寫', () => {
  const { context, spreadsheet, sheets, changes, resetEvents } = setupInitialized();
  verify(context.runM1SandboxCheck(), { ok: true, code: 'FIXTURE_VERIFIED', written: true });
  resetEvents();
  verify(context.appendM1Record_(spreadsheet, 'children', { ...child, display_name: '虛構兒少乙' }), {
    ok: false, code: 'RECORD_CONFLICT',
  });
  const sheet = sheets.get(childSheet);
  sheet.seed(2, 2, child.display_name, '=T("fixture")');
  verify(context.readM1Record_(spreadsheet, 'children', child.id), { ok: false, code: 'CONFIGURATION' });
  sheet.seed(2, 2, child.display_name);
  sheet.seed(3, 1, child.id);
  verify(context.readM1Record_(spreadsheet, 'children', child.id), { ok: false, code: 'CONFIGURATION' });
  verify(context.runM1SandboxCheck(), { ok: false, code: 'CONFIGURATION' });
  assert.deepEqual(changes, []);
});

test('虛構讀寫只接受全空白模板或已存在的固定資料', async t => {
  for (const [label, tab, value, code] of [
    ['其他表已有內容', '成人成員', '既存虛構內容', 'CONFIGURATION'],
    ['兒少表已有另一筆資料', childSheet, '00000000-0000-4000-8000-000000000002', 'FIXTURE_FAILED'],
  ]) {
    await t.test(label, () => {
      const { context, sheets, changes, calls } = setupInitialized();
      sheets.get(tab).seed(2, 1, value);
      verify(context.runM1SandboxCheck(), { ok: false, code });
      assert.deepEqual(changes, []);
      if (tab !== childSheet) {
        assert.ok(!calls.some(([op, , row]) => ['getValues', 'getFormulas'].includes(op) && row > 1));
      }
    });
  }
});

test('虛構讀寫遇到服務例外時回傳靜態結果且釋放鎖', () => {
  const setup = setupInitialized();
  setup.failOn('flush');
  verify(setup.context.runM1SandboxCheck(), { ok: false, code: 'FIXTURE_FAILED' });
  assert.ok(setup.calls.some(([name]) => name === 'releaseLock'));
  assert.ok(!JSON.stringify(setup.calls).includes('僅供模擬的私密服務錯誤'));
  verify(setup.context.runM1SandboxCheck(), { ok: true, code: 'FIXTURE_VERIFIED', written: false });
});

test('M1 入口僅兩個受保護函式，manifest 維持擁有者專用', () => {
  const { context } = createTemplateHarness();
  const publicFunctions = Object.entries(context)
    .filter(([name, value]) => typeof value === 'function' && !name.endsWith('_'))
    .map(([name]) => name)
    .sort();
  assert.deepEqual(publicFunctions, ['initializeM1Sandbox', 'runM1SandboxCheck']);
  const manifest = JSON.parse(readFileSync(new URL('appsscript.json', m1Source), 'utf8'));
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.deepEqual(manifest.webapp, { access: 'MYSELF', executeAs: 'USER_DEPLOYING' });
  assert.equal(manifest.executionApi, undefined);
  assert.deepEqual([...manifest.oauthScopes].sort(), [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/userinfo.email',
  ]);
});

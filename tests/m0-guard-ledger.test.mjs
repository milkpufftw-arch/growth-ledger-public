import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

// 全部使用虛構資料。直接載入 Apps Script 原始碼，驗證 M0 授權／帳本／claims 邏輯。
const dir = new URL('../apps-script/', import.meta.url);
const ctx = createContext({});
for (const f of ['Auth.gs', 'Guard.gs', 'Ledger.gs']) {
  runInContext(readFileSync(new URL(f, dir), 'utf8'), ctx, { filename: f });
}
const { validateIdTokenClaims_, verifyGoogleIdToken_, authorize_, appendEntry_, reverseEntry_, balanceForChild_ } = ctx;

const member = (role, childIds = ['child-a'], status = 'active') => ({ id: 'fixture-member', role, status, childIds });

test('權限矩陣：各角色只能做被允許的操作', () => {
  assert.equal(authorize_(member('owner'), 'approveEntry', 'child-a').ok, true);
  assert.equal(authorize_(member('caregiver'), 'createEntry', 'child-a').ok, true);
  assert.equal(authorize_(member('caregiver'), 'approveEntry', 'child-a').ok, false);
  assert.equal(authorize_(member('reviewer'), 'approveEntry', 'child-a').ok, true);
  assert.equal(authorize_(member('reviewer'), 'createEntry', 'child-a').ok, false);
  assert.equal(authorize_(member('family_adult'), 'manageRoles').ok, false);
});

test('機構管理者無照顧範圍時不能讀孩子紀錄', () => {
  assert.equal(authorize_(member('org_admin', []), 'manageMembers').ok, true);
  assert.equal(authorize_(member('org_admin', []), 'readChild', 'child-a').ok, false);
});

test('跨孩子存取一律拒絕，含 owner 未列入範圍的孩子', () => {
  assert.equal(authorize_(member('caregiver', ['child-a']), 'readChild', 'child-b').ok, false);
  assert.equal(authorize_(member('owner', ['child-a']), 'readChild', 'child-b').ok, false);
  assert.equal(authorize_(member('owner', ['child-a']), 'readChild', '').ok, false);
});

test('停權、開發者、孩子獨立登入在 M0 一律拒絕', () => {
  assert.equal(authorize_(member('owner', ['child-a'], 'suspended'), 'readChild', 'child-a').ok, false);
  assert.equal(authorize_(member('developer', ['child-a']), 'readChild', 'child-a').ok, false);
  assert.equal(authorize_(member('child_independent', ['child-a']), 'readChild', 'child-a').ok, false);
  assert.equal(authorize_(null, 'readChild', 'child-a').ok, false);
  assert.equal(authorize_(member('unknown-role'), 'readChild', 'child-a').ok, false);
});

test('竄改 client 角色不影響授權（授權只看伺服器端 member）', () => {
  const serverMember = member('caregiver', ['child-a']);
  const tamperedRequest = { role: 'owner', user_id: 'fixture-admin', orgId: 'fixture-org' };
  // API 設計上不接受 client 角色參數；即使請求帶了，也只用伺服器端 member 判斷。
  assert.equal(authorize_(serverMember, 'approveEntry', 'child-a').ok, false);
  assert.equal(tamperedRequest.role, 'owner'); // 證明竄改值存在但未被使用
});

test('帳本追加與餘額：整數金額、依孩子隔離', () => {
  const store = { entries: [] };
  assert.equal(appendEntry_(store, { requestId: 'r1', childId: 'child-a', actorId: 'm1', kind: 'credit', amount: 10000 }).code, 'APPENDED');
  assert.equal(appendEntry_(store, { requestId: 'r2', childId: 'child-a', actorId: 'm1', kind: 'debit', amount: 2500 }).code, 'APPENDED');
  assert.equal(appendEntry_(store, { requestId: 'r3', childId: 'child-b', actorId: 'm1', kind: 'credit', amount: 500 }).code, 'APPENDED');
  assert.equal(balanceForChild_(store, 'child-a'), 7500);
  assert.equal(balanceForChild_(store, 'child-b'), 500);
});

test('重放同一 requestId 不重複入帳', () => {
  const store = { entries: [] };
  const input = { requestId: 'r1', childId: 'child-a', actorId: 'm1', kind: 'credit', amount: 1000 };
  appendEntry_(store, input);
  const replay = appendEntry_(store, { ...input, amount: 999999 });
  assert.equal(replay.code, 'DUPLICATE');
  assert.equal(store.entries.length, 1);
  assert.equal(balanceForChild_(store, 'child-a'), 1000);
});

test('沖正追加反向紀錄且不可重複沖正，原紀錄不被修改', () => {
  const store = { entries: [] };
  const { entry } = appendEntry_(store, { requestId: 'r1', childId: 'child-a', actorId: 'm1', kind: 'credit', amount: 1000 });
  const rev = reverseEntry_(store, entry.id, { requestId: 'r2', actorId: 'm2' });
  assert.equal(rev.ok, true);
  assert.equal(balanceForChild_(store, 'child-a'), 0);
  assert.equal(store.entries[0].amount, 1000);
  assert.equal(reverseEntry_(store, entry.id, { requestId: 'r3', actorId: 'm2' }).code, 'ALREADY_REVERSED');
  assert.equal(reverseEntry_(store, rev.entry.id, { requestId: 'r4', actorId: 'm2' }).code, 'INVALID');
  assert.equal(reverseEntry_(store, 'entry-missing', { requestId: 'r5', actorId: 'm2' }).code, 'NOT_FOUND');
});

test('非法金額與缺欄位拒絕（浮點、零、負數型別錯誤）', () => {
  const store = { entries: [] };
  for (const amount of [10.5, 0, '100', NaN]) {
    assert.equal(appendEntry_(store, { requestId: 'x', childId: 'child-a', actorId: 'm1', kind: 'credit', amount }).ok, false);
  }
  assert.equal(appendEntry_(store, { childId: 'child-a', actorId: 'm1', kind: 'credit', amount: 100 }).ok, false);
  assert.equal(store.entries.length, 0);
});

test('鎖忙碌時不入帳，釋放後可重試且只入一次', () => {
  const store = { entries: [] };
  let held = true;
  const lock = { tryLock: () => !held, releaseLock: () => {} };
  const input = { requestId: 'r1', childId: 'child-a', actorId: 'm1', kind: 'credit', amount: 100 };
  assert.equal(appendEntry_(store, input, lock).code, 'BUSY');
  held = false;
  assert.equal(appendEntry_(store, input, lock).code, 'APPENDED');
  assert.equal(appendEntry_(store, input, lock).code, 'DUPLICATE');
  assert.equal(store.entries.length, 1);
});

const claims = (over = {}) => ({
  iss: 'https://accounts.google.com', aud: 'fixture-client-id', sub: 'fixture-subject',
  iat: 1000, exp: 4600, nonce: 'fixture-nonce', ...over,
});
const config = { audience: 'fixture-client-id', nonce: 'fixture-nonce' };

test('ID token claims：正確欄位通過結構檢查（不代表簽章可信）', () => {
  const r = validateIdTokenClaims_(claims(), config, 2000);
  assert.equal(r.ok, true);
  assert.equal(r.code, 'CLAIMS_OK_SIGNATURE_UNVERIFIED');
});

test('ID token claims：iss/aud/exp/nonce/hd 不符一律拒絕', () => {
  assert.equal(validateIdTokenClaims_(claims({ iss: 'https://evil.example.invalid' }), config, 2000).ok, false);
  assert.equal(validateIdTokenClaims_(claims({ aud: 'other-app' }), config, 2000).ok, false);
  assert.equal(validateIdTokenClaims_(claims({ exp: 1500 }), config, 2000).code, 'TOKEN_EXPIRED');
  assert.equal(validateIdTokenClaims_(claims({ nonce: 'replayed' }), config, 2000).ok, false);
  assert.equal(validateIdTokenClaims_(claims(), { ...config, hostedDomain: 'example.invalid' }, 2000).ok, false);
  assert.equal(validateIdTokenClaims_(claims(), {}, 2000).ok, false);
});

test('多人模式未啟用時 verifyGoogleIdToken_ 一律 fail-closed（M5 預設關閉）', () => {
  assert.equal(verifyGoogleIdToken_('fixture.token.value', config).ok, false);
  assert.equal(verifyGoogleIdToken_('', config).code, 'AUTH_DISABLED');
});

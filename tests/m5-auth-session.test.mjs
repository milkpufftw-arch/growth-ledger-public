import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

// 全部虛構資料：本機產生 RSA 金鑰模擬 Google JWKS，不連網、不使用真實 token。
const dir = new URL('../apps-script/', import.meta.url);
const ctx = createContext({});
for (const f of ['Auth.gs', 'Guard.gs', 'Session.gs']) {
  runInContext(readFileSync(new URL(f, dir), 'utf8'), ctx, { filename: f });
}
const { verifyGoogleIdTokenWithJwks_, verifyGoogleIdToken_, authorize_,
  createSessionRecord_, validateSession_, revokeSession_, consumeNonce_,
  consumeCsrfToken_, resolveMemberBySubject_, sharedDeviceLogout_, hashTokenHex_ } = ctx;

function makeKey(kid) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  return { kid, privateKey, jwk: { ...jwk, kid, use: 'sig', alg: 'RS256' } };
}
const keyA = makeKey('fixture-kid-a');
const keyB = makeKey('fixture-kid-b'); // 輪替後的新金鑰
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
function signJwt(key, claims, header = {}) {
  const input = `${b64({ alg: 'RS256', typ: 'JWT', kid: key.kid, ...header })}.${b64(claims)}`;
  const sig = createSign('RSA-SHA256').update(input).sign(key.privateKey).toString('base64url');
  return `${input}.${sig}`;
}
const claims = (over = {}) => ({
  iss: 'https://accounts.google.com', aud: 'fixture-client-id', sub: 'fixture-subject-1',
  iat: 1000, exp: 4600, nonce: 'fixture-nonce', email_verified: true,
  email: 'fixture@example.invalid', ...over,
});
const config = { multiUserEnabled: true, audience: 'fixture-client-id', nonce: 'fixture-nonce' };
const jwks = { keys: [keyA.jwk] };

test('JWKS RS256：正確簽章與 claims 通過', () => {
  const r = verifyGoogleIdTokenWithJwks_(signJwt(keyA, claims()), config, jwks, 2000);
  assert.equal(r.ok, true); assert.equal(r.subject, 'fixture-subject-1');
});

test('多人模式預設關閉：未啟用一律拒絕（即使簽章正確）', () => {
  const token = signJwt(keyA, claims());
  assert.equal(verifyGoogleIdTokenWithJwks_(token, { ...config, multiUserEnabled: false }, jwks, 2000).code, 'AUTH_DISABLED');
  assert.equal(verifyGoogleIdToken_(token, { audience: 'fixture-client-id', nonce: 'fixture-nonce' }, 2000).code, 'AUTH_DISABLED');
  assert.equal(verifyGoogleIdToken_(token, null, 2000).code, 'AUTH_DISABLED');
});

test('竄改 payload、錯誤金鑰、alg 混淆一律拒絕', () => {
  const token = signJwt(keyA, claims());
  const [h, , s] = token.split('.');
  const tampered = `${h}.${b64(claims({ sub: 'attacker' }))}.${s}`;
  assert.equal(verifyGoogleIdTokenWithJwks_(tampered, config, jwks, 2000).code, 'TOKEN_SIGNATURE');
  // 用 B 私鑰簽但宣稱 kid=A
  assert.equal(verifyGoogleIdTokenWithJwks_(signJwt({ ...keyB, kid: 'fixture-kid-a' }, claims()), config, jwks, 2000).ok, false);
  // alg=none / HS256
  const none = `${b64({ alg: 'none', typ: 'JWT', kid: 'fixture-kid-a' })}.${b64(claims())}.`;
  assert.equal(verifyGoogleIdTokenWithJwks_(none, config, jwks, 2000).code, 'TOKEN_ALG');
  assert.equal(verifyGoogleIdTokenWithJwks_(signJwt(keyA, claims(), { alg: 'HS256' }), config, jwks, 2000).code, 'TOKEN_ALG');
});

test('kid 輪替：JWKS 含新舊金鑰時各選對；未知 kid 拒絕', () => {
  const rotated = { keys: [keyB.jwk, keyA.jwk] };
  assert.equal(verifyGoogleIdTokenWithJwks_(signJwt(keyB, claims()), config, rotated, 2000).ok, true);
  assert.equal(verifyGoogleIdTokenWithJwks_(signJwt(keyA, claims()), config, rotated, 2000).ok, true);
  assert.equal(verifyGoogleIdTokenWithJwks_(signJwt(keyB, claims()), config, jwks, 2000).code, 'TOKEN_KID_UNKNOWN');
});

test('claims：過期、aud、iss、nonce、email 未驗證一律拒絕', () => {
  for (const over of [{ exp: 1500 }, { aud: 'other' }, { iss: 'https://evil.example.invalid' },
    { nonce: 'replayed' }, { email_verified: false }]) {
    assert.equal(verifyGoogleIdTokenWithJwks_(signJwt(keyA, claims(over)), config, jwks, 2000).ok, false, JSON.stringify(over));
  }
  assert.equal(verifyGoogleIdTokenWithJwks_(signJwt(keyA, claims()), { ...config, nonce: null }, jwks, 2000).code, 'AUTH_NONCE_REQUIRED');
});

test('成員對應只認 iss+sub：停權、未登記、email 冒充皆拒絕', () => {
  const members = [
    { id: 'm1', role: 'caregiver', status: 'active', childIds: ['child-a'], identityIssuer: 'https://accounts.google.com', identitySubject: 'fixture-subject-1' },
    { id: 'm2', role: 'caregiver', status: 'suspended', childIds: ['child-a'], identityIssuer: 'https://accounts.google.com', identitySubject: 'fixture-subject-2' },
  ];
  assert.equal(resolveMemberBySubject_(members, 'https://accounts.google.com', 'fixture-subject-1').id, 'm1');
  assert.equal(resolveMemberBySubject_(members, 'https://accounts.google.com', 'fixture-subject-2'), null); // 停權員工
  assert.equal(resolveMemberBySubject_(members, 'https://accounts.google.com', 'fixture@example.invalid'), null); // email 不是身分
  assert.equal(resolveMemberBySubject_(members, 'https://evil.example.invalid', 'fixture-subject-1'), null);
});

test('跨孩子與竄改角色：伺服器端 member 為準', () => {
  const caregiver = { id: 'm1', role: 'caregiver', status: 'active', childIds: ['child-a'] };
  assert.equal(authorize_(caregiver, 'readChild', 'child-b').ok, false);
  assert.equal(authorize_({ ...caregiver, role: 'child_independent' }, 'readChild', 'child-a').ok, false);
});

test('session：短效、撤銷、停權、錯誤 token 皆拒絕；只存雜湊', () => {
  const member = { id: 'm1', status: 'active' };
  const record = createSessionRecord_('fixture-session-token', 'm1', 1000);
  assert.equal(record.tokenHash, hashTokenHex_('fixture-session-token'));
  assert.equal(JSON.stringify(record).includes('fixture-session-token'), false);
  assert.equal(validateSession_(record, 'fixture-session-token', member, 1100).ok, true);
  assert.equal(validateSession_(record, 'wrong-token', member, 1100).ok, false);
  assert.equal(validateSession_(record, 'fixture-session-token', member, 1000 + 31 * 60).code, 'SESSION_EXPIRED');
  assert.equal(validateSession_(record, 'fixture-session-token', { id: 'm1', status: 'suspended' }, 1100).ok, false);
  revokeSession_(record, 1200);
  assert.equal(validateSession_(record, 'fixture-session-token', member, 1201).code, 'SESSION_REVOKED');
});

test('nonce 與 CSRF 一次性：重放拒絕', () => {
  const store = { [hashTokenHex_('fixture-nonce')]: 5000 };
  assert.equal(consumeNonce_(store, 'fixture-nonce', 2000).ok, true);
  assert.equal(consumeNonce_(store, 'fixture-nonce', 2000).ok, false);
  const record = createSessionRecord_('tok', 'm1', 1000);
  record.csrfHash = hashTokenHex_('fixture-csrf');
  assert.equal(consumeCsrfToken_(record, 'fixture-csrf').ok, true);
  assert.equal(consumeCsrfToken_(record, 'fixture-csrf').ok, false);
});

test('共用裝置登出：撤銷 session 並要求清除前端狀態', () => {
  const member = { id: 'm1', status: 'active' };
  const record = createSessionRecord_('tok', 'm1', 1000);
  record.csrfHash = hashTokenHex_('csrf');
  const r = sharedDeviceLogout_(record, 1100);
  assert.equal(r.clearClientState, true);
  assert.equal(validateSession_(record, 'tok', member, 1101).ok, false);
  assert.equal(consumeCsrfToken_(record, 'csrf').ok, false);
});

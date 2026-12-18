// M5 session / nonce / CSRF 純邏輯（內部函式，不新增公開 RPC）。
// 單位端只保存 session token 的 SHA-256 雜湊、到期與撤銷狀態；
// 原始 token 只存在使用者瀏覽器記憶體，不寫入持久儲存。
function hashTokenHex_(token) {
  if (typeof token !== 'string' || !token) return '';
  return sha256Bytes_(utf8Bytes_(token)).map(function (b) {
    return ('0' + b.toString(16)).slice(-2);
  }).join('');
}
function constantTimeEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
var SESSION_TTL_SECONDS_ = 30 * 60; // 短效 30 分鐘，不自動續期
function createSessionRecord_(sessionToken, memberId, nowSeconds) {
  if (!sessionToken || !memberId) return null;
  var now = typeof nowSeconds === 'number' ? nowSeconds : Math.floor(Date.now() / 1000);
  return { tokenHash: hashTokenHex_(sessionToken), memberId: memberId,
    issuedAt: now, expiresAt: now + SESSION_TTL_SECONDS_, revokedAt: null };
}
// member 必須是伺服器端當下查得的狀態；停權即拒絕，即使 session 未到期。
function validateSession_(record, presentedToken, member, nowSeconds) {
  if (!record || !presentedToken || !member) return { ok: false, code: 'SESSION_INVALID' };
  if (member.status !== 'active' || record.memberId !== member.id) return { ok: false, code: 'SESSION_MEMBER' };
  if (record.revokedAt) return { ok: false, code: 'SESSION_REVOKED' };
  var now = typeof nowSeconds === 'number' ? nowSeconds : Math.floor(Date.now() / 1000);
  if (typeof record.expiresAt !== 'number' || now >= record.expiresAt) return { ok: false, code: 'SESSION_EXPIRED' };
  if (!constantTimeEqual_(record.tokenHash, hashTokenHex_(presentedToken))) return { ok: false, code: 'SESSION_INVALID' };
  return { ok: true, code: 'SESSION_OK' };
}
function revokeSession_(record, nowSeconds) {
  if (!record) return null;
  record.revokedAt = typeof nowSeconds === 'number' ? nowSeconds : Math.floor(Date.now() / 1000);
  return record;
}
// nonce 一次性：store 為單位端保存的 { nonceHash: expiresAt }；消費即刪除，重放拒絕。
function consumeNonce_(store, nonce, nowSeconds) {
  if (!store || !nonce) return { ok: false, code: 'NONCE_INVALID' };
  var hash = hashTokenHex_(nonce);
  var expiresAt = store[hash];
  delete store[hash];
  var now = typeof nowSeconds === 'number' ? nowSeconds : Math.floor(Date.now() / 1000);
  if (typeof expiresAt !== 'number' || now >= expiresAt) return { ok: false, code: 'NONCE_INVALID' };
  return { ok: true, code: 'NONCE_OK' };
}
// CSRF：變更操作需 session 綁定的一次性請求憑據（雜湊比對，消費即失效）。
function consumeCsrfToken_(record, presentedCsrf) {
  if (!record || !record.csrfHash || !presentedCsrf) return { ok: false, code: 'CSRF_INVALID' };
  var ok = constantTimeEqual_(record.csrfHash, hashTokenHex_(presentedCsrf));
  record.csrfHash = null;
  return ok ? { ok: true, code: 'CSRF_OK' } : { ok: false, code: 'CSRF_INVALID' };
}
// 以可信 iss+sub 對應單位成員；email/PIN/role 參數永不作為對應依據。
function resolveMemberBySubject_(members, issuer, subject) {
  if (!Array.isArray(members) || !issuer || !subject) return null;
  for (var i = 0; i < members.length; i++) {
    var m = members[i];
    if (m && m.identityIssuer === issuer && m.identitySubject === subject && m.status === 'active') return m;
  }
  return null;
}
// 共用裝置登出：撤銷 session 並要求前端清除畫面/記憶體（前端清除見 M4 孩子模式）。
function sharedDeviceLogout_(record, nowSeconds) {
  revokeSession_(record, nowSeconds);
  if (record) record.csrfHash = null;
  return { ok: true, code: 'LOGGED_OUT', clearClientState: true };
}

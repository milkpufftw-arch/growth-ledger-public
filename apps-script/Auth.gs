// M0 身分驗證骨架：所有函式皆為內部函式（結尾底線），不新增公開 RPC。
// 重要：Google ID token 的簽章驗證尚未在 Apps Script 內完成實測，
// M5 已實作 JWKS 驗章純邏輯，但多人模式預設關閉且 Google 端未實測，不得開放多人登入。
// 因此 verifyGoogleIdToken_ 一律 fail-closed（拒絕），不得用來開放多人登入。

var ID_TOKEN_ISSUERS_ = ['https://accounts.google.com', 'accounts.google.com'];

// 純函式：只檢查 claims 的結構與欄位，不驗簽章。通過此檢查不等於身分可信。
function validateIdTokenClaims_(claims, config, nowSeconds) {
  if (!claims || typeof claims !== 'object') return { ok: false, code: 'TOKEN_MALFORMED' };
  if (!config || !config.audience) return { ok: false, code: 'AUTH_NOT_CONFIGURED' };
  if (ID_TOKEN_ISSUERS_.indexOf(claims.iss) === -1) return { ok: false, code: 'TOKEN_ISSUER' };
  if (claims.aud !== config.audience) return { ok: false, code: 'TOKEN_AUDIENCE' };
  if (config.authorizedParty && claims.azp && claims.azp !== config.authorizedParty) {
    return { ok: false, code: 'TOKEN_AZP' };
  }
  if (typeof claims.sub !== 'string' || !claims.sub) return { ok: false, code: 'TOKEN_SUBJECT' };
  if (typeof claims.exp !== 'number' || typeof claims.iat !== 'number') {
    return { ok: false, code: 'TOKEN_TIME' };
  }
  var now = typeof nowSeconds === 'number' ? nowSeconds : Math.floor(Date.now() / 1000);
  var skew = typeof config.clockSkewSeconds === 'number' ? config.clockSkewSeconds : 60;
  if (claims.exp <= now - skew) return { ok: false, code: 'TOKEN_EXPIRED' };
  if (claims.iat > now + skew) return { ok: false, code: 'TOKEN_NOT_YET_VALID' };
  if (config.nonce && claims.nonce !== config.nonce) return { ok: false, code: 'TOKEN_NONCE' };
  if (config.hostedDomain && claims.hd !== config.hostedDomain) {
    return { ok: false, code: 'TOKEN_DOMAIN' };
  }
  return { ok: true, code: 'CLAIMS_OK_SIGNATURE_UNVERIFIED', subject: claims.sub };
}

// 正式入口：多人模式未啟用、未設定 audience/nonce、JWKS 抓取失敗，
// 或簽章/claims 任一不符，一律 fail-closed。未知 kid 時清快取重抓一次（金鑰輪替）。
function verifyGoogleIdToken_(idToken, config, nowSeconds) {
  if (!config || config.multiUserEnabled !== true) return { ok: false, code: 'AUTH_DISABLED' };
  var jwks = fetchGoogleJwks_();
  if (!jwks) return { ok: false, code: 'JWKS_UNAVAILABLE' };
  var result = verifyGoogleIdTokenWithJwks_(idToken, config, jwks, nowSeconds);
  if (result.code === 'TOKEN_KID_UNKNOWN') {
    try { CacheService.getScriptCache().remove('google-jwks-v1'); } catch (err) {}
    jwks = fetchGoogleJwks_();
    if (!jwks) return { ok: false, code: 'JWKS_UNAVAILABLE' };
    result = verifyGoogleIdTokenWithJwks_(idToken, config, jwks, nowSeconds);
  }
  return result;
}

// ---- M5：JWKS RS256 簽章驗證（純邏輯，預設關閉）----
// 多人模式預設關閉：config.multiUserEnabled !== true 時一律拒絕。
// 即使本機測試通過，Google 端 JWKS 抓取（需 script.external_request scope，
// 尚未申請）、真實 ID token、雙帳號 ACL 未實測前，不得開放機構多人/孩子獨立登入。
var GOOGLE_JWKS_URL_ = 'https://www.googleapis.com/oauth2/v3/certs';

function base64UrlDecodeBytes_(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var bytes = [], buffer = 0, bits = 0;
  for (var i = 0; i < s.length; i++) {
    buffer = (buffer << 6) | chars.indexOf(s[i]); bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >> bits) & 0xff); }
  }
  return bytes;
}
function bytesToUtf8_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length;) {
    var b = bytes[i++];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b >= 0xc0 && b < 0xe0) out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (b >= 0xe0 && b < 0xf0) { out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)); }
    else { var cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f); cp -= 0x10000; out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); }
  }
  return out;
}
function utf8Bytes_(str) {
  var bytes = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) { c = 0x10000 + ((c - 0xd800) << 10) + (str.charCodeAt(++i) - 0xdc00); }
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return bytes;
}
// SHA-256（FIPS 180-4）純 JS 實作，回傳 byte 陣列。
function sha256Bytes_(inputBytes) {
  var K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  var bytes = inputBytes.slice();
  var bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (var i = 7; i >= 0; i--) bytes.push(Math.floor(bitLen / Math.pow(2, i * 8)) & 0xff);
  function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
  for (var chunk = 0; chunk < bytes.length; chunk += 64) {
    var w = new Array(64);
    for (var t = 0; t < 16; t++) w[t] = ((bytes[chunk + t * 4] << 24) | (bytes[chunk + t * 4 + 1] << 16) | (bytes[chunk + t * 4 + 2] << 8) | bytes[chunk + t * 4 + 3]) >>> 0;
    for (t = 16; t < 64; t++) {
      var s0 = (rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3)) >>> 0;
      var s1 = (rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10)) >>> 0;
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    var a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
    for (t = 0; t < 64; t++) {
      var S1 = (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) >>> 0;
      var ch = ((e & f) ^ (~e & g)) >>> 0;
      var temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      var S0 = (rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) >>> 0;
      var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      var temp2 = (S0 + maj) >>> 0;
      h=g; g=f; f=e; e=(d+temp1)>>>0; d=c; c=b; b=a; a=(temp1+temp2)>>>0;
    }
    H = [(H[0]+a)>>>0,(H[1]+b)>>>0,(H[2]+c)>>>0,(H[3]+d)>>>0,(H[4]+e)>>>0,(H[5]+f)>>>0,(H[6]+g)>>>0,(H[7]+h)>>>0];
  }
  var out = [];
  H.forEach(function (x) { out.push((x>>>24)&0xff,(x>>>16)&0xff,(x>>>8)&0xff,x&0xff); });
  return out;
}
function bytesToBigInt_(bytes) { var n = BigInt(0); for (var i = 0; i < bytes.length; i++) n = (n << BigInt(8)) | BigInt(bytes[i]); return n; }
function modPow_(base, exp, mod) { var r = BigInt(1); base %= mod; while (exp > BigInt(0)) { if (exp & BigInt(1)) r = (r * base) % mod; exp >>= BigInt(1); base = (base * base) % mod; } return r; }
// RSASSA-PKCS1-v1_5 with SHA-256 驗證；任何格式不符一律 false。
function verifyRs256_(signingInput, signatureBytes, jwk) {
  try {
    if (!jwk || jwk.kty !== 'RSA' || !jwk.n || !jwk.e) return false;
    if (jwk.use && jwk.use !== 'sig') return false;
    if (jwk.alg && jwk.alg !== 'RS256') return false;
    var nBytes = base64UrlDecodeBytes_(jwk.n), eBytes = base64UrlDecodeBytes_(jwk.e);
    if (!nBytes || !eBytes || !signatureBytes || signatureBytes.length !== nBytes.length) return false;
    var n = bytesToBigInt_(nBytes), e = bytesToBigInt_(eBytes), s = bytesToBigInt_(signatureBytes);
    if (s >= n || e < BigInt(3)) return false;
    var m = modPow_(s, e, n);
    var em = [];
    for (var i = nBytes.length - 1; i >= 0; i--) { em[i] = Number(m & BigInt(0xff)); m >>= BigInt(8); }
    if (m !== BigInt(0)) return false;
    var digest = sha256Bytes_(utf8Bytes_(signingInput));
    var prefix = [0x30,0x31,0x30,0x0d,0x06,0x09,0x60,0x86,0x48,0x01,0x65,0x03,0x04,0x02,0x01,0x05,0x00,0x04,0x20];
    var tail = prefix.concat(digest);
    if (em.length < tail.length + 11) return false;
    if (em[0] !== 0x00 || em[1] !== 0x01) return false;
    var sep = em.length - tail.length - 1;
    if (em[sep] !== 0x00) return false;
    for (i = 2; i < sep; i++) if (em[i] !== 0xff) return false;
    for (i = 0; i < tail.length; i++) if (em[sep + 1 + i] !== tail[i]) return false;
    return true;
  } catch (err) { return false; }
}
function parseJwt_(token) {
  if (typeof token !== 'string' || token.length > 8192) return null;
  var parts = token.split('.');
  if (parts.length !== 3) return null;
  var headerBytes = base64UrlDecodeBytes_(parts[0]);
  var claimsBytes = base64UrlDecodeBytes_(parts[1]);
  var signature = base64UrlDecodeBytes_(parts[2]);
  if (!headerBytes || !claimsBytes || !signature) return null;
  try {
    return { header: JSON.parse(bytesToUtf8_(headerBytes)), claims: JSON.parse(bytesToUtf8_(claimsBytes)),
      signingInput: parts[0] + '.' + parts[1], signature: signature };
  } catch (err) { return null; }
}
// 純函式：以提供的 JWKS 驗證。kid 輪替 = JWKS 含多把金鑰時以 kid 精確選取，
// 未知 kid 拒絕（呼叫端可重新抓取 JWKS 後重試一次，見 fetch 版）。
function verifyGoogleIdTokenWithJwks_(token, config, jwks, nowSeconds) {
  if (!config || config.multiUserEnabled !== true) return { ok: false, code: 'AUTH_DISABLED' };
  if (!config.audience) return { ok: false, code: 'AUTH_NOT_CONFIGURED' };
  if (!config.nonce) return { ok: false, code: 'AUTH_NONCE_REQUIRED' };
  var parsed = parseJwt_(token);
  if (!parsed) return { ok: false, code: 'TOKEN_MALFORMED' };
  if (parsed.header.alg !== 'RS256') return { ok: false, code: 'TOKEN_ALG' };
  if (parsed.header.typ && parsed.header.typ !== 'JWT') return { ok: false, code: 'TOKEN_TYP' };
  if (!parsed.header.kid || !jwks || !Array.isArray(jwks.keys)) return { ok: false, code: 'TOKEN_KID' };
  var jwk = null;
  for (var i = 0; i < jwks.keys.length; i++) if (jwks.keys[i].kid === parsed.header.kid) jwk = jwks.keys[i];
  if (!jwk) return { ok: false, code: 'TOKEN_KID_UNKNOWN' };
  if (!verifyRs256_(parsed.signingInput, parsed.signature, jwk)) return { ok: false, code: 'TOKEN_SIGNATURE' };
  var claimsResult = validateIdTokenClaims_(parsed.claims, config, nowSeconds);
  if (!claimsResult.ok) return claimsResult;
  if (parsed.claims.email_verified !== true) return { ok: false, code: 'TOKEN_EMAIL_UNVERIFIED' };
  return { ok: true, code: 'TOKEN_VERIFIED', issuer: parsed.claims.iss, subject: parsed.claims.sub };
}
// GAS 端抓取 JWKS（需 script.external_request scope，目前 manifest 未申請，
// 因此實際呼叫會失敗並 fail-closed；申請 scope 需單位明確授權後才可啟用）。
function fetchGoogleJwks_() {
  try {
    var cache = CacheService.getScriptCache();
    var cached = cache.get('google-jwks-v1');
    if (cached) return JSON.parse(cached);
    var response = UrlFetchApp.fetch(GOOGLE_JWKS_URL_, { muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) return null;
    var text = response.getContentText();
    var jwks = JSON.parse(text);
    if (!jwks || !Array.isArray(jwks.keys) || !jwks.keys.length) return null;
    cache.put('google-jwks-v1', text, 3600);
    return jwks;
  } catch (err) { return null; }
}

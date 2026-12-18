import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

const M7_DOCS = {
  'docs/M7_SECURITY_ACCEPTANCE.md': ['M0', 'M6', '121', '開放風險', 'JWKS', '無障礙'],
  'docs/M7_CLOSED_TEST_PLAN.md': ['階段一', '階段二', '停止條件', '資料規則', '回饋'],
  'docs/M7_INSTALL_REHEARSAL.md': ['手機', '全新單位帳號', '僅自己', '未授權帳號', '通過標準'],
  'docs/M7_DATA_RETENTION_INCIDENT.md': ['保存', '刪除', '匯出', '事件應變', '撤銷'],
  'docs/M7_RELEASE_GATE.md': ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', '明確授權', '未通過'],
};

test('M7 manifest：僅自己存取、無 external_request scope', () => {
  const manifest = JSON.parse(read('apps-script/appsscript.json'));
  assert.deepEqual(manifest.webapp, { access: 'MYSELF', executeAs: 'USER_DEPLOYING' });
  assert.ok(!manifest.oauthScopes.some((s) => s.includes('external_request')),
    'manifest 不得申請 external_request scope');
  assert.deepEqual([...manifest.oauthScopes].sort(), [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/userinfo.email',
  ]);
});

test('M7 程式預設關閉：multiUser 與孩子獨立登入皆未啟用', () => {
  const auth = read('apps-script/Auth.gs');
  assert.match(auth, /multiUserEnabled !== true/);
  const m6 = read('apps-script/M6.gs');
  assert.match(m6, /multiUserEnabled: false/);
  assert.match(m6, /childIndependentLoginEnabled: false/);
  for (const f of readdirSync(new URL('apps-script/', root))) {
    if (!/\.(gs|html)$/.test(f)) continue;
    const src = read(`apps-script/${f}`);
    assert.ok(!/multiUserEnabled\s*[:=]\s*true/.test(src), `${f} 不得啟用 multiUser`);
    assert.ok(!/childIndependentLoginEnabled\s*[:=]\s*true/.test(src),
      `${f} 不得啟用孩子獨立登入`);
  }
});

test('M7 驗收文件齊全且含 gate 項目', () => {
  for (const [path, keywords] of Object.entries(M7_DOCS)) {
    assert.ok(existsSync(new URL(path, root)), `${path} 必須存在`);
    const text = read(path);
    for (const kw of keywords) assert.ok(text.includes(kw), `${path} 缺少「${kw}」`);
  }
});

test('M7 文件無 email、網址、識別或憑證外洩', () => {
  const forbidden = [
    /[\w.+-]+@[\w-]+\.[\w.]+/, // email
    /https?:\/\//, // 網址
    /BEGIN [A-Z ]*PRIVATE KEY/,
    /(access_token|refresh_token|client_secret)\s*[:=]\s*\S+/,
    /\b[A-Za-z0-9_-]{40,}\b/, // 疑似試算表/專案識別或憑證
  ];
  for (const path of Object.keys(M7_DOCS)) {
    const text = read(path);
    for (const re of forbidden) assert.ok(!re.test(text), `${path} 疑似外洩：${re}`);
  }
});

test('M7 release gate 明示阻擋上線與逐次授權', () => {
  const gate = read('docs/M7_RELEASE_GATE.md');
  assert.match(gate, /未通過，不得正式上線/);
  assert.match(gate, /任一 gate 未通過/);
  assert.match(gate, /逐次明確授權/);
  for (const g of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6']) {
    assert.match(gate, new RegExp(`### ${g} `), `缺少 ${g} gate 段落`);
  }
});

test('M7 安全驗收彙整 M0-M6 證據與測試數', () => {
  const doc = read('docs/M7_SECURITY_ACCEPTANCE.md');
  for (const n of ['51', '79', '90', '98', '105', '115', '121']) {
    assert.ok(doc.includes(`${n} 項通過`), `缺少 ${n} 項測試證據`);
  }
  assert.match(doc, /維持關閉/);
  assert.match(doc, /監護人同意/);
});

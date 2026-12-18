import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const sourceUrl = new URL('../apps-script/', import.meta.url);
const sourceFiles = ['Code.gs', 'ProbeSheet.gs'];
const owner = 'fixture-owner@example.invalid';
const otherAdult = 'fixture-other@example.invalid';
const workbookId = 'fixture-sandbox-A_0123456789012345678901';
const otherWorkbookId = 'fixture-sandbox-B_0123456789012345678901';
const workbookTitle = 'Growth Ledger M0 Sandbox';
const sheetName = 'M0_虛構驗證';
const marker = ['M0_SYNTHETIC_ONLY', 'fixture-v1'];
const fixture = ['M0_SYNTHETIC', 'OK'];

function createHarness(options = {}) {
  const config = {
    ownerEmail: owner,
    activeEmail: owner,
    effectiveEmail: owner,
    spreadsheetId: workbookId,
    spreadsheetOwner: owner,
    title: workbookTitle,
    name: sheetName,
    sheetCount: 1,
    lastRow: 1,
    lastColumn: 2,
    marker,
    row: ['', ''],
    formulas: [['', ''], ['', '']],
    lockAcquired: true,
    writeSucceeds: true,
    throwOn: '',
    ...options,
  };
  const calls = [];
  let row = [...config.row];

  function record(name, ...args) {
    calls.push([name, ...args]);
    if (config.throwOn === name) {
      throw new Error('僅供模擬的私密服務錯誤');
    }
  }

  const sheet = {
    getName: () => config.name,
    getLastRow: () => config.lastRow,
    getLastColumn: () => config.lastColumn,
    getRange(address) {
      record('getRange', address);
      assert.ok(['A1:B2', 'A2:B2'].includes(address));
      return {
        getValues() {
          record('getValues', address);
          return address === 'A1:B2' ? [[...config.marker], [...row]] : [[...row]];
        },
        getFormulas() {
          record('getFormulas', address);
          return address === 'A1:B2' ? config.formulas.map(line => [...line]) : [[...config.formulas[1]]];
        },
        setValues(values) {
          record('setValues', address);
          assert.equal(address, 'A2:B2');
          assert.equal(values.length, 1);
          if (config.writeSucceeds) {
            row = Array.from(values[0]);
          }
        },
      };
    },
  };

  function htmlOutput(kind, payload) {
    record(kind, payload);
    return {
      kind,
      payload,
      setTitle() {
        return this;
      },
      addMetaTag() {
        return this;
      },
    };
  }

  const context = createContext({
    HtmlService: {
      createHtmlOutput: content => htmlOutput('inlineHtml', content),
      createHtmlOutputFromFile: file => htmlOutput('fileHtml', file),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty(key) {
          record('property', key);
          return { M0_OWNER_EMAIL: config.ownerEmail, M0_SPREADSHEET_ID: config.spreadsheetId }[key] ?? null;
        },
      }),
    },
    Session: {
      getActiveUser: () => ({
        getEmail: () => {
          record('activeEmail');
          return config.activeEmail;
        },
      }),
      getEffectiveUser: () => ({
        getEmail: () => {
          record('effectiveEmail');
          return config.effectiveEmail;
        },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock(milliseconds) {
          record('tryLock', milliseconds);
          return config.lockAcquired;
        },
        releaseLock() {
          record('releaseLock');
        },
      }),
    },
    SpreadsheetApp: {
      openById(id) {
        record('openById', id);
        return {
          getOwner: () => config.spreadsheetOwner === null ? null : { getEmail: () => config.spreadsheetOwner },
          getName: () => config.title,
          getSheets: () => Array(config.sheetCount).fill(sheet),
        };
      },
      flush() {
        record('flush');
      },
    },
  });

  for (const file of sourceFiles) {
    const script = readFileSync(new URL(file, sourceUrl), 'utf8');
    runInContext(script, context, { filename: file });
  }

  return { context, calls, row: () => [...row] };
}

function checkResult(result, ok, code) {
  assert.deepEqual({ ...result }, { ok, code });
}

function sheetCalls(calls) {
  return calls.filter(([name]) => ['tryLock', 'openById', 'getRange', 'setValues', 'flush', 'releaseLock'].includes(name));
}

function createPageHarness() {
  const html = readFileSync(new URL('Index.html', sourceUrl), 'utf8');
  assert.match(html, /<html lang="zh-Hant">/);
  assert.match(html, /<button id="run"[^>]*\bdisabled\b/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const requests = [];
  const message = { textContent: '' };
  const button = {
    disabled: true,
    addEventListener(event, handler) {
      assert.equal(event, 'click');
      this.handler = handler;
    },
    click() {
      if (!this.disabled) this.handler();
    },
  };
  const elements = new Map();
  const makeElement = id => {
    if (!elements.has(id)) {
      elements.set(id, id === 'run' ? button : id === 'status' ? message : {
        disabled: true, hidden: false, textContent: '', value: '', className: '', type: '',
        dataset: {}, classList: { toggle() {} },
        children: [],
        get firstElementChild() { return this.children[0]; },
        append(child) { this.children.push(child); },
        replaceChildren(...children) { this.children = children; },
        addEventListener() {},
      });
    }
    return elements.get(id);
  };
  const context = createContext({
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
    setTimeout, clearTimeout,
    document: {
      getElementById: makeElement,
      createElement: () => makeElement('created-' + elements.size),
      querySelectorAll: () => [],
      addEventListener() {},
    },
    google: {
      script: {
        get run() {
          const request = {};
          const runner = {
            withFailureHandler(handler) { request.failure = handler; return this; },
            withSuccessHandler(handler) { request.success = handler; return this; },
          };
          return new Proxy(runner, {
            get(target, name) {
              if (name in target) return target[name];
              return (...args) => {
                if (name === 'm4GetState') {
                  request.success({ ok: true, code: 'STATE', children: [], tasks: [], rewards: [] });
                  return;
                }
                requests.push({ ...request, name, args });
              };
            },
          });
        },
      },
    },
  });
  runInContext(script, context, { filename: 'Index.html' });
  return { button, message, requests };
}

test('僅在登入者、執行者與設定的擁有者一致時提供測試頁', () => {
  const { context, calls } = createHarness({ activeEmail: ' FIXTURE-OWNER@example.invalid ' });
  const page = context.doGet();
  assert.equal(page.kind, 'fileHtml');
  assert.equal(page.payload, 'Index');
  checkResult(context.getProbeStatus(), true, 'OWNER_VERIFIED');
  assert.deepEqual(sheetCalls(calls), []);
});

test('缺少、未授權或不一致的帳號皆拒絕，且不接觸試算表', async t => {
  for (const [label, contextOptions] of [
    ['沒有設定擁有者', { ownerEmail: null }],
    ['擁有者設定格式錯誤', { ownerEmail: 'invalid' }],
    ['沒有登入帳號', { activeEmail: '' }],
    ['未知執行帳號', { effectiveEmail: '' }],
    ['其他登入者使用擁有者執行身分', { activeEmail: otherAdult }],
    ['擁有者登入但由其他帳號執行', { effectiveEmail: otherAdult }],
    ['不同帳號登入且以自身執行', { activeEmail: otherAdult, effectiveEmail: otherAdult }],
    ['Apps Script 身分服務失敗', { throwOn: 'activeEmail' }],
  ]) {
    await t.test(label, () => {
      const { context, calls } = createHarness(contextOptions);
      const page = context.doGet();
      assert.equal(page.kind, 'inlineHtml');
      for (const value of [owner, otherAdult, '僅供模擬的私密服務錯誤']) {
        assert.ok(!page.payload.includes(value));
      }
      checkResult(context.getProbeStatus(), false, 'DENIED');
      checkResult(context.runSheetProbe(), false, 'DENIED');
      assert.deepEqual(sheetCalls(calls), []);
    });
  }
});

test('畫面及 RPC 不接受 client 提交的身分、角色、機構或資料識別碼', () => {
  const fields = {
    email: owner,
    role: 'fixture-owner',
    userId: 'fixture-user-b',
    organizationId: 'fixture-unit-b',
    spreadsheetId: otherWorkbookId,
    childId: 'fixture-child-b',
  };
  const denied = createHarness({ activeEmail: otherAdult });
  assert.equal(denied.context.doGet({ parameter: fields }).kind, 'inlineHtml');
  assert.deepEqual(sheetCalls(denied.calls), []);

  const configured = createHarness();
  checkResult(configured.context.getProbeStatus(fields), false, 'DENIED');
  checkResult(configured.context.runSheetProbe(fields), false, 'DENIED');
  checkResult(configured.context.runSheetProbe(null), false, 'DENIED');
  assert.deepEqual(sheetCalls(configured.calls), []);
});

test('各單位的測試程式只開啟各自設定的試算表', () => {
  const unitA = createHarness();
  const unitB = createHarness({
    ownerEmail: otherAdult,
    activeEmail: otherAdult,
    effectiveEmail: otherAdult,
    spreadsheetId: otherWorkbookId,
    spreadsheetOwner: otherAdult,
  });
  checkResult(unitA.context.runSheetProbe(), true, 'PROBE_OK');
  checkResult(unitB.context.runSheetProbe(), true, 'PROBE_OK');
  assert.deepEqual(unitA.calls.filter(([name]) => name === 'openById'), [['openById', workbookId]]);
  assert.deepEqual(unitB.calls.filter(([name]) => name === 'openById'), [['openById', otherWorkbookId]]);
});

test('取得鎖後寫入固定虛構資料，讀回驗證後釋放鎖', () => {
  const { context, calls, row } = createHarness();
  checkResult(context.runSheetProbe(), true, 'PROBE_OK');
  assert.deepEqual(row(), fixture);
  const sequence = calls.filter(([name]) => [
    'tryLock', 'openById', 'getValues', 'setValues', 'flush', 'releaseLock',
  ].includes(name));
  assert.deepEqual(sequence, [
    ['tryLock', 5000],
    ['openById', workbookId],
    ['getValues', 'A1:B2'],
    ['setValues', 'A2:B2'],
    ['flush'],
    ['getValues', 'A1:B2'],
    ['releaseLock'],
  ]);
});

test('重試已成功的探測不會再次寫入', () => {
  const { context, calls, row } = createHarness();
  checkResult(context.runSheetProbe(), true, 'PROBE_OK');
  checkResult(context.runSheetProbe(), true, 'PROBE_OK');
  assert.deepEqual(calls.filter(([name]) => name === 'setValues'), [['setValues', 'A2:B2']]);
  assert.deepEqual(row(), fixture);
});

test('鎖忙碌時回傳可重試狀態，且不開啟試算表或釋放未取得的鎖', () => {
  const { context, calls } = createHarness({ lockAcquired: false });
  checkResult(context.runSheetProbe(), false, 'BUSY');
  assert.deepEqual(sheetCalls(calls), [['tryLock', 5000]]);
});

test('缺少或不合法的試算表 ID 不交給 SpreadsheetApp', async t => {
  for (const spreadsheetId of [null, 'https://example.invalid/fake-sheet']) {
    await t.test(String(spreadsheetId), () => {
      const { context, calls } = createHarness({ spreadsheetId });
      checkResult(context.runSheetProbe(), false, 'CONFIGURATION');
      assert.ok(!calls.some(([name]) => name === 'openById'));
    });
  }
});

test('沙盒設定不符合條件時絕不寫入', async t => {
  for (const [label, contextOptions] of [
    ['試算表由其他帳號持有', { spreadsheetOwner: otherAdult }],
    ['試算表無可辨識的個人擁有者', { spreadsheetOwner: null }],
    ['試算表名稱不符', { title: 'fixture-other-workbook' }],
    ['分頁名稱不符', { name: 'fixture-other-tab' }],
    ['存在其他分頁', { sheetCount: 2 }],
    ['超出指定列', { lastRow: 3 }],
    ['超出指定欄', { lastColumn: 3 }],
    ['缺少虛構資料標記', { marker: ['', ''] }],
    ['固定範圍內已有其他資料', { row: ['fixture-existing', 'keep'] }],
    ['固定範圍內有公式', { formulas: [['=1', ''], ['', '']] }],
  ]) {
    await t.test(label, () => {
      const { context, calls, row } = createHarness(contextOptions);
      checkResult(context.runSheetProbe(), false, 'CONFIGURATION');
      assert.ok(!calls.some(([name]) => name === 'setValues'));
      assert.deepEqual(row(), contextOptions.row ?? ['', '']);
      assert.deepEqual(calls.at(-1), ['releaseLock']);
    });
  }
});

test('讀回不符或服務例外僅回傳安全代碼，已取得的鎖會釋放', async t => {
  for (const [label, contextOptions] of [
    ['讀回不符', { writeSucceeds: false }],
    ['試算表存取失敗', { throwOn: 'openById' }],
    ['寫入失敗', { throwOn: 'setValues' }],
    ['flush 失敗', { throwOn: 'flush' }],
  ]) {
    await t.test(label, () => {
      const { context, calls } = createHarness(contextOptions);
      checkResult(context.runSheetProbe(), false, 'PROBE_FAILED');
      assert.deepEqual(calls.at(-1), ['releaseLock']);
    });
  }
});

test('僅公開測試頁與兩個受保護的 RPC', () => {
  const { context } = createHarness();
  const exposedNames = Object.entries(context)
    .filter(([name, value]) => typeof value === 'function' && !name.endsWith('_'))
    .map(([name]) => name)
    .sort();
  assert.deepEqual(exposedNames, ['doGet', 'getProbeStatus', 'runSheetProbe']);
});

test('Apps Script manifest 採擁有者專用部署，且只列出探測所需授權', () => {
  const manifest = JSON.parse(readFileSync(new URL('appsscript.json', sourceUrl), 'utf8'));
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.deepEqual(manifest.webapp, { access: 'MYSELF', executeAs: 'USER_DEPLOYING' });
  assert.deepEqual([...manifest.oauthScopes].sort(), [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/userinfo.email',
  ]);
});

test('瀏覽器先驗證擁有者，探測遭拒後保持按鈕停用', async () => {
  const { button, message, requests } = createPageHarness();
  assert.equal(button.disabled, true);
  button.click();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].name, 'getProbeStatus');
  assert.deepEqual(requests[0].args, []);
  requests[0].success({ ok: true, code: 'OWNER_VERIFIED' });

  assert.equal(button.disabled, false);
  button.click();
  assert.equal(button.disabled, true);
  assert.equal(requests[1].name, 'runSheetProbe');
  assert.deepEqual(requests[1].args, []);
  requests[1].success({ ok: true, code: 'PROBE_OK' });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(message.textContent, /已讀回固定的虛構測試資料/);

  button.click();
  requests[2].success({ ok: false, code: 'DENIED' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.disabled, true);
  assert.match(message.textContent, /無法驗證身分/);
  button.click();
  assert.equal(requests.length, 3);
});

test('瀏覽器遇到身分服務錯誤時停用測試且不顯示服務錯誤內容', () => {
  const { button, message, requests } = createPageHarness();
  requests[0].failure({ message: '僅供模擬的私密服務錯誤' });
  assert.equal(button.disabled, true);
  assert.match(message.textContent, /無法驗證身分/);
  assert.doesNotMatch(message.textContent, /僅供模擬的私密服務錯誤/);
});

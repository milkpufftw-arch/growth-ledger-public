import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

export const m1Source = new URL('../../apps-script/', import.meta.url);

const owner = 'fictional-owner@example.invalid';

// Order is immaterial to function declarations. Load schema declarations first
// for code that uses the declared version or schema as a constant initializer.
function loadScripts(context) {
  const names = ['Schema.gs','Initialize.gs','Repository.gs','M1.gs'];
  assert.ok(names.includes('Schema.gs'));
  const ordered = ['Schema.gs', ...names.filter(name => name !== 'Schema.gs')];
  for (const name of ordered) {
    const source = readFileSync(new URL(name, m1Source), 'utf8');
    runInContext(source, context, { filename: name });
  }
}

export function createTemplateHarness(options = {}) {
  const config = {
    title: 'Growth Ledger M1 Sandbox',
    spreadsheetOwner: owner,
    activeEmail: owner,
    effectiveEmail: owner,
    hasDocument: true,
    lockAcquired: true,
    ...options,
  };
  const calls = [];
  const changes = [];
  const failures = new Map();

  function record(name, ...args) {
    calls.push([name, ...args]);
    const failure = failures.get(name);
    if (failure && --failure.remaining === 0) {
      failures.delete(name);
      throw new Error('僅供模擬的私密服務錯誤');
    }
  }

  function change(name, ...args) {
    record(name, ...args);
    changes.push([name, ...args]);
  }

  // 一本工作簿的完整模擬：自己的分頁與開發人員中繼資料。
  // SpreadsheetApp.create 回傳的工作簿與 openById 開啟的工作簿是同一本，
  // 但與測試一開始就持有的工作簿不同本——真實環境裡 create 回傳的新簿
  // 只有一個預設分頁「工作表1」，不是哨兵分頁 M1_空白沙盒。
  function buildSpreadsheet(id, sheetNames) {
    const sheets = new Map();
    const metadata = [];

    function makeSheet(initialName) {
      let name = initialName;
      const cells = new Map();
      const maxRows = 50;
      const maxColumns = 26;
      const valueOf = (row, col) => cells.get(`${row}:${col}`)?.value ?? '';
      const formulaOf = (row, col) => cells.get(`${row}:${col}`)?.formula ?? '';
      const occupied = () => [...cells.values()].filter(cell => cell.value !== '' || cell.formula !== '');

      function seed(row, col, value, formula = '') {
        cells.set(`${row}:${col}`, { row, col, value, formula });
      }

      return {
        seed,
        getName: () => name,
        setName(next) { change('setSheetName', name, next); sheets.delete(name); name = next; sheets.set(name, this); },
        getLastRow: () => Math.max(0, ...occupied().map(cell => cell.row)),
        getLastColumn: () => Math.max(0, ...occupied().map(cell => cell.col)),
        getMaxRows: () => maxRows,
        setFrozenRows(count) {
          change('setFrozenRows', name, count);
        },
        getRange(row, col, rows = 1, cols = 1) {
          assert.ok([row, col, rows, cols].every(value => Number.isInteger(value) && value > 0));
          assert.ok(row + rows - 1 <= maxRows && col + cols - 1 <= maxColumns);
          const matrix = read => Array.from({ length: rows }, (_, rowOffset) => (
            Array.from({ length: cols }, (_, colOffset) => read(row + rowOffset, col + colOffset))
          ));
          return {
            getValues() {
              record('getValues', name, row, col, rows, cols);
              return matrix(valueOf);
            },
            getFormulas() {
              record('getFormulas', name, row, col, rows, cols);
              return matrix(formulaOf);
            },
            setValues(values) {
              const copy = structuredClone(values);
              assert.equal(copy.length, rows);
              assert.ok(copy.every(rowValues => rowValues.length === cols));
              change('setValues', name, row, col, copy);
              copy.forEach((rowValues, rowOffset) => rowValues.forEach((value, colOffset) => {
                const formula = typeof value === 'string' && value.startsWith('=') ? value : '';
                seed(row + rowOffset, col + colOffset, value, formula);
              }));
              return this;
            },
            setNumberFormat(format) {
              change('setNumberFormat', name, row, col, rows, cols, format);
              return this;
            },
            setDataValidation(rule) {
              change('setDataValidation', name, row, col, rows, cols, structuredClone(rule));
              return this;
            },
          };
        },
      };
    }

    function seedSheet(name) {
      const sheet = makeSheet(name);
      sheets.set(name, sheet);
      return sheet;
    }

    function seedMetadata(key, value) {
      const marker = {
        getKey: () => key,
        getValue: () => value,
        setValue(next) {
          change('setMetadataValue', key, next);
          value = next;
          return this;
        },
      };
      metadata.push(marker);
      return marker;
    }

    for (const name of sheetNames) {
      seedSheet(name);
    }

    const spreadsheet = {
      getId: () => id,
      getName: () => config.title,
      getOwner: () => config.spreadsheetOwner === null ? null : { getEmail: () => config.spreadsheetOwner },
      getSheets: () => [...sheets.values()],
      getSheetByName: name => sheets.get(name) ?? null,
      getDeveloperMetadata: () => [...metadata],
      addDeveloperMetadata(key, value) {
        change('addMetadata', key, value);
        seedMetadata(key, value);
        return this;
      },
      insertSheet(name) {
        assert.ok(!sheets.has(name));
        change('insertSheet', name);
        return seedSheet(name);
      },
    };
    return { spreadsheet, sheets, metadata, seedMetadata };
  }

  const main = buildSpreadsheet('fictional-spreadsheet-id-0001',
    config.sheetNames ?? ['M1_空白沙盒']);
  const sheets = main.sheets;
  const seedMetadata = main.seedMetadata;
  const spreadsheet = main.spreadsheet;
  // SpreadsheetApp.create 產生的工作簿（與主工作簿不同本）。
  const createdSpreadsheets = [];

  const context = createContext({
    SpreadsheetApp: {
      create(title) {
        record('createSpreadsheet', title);
        // 真實的 SpreadsheetApp.create 回傳的新工作簿只有一個預設分頁
        // （中文介面為「工作表1」），不是哨兵分頁 M1_空白沙盒。
        // createdSheetName 未設定時沿用舊行為（回傳主工作簿），既有
        // 測試不動；設定時回傳一本只有該分頁的新工作簿，openById 會
        // 依 ID 開回同一本。
        if (!config.createdSheetName) return spreadsheet;
        const created = buildSpreadsheet('fictional-created-spreadsheet-id-0002',
          [config.createdSheetName]);
        createdSpreadsheets.push(created.spreadsheet);
        return created.spreadsheet;
      },
      openById(id) {
        record('openById', id);
        return createdSpreadsheets.find(ss => ss.getId() === id) ?? spreadsheet;
      },
      getActiveSpreadsheet() {
        record('getActiveSpreadsheet');
        return config.hasDocument ? spreadsheet : null;
      },
      flush() {
        record('flush');
      },
      getUi: () => ({
        alert(message) {
          record('alert', message);
        },
        createMenu(title) {
          record('createMenu', title);
          return {
            addItem(label, action) {
              record('addMenuItem', label, action);
              return this;
            },
            addToUi() {
              record('addToUi');
            },
          };
        },
      }),
      newDataValidation() {
        const rule = {};
        return {
          setAllowInvalid(allow) {
            rule.allowInvalid = allow;
            return this;
          },
          requireValueInList(values, showDropdown) {
            Object.assign(rule, { type: 'enum', values, showDropdown });
            return this;
          },
          requireFormulaSatisfied(formula) {
            Object.assign(rule, { type: 'formula', formula });
            return this;
          },
          build: () => rule,
        };
      },
    },
    Session: {
      getActiveUser: () => ({
        getEmail() {
          record('getActiveEmail');
          return config.activeEmail;
        },
      }),
      getEffectiveUser: () => ({
        getEmail() {
          record('getEffectiveEmail');
          return config.effectiveEmail;
        },
      }),
    },
    DriveApp: {
      getRootFolder() {
        record('getRootFolder');
        if (config.driveAppFails) throw new Error('僅供模擬的 Drive 未授權');
        return { getName: () => 'My Drive' };
      },
      getFileById(id) {
        record('getFileById', id);
        return {
          setTrashed(trashed) {
            record('trashFile', id, trashed);
            return this;
          },
        };
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: key => config.properties?.[key] ?? (key === 'M1_SPREADSHEET_ID' ? 'fictional-spreadsheet-id-0001' : null),
        setProperty(key, value) { change('setProperty', key); (config.properties ??= {})[key] = value; },
      }),
    },
    verifiedOwnerEmail_: () => (config.activeEmail === owner && config.effectiveEmail === owner ? owner : ''),
    normalizeEmail_: value => typeof value === 'string' ? value.trim().toLowerCase() : '',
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
  });
  loadScripts(context);
  return {
    calls,
    changes,
    context,
    createdSpreadsheets,
    seedMetadata,
    sheets,
    spreadsheet,
    failOn(name, occurrence = 1) {
      failures.set(name, { remaining: occurrence });
    },
    resetEvents() {
      calls.length = 0;
      changes.length = 0;
    },
  };
}

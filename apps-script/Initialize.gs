const M1_SENTINEL_SHEET = 'M1_空白沙盒';
const M1_METADATA_KEY = 'GROWTH_LEDGER_M1_SCHEMA';

// 僅由已確認擁有者身分的選單功能呼叫。
function initializeM1_(spreadsheet) {
  try {
    const lock = LockService.getScriptLock();
    if (!lock || !lock.tryLock(5000)) {
      return { ok: false, code: 'BUSY' };
    }
    try {
      return initializeM1UnderLock_(spreadsheet);
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return { ok: false, code: 'INITIALIZATION_FAILED' };
  }
}

function initializeM1UnderLock_(spreadsheet) {
  const markers = findM1VersionMarkers_(spreadsheet);
  if (markers.length > 1) {
    return { ok: false, code: 'CONFIGURATION', step: 'multiple-markers' };
  }
  const marker = markers[0];
  const version = marker ? marker.getValue() : null;
  if (version === `ready:${M1_SCHEMA_VERSION}`) {
    return findM1Layout_(spreadsheet, 'ready')
      ? { ok: true, code: 'ALREADY_INITIALIZED', tableCount: Object.keys(M1_SCHEMA).length }
      : { ok: false, code: 'CONFIGURATION', step: 'layout-ready' };
  }
  const startingVersion = `initializing:${M1_SCHEMA_VERSION}`;
  if (marker && version !== startingVersion) {
    // M9 重做（2026-12-12）：就地 v1→v2 遷移已刪除，不再對任何既有工作簿
    // 執行。2026-12-12 實測證實舊版遷移會把 money_requests 整列搬移兩欄
    //（wallet_id 吃舊 status、want_need 吃舊 created_at、status 吃舊
    // updated_at 時間戳、created_at 空白），且標記 ready:2 後修復邏輯
    // 永遠不跑。既有 v1 工作簿一律拒絕、不改任何儲存格；要用 v2，
    // 請走全新工作簿拆步流程（runM9FreshStep1Create 起）。
    return { ok: false, code: 'VERSION_MISMATCH' };
  }

  const sheets = findM1Layout_(spreadsheet, marker ? 'initializing' : 'fresh');
  if (!sheets) {
    return { ok: false, code: 'CONFIGURATION',
      step: marker ? 'layout-initializing' : 'layout-fresh' };
  }
  if (!marker) {
    spreadsheet.addDeveloperMetadata(M1_METADATA_KEY, startingVersion);
    SpreadsheetApp.flush();
  }
  const savedMarkers = findM1VersionMarkers_(spreadsheet);
  if (savedMarkers.length !== 1 || savedMarkers[0].getValue() !== startingVersion) {
    return { ok: false, code: 'CONFIGURATION', step: 'marker-save' };
  }

  const definitions = Object.values(M1_SCHEMA);
  for (const definition of definitions) {
    const sheet = sheets.get(definition.name) || spreadsheet.insertSheet(definition.name);
    if (sheet.getLastRow() === 0) {
      const headers = definition.columns.map(({ name }) => name);
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    sheet.setFrozenRows(1);
    applyM1SheetValidation_(sheet, definition);
  }
  SpreadsheetApp.flush();

  if (!findM1Layout_(spreadsheet, 'finalizing')) {
    return { ok: false, code: 'CONFIGURATION', step: 'layout-finalizing' };
  }
  const readyVersion = `ready:${M1_SCHEMA_VERSION}`;
  savedMarkers[0].setValue(readyVersion);
  SpreadsheetApp.flush();
  const readyMarkers = findM1VersionMarkers_(spreadsheet);
  if (readyMarkers.length !== 1 || readyMarkers[0].getValue() !== readyVersion) {
    return { ok: false, code: 'INITIALIZATION_FAILED' };
  }
  return { ok: true, code: 'INITIALIZED', tableCount: definitions.length };
}

function checkM1Schema_(spreadsheet) {
  const markers = findM1VersionMarkers_(spreadsheet);
  if (markers.length > 1) {
    return { ok: false, code: 'CONFIGURATION', step: 'multiple-markers' };
  }
  if (markers.length === 0 || markers[0].getValue() !== `ready:${M1_SCHEMA_VERSION}`) {
    return { ok: false, code: 'VERSION_MISMATCH' };
  }
  return findM1Layout_(spreadsheet, 'ready')
    ? { ok: true, code: 'SCHEMA_READY' }
    : { ok: false, code: 'CONFIGURATION', step: 'layout-ready' };
}

function findM1VersionMarkers_(spreadsheet) {
  return spreadsheet.getDeveloperMetadata().filter(marker => marker.getKey() === M1_METADATA_KEY);
}

function findM1Layout_(spreadsheet, phase) {
  const sheets = new Map(spreadsheet.getSheets().map(sheet => [sheet.getName(), sheet]));
  const sentinel = sheets.get(M1_SENTINEL_SHEET);
  if (!sentinel || sentinel.getLastRow() !== 0 || sentinel.getLastColumn() !== 0) {
    return null;
  }
  if (phase === 'fresh') {
    return sheets.size === 1 ? sheets : null;
  }

  const definitions = new Map(Object.values(M1_SCHEMA).map(definition => [definition.name, definition]));
  const expenseSheet = phase === 'ready' && sheets.get(M1_EXPENSE_DETAILS.name);
  if (phase !== 'initializing' && sheets.size !== definitions.size + 1 + Number(!!expenseSheet)) {
    return null;
  }
  for (const [name, sheet] of sheets) {
    if (name === M1_SENTINEL_SHEET) {
      continue;
    }
    if (sheet === expenseSheet) {
      if (sheet.getLastRow() > 0 && !matchesM1Headers_(sheet, M1_EXPENSE_DETAILS.columns)) {
        return null;
      }
      continue;
    }
    const definition = definitions.get(name);
    if (!definition) {
      return null;
    }
    if (phase === 'finalizing' && sheet.getLastRow() !== 1) {
      return null;
    }
    if (phase === 'initializing') {
      const lastRow = sheet.getLastRow();
      if (lastRow > 1) {
        return null;
      }
      if (lastRow === 0 && sheet.getLastColumn() === 0) {
        continue;
      }
    }
    if (!matchesM1Headers_(sheet, definition.columns)) {
      return null;
    }
  }
  return sheets;
}

// 搭配同一個寫入鎖使用。表頭最後寫，讓初始化中斷後可以重試。
function ensureM1ExpenseSheet_(spreadsheet) {
  const definition = M1_EXPENSE_DETAILS;
  const sheet = spreadsheet.getSheetByName(definition.name) || spreadsheet.insertSheet(definition.name);
  if (sheet.getLastRow() === 0 && sheet.getLastColumn() === 0) {
    sheet.setFrozenRows(1);
    applyM1SheetValidation_(sheet, definition);
    const headers = definition.columns.map(column => column.name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return matchesM1Headers_(sheet, definition.columns);
}

function matchesM1Headers_(sheet, columns) {
  if (sheet.getLastColumn() !== columns.length) {
    return false;
  }
  const range = sheet.getRange(1, 1, 1, columns.length);
  const headers = range.getValues()[0];
  return columns.every(({ name }, index) => headers[index] === name) &&
    !range.getFormulas()[0].some(Boolean);
}

const M0_SPREADSHEET_NAME = 'Growth Ledger M0 Sandbox';
const M0_SHEET_NAME = 'M0_虛構驗證';
const M0_MARKER = ['M0_SYNTHETIC_ONLY', 'fixture-v1'];
const M0_PROBE_ROW = ['M0_SYNTHETIC', 'OK'];

function probeSheet_(ownerEmail) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('M0_SPREADSHEET_ID');
    if (!id || !/^[A-Za-z0-9_-]{20,}$/.test(id)) {
      return { ok: false, code: 'CONFIGURATION' };
    }

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) {
      return { ok: false, code: 'BUSY' };
    }
    try {
      const sheet = findProbeSheet_(id, ownerEmail);
      return sheet ? writeAndReadProbe_(sheet) : { ok: false, code: 'CONFIGURATION' };
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return { ok: false, code: 'PROBE_FAILED' };
  }
}

function findProbeSheet_(id, ownerEmail) {
  const spreadsheet = SpreadsheetApp.openById(id);
  const sheetOwner = spreadsheet.getOwner();
  if (!sheetOwner || normalizeEmail_(sheetOwner.getEmail()) !== ownerEmail ||
      spreadsheet.getName() !== M0_SPREADSHEET_NAME) {
    return null;
  }

  const sheets = spreadsheet.getSheets();
  if (sheets.length !== 1) {
    return null;
  }
  const sheet = sheets[0];
  return sheet.getName() === M0_SHEET_NAME && sheet.getLastRow() <= 2 &&
    sheet.getLastColumn() <= 2 ? sheet : null;
}

function writeAndReadProbe_(sheet) {
  const range = sheet.getRange('A1:B2');
  const existingRow = readProbeRow_(range);
  if (!existingRow || (!rowMatches_(existingRow, M0_PROBE_ROW) &&
      !rowMatches_(existingRow, ['', '']))) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  if (rowMatches_(existingRow, ['', ''])) {
    sheet.getRange('A2:B2').setValues([M0_PROBE_ROW]);
    SpreadsheetApp.flush();
    const savedRow = readProbeRow_(range);
    if (!savedRow || !rowMatches_(savedRow, M0_PROBE_ROW)) {
      return { ok: false, code: 'PROBE_FAILED' };
    }
  }
  return { ok: true, code: 'PROBE_OK' };
}

function readProbeRow_(range) {
  if (range.getFormulas().some(row => row.some(formula => formula !== ''))) {
    return null;
  }
  const [marker, row] = range.getValues();
  return rowMatches_(marker, M0_MARKER) ? row : null;
}

function rowMatches_(row, expected) {
  return row.length === expected.length && row.every((value, index) => value === expected[index]);
}

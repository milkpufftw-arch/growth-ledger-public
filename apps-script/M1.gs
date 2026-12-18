const M1_WORKBOOK_NAME = 'Growth Ledger M1 Sandbox';

// M1 入口：僅已驗證的單一擁有者可呼叫，不接受用戶端參數。
// 機構多人與孩子獨立登入維持關閉（M5 前不開放）。
function initializeM1Sandbox() {
  const ownerEmail = arguments.length === 0 ? verifiedOwnerEmail_() : '';
  if (!ownerEmail) {
    return { ok: false, code: 'DENIED' };
  }
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  const spreadsheet = openOrCreateM1Spreadsheet_(ownerEmail);
  return spreadsheet
    ? initializeM1_(spreadsheet)
    : { ok: false, code: 'CONFIGURATION', step: 'no-workbook' };
}

function runM1SandboxCheck() {
  const ownerEmail = arguments.length === 0 ? verifiedOwnerEmail_() : '';
  if (!ownerEmail) {
    return { ok: false, code: 'DENIED' };
  }
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  const spreadsheet = openM1Spreadsheet_(ownerEmail);
  return spreadsheet
    ? runM1FixtureCheck_(spreadsheet)
    : { ok: false, code: 'CONFIGURATION', step: 'no-workbook' };
}

function openM1Spreadsheet_(ownerEmail) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('M1_SPREADSHEET_ID');
    if (!id || !/^[A-Za-z0-9_-]{20,}$/.test(id)) {
      return null;
    }
    const spreadsheet = SpreadsheetApp.openById(id);
    const owner = spreadsheet.getOwner();
    if (spreadsheet.getName() !== M1_WORKBOOK_NAME || !owner ||
        normalizeEmail_(owner.getEmail()) !== ownerEmail) {
      return null;
    }
    return spreadsheet;
  } catch (error) {
    return null;
  }
}

function openOrCreateM1Spreadsheet_(ownerEmail) {
  const existingId = PropertiesService.getScriptProperties()
    .getProperty('M1_SPREADSHEET_ID');
  if (existingId) {
    return openM1Spreadsheet_(ownerEmail);
  }
  try {
    const spreadsheet = SpreadsheetApp.create(M1_WORKBOOK_NAME);
    const sheets = spreadsheet.getSheets();
    if (sheets.length !== 1) {
      return null;
    }
    sheets[0].setName(M1_SENTINEL_SHEET);
    PropertiesService.getScriptProperties()
      .setProperty('M1_SPREADSHEET_ID', spreadsheet.getId());
    SpreadsheetApp.flush();
    return openM1Spreadsheet_(ownerEmail);
  } catch (error) {
    return null;
  }
}

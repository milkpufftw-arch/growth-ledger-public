// M6 安裝、備份、更新與故障復原。
// 原則：單位自有帳號與資料；開發者不持有 token 或資料；
// 更新必須經單位核准且先有驗證通過的備份；還原只進全新空工作簿，
// 驗證一致後才切換指標，舊工作簿保留作 rollback；未知版本一律拒絕。
// 機構多人與孩子獨立登入維持關閉（M5 未開放）。
const M6_APP_VERSION = '0.6.0';
const M6_BACKUP_FORMAT = 'growth-ledger-backup';
const M6_BACKUP_FORMAT_VERSION = 1;
const M6_RESTORE_WORKBOOK_NAME = 'Growth Ledger M6 Restore Sandbox';
const M6_RESTORE_ID_PROPERTY = 'M6_RESTORE_SPREADSHEET_ID';
const M6_RESTORE_CHECKSUM_PROPERTY = 'M6_RESTORE_CHECKSUM';

// 唯一公開入口：僅已驗證單一擁有者、不接受參數、虛構沙盒。
// 流程：匯出 M4 沙盒 → 校驗備份 → 還原到全新空工作簿 →
// 還原後匯出比對 checksum 一致才切換指標。重跑且內容未變時直接驗證既有還原。
function runM6SandboxCheck() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const ctx = m4Context_();
    if (!ctx.ok) return ctx;
    // 不在此持有 script lock：還原初始化本身會取鎖，巢狀取得可能逾時。
    const exported = exportM6Backup_(ctx.spreadsheet, new Date().toISOString());
    if (!exported.ok) return exported;
    const verified = verifyM6Backup_(exported.backup);
    if (!verified.ok) return verified;
    const update = planM6Update_({
      currentSchemaVersion: M1_SCHEMA_VERSION,
      targetSchemaVersion: M1_SCHEMA_VERSION,
      unitApproved: true,
      backupVerified: true
    });
    if (!update.ok) return update;
    const restored = restoreM6Sandbox_(verifiedOwnerEmail_(), exported.backup);
    if (!restored.ok) return restored;
    return { ok: true, code: 'M6_VERIFIED', appVersion: M6_APP_VERSION,
      schemaVersion: M1_SCHEMA_VERSION, tableCount: verified.tableCount,
      recordCount: verified.recordCount, checksum: exported.backup.checksum };
  } catch (e) { return { ok: false, code: 'M6_FAILED' }; }
}

function getM6InstallStatus_(spreadsheet) {
  const schema = checkM1Schema_(spreadsheet);
  if (!schema.ok) return schema;
  let recordCount = 0;
  const expenseSheet = spreadsheet.getSheetByName(M1_EXPENSE_DETAILS.name);
  const definitions = m6BackupDefinitions_(expenseSheet && expenseSheet.getLastRow() > 0);
  for (const [, definition] of definitions) {
    const sheet = spreadsheet.getSheetByName(definition.name);
    if (!sheet) return { ok: false, code: 'CONFIGURATION' };
    recordCount += Math.max(0, sheet.getLastRow() - 1);
  }
  return { ok: true, code: 'INSTALLED', appVersion: M6_APP_VERSION,
    schemaVersion: M1_SCHEMA_VERSION, tableCount: definitions.length,
    recordCount, multiUserEnabled: false, childIndependentLoginEnabled: false };
}

// 匯出全部表。只讀取，不寫入；公式或無效紀錄一律拒絕匯出。
function m6BackupDefinitions_(includeExpenseDetails) {
  const definitions = Object.entries(M1_SCHEMA);
  if (includeExpenseDetails) definitions.push(['expense_details', M1_EXPENSE_DETAILS]);
  return definitions;
}

function exportM6Backup_(spreadsheet, exportedAt) {
  const schema = checkM1Schema_(spreadsheet);
  if (!schema.ok) return schema;
  const tables = {};
  const counts = {};
  const expenseSheet = spreadsheet.getSheetByName(M1_EXPENSE_DETAILS.name);
  for (const [key, definition] of m6BackupDefinitions_(expenseSheet && expenseSheet.getLastRow() > 1)) {
    const target = resolveM1Table_(spreadsheet, key);
    if (!target) return { ok: false, code: 'CONFIGURATION' };
    const rowCount = target.sheet.getLastRow() - 1;
    let records = [];
    if (rowCount > 0) {
      const range = target.sheet.getRange(2, 1, rowCount, definition.columns.length);
      if (range.getFormulas().some(row => row.some(Boolean))) {
        return { ok: false, code: 'CONFIGURATION' };
      }
      records = range.getValues().map(values =>
        Object.fromEntries(definition.columns.map((c, i) => [c.name, values[i]])));
    }
    tables[key] = records;
    counts[key] = records.length;
  }
  const backup = { format: M6_BACKUP_FORMAT, formatVersion: M6_BACKUP_FORMAT_VERSION,
    appVersion: M6_APP_VERSION, schemaVersion: M1_SCHEMA_VERSION,
    exportedAt: typeof exportedAt === 'string' ? exportedAt : '',
    tables, counts, checksum: '' };
  backup.checksum = m6BackupChecksum_(backup);
  const verified = verifyM6Backup_(backup);
  return verified.ok ? { ok: true, code: 'EXPORTED', backup } : verified;
}

function m6CanonicalBackup_(backup) {
  const tables = {};
  for (const [key, definition] of m6BackupDefinitions_(backup.tables?.expense_details?.length > 0)) {
    const records = (backup.tables && backup.tables[key]) || [];
    tables[key] = records.slice()
      .sort((a, b) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0)
      .map(record => Object.fromEntries(
        definition.columns.map(c => [c.name, record[c.name] ?? ''])));
  }
  return JSON.stringify({ format: backup.format, formatVersion: backup.formatVersion,
    schemaVersion: backup.schemaVersion, tables });
}
function m6BackupChecksum_(backup) {
  return hashTokenHex_(m6CanonicalBackup_(backup));
}

// 備份驗證：格式、版本、表集合、筆數、每筆紀錄、重複 ID、checksum。
// 任一不符 fail-closed，不做部分還原。
function verifyM6Backup_(backup) {
  const fail = code => ({ ok: false, code });
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) return fail('BACKUP_INVALID');
  const allowed = ['format', 'formatVersion', 'appVersion', 'schemaVersion',
    'exportedAt', 'tables', 'counts', 'checksum'];
  if (Object.keys(backup).some(k => !allowed.includes(k))) return fail('BACKUP_INVALID');
  if (backup.format !== M6_BACKUP_FORMAT ||
      backup.formatVersion !== M6_BACKUP_FORMAT_VERSION) return fail('BACKUP_FORMAT');
  if (backup.schemaVersion !== M1_SCHEMA_VERSION) return fail('VERSION_MISMATCH');
  if (!backup.tables || !backup.counts) return fail('BACKUP_INVALID');
  const keys = m6BackupDefinitions_(backup.tables.expense_details?.length > 0).map(([key]) => key);
  if (Object.keys(backup.tables).length !== keys.length ||
      Object.keys(backup.counts).length !== keys.length ||
      keys.some(k => !Array.isArray(backup.tables[k]) || backup.counts[k] !== backup.tables[k].length)) {
    return fail('BACKUP_INVALID');
  }
  let recordCount = 0;
  for (const key of keys) {
    const ids = new Set();
    for (const record of backup.tables[key]) {
      if (!validateM1Record_(key, record) || ids.has(record.id)) return fail('BACKUP_INVALID');
      ids.add(record.id);
      recordCount++;
    }
  }
  if (typeof backup.checksum !== 'string' ||
      !constantTimeEqual_(backup.checksum, m6BackupChecksum_(backup))) {
    return fail('BACKUP_CHECKSUM');
  }
  return { ok: true, code: 'BACKUP_VERIFIED', tableCount: keys.length, recordCount };
}

// 更新計畫：單位核准 + 備份驗證是前置條件；降版與未知未來版本拒絕。
function planM6Update_(input) {
  if (!input || typeof input !== 'object') return { ok: false, code: 'INVALID' };
  const { currentSchemaVersion, targetSchemaVersion, unitApproved, backupVerified } = input;
  if (!Number.isSafeInteger(currentSchemaVersion) ||
      !Number.isSafeInteger(targetSchemaVersion)) return { ok: false, code: 'INVALID' };
  if (unitApproved !== true) return { ok: false, code: 'APPROVAL_REQUIRED' };
  if (backupVerified !== true) return { ok: false, code: 'BACKUP_REQUIRED' };
  if (targetSchemaVersion < currentSchemaVersion) return { ok: false, code: 'DOWNGRADE_DENIED' };
  if (currentSchemaVersion !== M1_SCHEMA_VERSION ||
      targetSchemaVersion !== M1_SCHEMA_VERSION) {
    return { ok: false, code: 'MIGRATION_UNAVAILABLE' };
  }
  return { ok: true, code: 'UP_TO_DATE', appVersion: M6_APP_VERSION,
    schemaVersion: M1_SCHEMA_VERSION };
}

// 遷移執行（目前僅 schema v2 → v2 無操作）：先驗備份與計畫，再確認結構。
// 未來版本遷移必須在此註冊逐步遷移並保留 rollback 工作簿，未註冊一律拒絕。
function applyM6Migration_(spreadsheet, input) {
  const verified = verifyM6Backup_(input && input.backup);
  if (!verified.ok) return verified;
  const plan = planM6Update_({ currentSchemaVersion: input.currentSchemaVersion,
    targetSchemaVersion: input.targetSchemaVersion,
    unitApproved: input.unitApproved, backupVerified: true });
  if (!plan.ok) return plan;
  const schema = checkM1Schema_(spreadsheet);
  return schema.ok ? { ok: true, code: 'MIGRATED', schemaVersion: M1_SCHEMA_VERSION } : schema;
}

// 還原到已初始化且全空的目標工作簿。全部驗證在寫入前完成；
// 每張表一次批次寫入。失敗時目標不被切換為正式指標（rollback = 保留舊簿）。
function restoreM6Backup_(target, backup) {
  const verified = verifyM6Backup_(backup);
  if (!verified.ok) return verified;
  const schema = checkM1Schema_(target);
  if (!schema.ok) return schema;
  const existingExpenseSheet = target.getSheetByName(M1_EXPENSE_DETAILS.name);
  if (existingExpenseSheet && existingExpenseSheet.getLastRow() > 1) {
    return { ok: false, code: 'RESTORE_TARGET_NOT_EMPTY' };
  }
  const targets = {};
  for (const key of Object.keys(M1_SCHEMA)) {
    const resolved = resolveM1Table_(target, key);
    if (!resolved) return { ok: false, code: 'CONFIGURATION' };
    if (resolved.sheet.getLastRow() > 1) {
      return { ok: false, code: 'RESTORE_TARGET_NOT_EMPTY' };
    }
    targets[key] = resolved;
  }
  const includeExpenseDetails = !!backup.tables.expense_details;
  if (includeExpenseDetails) {
    if (!ensureM1ExpenseSheet_(target)) return { ok: false, code: 'CONFIGURATION' };
    targets.expense_details = resolveM1Table_(target, 'expense_details');
  }
  for (const [key, definition] of m6BackupDefinitions_(includeExpenseDetails)) {
    const records = backup.tables[key];
    if (!records.length) continue;
    const values = records.map(record =>
      definition.columns.map(c => record[c.name] ?? ''));
    targets[key].sheet.getRange(2, 1, values.length, definition.columns.length)
      .setValues(values);
  }
  SpreadsheetApp.flush();
  const reExported = exportM6Backup_(target, backup.exportedAt);
  if (!reExported.ok) return { ok: false, code: 'RESTORE_VERIFY_FAILED' };
  if (!constantTimeEqual_(reExported.backup.checksum, backup.checksum)) {
    return { ok: false, code: 'RESTORE_VERIFY_FAILED' };
  }
  return { ok: true, code: 'RESTORED', recordCount: verified.recordCount,
    checksum: backup.checksum };
}

function restoreM6Sandbox_(ownerEmail, backup) {
  const properties = PropertiesService.getScriptProperties();
  const existingId = properties.getProperty(M6_RESTORE_ID_PROPERTY);
  if (existingId &&
      properties.getProperty(M6_RESTORE_CHECKSUM_PROPERTY) === backup.checksum) {
    const existing = openM6RestoreSpreadsheet_(ownerEmail, existingId);
    if (!existing) return { ok: false, code: 'CONFIGURATION' };
    const reExported = exportM6Backup_(existing, backup.exportedAt);
    return reExported.ok &&
      constantTimeEqual_(reExported.backup.checksum, backup.checksum)
      ? { ok: true, code: 'ALREADY_RESTORED' }
      : { ok: false, code: 'RESTORE_VERIFY_FAILED' };
  }
  // 內容已變或首次：建立全新還原工作簿，驗證通過才切換指標；舊簿保留。
  let target;
  try {
    target = SpreadsheetApp.create(M6_RESTORE_WORKBOOK_NAME);
    if (target.getSheets().length !== 1) return { ok: false, code: 'CONFIGURATION' };
    target.getSheets()[0].setName(M1_SENTINEL_SHEET);
  } catch (e) { return { ok: false, code: 'M6_FAILED' }; }
  const initialized = initializeM1_(target);
  if (!initialized.ok) return initialized;
  const restored = restoreM6Backup_(target, backup);
  if (!restored.ok) return restored;
  properties.setProperty(M6_RESTORE_ID_PROPERTY, target.getId());
  properties.setProperty(M6_RESTORE_CHECKSUM_PROPERTY, backup.checksum);
  SpreadsheetApp.flush();
  return restored;
}
function openM6RestoreSpreadsheet_(ownerEmail, id) {
  try {
    if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) return null;
    const ss = SpreadsheetApp.openById(id);
    const owner = ss.getOwner();
    return ss.getName() === M6_RESTORE_WORKBOOK_NAME && owner &&
      normalizeEmail_(owner.getEmail()) === ownerEmail ? ss : null;
  } catch (e) { return null; }
}

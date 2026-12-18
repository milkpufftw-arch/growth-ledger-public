const M1_FIXTURE_CHILD = Object.freeze({
  id: '00000000-0000-4000-8000-000000000001',
  display_name: '虛構兒少甲',
  status: 'active',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z'
});

// The editor entry point checks ownership before this function is called.
function runM1FixtureCheck_(spreadsheet) {
  try {
    const lock = LockService.getScriptLock();
    if (!lock || !lock.tryLock(5000)) {
      return { ok: false, code: 'BUSY' };
    }
    try {
      const ready = checkM1Schema_(spreadsheet);
      if (!ready.ok) {
        return ready;
      }
      const unexpectedRows = Object.entries(M1_SCHEMA).some(([key, table]) => {
        const lastRow = spreadsheet.getSheetByName(table.name).getLastRow();
        return lastRow > (key === 'children' ? 2 : 1);
      });
      if (unexpectedRows) {
        return { ok: false, code: 'CONFIGURATION' };
      }
      let written = false;
      const children = spreadsheet.getSheetByName(M1_SCHEMA.children.name);
      if (children.getLastRow() === 1) {
        const append = appendM1Record_(spreadsheet, 'children', M1_FIXTURE_CHILD);
        if (!append.ok) {
          return { ok: false, code: 'FIXTURE_FAILED' };
        }
        written = append.code === 'INSERTED';
        SpreadsheetApp.flush();
      }
      const found = readM1Record_(spreadsheet, 'children', M1_FIXTURE_CHILD.id);
      if (found.ok && m1RecordMatches_('children', found.record, M1_FIXTURE_CHILD)) {
        return { ok: true, code: 'FIXTURE_VERIFIED', written };
      }
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    // Service errors can include private document details.
  }
  return { ok: false, code: 'FIXTURE_FAILED' };
}

function readM1Record_(spreadsheet, tableKey, id) {
  if (typeof id !== 'string' || !new RegExp(M1_UUID_PATTERN).test(id)) {
    return { ok: false, code: 'INVALID_RECORD' };
  }
  const target = resolveM1Table_(spreadsheet, tableKey);
  if (!target) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const { sheet, columns } = target;
  const rowCount = sheet.getLastRow() - 1;
  let row = 0;
  if (rowCount > 0) {
    const ids = sheet.getRange(2, 1, rowCount, 1).getValues();
    for (let index = 0; index < ids.length; index++) {
      const storedId = ids[index][0];
      if (typeof storedId === 'string' && storedId.toLowerCase() === id) {
        if (row) {
          return { ok: false, code: 'CONFIGURATION' };
        }
        row = index + 2;
      }
    }
  }
  if (!row) {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const range = sheet.getRange(row, 1, 1, columns.length);
  if (range.getFormulas()[0].some(Boolean)) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const values = range.getValues()[0];
  const record = Object.fromEntries(columns.map((column, index) =>
    [column.name, m1NormalizeCellValue_(column, values[index])]));
  return validateM1Record_(tableKey, record)
    ? { ok: true, code: 'FOUND', record }
    : { ok: false, code: 'CONFIGURATION' };
}

// The caller holds the document lock for the lookup and append.
function appendM1Record_(spreadsheet, tableKey, record) {
  if (!validateM1Record_(tableKey, record)) {
    return { ok: false, code: 'INVALID_RECORD' };
  }
  const previous = readM1Record_(spreadsheet, tableKey, record.id);
  if (previous.ok) {
    return m1RecordMatches_(tableKey, previous.record, record)
      ? { ok: true, code: 'ALREADY_PRESENT' }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (previous.code !== 'NOT_FOUND') {
    return previous;
  }
  const target = resolveM1Table_(spreadsheet, tableKey);
  if (!target) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const { sheet, columns } = target;
  const row = sheet.getLastRow() + 1;
  if (row > sheet.getMaxRows()) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const values = columns.map(column => record[column.name] ?? '');
  sheet.getRange(row, 1, 1, columns.length).setValues([values]);
  return { ok: true, code: 'INSERTED' };
}

function resolveM1Table_(spreadsheet, tableKey) {
  const definition = typeof tableKey === 'string' && m1TableDefinition_(tableKey);
  if (!definition) return null;
  const { name, columns } = definition;
  const sheet = spreadsheet.getSheetByName(name);
  return sheet && matchesM1Headers_(sheet, columns) ? { sheet, columns } : null;
}

function m1RecordMatches_(tableKey, stored, expected) {
  return m1TableDefinition_(tableKey).columns.every(({ name }) => (stored[name] ?? '') === (expected[name] ?? ''));
}

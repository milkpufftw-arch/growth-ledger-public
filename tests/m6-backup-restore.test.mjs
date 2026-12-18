import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInContext } from 'node:vm';
import { createTemplateHarness } from './helpers/m1-sheets.mjs';

const dir = new URL('../apps-script/', import.meta.url);
function loadM6(harness) {
  for (const f of ['Auth.gs', 'Session.gs', 'M6.gs']) {
    runInContext(readFileSync(new URL(f, dir), 'utf8'), harness.context, { filename: f });
  }
  return harness.context;
}
function seededSource() {
  const h = createTemplateHarness();
  const ctx = loadM6(h);
  assert.equal(ctx.initializeM1_(h.spreadsheet).ok, true);
  const child = { id: '00000000-0000-4000-8000-000000000601', display_name: '虛構兒少甲',
    status: 'active', created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z' };
  assert.equal(ctx.appendM1Record_(h.spreadsheet, 'children', child).ok, true);
  return { h, ctx };
}
function emptyTarget() {
  const h = createTemplateHarness();
  const ctx = loadM6(h);
  assert.equal(ctx.initializeM1_(h.spreadsheet).ok, true);
  return { h, ctx };
}

test('M6 匯出：23 張表、筆數與 checksum 驗證通過', () => {
  const { h, ctx } = seededSource();
  const out = ctx.exportM6Backup_(h.spreadsheet, '2026-01-02T00:00:00.000Z');
  assert.equal(out.ok, true);
  assert.equal(Object.keys(out.backup.tables).length, 23);
  assert.equal(out.backup.counts.children, 1);
  assert.match(out.backup.checksum, /^[0-9a-f]{64}$/);
  const v = ctx.verifyM6Backup_(out.backup);
  assert.equal(v.ok, true); assert.equal(v.recordCount, 1);
  const status = ctx.getM6InstallStatus_(h.spreadsheet);
  assert.equal(status.ok, true);
  assert.equal(status.multiUserEnabled, false);
  assert.equal(status.childIndependentLoginEnabled, false);
});

test('M6 還原：進全新空工作簿後匯出 checksum 一致', () => {
  const src = seededSource();
  const backup = src.ctx.exportM6Backup_(src.h.spreadsheet, '2026-01-02T00:00:00.000Z').backup;
  const dst = emptyTarget();
  const r = dst.ctx.restoreM6Backup_(dst.h.spreadsheet, backup);
  assert.equal(r.ok, true); assert.equal(r.code, 'RESTORED');
  const again = dst.ctx.exportM6Backup_(dst.h.spreadsheet, '2026-01-03T00:00:00.000Z');
  assert.equal(again.backup.checksum, backup.checksum);
});

test('M6 備份還原：支出明細納入筆數與驗證碼', () => {
  const { h, ctx } = seededSource();
  const childId = '00000000-0000-4000-8000-000000000601';
  const id = '00000000-0000-4000-8000-000000000602';
  const timestamp = '2026-01-01T00:00:00.000Z';
  assert.equal(ctx.appendM1Record_(h.spreadsheet, 'money_requests', {
    id, child_id: childId, account_id: childId, submitted_by_type: 'adult', submitted_by_id: childId,
    direction: 'debit', amount_minor: 1000, want_need: 'need', status: 'pending',
    created_at: timestamp, updated_at: timestamp
  }).ok, true);
  assert.equal(ctx.ensureM1ExpenseSheet_(h.spreadsheet), true);
  assert.equal(ctx.appendM1Record_(h.spreadsheet, 'expense_details', {
    id, child_id: childId, category: 'school', description: '筆記本', created_at: timestamp
  }).ok, true);
  const { backup } = ctx.exportM6Backup_(h.spreadsheet, timestamp);
  assert.equal(backup.counts.expense_details, 1);
  assert.equal(ctx.verifyM6Backup_(backup).tableCount, 24);
  const altered = structuredClone(backup);
  altered.tables.expense_details[0].description = '文具';
  assert.equal(ctx.verifyM6Backup_(altered).code, 'BACKUP_CHECKSUM');
  const target = emptyTarget();
  assert.equal(target.ctx.restoreM6Backup_(target.h.spreadsheet, backup).ok, true);
  assert.equal(target.ctx.readM1Record_(target.h.spreadsheet, 'expense_details', id).record.description, '筆記本');
  assert.equal(target.ctx.exportM6Backup_(target.h.spreadsheet, timestamp).backup.checksum, backup.checksum);
});

test('M6 還原拒絕：目標非空、checksum 竄改、未知 schema、重複 ID', () => {
  const src = seededSource();
  const backup = src.ctx.exportM6Backup_(src.h.spreadsheet, '2026-01-02T00:00:00.000Z').backup;
  // 目標非空（來源本身）
  assert.equal(src.ctx.restoreM6Backup_(src.h.spreadsheet, backup).code,
    'RESTORE_TARGET_NOT_EMPTY');
  const dst = emptyTarget();
  const tampered = structuredClone(backup);
  tampered.tables.children[0].display_name = '竄改名稱';
  assert.equal(dst.ctx.restoreM6Backup_(dst.h.spreadsheet, tampered).code, 'BACKUP_CHECKSUM');
  const future = structuredClone(backup); future.schemaVersion = 99;
  assert.equal(dst.ctx.verifyM6Backup_(future).code, 'VERSION_MISMATCH');
  const dup = structuredClone(backup);
  dup.tables.children.push({ ...dup.tables.children[0] });
  dup.counts.children = 2;
  dup.checksum = dst.ctx.m6BackupChecksum_(dup);
  assert.equal(dst.ctx.verifyM6Backup_(dup).code, 'BACKUP_INVALID');
  const extra = structuredClone(backup); extra.tables.unknown_table = [];
  assert.equal(dst.ctx.verifyM6Backup_(extra).ok, false);
});

test('M6 更新：需單位核准與備份；降版與未來版本拒絕', () => {
  const { ctx } = seededSource();
  const base = { currentSchemaVersion: 2, targetSchemaVersion: 2,
    unitApproved: true, backupVerified: true };
  assert.equal(ctx.planM6Update_(base).code, 'UP_TO_DATE');
  assert.equal(ctx.planM6Update_({ ...base, unitApproved: false }).code, 'APPROVAL_REQUIRED');
  assert.equal(ctx.planM6Update_({ ...base, backupVerified: false }).code, 'BACKUP_REQUIRED');
  assert.equal(ctx.planM6Update_({ ...base, currentSchemaVersion: 3 }).code, 'DOWNGRADE_DENIED');
  assert.equal(ctx.planM6Update_({ ...base, targetSchemaVersion: 3 }).code, 'MIGRATION_UNAVAILABLE');
});

test('M6 遷移：備份未驗證或未核准不執行；v2→v2 通過', () => {
  const { h, ctx } = seededSource();
  const backup = ctx.exportM6Backup_(h.spreadsheet, '2026-01-02T00:00:00.000Z').backup;
  const input = { backup, currentSchemaVersion: 2, targetSchemaVersion: 2, unitApproved: true };
  assert.equal(ctx.applyM6Migration_(h.spreadsheet, input).code, 'MIGRATED');
  assert.equal(ctx.applyM6Migration_(h.spreadsheet, { ...input, unitApproved: false }).code,
    'APPROVAL_REQUIRED');
  const bad = structuredClone(backup); bad.checksum = '0'.repeat(64);
  assert.equal(ctx.applyM6Migration_(h.spreadsheet, { ...input, backup: bad }).code,
    'BACKUP_CHECKSUM');
});

test('M6 入口：未驗證擁有者或帶參數一律拒絕', () => {
  const h = createTemplateHarness({ activeEmail: 'other@example.invalid' });
  const ctx = loadM6(h);
  assert.equal(ctx.runM6SandboxCheck().code, 'DENIED');
  const ok = seededSource();
  assert.equal(ok.ctx.runM6SandboxCheck('x').code, 'DENIED');
});

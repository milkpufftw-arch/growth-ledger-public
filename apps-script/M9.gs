// M9 三個錢包＋想要／必要：隨身錢包、夢想倉庫、生錢金庫、錢包轉帳、
// 金庫利息（提醒核准、不自動結算）、任務金錢／點數獎勵、零用金指定錢包、
// 夢想清單一目標一倉庫。種子直接以 v2 版面寫入隨身錢包；
// 就地 v1→v2 遷移、遷移修復與單次復原已在 M9 重做（2026-12-12）刪除。
// 僅單一已驗證擁有者模式；機構多人與孩子獨立登入維持關閉（M5 預設關閉）。
// 所有核心函式為內部函式，不接受 client 提交的 role / user_id；
// actor 由伺服器端組裝，並經 authorize_ 檢查角色與孩子範圍。
// 金額一律整數最小單位（新臺幣分），流水只追加、不修改、不刪除，
// 轉帳與利息皆以 request_id 防重，重放回傳 DUPLICATE。

const M9_TIME = '2026-01-01T00:00:00.000Z';
const M9_FIXTURE = Object.freeze({
  transferId: '00000000-0000-4000-8000-000000000901',
  transferBackId: '00000000-0000-4000-8000-000000000902',
  transferRequestId: '00000000-0000-4000-8000-000000000903',
  transferBackRequestId: '00000000-0000-4000-8000-000000000904',
  interestRuleId: '00000000-0000-4000-8000-000000000905',
  interestRequestId: '00000000-0000-4000-8000-000000000906',
  transferAmountMinor: 1000,
  interestAmountMinor: 500
});

// 唯一公開入口：不接受參數，僅已驗證的單一擁有者可呼叫。
// 在 M4 沙盒上做一次冪等的 M9 煙囪驗證：錢包不變量、轉帳來回淨零、
// 利息到期提醒與核准發放、孩子隔離。虛構資料 only。
function runM9SandboxCheck() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const ctx = m4Context_();
    if (!ctx.ok) return ctx;
    return runM9SandboxCheckOn_(ctx.spreadsheet, ctx.actor);
  } catch (error) {
    return { ok: false, code: 'M9_FAILED' };
  }
}

// 對指定工作簿跑 M9 煙囪驗證（復原流程共用：先在全新工作簿驗過才切換指標）。
function runM9SandboxCheckOn_(ss, actor) {
  try {
    const lock = LockService.getScriptLock();
    if (!lock || !lock.tryLock(5000)) return { ok: false, code: 'BUSY' };
    try {
      const child = M4_SEED.children[0];
      const before = m4State_(ss, actor, { mode: 'adult' });
      if (!before.ok) return before;
      const beforeChild = before.children[0];
      if (!beforeChild.wallets || beforeChild.wallets.pocket === undefined ||
          beforeChild.wallets.vault === undefined) {
        return { ok: false, code: 'M9_FAILED' };
      }
      if (beforeChild.totalMinor !== beforeChild.wallets.pocket +
          beforeChild.wallets.vault + beforeChild.wallets.dream) {
        return { ok: false, code: 'M9_FAILED' };
      }
      const dream = beforeChild.dreams[0];
      if (!dream) return { ok: false, code: 'M9_FAILED' };
      const f = M9_FIXTURE;
      const steps = [
        () => createTransfer_(ss, actor, { id: f.transferId, childId: child.id,
          fromWalletId: beforeChild.walletIds.pocket, toWalletId: dream.walletId,
          amountMinor: f.transferAmountMinor, now: M9_TIME }),
        () => approveTransfer_(ss, actor, { requestId: f.transferRequestId,
          transferId: f.transferId, now: M9_TIME }),
        // 轉回隨身錢包：淨零，M4 沙盒檢查的口袋餘額不受影響。
        () => createTransfer_(ss, actor, { id: f.transferBackId, childId: child.id,
          fromWalletId: dream.walletId, toWalletId: beforeChild.walletIds.pocket,
          amountMinor: f.transferAmountMinor, now: M9_TIME }),
        () => approveTransfer_(ss, actor, { requestId: f.transferBackRequestId,
          transferId: f.transferBackId, now: M9_TIME }),
        () => createVaultInterestRule_(ss, actor, { id: f.interestRuleId,
          childId: child.id, walletId: beforeChild.walletIds.vault,
          dueAt: '2026-01-02T00:00:00.000Z', amountMinor: f.interestAmountMinor,
          now: M9_TIME })
      ];
      for (const step of steps) {
        const result = step();
        if (!result.ok && result.code !== 'ALREADY_PRESENT' && result.code !== 'DUPLICATE') {
          return { ok: false, code: result.code || 'M9_FAILED' };
        }
      }
      const afterCreate = m4State_(ss, actor, { mode: 'adult' });
      if (!afterCreate.ok) return afterCreate;
      const due = afterCreate.children[0].interestDue || [];
      const ruleDue = due.some(rule => rule.ruleId === f.interestRuleId);
      const rule = readM1Record_(ss, 'vault_interest_rules', f.interestRuleId);
      if (!rule.ok) return rule;
      // 到期只提醒、不自動結算：規則在核准前必須仍是 active。
      if (rule.record.status === 'active' && !ruleDue) {
        return { ok: false, code: 'M9_FAILED' };
      }
      const approved = approveVaultInterest_(ss, actor,
        { requestId: f.interestRequestId, ruleId: f.interestRuleId, now: M9_TIME });
      if (!approved.ok && approved.code !== 'DUPLICATE') return approved;
      const after = m4State_(ss, actor, { mode: 'adult' });
      if (!after.ok) return after;
      const afterChild = after.children[0];
      const childState = m4State_(ss, actor, { mode: 'child', childId: child.id });
      if (!childState.ok) return childState;
      const leaked = JSON.stringify(childState).includes(M4_SEED.children[1].id) ||
        JSON.stringify(childState).includes(M4_SEED.children[1].name);
      // 重跑時利息早已發放（DUPLICATE），總資產不再增加，只驗不再重複入帳。
      const expectedTotal = beforeChild.totalMinor +
        (approved.code === 'APPROVED' ? f.interestAmountMinor : 0);
      if (leaked || afterChild.totalMinor !== expectedTotal ||
          afterChild.wallets.pocket !== beforeChild.wallets.pocket ||
          afterChild.wallets.vault < f.interestAmountMinor ||
          childState.children[0].totalMinor !== afterChild.totalMinor) {
        return { ok: false, code: 'M9_FAILED' };
      }
      return { ok: true, code: 'M9_VERIFIED', totalMinor: afterChild.totalMinor,
        vaultMinor: afterChild.wallets.vault };
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return { ok: false, code: 'M9_FAILED' };
  }
}

// ---- M9 重做：全新工作簿拆步流程（2026-12-12）----
// 舊版 runM9RecoveryCheck 在一次 RPC 裡做建簿＋初始化＋種子＋完整驗證
// ＋切換，上千次 Sheets 呼叫，手機端以「操作失敗，請稍後重試」逾時。
// 重做改為五步，每步都是獨立的公開入口（僅已驗證擁有者、零參數），
// 每步做完才把進度寫進 M9_FRESH_STEP；失敗不寫進度、不切換指標、
// 不覆寫任何既有工作簿；每步都可單獨重跑（冪等）。
// 順序：第 1 步建簿 → 第 2 步初始化 → 第 3 步種子 → 第 4 步驗證 →
// 第 5 步切換指標。指標只在第 5 步、且第 4 步已驗證通過時設定。
// 舊 M8 沙盒部署完全不受影響：本流程跑在獨立的新專案，舊部署的指標
// 仍指回 M6 還原簿；新部署通過手機驗證後，使用者改用新部署網址。
const M9_FRESH_WORKBOOK_NAME = 'Growth Ledger M9 Sandbox';
const M9_FRESH_ID_PROPERTY = 'M9_FRESH_SPREADSHEET_ID';
const M9_FRESH_VERIFIED_PROPERTY = 'M9_FRESH_VERIFIED';
const M9_FRESH_STEP_PROPERTY = 'M9_FRESH_STEP';
const M4_SPREADSHEET_ID_BACKUP_PROPERTY = 'M4_SPREADSHEET_ID_BACKUP';
const M9_FRESH_STEPS_ = ['created', 'initialized', 'seeded', 'verified', 'switched'];

function m9FreshStepIndex_() {
  const step = PropertiesService.getScriptProperties().getProperty(M9_FRESH_STEP_PROPERTY) || '';
  return M9_FRESH_STEPS_.indexOf(step);
}

function m9FreshRequireStep_(minIndex) {
  if (m9FreshStepIndex_() < minIndex) {
    return { ok: false, code: 'STEP_ORDER',
      step: 'need:' + M9_FRESH_STEPS_[minIndex] };
  }
  return { ok: true, code: 'STEP_OK' };
}

function openM9FreshSpreadsheet_(ownerEmail) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty(M9_FRESH_ID_PROPERTY);
    if (!id || !/^[A-Za-z0-9_-]{20,}$/.test(id)) return null;
    const ss = SpreadsheetApp.openById(id);
    const owner = ss.getOwner();
    return ss.getName() === M9_FRESH_WORKBOOK_NAME && owner &&
      normalizeEmail_(owner.getEmail()) === ownerEmail ? ss : null;
  } catch (e) { return null; }
}

function m9FreshActor_() {
  return { id: M4_SEED.adultId, role: 'owner', status: 'active',
    childIds: M4_SEED.children.map(c => c.id) };
}

// 第 1 步：建立全新工作簿（只建簿，不初始化、不種子）。已建過即回
// ALREADY_CREATED，不重建、不覆寫。
function runM9FreshStep1Create() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const ownerEmail = verifiedOwnerEmail_();
    const properties = PropertiesService.getScriptProperties();
    const existingId = properties.getProperty(M9_FRESH_ID_PROPERTY) || '';
    if (existingId) {
      const existing = openM9FreshSpreadsheet_(ownerEmail);
      if (!existing) return { ok: false, code: 'CONFIGURATION', step: 'fresh-open' };
      if (m9FreshStepIndex_() < 0) properties.setProperty(M9_FRESH_STEP_PROPERTY, 'created');
      return { ok: true, code: 'ALREADY_CREATED', freshSpreadsheetId: existing.getId() };
    }
    const ss = SpreadsheetApp.create(M9_FRESH_WORKBOOK_NAME);
    if (!ss || ss.getSheets().length !== 1) return { ok: false, code: 'CONFIGURATION', step: 'fresh-create' };
    ss.getSheets()[0].setName(M1_SENTINEL_SHEET);
    properties.setProperty(M9_FRESH_ID_PROPERTY, ss.getId());
    properties.setProperty(M9_FRESH_STEP_PROPERTY, 'created');
    SpreadsheetApp.flush();
    return { ok: true, code: 'CREATED', freshSpreadsheetId: ss.getId() };
  } catch (error) {
    return { ok: false, code: 'M9_FAILED', step: 'fresh-create' };
  }
}

// 第 2 步：全新工作簿 schema v2 直接初始化（23 張表）。絕不跑遷移：
// 工作簿是全新建立的，只走 initializeM1_ 的 fresh 路徑。
function runM9FreshStep2Init() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const required = m9FreshRequireStep_(0);
    if (!required.ok) return required;
    const ownerEmail = verifiedOwnerEmail_();
    const fresh = openM9FreshSpreadsheet_(ownerEmail);
    if (!fresh) return { ok: false, code: 'CONFIGURATION', step: 'fresh-open' };
    const initialized = initializeM1_(fresh);
    if (!initialized.ok) return { ok: false, code: initialized.code || 'CONFIGURATION', step: 'fresh-init' };
    PropertiesService.getScriptProperties().setProperty(M9_FRESH_STEP_PROPERTY, 'initialized');
    SpreadsheetApp.flush();
    return { ok: true, code: initialized.code === 'ALREADY_INITIALIZED' ? 'ALREADY_INITIALIZED' : 'INITIALIZED',
      tableCount: initialized.tableCount || Object.keys(M1_SCHEMA).length };
  } catch (error) {
    return { ok: false, code: 'M9_FAILED', step: 'fresh-init' };
  }
}

// 第 3 步：種子直接以 v2 版面寫入全新工作簿（見 seedM4_：隨身錢包
// 直接入帳，不經舊帳戶、不搬移）。可重跑，冪等。
function runM9FreshStep3Seed() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const required = m9FreshRequireStep_(1);
    if (!required.ok) return required;
    const ownerEmail = verifiedOwnerEmail_();
    const fresh = openM9FreshSpreadsheet_(ownerEmail);
    if (!fresh) return { ok: false, code: 'CONFIGURATION', step: 'fresh-open' };
    const lock = LockService.getScriptLock();
    if (!lock || !lock.tryLock(5000)) return { ok: false, code: 'BUSY' };
    try {
      const seeded = seedM4_(fresh);
      if (!seeded.ok) return { ok: false, code: seeded.code || 'M4_FAILED', step: 'fresh-seed' };
      SpreadsheetApp.flush();
    } finally { lock.releaseLock(); }
    PropertiesService.getScriptProperties().setProperty(M9_FRESH_STEP_PROPERTY, 'seeded');
    SpreadsheetApp.flush();
    return { ok: true, code: 'SEEDED' };
  } catch (error) {
    return { ok: false, code: 'M9_FAILED', step: 'fresh-seed' };
  }
}

// 第 4 步：在全新工作簿上跑完整 M9 驗證（轉帳來回淨零、利息到期提醒
// 與核准發放、孩子隔離）＋成人總覽讀取。通過才記 verified=true。
function runM9FreshStep4Verify() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const required = m9FreshRequireStep_(2);
    if (!required.ok) return required;
    const ownerEmail = verifiedOwnerEmail_();
    const fresh = openM9FreshSpreadsheet_(ownerEmail);
    if (!fresh) return { ok: false, code: 'CONFIGURATION', step: 'fresh-open' };
    const actor = m9FreshActor_();
    const verified = runM9SandboxCheckOn_(fresh, actor);
    if (!verified.ok) {
      PropertiesService.getScriptProperties().setProperty(M9_FRESH_VERIFIED_PROPERTY, 'false');
      return { ok: false, code: verified.code || 'M9_FAILED', step: 'fresh-verify' };
    }
    const adult = m4State_(fresh, actor, { mode: 'adult' });
    if (!adult.ok) {
      PropertiesService.getScriptProperties().setProperty(M9_FRESH_VERIFIED_PROPERTY, 'false');
      return { ok: false, code: adult.code || 'M4_FAILED', step: 'fresh-verify-state:' + (adult.step || '') };
    }
    const properties = PropertiesService.getScriptProperties();
    properties.setProperty(M9_FRESH_VERIFIED_PROPERTY, 'true');
    properties.setProperty(M9_FRESH_STEP_PROPERTY, 'verified');
    SpreadsheetApp.flush();
    return { ok: true, code: 'M9_VERIFIED', totalMinor: adult.children[0].totalMinor,
      childCount: adult.children.length };
  } catch (error) {
    return { ok: false, code: 'M9_FAILED', step: 'fresh-verify' };
  }
}

// 第 5 步：切換指標——唯一會改 M4_SPREADSHEET_ID 的地方。只在第 4 步
// 已驗證通過時執行；舊指標 ID 存入備份，舊工作簿不刪除、不覆寫。
// 切換後經正常路徑 m4Context_ 重載確認，失敗即還原指標與標記。
function runM9FreshStep5Switch() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const ownerEmail = verifiedOwnerEmail_();
    const properties = PropertiesService.getScriptProperties();
    const freshId = properties.getProperty(M9_FRESH_ID_PROPERTY) || '';
    const currentId = properties.getProperty('M4_SPREADSHEET_ID') || '';
    if (freshId && freshId === currentId &&
        properties.getProperty(M9_FRESH_VERIFIED_PROPERTY) === 'true') {
      return { ok: true, code: 'ALREADY_SWITCHED' };
    }
    if (m9FreshStepIndex_() < M9_FRESH_STEPS_.indexOf('verified') ||
        properties.getProperty(M9_FRESH_VERIFIED_PROPERTY) !== 'true') {
      return { ok: false, code: 'NOT_VERIFIED', step: 'fresh-switch' };
    }
    const fresh = openM9FreshSpreadsheet_(ownerEmail);
    if (!fresh || fresh.getId() !== freshId) {
      return { ok: false, code: 'CONFIGURATION', step: 'fresh-open' };
    }
    const oldMarker = properties.getProperty(M4_SEEDED_PROPERTY) || '';
    properties.setProperty(M4_SPREADSHEET_ID_BACKUP_PROPERTY, currentId);
    properties.setProperty('M4_SPREADSHEET_ID', freshId);
    properties.setProperty(M4_SEEDED_PROPERTY, 'ready:2:' + freshId);
    SpreadsheetApp.flush();
    const reloaded = m4Context_();
    if (!reloaded.ok) {
      properties.setProperty('M4_SPREADSHEET_ID', currentId);
      properties.setProperty(M4_SEEDED_PROPERTY, oldMarker);
      properties.setProperty(M9_FRESH_VERIFIED_PROPERTY, 'false');
      SpreadsheetApp.flush();
      return { ok: false, code: reloaded.code || 'M4_FAILED', step: 'fresh-switch-reload' };
    }
    properties.setProperty(M9_FRESH_STEP_PROPERTY, 'switched');
    SpreadsheetApp.flush();
    return { ok: true, code: 'M9_SWITCHED', freshSpreadsheetId: freshId };
  } catch (error) {
    return { ok: false, code: 'M9_FAILED', step: 'fresh-switch' };
  }
}

// 唯讀：拆步流程目前進度（建簿／初始化／種子／驗證／切換、是否已驗證、
// 指標是否已指向全新工作簿）。不寫資料，供介面顯示與除錯。
function runM9FreshStatus() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  try {
    const properties = PropertiesService.getScriptProperties();
    const currentId = properties.getProperty('M4_SPREADSHEET_ID') || '';
    const freshId = properties.getProperty(M9_FRESH_ID_PROPERTY) || '';
    return { ok: true, code: 'FRESH_STATUS',
      step: properties.getProperty(M9_FRESH_STEP_PROPERTY) || 'not-started',
      verified: properties.getProperty(M9_FRESH_VERIFIED_PROPERTY) === 'true',
      freshSpreadsheetId: freshId,
      currentSpreadsheetId: currentId,
      pointerIsFresh: !!freshId && freshId === currentId };
  } catch (error) {
    return { ok: false, code: 'M9_FAILED', step: 'fresh-status' };
  }
}

// ---- M9 線上診斷（唯讀，僅已驗證擁有者，沙盒除錯用）----
// 不跑 seed、不寫流水、不設標記，只回報：schema 標記、seed 標記、
// initialize 結果、每位孩子的錢包、種子是否直接入帳隨身錢包、隨身錢包餘額。
// 2026-12-12 M9 實測 CONFIGURATION 除錯用；修復確認後可移除。
function runM9Diagnose() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  try {
    const ownerEmail = verifiedOwnerEmail_();
    const ss = openOrCreateM4Spreadsheet_(ownerEmail);
    if (!ss) return { ok: false, code: 'CONFIGURATION', step: 'open' };
    const out = { ok: true, code: 'DIAGNOSED',
      seededMarker: PropertiesService.getScriptProperties().getProperty(M4_SEEDED_PROPERTY) || '' };
    try {
      out.schemaMarkers = findM1VersionMarkers_(ss).map(m => m.getValue());
    } catch (e) { out.schemaMarkers = ['ERROR']; }
    const init = initializeM1_(ss);
    out.initCode = init.code || 'UNKNOWN';
    if (!init.ok) return out;
    // 唯讀狀態探測：m4State_ 失敗時回報 code＋step，不寫任何資料。
    try {
      const actor = { id: M4_SEED.adultId, role: 'owner', status: 'active',
        childIds: M4_SEED.children.map(c => c.id) };
      const state = m4State_(ss, actor, { mode: 'adult' });
      out.adultState = { ok: state.ok, code: state.code || '', step: state.step || '' };
      if (state.ok) {
        out.adultState.children = state.children.map(c => ({
          totalMinor: c.totalMinor, pocket: c.wallets.pocket,
          dream: c.wallets.dream, vault: c.wallets.vault,
          availablePoints: c.availablePoints, reservedPoints: c.reservedPoints }));
      }
      out.tables = {};
      for (const key of Object.keys(M1_SCHEMA)) {
        out.tables[key] = diagnoseM9Table_(ss, key);
      }
    } catch (e) { out.adultState = { ok: false, code: 'M4_FAILED', step: 'diagnose-state' }; }
    out.children = [];
    M4_SEED.children.forEach((child, childIndex) => {
      const row = { childId: child.id, name: child.name };
      try {
        const wallets = readAllM2Records_(ss, 'wallets');
        row.walletsOk = wallets.ok;
        if (wallets.ok) {
          row.pocket = wallets.records.some(w => w.child_id === child.id &&
            w.wallet_type === 'pocket' && w.status === 'active');
          row.vault = wallets.records.some(w => w.child_id === child.id &&
            w.wallet_type === 'vault' && w.status === 'active');
        }
        // M9 重做：種子直接入帳隨身錢包——種子入帳申請（seedM4_ 的 id(1)，
        // 甲 421、乙 431）的流水是否存在、金額是否等於種子金額；
        // 不再檢查遷移借／貸分錄。
        const pocketId = deriveM2Uuid_(child.id, '8');
        const seedMoneyRequestId = '00000000-0000-4000-8000-' +
          String(420 + childIndex * 10 + 1).padStart(12, '0');
        const ledger = readAllM2Records_(ss, 'money_ledger');
        const seedRequestRow = (ledger.ok ? ledger.records : [])
          .find(e => e.money_request_id === seedMoneyRequestId &&
            e.direction === 'credit' && e.wallet_id === pocketId);
        row.seedCreditPresent = !!seedRequestRow;
        row.seedCreditAmount = seedRequestRow ? seedRequestRow.amount_minor : 0;
        if (ledger.ok) {
          row.pocketMinor = walletBalanceFromEntries_(
            ledger.records, child.moneyAccountId, pocketId, true);
        }
      } catch (e) { row.error = 'READ_FAILED'; }
      out.children.push(row);
    });
    return out;
  } catch (error) {
    return { ok: false, code: 'M9_FAILED', step: 'diagnose' };
  }
}

// ---- M9 唯讀逐表診斷：指名第一個壞掉的列與欄位（不寫資料）----
// m4ReadTableOnce_ 只回第一個壞表；這裡逐格檢查並回報 firstBad
// {row, field, type}，例如 {row:3, field:'created_at', type:'object'}，
// 下次失敗截圖即有定位，不必再猜。
function diagnoseM9Table_(ss, tableKey) {
  const def = M1_SCHEMA[tableKey];
  if (!def) return { ok: false, code: 'CONFIGURATION', step: 'no-schema' };
  const sheet = ss.getSheetByName(def.name);
  if (!sheet) return { ok: false, code: 'CONFIGURATION', step: 'missing-sheet' };
  if (sheet.getLastColumn() !== def.columns.length) {
    return { ok: false, code: 'CONFIGURATION',
      step: 'column-count:' + sheet.getLastColumn() };
  }
  const rowCount = sheet.getLastRow() - 1;
  const range = sheet.getRange(1, 1, rowCount + 1, def.columns.length);
  const values = range.getValues();
  const formulas = range.getFormulas();
  for (let i = 0; i < def.columns.length; i++) {
    if (values[0][i] !== def.columns[i].name) {
      return { ok: false, code: 'CONFIGURATION', step: 'header:col' + (i + 1),
        firstBad: { row: 1, field: def.columns[i].name, type: typeof values[0][i],
          value: m1BadValueText_(values[0][i]) } };
    }
  }
  if (formulas.some(row => row.some(Boolean))) {
    return { ok: false, code: 'CONFIGURATION', step: 'formula',
      firstBad: { row: 0, field: '', type: 'formula' } };
  }
  const ids = new Set();
  for (let r = 1; r < values.length; r++) {
    const record = Object.fromEntries(def.columns.map((column, index) =>
      [column.name, m1NormalizeCellValue_(column, values[r][index])]));
    if (ids.has(record.id)) {
      return { ok: false, code: 'CONFIGURATION', step: 'duplicate-id',
        firstBad: { row: r + 1, field: 'id', type: typeof record.id } };
    }
    const badField = def.columns.find(column => {
      const value = record[column.name];
      return !(value === undefined || value === '' ? !column.required
        : validateM1Value_(column, value));
    });
    if (badField) {
      return { ok: false, code: 'CONFIGURATION',
        step: 'row' + (r + 1) + ':' + badField.name + ':' +
          typeof record[badField.name] + ':' + m1BadValueText_(record[badField.name]),
        firstBad: { row: r + 1, field: badField.name,
          type: typeof record[badField.name],
          value: m1BadValueText_(record[badField.name]) } };
    }
    ids.add(record.id);
  }
  return { ok: true, code: 'FOUND', rows: Math.max(0, rowCount) };
}

// 為孩子建立隨身錢包＋生錢金庫（若尚未建立）。夢想倉庫由建立夢想目標時
// 一對一建立，不在這裡建。冪等：已存在即回傳現有錢包。
function ensureWalletsForChild_(spreadsheet, actor, childId, now) {
  if (!authorize_(actor, 'createEntry', childId).ok) return { ok: false, code: 'DENIED' };
  const child = readM1Record_(spreadsheet, 'children', childId);
  if (!child.ok || child.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  const wallets = [];
  for (const [walletType, tag] of [['pocket', '8'], ['vault', '9']]) {
    const id = deriveM2Uuid_(childId, tag);
    const append = appendM1Record_(spreadsheet, 'wallets', {
      id, child_id: childId, wallet_type: walletType, dream_goal_id: '',
      status: 'active', created_at: now, updated_at: now });
    if (!append.ok) return append;
    wallets.push({ id, walletType });
  }
  return { ok: true, code: 'WALLETS_READY', wallets };
}

// 夢想目標＋夢想倉庫一對一建立：一個目標對應一個錢包，進度以該倉庫餘額計算。
function createDreamGoal_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['id', 'childId', 'displayName', 'targetAmountMinor', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const accounts = readAllM2Records_(spreadsheet, 'allowance_accounts');
  if (!accounts.ok) return accounts;
  const account = accounts.records.find(a => a.child_id === input.childId &&
    a.status === 'active');
  if (!account) return { ok: false, code: 'NOT_FOUND' };
  const goal = createSavingsGoal_(spreadsheet, actor, {
    id: input.id, childId: input.childId, accountId: account.id,
    displayName: input.displayName, targetAmountMinor: input.targetAmountMinor,
    now: input.now });
  if (!goal.ok) return goal;
  const walletId = deriveM2Uuid_(input.id, 'a');
  const wallet = appendM1Record_(spreadsheet, 'wallets', {
    id: walletId, child_id: input.childId, wallet_type: 'dream',
    dream_goal_id: input.id, status: 'active',
    created_at: input.now, updated_at: input.now });
  if (!wallet.ok) return wallet;
  return { ok: true, code: goal.code === 'ALREADY_PRESENT' ? 'ALREADY_PRESENT' : 'CREATED',
    goalId: input.id, walletId };
}

// 轉帳申請：孩子申請、成人核准。金額須為正整數，兩個錢包須屬於同一孩子且不同。
function createTransfer_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['id', 'childId', 'fromWalletId', 'toWalletId', 'amountMinor', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  if (input.fromWalletId === input.toWalletId) return { ok: false, code: 'INVALID' };
  for (const walletId of [input.fromWalletId, input.toWalletId]) {
    const wallet = readM1Record_(spreadsheet, 'wallets', walletId);
    if (!wallet.ok) return wallet;
    if (wallet.record.child_id !== input.childId || wallet.record.status !== 'active') {
      return { ok: false, code: 'NOT_FOUND' };
    }
  }
  const existing = readM1Record_(spreadsheet, 'transfers', input.id);
  if (existing.ok) {
    const r = existing.record;
    const same = r.child_id === input.childId && r.from_wallet_id === input.fromWalletId &&
      r.to_wallet_id === input.toWalletId && r.amount_minor === input.amountMinor &&
      r.submitted_by_type === 'adult' && r.submitted_by_id === actor.id;
    return same
      ? { ok: true, code: 'ALREADY_PRESENT', status: r.status }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (existing.code !== 'NOT_FOUND') return existing;
  const append = appendM1Record_(spreadsheet, 'transfers', {
    id: input.id, child_id: input.childId, from_wallet_id: input.fromWalletId,
    to_wallet_id: input.toWalletId, amount_minor: input.amountMinor,
    submitted_by_type: 'adult', submitted_by_id: actor.id, status: 'pending',
    created_at: input.now, updated_at: input.now });
  return append.ok ? { ok: true, code: 'CREATED', status: 'pending' } : append;
}

// 轉帳核准：全部轉帳皆須成人核准（含金庫提前轉出，無其他條件）。
// 以兩筆流水入帳（扣出錢包、加到錢包），總資產不變；request_id 防重。
function approveTransfer_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['requestId', 'transferId', 'now'])) {
    return { ok: false, code: 'INVALID' };
  }
  const found = readM1Record_(spreadsheet, 'transfers', input.transferId);
  if (!found.ok) return found;
  const r = found.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) return { ok: false, code: 'DENIED' };
  // 注意：不可用 deriveM2Uuid_(input.requestId) 再衍生貸方 request_id——
  // deriveM2Uuid_ 會覆寫版本／變體位，鏈式衍生會讓借貸兩筆流水撞 ID。
  // 因此貸方 request_id 改由轉帳 ID 衍生，與借方 request_id 在保留位上不同。
  const creditRequestId = deriveM2Uuid_(r.id, '5');
  const accountId = m9MoneyAccountId_(spreadsheet, r.child_id);
  if (!accountId) return { ok: false, code: 'NOT_FOUND' };
  const account = activeAccountForChild_(spreadsheet, r.child_id, accountId);
  if (!account.ok) return account;
  const priorDebit = findLedgerByRequestId_(spreadsheet, input.requestId);
  if (priorDebit.ok) {
    const e = priorDebit.record;
    const same = e.money_request_id === r.id && e.child_id === r.child_id &&
      e.direction === 'debit' && e.amount_minor === r.amount_minor &&
      e.wallet_id === r.from_wallet_id && !e.reverses_entry_id;
    if (!same) return { ok: false, code: 'RECORD_CONFLICT' };
    const priorCredit = findLedgerByRequestId_(spreadsheet, creditRequestId);
    if (!priorCredit.ok && priorCredit.code !== 'NOT_FOUND') return priorCredit;
    if (priorCredit.ok) {
      const c = priorCredit.record;
      const creditSame = c.money_request_id === r.id && c.child_id === r.child_id &&
        c.direction === 'credit' && c.amount_minor === r.amount_minor &&
        c.wallet_id === r.to_wallet_id && !c.reverses_entry_id;
      if (!creditSame) return { ok: false, code: 'RECORD_CONFLICT' };
    } else {
      const posted = postTransferCredit_(spreadsheet, actor, r, input, creditRequestId, accountId);
      if (!posted.ok) return posted;
    }
    const repaired = finalizeTransfer_(spreadsheet, actor, r, input, 'approved');
    return repaired.ok
      ? { ok: true, code: 'DUPLICATE', entryId: e.id }
      : repaired;
  }
  if (priorDebit.code !== 'NOT_FOUND') return priorDebit;
  if (r.status !== 'pending') return { ok: false, code: 'NOT_PENDING' };
  const balance = m2WalletBalance_(spreadsheet, actor, r.child_id,
    account.record.id, r.from_wallet_id);
  if (!balance.ok) return balance;
  if (balance.balanceMinor < r.amount_minor) return { ok: false, code: 'INSUFFICIENT' };
  const debit = appendM1Record_(spreadsheet, 'money_ledger', {
    id: deriveM2Uuid_(input.requestId, '1'), child_id: r.child_id,
    account_id: account.record.id, money_request_id: r.id,
    request_id: input.requestId, direction: 'debit', amount_minor: r.amount_minor,
    wallet_id: r.from_wallet_id, task_report_id: '', reverses_entry_id: '',
    posted_by_adult_id: actor.id, created_at: input.now });
  if (!debit.ok) return debit;
  const credit = postTransferCredit_(spreadsheet, actor, r, input, creditRequestId, accountId);
  if (!credit.ok) return credit;
  const finalized = finalizeTransfer_(spreadsheet, actor, r, input, 'approved');
  return finalized.ok
    ? { ok: true, code: 'APPROVED', entryId: deriveM2Uuid_(input.requestId, '1') }
    : finalized;
}

function postTransferCredit_(spreadsheet, actor, transfer, input, creditRequestId, accountId) {
  return appendM1Record_(spreadsheet, 'money_ledger', {
    id: deriveM2Uuid_(creditRequestId, '1'), child_id: transfer.child_id,
    account_id: accountId, money_request_id: transfer.id,
    request_id: creditRequestId, direction: 'credit',
    amount_minor: transfer.amount_minor, wallet_id: transfer.to_wallet_id,
    task_report_id: '', reverses_entry_id: '',
    posted_by_adult_id: actor.id, created_at: input.now });
}

function finalizeTransfer_(spreadsheet, actor, transfer, input, decision) {
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(input.requestId, '2'), child_id: transfer.child_id,
    subject_type: 'transfer', subject_id: transfer.id,
    reviewed_by_adult_id: actor.id, decision, created_at: input.now });
  if (!review.ok) return review;
  if (transfer.status === decision) return { ok: true, code: 'ALREADY_FINAL' };
  return updateM2RecordStatus_(spreadsheet, 'transfers', transfer.id, decision, input.now);
}

function rejectTransfer_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['transferId', 'now'])) return { ok: false, code: 'INVALID' };
  const found = readM1Record_(spreadsheet, 'transfers', input.transferId);
  if (!found.ok) return found;
  const r = found.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) return { ok: false, code: 'DENIED' };
  if (r.status === 'rejected') return { ok: true, code: 'DUPLICATE' };
  if (r.status !== 'pending') return { ok: false, code: 'NOT_PENDING' };
  const finalized = finalizeTransfer_(spreadsheet, actor, r,
    { requestId: deriveM2Uuid_(r.id, '3') }, 'rejected');
  return finalized.ok ? { ok: true, code: 'REJECTED' } : finalized;
}

// 金庫利息規則：家長自訂到期日與金額。到期只列入提醒，不自動結算。
function createVaultInterestRule_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['id', 'childId', 'walletId', 'dueAt', 'amountMinor', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const wallet = readM1Record_(spreadsheet, 'wallets', input.walletId);
  if (!wallet.ok) return wallet;
  if (wallet.record.child_id !== input.childId ||
      wallet.record.wallet_type !== 'vault' || wallet.record.status !== 'active') {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const existing = readM1Record_(spreadsheet, 'vault_interest_rules', input.id);
  if (existing.ok) {
    const r = existing.record;
    const same = r.child_id === input.childId && r.wallet_id === input.walletId &&
      r.due_at === input.dueAt && r.amount_minor === input.amountMinor;
    return same
      ? { ok: true, code: 'ALREADY_PRESENT', status: r.status }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (existing.code !== 'NOT_FOUND') return existing;
  const append = appendM1Record_(spreadsheet, 'vault_interest_rules', {
    id: input.id, child_id: input.childId, wallet_id: input.walletId,
    due_at: input.dueAt, amount_minor: input.amountMinor, status: 'active',
    created_at: input.now, updated_at: input.now });
  return append.ok ? { ok: true, code: 'CREATED', status: 'active' } : append;
}

// 利息發放：只在成人核准時入帳。重放回傳 DUPLICATE，不重複發放。
function approveVaultInterest_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['requestId', 'ruleId', 'now'])) {
    return { ok: false, code: 'INVALID' };
  }
  const found = readM1Record_(spreadsheet, 'vault_interest_rules', input.ruleId);
  if (!found.ok) return found;
  const r = found.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) return { ok: false, code: 'DENIED' };
  const prior = findLedgerByRequestId_(spreadsheet, input.requestId);
  if (prior.ok) {
    const e = prior.record;
    const same = e.direction === 'credit' && e.wallet_id === r.wallet_id &&
      e.child_id === r.child_id && e.amount_minor === r.amount_minor &&
      !e.money_request_id && !e.reverses_entry_id;
    if (!same) return { ok: false, code: 'RECORD_CONFLICT' };
    const finalized = finalizeVaultInterest_(spreadsheet, actor, r, input);
    return finalized.ok ? { ok: true, code: 'DUPLICATE', entryId: e.id } : finalized;
  }
  if (prior.code !== 'NOT_FOUND') return prior;
  if (r.status !== 'active') return { ok: false, code: 'NOT_PENDING' };
  const accountId = m9MoneyAccountId_(spreadsheet, r.child_id);
  if (!accountId) return { ok: false, code: 'NOT_FOUND' };
  const account = activeAccountForChild_(spreadsheet, r.child_id, accountId);
  if (!account.ok) return account;
  const entry = {
    id: deriveM2Uuid_(input.requestId, '1'), child_id: r.child_id,
    account_id: account.record.id, money_request_id: '',
    request_id: input.requestId, direction: 'credit', amount_minor: r.amount_minor,
    wallet_id: r.wallet_id, task_report_id: '', reverses_entry_id: '',
    posted_by_adult_id: actor.id, created_at: input.now };
  const append = appendM1Record_(spreadsheet, 'money_ledger', entry);
  if (!append.ok) return append;
  const finalized = finalizeVaultInterest_(spreadsheet, actor, r, input);
  return finalized.ok ? { ok: true, code: 'APPROVED', entryId: entry.id } : finalized;
}

function finalizeVaultInterest_(spreadsheet, actor, rule, input) {
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(input.requestId, '2'), child_id: rule.child_id,
    subject_type: 'vault_interest', subject_id: rule.id,
    reviewed_by_adult_id: actor.id, decision: 'approved', created_at: input.now });
  if (!review.ok) return review;
  if (rule.status === 'issued') return { ok: true, code: 'ALREADY_FINAL' };
  return updateM2RecordStatus_(spreadsheet, 'vault_interest_rules', rule.id, 'issued', input.now);
}

function cancelVaultInterestRule_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['ruleId', 'now'])) return { ok: false, code: 'INVALID' };
  const found = readM1Record_(spreadsheet, 'vault_interest_rules', input.ruleId);
  if (!found.ok) return found;
  const r = found.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) return { ok: false, code: 'DENIED' };
  if (r.status === 'canceled') return { ok: true, code: 'DUPLICATE' };
  if (r.status !== 'active') return { ok: false, code: 'NOT_PENDING' };
  const updated = updateM2RecordStatus_(spreadsheet, 'vault_interest_rules', r.id, 'canceled', input.now);
  return updated.ok ? { ok: true, code: 'CANCELED' } : updated;
}

// 孩子自創任務提案：可提議獎勵類型與金額／點數，待成人核准才成為正式任務。
function createTaskProposal_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['id', 'childId', 'displayName', 'now'],
      ['points', 'rewardType', 'rewardAmountMinor', 'rewardWallet']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const child = readM1Record_(spreadsheet, 'children', input.childId);
  if (!child.ok || child.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  const rewardType = input.rewardType || 'points';
  if (rewardType === 'money') {
    if (!Number.isSafeInteger(input.rewardAmountMinor) || input.rewardAmountMinor < 1 ||
        input.rewardAmountMinor > M1_SHEET_INTEGER_LIMIT) return { ok: false, code: 'INVALID' };
    if (input.rewardWallet && !['pocket', 'dream', 'vault'].includes(input.rewardWallet)) {
      return { ok: false, code: 'INVALID' };
    }
  } else if (!Number.isSafeInteger(input.points) || input.points < 1 ||
      input.points > M1_SHEET_INTEGER_LIMIT) {
    return { ok: false, code: 'INVALID' };
  }
  const existing = readM1Record_(spreadsheet, 'tasks', input.id);
  if (existing.ok) {
    const r = existing.record;
    const same = r.display_name === input.displayName &&
      r.proposed_by_child_id === input.childId && r.status === 'pending';
    return same
      ? { ok: true, code: 'ALREADY_PRESENT', status: r.status }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (existing.code !== 'NOT_FOUND') return existing;
  const append = appendM1Record_(spreadsheet, 'tasks', {
    id: input.id, display_name: input.displayName,
    points: rewardType === 'money' ? '' : input.points,
    reward_type: rewardType,
    reward_amount_minor: rewardType === 'money' ? input.rewardAmountMinor : '',
    reward_wallet: rewardType === 'money' ? (input.rewardWallet || 'pocket') : '',
    proposed_by_child_id: input.childId, status: 'pending',
    created_at: input.now, updated_at: input.now });
  return append.ok ? { ok: true, code: 'CREATED', status: 'pending' } : append;
}

function approveTaskProposal_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['taskId', 'now'])) return { ok: false, code: 'INVALID' };
  const found = readM1Record_(spreadsheet, 'tasks', input.taskId);
  if (!found.ok) return found;
  const r = found.record;
  if (!r.proposed_by_child_id ||
      !authorize_(actor, 'approveEntry', r.proposed_by_child_id).ok) {
    return { ok: false, code: 'DENIED' };
  }
  if (r.status === 'active') return { ok: true, code: 'DUPLICATE' };
  if (r.status !== 'pending') return { ok: false, code: 'NOT_PENDING' };
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(r.id, '3'), child_id: r.proposed_by_child_id,
    subject_type: 'task_proposal', subject_id: r.id,
    reviewed_by_adult_id: actor.id, decision: 'approved', created_at: input.now });
  if (!review.ok) return review;
  const updated = updateM2RecordStatus_(spreadsheet, 'tasks', r.id, 'active', input.now);
  return updated.ok ? { ok: true, code: 'APPROVED' } : updated;
}

function rejectTaskProposal_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['taskId', 'now'])) return { ok: false, code: 'INVALID' };
  const found = readM1Record_(spreadsheet, 'tasks', input.taskId);
  if (!found.ok) return found;
  const r = found.record;
  if (!r.proposed_by_child_id ||
      !authorize_(actor, 'approveEntry', r.proposed_by_child_id).ok) {
    return { ok: false, code: 'DENIED' };
  }
  if (r.status === 'archived') return { ok: true, code: 'DUPLICATE' };
  if (r.status !== 'pending') return { ok: false, code: 'NOT_PENDING' };
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(r.id, '3'), child_id: r.proposed_by_child_id,
    subject_type: 'task_proposal', subject_id: r.id,
    reviewed_by_adult_id: actor.id, decision: 'rejected', created_at: input.now });
  if (!review.ok) return review;
  const updated = updateM2RecordStatus_(spreadsheet, 'tasks', r.id, 'archived', input.now);
  return updated.ok ? { ok: true, code: 'REJECTED' } : updated;
}

// 發放零用金到指定錢包（預設隨身錢包）：成人當場建立申請並核准入帳。
function issueAllowance_(spreadsheet, actor, input) {
  if (!validM9Input_(input, ['requestId', 'childId', 'amountMinor', 'now'],
      ['walletId', 'walletType']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const walletType = input.walletType || 'pocket';
  if (!['pocket', 'dream', 'vault'].includes(walletType)) return { ok: false, code: 'INVALID' };
  const wallet = input.walletId
    ? readM1Record_(spreadsheet, 'wallets', input.walletId)
    : resolveWalletForType_(spreadsheet, input.childId, walletType);
  if (!wallet.ok) return wallet;
  // 指定錢包 ID 時以該錢包本身的種類為準（例如某個夢想倉庫），不另要求種類相符。
  if (wallet.record.child_id !== input.childId || wallet.record.status !== 'active') {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const accountId = m9MoneyAccountId_(spreadsheet, input.childId);
  if (!accountId) return { ok: false, code: 'NOT_FOUND' };
  const requestId = deriveM2Uuid_(input.requestId, '4');
  const created = createMoneyRequest_(spreadsheet, actor, {
    id: requestId, childId: input.childId, accountId,
    direction: 'credit', amountMinor: input.amountMinor,
    walletId: wallet.record.id, now: input.now });
  if (!created.ok && created.code !== 'ALREADY_PRESENT') return created;
  return approveMoneyRequest_(spreadsheet, actor, {
    requestId: input.requestId, moneyRequestId: requestId, now: input.now });
}

// 該孩子啟用中的零用錢帳戶 ID；M9 各動作共用（每位孩子目前一個帳戶）。
function m9MoneyAccountId_(spreadsheet, childId) {
  const accounts = readAllM2Records_(spreadsheet, 'allowance_accounts');
  if (!accounts.ok) return '';
  const account = accounts.records.find(a => a.child_id === childId && a.status === 'active');
  return account ? account.id : '';
}

function validM9Input_(input, allowedKeys, optionalKeys = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const allKeys = [...allowedKeys, ...optionalKeys];
  if (Object.keys(input).some(key => allKeys.indexOf(key) === -1)) return false;
  return allowedKeys.every(key => validM9Value_(input, key)) &&
    optionalKeys.every(key =>
      input[key] === undefined || input[key] === '' || validM9Value_(input, key));
}

function validM9Value_(input, key) {
  const value = input[key];
  if (key.endsWith('Id') || key === 'id') {
    return typeof value === 'string' && new RegExp(M1_UUID_PATTERN).test(value);
  }
  if (key === 'now' || key === 'dueAt') {
    return typeof value === 'string' && new RegExp(M1_TIMESTAMP_PATTERN).test(value) &&
      new Date(value).toISOString() === value;
  }
  if (key === 'amountMinor' || key === 'targetAmountMinor' || key === 'rewardAmountMinor') {
    return Number.isSafeInteger(value) && value >= 1 && value <= M1_SHEET_INTEGER_LIMIT;
  }
  if (key === 'points') {
    return Number.isSafeInteger(value) && value >= 1 && value <= M1_SHEET_INTEGER_LIMIT;
  }
  if (key === 'rewardType') {
    return value === 'points' || value === 'money';
  }
  if (key === 'rewardWallet' || key === 'walletType') {
    return ['pocket', 'dream', 'vault'].includes(value);
  }
  if (key === 'displayName') {
    return typeof value === 'string' && value.trim().length > 0 &&
      value.length <= M1_MAX_TEXT_LENGTH && !/^\s*[=+@-]/.test(value);
  }
  return false;
}

// ---- M4 狀態用的 M9 欄位（記憶體內計算，不另讀表）----

function m9WalletLabel_(tables, wallet) {
  if (wallet.wallet_type === 'pocket') return '隨身錢包';
  if (wallet.wallet_type === 'vault') return '生錢金庫';
  const goal = tables.savings_goals.find(g => g.id === wallet.dream_goal_id);
  return '夢想倉庫' + (goal ? '・' + goal.display_name : '');
}

// 想要／必要統計：只計已核准的支出流水，以其收支申請的分類加總。
function m9WantNeedFromTables_(tables) {
  const byRequest = new Map(tables.money_requests.map(r => [r.id, r.want_need || '']));
  let wantMinor = 0;
  let needMinor = 0;
  for (const e of tables.money_ledger) {
    if (e.direction !== 'debit' || !e.money_request_id) continue;
    const kind = byRequest.get(e.money_request_id);
    if (kind === 'want') wantMinor += e.amount_minor;
    else if (kind === 'need') needMinor += e.amount_minor;
  }
  return { wantMinor, needMinor };
}

// 每位孩子的 M9 狀態：三個錢包餘額、總資產、夢想進度、想要／必要統計、
// 待核准轉帳、利息到期提醒、待核准自創任務提案。成人模式才含利息規則。
function m9ChildExtrasFromTables_(tables, actor, child, includeInterest) {
  const wallets = tables.wallets.filter(w => w.child_id === child.id && w.status === 'active');
  const pocket = wallets.find(w => w.wallet_type === 'pocket');
  const vault = wallets.find(w => w.wallet_type === 'vault');
  const dreamWallets = wallets.filter(w => w.wallet_type === 'dream');
  if (!pocket || !vault) return { ok: false, code: 'CONFIGURATION', step: 'wallets-missing' };
  const ledger = tables.money_ledger;
  const pocketMinor = walletBalanceFromEntries_(ledger, child.moneyAccountId, pocket.id, true);
  const vaultMinor = walletBalanceFromEntries_(ledger, child.moneyAccountId, vault.id, false);
  const dreams = dreamWallets.map(w => {
    const goal = tables.savings_goals.find(g => g.id === w.dream_goal_id);
    if (!goal) return null;
    const savedMinor = walletBalanceFromEntries_(ledger, child.moneyAccountId, w.id, false);
    return { id: goal.id, walletId: w.id, name: goal.display_name,
      targetMinor: goal.target_amount_minor, savedMinor,
      reached: savedMinor >= goal.target_amount_minor };
  });
  if (dreams.some(d => !d)) return { ok: false, code: 'CONFIGURATION', step: 'dream-goal-missing' };
  const dreamMinor = dreams.reduce((sum, d) => sum + d.savedMinor, 0);
  if (pocketMinor < 0 || vaultMinor < 0 || dreamMinor < 0) {
    return { ok: false, code: 'CONFIGURATION',
      step: 'negative-balance:pocket=' + pocketMinor + ',vault=' + vaultMinor +
        ',dream=' + dreamMinor };
  }
  const wantNeed = m9WantNeedFromTables_({
    money_requests: tables.money_requests.filter(r => r.child_id === child.id),
    money_ledger: ledger.filter(e => e.child_id === child.id)
  });
  const walletById = new Map(wallets.map(w => [w.id, w]));
  const pendingTransfers = tables.transfers
    .filter(t => t.child_id === child.id && t.status === 'pending')
    .map(t => ({ id: t.id,
      fromWalletId: t.from_wallet_id, toWalletId: t.to_wallet_id,
      fromLabel: m9WalletLabel_(tables, walletById.get(t.from_wallet_id) || {
        wallet_type: 'pocket' }),
      toLabel: m9WalletLabel_(tables, walletById.get(t.to_wallet_id) || {
        wallet_type: 'pocket' }),
      amountMinor: t.amount_minor }));
  const extras = {
    ok: true, code: 'WALLETS',
    wallets: { pocket: pocketMinor, dream: dreamMinor, vault: vaultMinor },
    walletIds: { pocket: pocket.id, vault: vault.id,
      dream: dreamWallets.map(w => w.id) },
    totalMinor: pocketMinor + dreamMinor + vaultMinor,
    dreams, wantNeed, pendingTransfers,
    pendingTaskProposals: tables.tasks
      .filter(t => t.status === 'pending' && t.proposed_by_child_id === child.id)
      .map(t => ({ id: t.id, name: t.display_name,
        rewardType: t.reward_type || 'points',
        rewardPoints: t.points || 0,
        rewardAmountMinor: t.reward_amount_minor || 0,
        rewardWallet: t.reward_wallet || 'pocket' }))
  };
  if (includeInterest) {
    const now = new Date().toISOString();
    const rules = tables.vault_interest_rules
      .filter(r => r.child_id === child.id && r.status === 'active');
    extras.interestDue = rules.filter(r => r.due_at <= now)
      .map(r => ({ ruleId: r.id, walletId: r.wallet_id, dueAt: r.due_at,
        amountMinor: r.amount_minor }));
    extras.interestUpcoming = rules.filter(r => r.due_at > now)
      .map(r => ({ ruleId: r.id, walletId: r.wallet_id, dueAt: r.due_at,
        amountMinor: r.amount_minor }));
  }
  return extras;
}

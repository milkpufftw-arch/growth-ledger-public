// Production.gs — 家庭正式模式（生產模式）。
// 正式部署只給負責人自己家裡用：擁有者帳號持有全新工作簿與部署，
// 兩個孩子用成人代管的孩子模式；機構多人與孩子獨立登入維持關閉。
//
// 開關：指令碼屬性 PRODUCTION_MODE=true。屬性必須在第一次開頁前就設好；
// 已在沙盒模式開過頁的專案不得事後改開正式模式（沙盒種子資料不會消失，
// 正式名冊也不會認虛構孩子），正式專案一律從全新專案開始。
// 正式模式下：
//   - 第一次開頁只建 23 張空表，不跑 seedM4_，不寫任何虛構孩子、任務或夢想；
//   - 成人總覽與孩子模式的名冊來自工作簿「兒少名冊」本身（productionChildren_），
//     不再用 M4_SEED 寫死的兩個虛構孩子；
//   - 「建立孩子」是唯一新增名冊的入口，僅擁有者可用，三個錢包與點數皆從 0 開始；
//   - 沙盒驗證入口（M0–M6、M9 驗證、M9 五步流程、M9 診斷）一律拒絕，不寫資料。
// 沙盒模式（PRODUCTION_MODE 未設或非 'true'）的行為完全不變。
const PRODUCTION_MODE_PROPERTY = 'PRODUCTION_MODE';
const M4_PRODUCTION_ADULT_ID = '00000000-0000-4000-8000-000000000501';

// 正式模式開關：只有指令碼屬性明確為字串 'true' 才算正式模式。
function isProductionMode_() {
  try {
    return PropertiesService.getScriptProperties()
      .getProperty(PRODUCTION_MODE_PROPERTY) === 'true';
  } catch (e) { return false; }
}

function productionActor_(childIds) {
  return { id: M4_PRODUCTION_ADULT_ID, role: 'owner', status: 'active',
    childIds: Array.isArray(childIds) ? childIds : [] };
}

// 正式名冊：讀「兒少名冊」＋零用錢帳戶＋點數帳戶＋錢包，四者齊全才列入。
// 未建完的孩子（例如建立中斷）不列入總覽；用同一 requestId 重建可補齊，
// 不會因此讓成人總覽整頁失敗。
function productionChildren_(spreadsheet) {
  const children = readAllM2Records_(spreadsheet, 'children');
  if (!children.ok) return children;
  const accounts = readAllM2Records_(spreadsheet, 'allowance_accounts');
  if (!accounts.ok) return accounts;
  const points = readAllM2Records_(spreadsheet, 'point_accounts');
  if (!points.ok) return points;
  const wallets = readAllM2Records_(spreadsheet, 'wallets');
  if (!wallets.ok) return wallets;
  const list = [];
  for (const c of children.records) {
    if (c.status !== 'active') continue;
    const money = accounts.records.find(a => a.child_id === c.id && a.status === 'active');
    const point = points.records.find(a => a.child_id === c.id && a.status === 'active');
    const pocket = wallets.records.find(w => w.child_id === c.id &&
      w.wallet_type === 'pocket' && w.status === 'active');
    const vault = wallets.records.find(w => w.child_id === c.id &&
      w.wallet_type === 'vault' && w.status === 'active');
    if (!money || !point || !pocket || !vault) continue;
    list.push({ id: c.id, name: c.display_name,
      moneyAccountId: money.id, pointAccountId: point.id });
  }
  return { ok: true, code: 'FOUND', children: list };
}

function productionChildById_(spreadsheet, childId) {
  if (typeof childId !== 'string' || !new RegExp(M1_UUID_PATTERN).test(childId)) return null;
  const roster = productionChildren_(spreadsheet);
  if (!roster.ok) return null;
  return roster.children.find(c => c.id === childId) || null;
}

function productionPointAccountId_(spreadsheet, childId) {
  if (typeof childId !== 'string' || !new RegExp(M1_UUID_PATTERN).test(childId)) return '';
  const points = readAllM2Records_(spreadsheet, 'point_accounts');
  if (!points.ok) return '';
  const account = points.records.find(a => a.child_id === childId && a.status === 'active');
  return account ? account.id : '';
}

// 正式模式的成人／孩子狀態：名冊來自工作簿，餘額、錢包、夢想、待辦
// 與沙盒共用同一批批次讀取與計算（m4ReadStateTables_、
// m9ChildExtrasFromTables_、m4PointsBalanceFromTables_）。成人模式下
// 尚未建立孩子時回傳空名冊（ok），不是 NOT_FOUND。
function m4ProductionState_(ss, actor, input) {
  const roster = productionChildren_(ss);
  if (!roster.ok) return roster;
  const read = m4ReadStateTables_(ss);
  if (!read.ok) return read;
  const tables = read.tables;
  if (input.mode === 'adult' && roster.children.length === 0) {
    return { ok: true, code: 'STATE', mode: 'adult', production: true, children: [],
      tasks: m4TasksFromTables_(tables), rewards: m4RewardsFromTables_(tables) };
  }
  const selected = input.mode === 'child'
    ? roster.children.filter(c => c.id === input.childId) : roster.children;
  if (!selected.length) return { ok: false, code: 'NOT_FOUND' };
  const state = m4BuildStateFromTables_(tables, actor, selected, input);
  if (state.ok) state.production = true;
  return state;
}

// 同 id 已存在即跳過（不重寫）：appendM1Record_ 會比對整列含 created_at，
// 第二次建立用新的 now 會被判 RECORD_CONFLICT；建立流程的冪等必須在
// 這層處理。children 的顯示名稱不同仍判衝突。
function createIfAbsent_(spreadsheet, tableKey, id, record) {
  const prior = readM1Record_(spreadsheet, tableKey, id);
  if (prior.ok) return { ok: true, code: 'ALREADY_PRESENT' };
  if (prior.code !== 'NOT_FOUND') return prior;
  return ensureM2Record_(spreadsheet, tableKey, record);
}

function ensureProductionWallets_(spreadsheet, actor, childId, now) {
  if (!authorize_(actor, 'createEntry', childId).ok) return { ok: false, code: 'DENIED' };
  const child = readM1Record_(spreadsheet, 'children', childId);
  if (!child.ok || child.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  for (const [walletType, tag] of [['pocket', '8'], ['vault', '9']]) {
    const id = deriveM2Uuid_(childId, tag);
    const prior = readM1Record_(spreadsheet, 'wallets', id);
    if (prior.ok) continue;
    if (prior.code !== 'NOT_FOUND') return prior;
    const append = appendM1Record_(spreadsheet, 'wallets', {
      id, child_id: childId, wallet_type: walletType, dream_goal_id: '',
      status: 'active', created_at: now, updated_at: now });
    if (!append.ok) return append;
  }
  return { ok: true, code: 'WALLETS_READY' };
}

// 建立孩子（內部）：成人紀錄、兒少紀錄、零用錢帳戶、點數帳戶、
// 隨身錢包＋生錢金庫；夢想倉庫由建立夢想目標時一對一建立，不在這裡建。
// 全部寫入皆冪等（已存在即跳過），同一 requestId 重建可補齊未建完的
// 部分，不會建出第二個孩子。呼叫者必須已持有 script lock。
function createProductionChild_(spreadsheet, actor, input) {
  const childId = input.childId;
  const now = input.now;
  const scoped = { id: actor.id, role: 'owner', status: 'active', childIds: [childId] };
  const moneyAccountId = deriveM2Uuid_(childId, '6');
  const pointAccountId = deriveM2Uuid_(childId, '7');
  const prior = readM1Record_(spreadsheet, 'children', childId);
  if (prior.ok && prior.record.display_name !== input.displayName) {
    return { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (!prior.ok && prior.code !== 'NOT_FOUND') return prior;
  const steps = [
    () => createIfAbsent_(spreadsheet, 'adults', actor.id, { id: actor.id,
      display_name: '家長', status: 'active', created_at: now, updated_at: now }),
    () => createIfAbsent_(spreadsheet, 'children', childId, { id: childId,
      display_name: input.displayName, status: 'active',
      created_at: now, updated_at: now }),
    () => { const priorAcc = readM1Record_(spreadsheet, 'allowance_accounts', moneyAccountId);
      if (priorAcc.ok) return { ok: true, code: 'ALREADY_PRESENT' };
      if (priorAcc.code !== 'NOT_FOUND') return priorAcc;
      return ensureAllowanceAccount_(spreadsheet, scoped,
        { id: moneyAccountId, childId, now }); },
    () => { const priorAcc = readM1Record_(spreadsheet, 'point_accounts', pointAccountId);
      if (priorAcc.ok) return { ok: true, code: 'ALREADY_PRESENT' };
      if (priorAcc.code !== 'NOT_FOUND') return priorAcc;
      return ensurePointAccount_(spreadsheet, scoped,
        { id: pointAccountId, childId, now }); },
    () => ensureProductionWallets_(spreadsheet, scoped, childId, now)
  ];
  for (const step of steps) { const r = step(); if (!r.ok) return r; }
  return { ok: true, code: prior.ok ? 'ALREADY_PRESENT' : 'CREATED',
    childId, moneyAccountId, pointAccountId };
}

function validProductionChildInput_(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (Object.keys(input).sort().join(',') !== 'displayName,requestId') return false;
  if (typeof input.requestId !== 'string' ||
      !new RegExp(M1_UUID_PATTERN).test(input.requestId)) return false;
  return typeof input.displayName === 'string' &&
    input.displayName.trim().length > 0 && input.displayName.length <= 40 &&
    !/^\s*[=+@-]/.test(input.displayName);
}

// 唯一公開入口：正式模式、僅已驗證擁有者。孩子 id 由 requestId 衍生，
// 同一 requestId 重送不會建出第二個孩子；回傳建立結果與建立後的成人總覽。
function createProductionChild(input) {
  if (arguments.length !== 1 || !verifiedOwnerEmail_() ||
      typeof isProductionMode_ !== 'function' || !isProductionMode_() ||
      !validProductionChildInput_(input)) {
    return { ok: false, code: 'DENIED' };
  }
  const ctx = m4Context_();
  if (!ctx.ok) return ctx;
  // 先取 context 再取鎖：m4Context_ 內的 initializeM1_ 自己會取鎖，
  // 不可巢狀持有（與 m4Action 先取 context 再取 dispatch 鎖相同做法）。
  // 寫入本身冪等，兩次執行交錯也不會建出重複孩子。
  const lock = LockService.getScriptLock();
  if (!lock || !lock.tryLock(5000)) return { ok: false, code: 'BUSY' };
  try {
    const now = new Date().toISOString();
    const result = createProductionChild_(ctx.spreadsheet, ctx.actor,
      { childId: deriveM2Uuid_(input.requestId, '5'),
        displayName: input.displayName.trim(), now });
    if (!result.ok) return result;
    SpreadsheetApp.flush();
    const roster = productionChildren_(ctx.spreadsheet);
    if (roster.ok) {
      const state = m4State_(ctx.spreadsheet,
        productionActor_(roster.children.map(c => c.id)), { mode: 'adult' });
      if (state.ok) result.state = state;
    }
    return result;
  } catch (e) { return { ok: false, code: 'M4_FAILED' }; }
  finally { lock.releaseLock(); }
}

// 唯讀診斷：正式模式第一次開頁失敗（CONFIGURATION:no-workbook）時，
// 回報開關、指標、建簿錯誤與身分，不寫正式工作簿、不建正式工作簿、
// 不改任何指標。試建只在可刪除時才做，否則跳過，保證不留測試檔。
// 沙盒模式只回報模式與指標存在與否，不試建、不碰正式工作簿。
// 僅已驗證擁有者可用；未驗證回 DENIED。
function runProductionDiagnosis() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  try {
    const properties = PropertiesService.getScriptProperties();
    const rawMode = properties.getProperty(PRODUCTION_MODE_PROPERTY);
    const production = typeof isProductionMode_ === 'function' && isProductionMode_();
    const ownerEmail = verifiedOwnerEmail_();
    const pointer = properties.getProperty('M4_SPREADSHEET_ID') || '';
    const out = { ok: true, code: 'PRODUCTION_DIAGNOSED',
      production: production,
      productionRaw: rawMode === null ? null : rawMode,
      productionRawLength: rawMode === null ? 0 : rawMode.length,
      ownerEmailSet: !!properties.getProperty('M0_OWNER_EMAIL'),
      ownerVerified: !!ownerEmail,
      pointerSet: pointer !== '',
      pointerOpens: false, pointerName: null, pointerOwnerMatches: false,
      bootstrapError: properties.getProperty(M4_BOOTSTRAP_ERROR_PROPERTY) || '' };
    if (pointer) {
      try {
        out.pointerOpens = !!openM4Spreadsheet_(ownerEmail);
      } catch (e) { out.pointerOpens = false; }
      try {
        const pointed = SpreadsheetApp.openById(pointer);
        out.pointerName = pointed.getName();
        const fileOwner = pointed.getOwner();
        out.pointerOwnerMatches = !!fileOwner &&
          normalizeEmail_(fileOwner.getEmail()) === ownerEmail;
      } catch (e) { out.pointerName = null; out.pointerOwnerMatches = false; }
    }
    out.trialCreate = productionTrialCreate_();
    return out;
  } catch (e) { return { ok: false, code: 'M4_FAILED' }; }
}

// 試建（僅正式模式）：以正式工作簿名稱試一次 SpreadsheetApp.create，
// 與自動建簿同一支呼叫。先確認可刪除（DriveApp 可用）才建簿，建完
// 立刻移到垃圾桶；刪不掉就不建，保證不留測試檔，也不動正式指標。
// 注意：目前部署的授權範圍只有 email＋試算表，沒有 Drive 權限，
// DriveApp 會不可用，試建會回 DRIVE_DELETE_UNAVAILABLE 並跳過；
// 真正的建簿失敗原因改由 M4_BOOTSTRAP_ERROR 屬性回報（見 M4.gs）。
function productionTrialCreate_() {
  if (typeof isProductionMode_ !== 'function' || !isProductionMode_()) {
    return { attempted: false, reason: 'SKIPPED_NOT_PRODUCTION' };
  }
  let driveDeleteAvailable = false;
  try {
    if (typeof DriveApp !== 'undefined' && DriveApp && DriveApp.getRootFolder) {
      DriveApp.getRootFolder();
      driveDeleteAvailable = true;
    }
  } catch (e) { driveDeleteAvailable = false; }
  if (!driveDeleteAvailable) {
    return { attempted: false, reason: 'DRIVE_DELETE_UNAVAILABLE',
      detail: '未授權 Drive 刪除，試建已跳過，未建立任何檔案。' };
  }
  try {
    const trial = SpreadsheetApp.create(M4_PRODUCTION_WORKBOOK_NAME);
    const trialId = trial.getId();
    try {
      DriveApp.getFileById(trialId).setTrashed(true);
      return { attempted: true, created: true, deleted: true, trialId: trialId };
    } catch (deleteError) {
      return { attempted: true, created: true, deleted: false,
        deleteError: String((deleteError && deleteError.message) || deleteError).slice(0, 200),
        trialId: trialId, trialName: M4_PRODUCTION_WORKBOOK_NAME };
    }
  } catch (e) {
    return { attempted: true, created: false,
      error: String((e && e.message) || e).slice(0, 200) };
  }
}

// M4 成人與孩子介面：手機友善繁中 UI 的伺服器端。
// 僅單一已驗證擁有者（成人代管）；機構多人與孩子獨立登入維持關閉（M5 前）。
// 孩子受控模式不是孩子登入：成人開啟、成人結束，伺服器只回傳該孩子資料。
// 每個 RPC 都驗證擁有者、白名單欄位與動作；不接受 client role/user_id。
const M4_WORKBOOK_NAME = 'Growth Ledger M4 Sandbox';
const M4_PRODUCTION_WORKBOOK_NAME = 'Growth Ledger 家庭正式';
const M4_SEEDED_PROPERTY = 'M9_SEEDED_V2';
// 正式模式自動建簿失敗時留下的錯誤（只在失敗時寫入，供診斷讀取；
// 成功時清空。建簿失敗本來只回 null，線上完全無跡可查）。
const M4_BOOTSTRAP_ERROR_PROPERTY = 'M4_BOOTSTRAP_ERROR';
const M4_TIME = '2026-01-01T00:00:00.000Z';
const M4_SEED = Object.freeze({
  adultId: '00000000-0000-4000-8000-000000000401',
  children: Object.freeze([
    Object.freeze({ id: '00000000-0000-4000-8000-000000000402', name: '虛構兒少甲',
      moneyAccountId: '00000000-0000-4000-8000-000000000404',
      pointAccountId: '00000000-0000-4000-8000-000000000406', moneyMinor: 10000, points: 60 }),
    Object.freeze({ id: '00000000-0000-4000-8000-000000000403', name: '虛構兒少乙',
      moneyAccountId: '00000000-0000-4000-8000-000000000405',
      pointAccountId: '00000000-0000-4000-8000-000000000407', moneyMinor: 5000, points: 20 })
  ]),
  tasks: Object.freeze([
    Object.freeze({ id: '00000000-0000-4000-8000-000000000408', name: '整理書包', points: 10 }),
    Object.freeze({ id: '00000000-0000-4000-8000-000000000409', name: '閱讀 20 分鐘', points: 20 })
  ]),
  rewards: Object.freeze([
    Object.freeze({ id: '00000000-0000-4000-8000-000000000410', name: '選一本書', points: 30 }),
    Object.freeze({ id: '00000000-0000-4000-8000-000000000411', name: '公園時間', points: 50 })
  ]),
  // M9：每位孩子的種子夢想（一個目標一個夢想倉庫）。
  dreams: Object.freeze([
    Object.freeze({ id: '00000000-0000-4000-8000-000000000412',
      childId: '00000000-0000-4000-8000-000000000402', name: '腳踏車', targetMinor: 50000 }),
    Object.freeze({ id: '00000000-0000-4000-8000-000000000413',
      childId: '00000000-0000-4000-8000-000000000403', name: '繪本套書', targetMinor: 30000 })
  ])
});
const M4_ACTIONS_ = ['submitMoney', 'approveMoney', 'rejectMoney', 'submitTaskReport',
  'approveTaskReport', 'rejectTaskReport', 'submitRedemption', 'reserveRedemption',
  'deliverRedemption', 'cancelRedemption', 'rejectRedemption', 'createTask', 'createReward',
  // M9：轉帳、利息、夢想、自創任務提案、指定錢包發放。
  'submitTransfer', 'approveTransfer', 'rejectTransfer', 'createVaultInterestRule',
  'approveVaultInterest', 'cancelVaultInterestRule', 'createDream', 'createTaskProposal',
  'approveTaskProposal', 'rejectTaskProposal', 'issueAllowance'];

function m4GetState(input) {
  if (arguments.length !== 1 || !verifiedOwnerEmail_() || !validM4StateInput_(input)) {
    return { ok: false, code: 'DENIED' };
  }
  try {
    const ctx = m4Context_();
    if (!ctx.ok) return ctx;
    return m4State_(ctx.spreadsheet, ctx.actor, input);
  } catch (e) { return { ok: false, code: 'M4_FAILED' }; }
}
function m4Action(input) {
  if (arguments.length !== 1 || !verifiedOwnerEmail_() || !validM4ActionInput_(input)) {
    return { ok: false, code: 'DENIED' };
  }
  let lock = null;
  try {
    const ctx = m4Context_();
    if (!ctx.ok) return ctx;
    const candidate = LockService.getScriptLock();
    if (!candidate || !candidate.tryLock(5000)) return { ok: false, code: 'BUSY' };
    lock = candidate;
    const result = m4Dispatch_(ctx.spreadsheet, ctx.actor, input, new Date().toISOString());
    if (result.ok) {
      SpreadsheetApp.flush();
      // 直接回傳寫入後的新狀態，讓前端不必再發一次 m4GetState。
      // 送出類動作發生在孩子模式，其餘動作發生在成人總覽，依此決定回傳的模式；
      // 狀態一律在鎖內、flush 後用批次讀取重新算出，不跨 RPC 快取。
      const stateInput = ['submitMoney', 'submitTaskReport', 'submitRedemption',
        'submitTransfer', 'createTaskProposal']
        .includes(input.action) && input.childId
        ? { mode: 'child', childId: input.childId } : { mode: 'adult' };
      const state = m4State_(ctx.spreadsheet, ctx.actor, stateInput);
      if (state.ok) result.state = state;
    }
    return result;
  } catch (e) { return { ok: false, code: 'M4_FAILED' }; }
  finally { if (lock) lock.releaseLock(); }
}
function runM4SandboxCheck() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) return { ok: false, code: 'DENIED' };
  // 正式模式停用沙盒驗證：不寫虛構資料、不跑種子檢查。
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) {
    return { ok: false, code: 'DENIED' };
  }
  try {
  const ctx = m4Context_();
  if (!ctx.ok) return ctx;
  const adult = m4State_(ctx.spreadsheet, ctx.actor, { mode: 'adult' });
  const child = m4State_(ctx.spreadsheet, ctx.actor,
    { mode: 'child', childId: M4_SEED.children[0].id });
  if (!adult.ok || !child.ok || adult.children.length !== 2 || child.children.length !== 1) {
    return { ok: false, code: 'M4_FAILED' };
  }
  const leaked = JSON.stringify(child).includes(M4_SEED.children[1].id) ||
    JSON.stringify(child).includes(M4_SEED.children[1].name);
  const a = adult.children[0];
  // M9：總資產與夢想倉庫也須就緒（種子直接寫進隨身錢包）。
  if (leaked || a.moneyMinor < 10000 || a.availablePoints < 60 ||
      a.totalMinor < 10000 || !a.dreams || a.dreams.length < 1) {
    return { ok: false, code: 'M4_FAILED' };
  }
  return { ok: true, code: 'M4_VERIFIED', childCount: 2 };
  } catch (e) { return { ok: false, code: 'M4_FAILED' }; }
}

function m4Context_() {
  const ownerEmail = verifiedOwnerEmail_();
  if (!ownerEmail) return { ok: false, code: 'DENIED' };
  const spreadsheet = openOrCreateM4Spreadsheet_(ownerEmail);
  if (!spreadsheet) return { ok: false, code: 'CONFIGURATION', step: 'no-workbook' };
  // 正式模式：只初始化空表，不跑虛構種子；actor 的孩子範圍來自工作簿
  // 正式名冊（每次 RPC 重新讀取，新建立的孩子立刻生效）。標記沿用同一
  // 個 M4_SEEDED_PROPERTY，語意為「已初始化且可載入」，正式模式不寫種子。
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) {
    const properties = PropertiesService.getScriptProperties();
    const readyMarker = 'ready:2:' + spreadsheet.getId();
    if (properties.getProperty(M4_SEEDED_PROPERTY) !== readyMarker) {
      // PR #18 已建簿、但尚未初始化的正式工作簿：唯一分頁仍叫「工作表1」，
      // initializeM1_ 的 fresh 路徑找不到哨兵分頁就會失敗。只在尚未設定
      // ready 標記、且工作簿只有一個空白分頁時改名；其他情況不動。
      renameProductionSentinelIfNeeded_(spreadsheet);
      const initialized = initializeM1_(spreadsheet);
      if (!initialized.ok) return initialized;
      properties.setProperty(M4_SEEDED_PROPERTY, readyMarker);
    }
    const roster = productionChildren_(spreadsheet);
    if (!roster.ok) return roster;
    return { ok: true, spreadsheet,
      actor: productionActor_(roster.children.map(c => c.id)) };
  }
  // 種子只跑一次：每次 RPC 重跑初始化與種子會產生數百次 Sheets 呼叫，
  // 在真實環境容易逾時並讓成人總覽載入失敗。標記綁定試算表 ID。
  // M9 重做：標記仍為 ready:2，但只對全新 v2 工作簿有效；既有 v1 工作簿
  // 在 initializeM1_ 即被拒絕，不跑遷移、不跑種子。種子直接以 v2 版面
  // 寫入（見 seedM4_），不再有舊帳戶遷移。
  const properties = PropertiesService.getScriptProperties();
  const seededMarker = 'ready:2:' + spreadsheet.getId();
  if (properties.getProperty(M4_SEEDED_PROPERTY) !== seededMarker) {
    const initialized = initializeM1_(spreadsheet);
    if (!initialized.ok) return initialized;
    const lock = LockService.getScriptLock();
    if (!lock || !lock.tryLock(5000)) return { ok: false, code: 'BUSY' };
    try {
      const seeded = seedM4_(spreadsheet);
      if (!seeded.ok) return seeded;
      SpreadsheetApp.flush();
      properties.setProperty(M4_SEEDED_PROPERTY, seededMarker);
    } finally { lock.releaseLock(); }
  }
  return { ok: true, spreadsheet,
    actor: { id: M4_SEED.adultId, role: 'owner', status: 'active',
      childIds: M4_SEED.children.map(c => c.id) } };
}
function openM4Spreadsheet_(ownerEmail) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('M4_SPREADSHEET_ID');
    if (!id || !/^[A-Za-z0-9_-]{20,}$/.test(id)) return null;
    const ss = SpreadsheetApp.openById(id);
    const owner = ss.getOwner();
    // 正式模式只接受正式工作簿；沙盒模式接受 M4／M9 沙盒工作簿
    //（正式工作簿名稱亦接受，避免已切換指標的沙盒部署被擋下）。
    // M9 復原後的新工作簿名為 M9 Sandbox，亦為合法的 M4 沙盒指標對象。
    const allowedNames = (typeof isProductionMode_ === 'function' && isProductionMode_())
      ? [M4_PRODUCTION_WORKBOOK_NAME]
      : [M4_WORKBOOK_NAME, M9_FRESH_WORKBOOK_NAME, M4_PRODUCTION_WORKBOOK_NAME];
    return allowedNames.includes(ss.getName()) && owner &&
      normalizeEmail_(owner.getEmail()) === ownerEmail ? ss : null;
  } catch (e) { return null; }
}
// M9 重做：沙盒模式不再隱式自動建簿。指標不存在時回傳 null，m4Context_ 回
// CONFIGURATION（step: no-workbook），請走全新工作簿拆步流程
//（runM9FreshStep1Create 起，第 5 步才設定指標）。自動建簿會讓第一次
// 開頁就在一次 RPC 裡做建簿＋初始化＋種子，正是 M9 首次載入逾時的
// 同類風險；且指標只能在驗證通過後設定，不可在開頁時順手設定。
// 正式模式例外（2026-12-13 修復）：正式模式沒有五步流程（M9 步驟在正式
// 模式一律拒絕），也沒有任何建立工作簿或設定指標的入口，第一次開頁必然
// no-workbook；正式模式也不跑種子，建簿只是多一次呼叫，加上 m4Context_
// 本來就會做的 23 張空表初始化，與沙盒首次開頁的呼叫量相當，不屬於上述
// 逾時同類風險。因此僅在正式模式、且指標完全未設定時，第一次開頁自動
// PR #18 自動建簿已建立、但尚未初始化的正式工作簿：唯一分頁仍叫
// 「工作表1」，initializeM1_ 的 fresh 路徑找不到哨兵分頁就會失敗。
// 只在工作簿只有一個空白分頁、且名稱不是哨兵時改名；已有資料或多個
// 分頁的工作簿絕不改名。改名失敗時不擋下，交給 initializeM1_ 回報。
function renameProductionSentinelIfNeeded_(spreadsheet) {
  try {
    const sheets = spreadsheet.getSheets();
    if (!sheets || sheets.length !== 1) return;
    const only = sheets[0];
    if (only.getName() === M1_SENTINEL_SHEET) return;
    if (only.getLastRow() !== 0 || only.getLastColumn() !== 0) return;
    only.setName(M1_SENTINEL_SHEET);
    SpreadsheetApp.flush();
  } catch (e) { /* 改名失敗時交給 initializeM1_ 回報 */ }
}
// 建立「Growth Ledger 家庭正式」工作簿並設定指標；指標已設定時（即使指
// 向錯誤工作簿）不自動建簿、不覆寫指標，仍回 CONFIGURATION。
function openOrCreateM4Spreadsheet_(ownerEmail) {
  if (PropertiesService.getScriptProperties().getProperty('M4_SPREADSHEET_ID')) {
    return openM4Spreadsheet_(ownerEmail);
  }
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) {
    try {
      const created = SpreadsheetApp.create(M4_PRODUCTION_WORKBOOK_NAME);
      const createdSheets = created.getSheets();
      if (!createdSheets || createdSheets.length !== 1) {
        PropertiesService.getScriptProperties().setProperty(
          M4_BOOTSTRAP_ERROR_PROPERTY, 'CREATE_UNEXPECTED_SHEETS');
        return null;
      }
      // 全新工作簿的唯一分頁預設叫「工作表1」，initializeM1_ 的 fresh
      // 路徑要求哨兵分頁 M1_空白沙盒（與 runM9FreshStep1Create 相同做法）；
      // 不改名，初始化會在 findM1Layout_ 回 null 後失敗，成人總覽每次
      // 開頁都回光禿的 CONFIGURATION（2026-12-13 線上實測）。
      createdSheets[0].setName(M1_SENTINEL_SHEET);
      SpreadsheetApp.flush();
      PropertiesService.getScriptProperties()
        .setProperty('M4_SPREADSHEET_ID', created.getId());
      const opened = openM4Spreadsheet_(ownerEmail);
      if (!opened) {
        // 建簿成功、寫入指標成功，但隨後開啟驗證失敗（名稱或擁有者不符）：
        // 不靜默，留下錯誤供診斷讀取，否則線上只剩 no-workbook 無跡可查。
        PropertiesService.getScriptProperties().setProperty(
          M4_BOOTSTRAP_ERROR_PROPERTY, 'OPEN_AFTER_CREATE_FAILED');
        return null;
      }
      PropertiesService.getScriptProperties().setProperty(
        M4_BOOTSTRAP_ERROR_PROPERTY, '');
      return opened;
    } catch (e) {
      try {
        PropertiesService.getScriptProperties().setProperty(
          M4_BOOTSTRAP_ERROR_PROPERTY,
          String((e && e.message) || e).slice(0, 200));
      } catch (ignored) { /* 診斷屬性寫不進去也不影響回傳 */ }
      return null;
    }
  }
  return null;
}
function seedM4_(ss) {
  const actor = { id: M4_SEED.adultId, role: 'owner', status: 'active',
    childIds: M4_SEED.children.map(c => c.id) };
  const steps = [
    () => ensureM2Record_(ss, 'adults', { id: M4_SEED.adultId, display_name: '虛構成人甲',
      status: 'active', created_at: M4_TIME, updated_at: M4_TIME })
  ];
  M4_SEED.children.forEach((c, i) => {
    const n = 420 + i * 10;
    const id = k => '00000000-0000-4000-8000-' + String(n + k).padStart(12, '0');
    // M9 重做：種子直接以 v2 版面寫入。先建三個錢包，再把虛構零用金
    // 直接以一筆入帳申請寫進隨身錢包（wallet_id 即隨身錢包，不經舊帳戶、
    // 不搬移、不寫沖抵分錄）。舊版 migrateLegacyPocket_ 已刪除。
    const pocketId = deriveM2Uuid_(c.id, '8');
    steps.push(
      () => ensureM2Record_(ss, 'children', { id: c.id, display_name: c.name,
        status: 'active', created_at: M4_TIME, updated_at: M4_TIME }),
      () => ensureAllowanceAccount_(ss, actor, { id: c.moneyAccountId, childId: c.id, now: M4_TIME }),
      () => ensurePointAccount_(ss, actor, { id: c.pointAccountId, childId: c.id, now: M4_TIME }),
      () => ensureWalletsForChild_(ss, actor, c.id, M4_TIME),
      () => createMoneyRequest_(ss, actor, { id: id(1), childId: c.id, accountId: c.moneyAccountId,
        direction: 'credit', amountMinor: c.moneyMinor, walletId: pocketId, now: M4_TIME }),
      () => approveMoneyRequest_(ss, actor, { requestId: id(2), moneyRequestId: id(1), now: M4_TIME }),
      () => { const prior = readM1Record_(ss, 'tasks', id(3));
        return prior.ok ? { ok: true, code: 'ALREADY_PRESENT' }
          : createTask_(ss, actor, { id: id(3), displayName: '虛構種子任務', points: c.points, now: M4_TIME }); },
      () => { const prior = readM1Record_(ss, 'task_reports', id(4));
        return prior.ok ? { ok: true, code: 'ALREADY_PRESENT' }
          : createTaskReport_(ss, actor, { id: id(4), childId: c.id, taskId: id(3), now: M4_TIME }); },
      () => approveTaskReport_(ss, actor, { requestId: id(5), taskReportId: id(4),
        accountId: c.pointAccountId, now: M4_TIME }),
      () => archiveTask_(ss, actor, { id: id(3), now: M4_TIME })
    );
  });
  M4_SEED.dreams.forEach(d => steps.push(() =>
    createDreamGoal_(ss, actor, { id: d.id, childId: d.childId,
      displayName: d.name, targetAmountMinor: d.targetMinor, now: M4_TIME })));
  M4_SEED.tasks.forEach(t => steps.push(() =>
    createTask_(ss, actor, { id: t.id, displayName: t.name, points: t.points, now: M4_TIME })));
  M4_SEED.rewards.forEach(r => steps.push(() =>
    createReward_(ss, actor, { id: r.id, displayName: r.name, points: r.points, now: M4_TIME })));
  for (const step of steps) { const r = step(); if (!r.ok) return r; }
  return { ok: true, code: 'SEEDED' };
}
function m4State_(ss, actor, input) {
  // 正式模式：名冊來自工作簿（m4ProductionState_），不認 M4_SEED 虛構孩子。
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) {
    return m4ProductionState_(ss, actor, input);
  }
  const selected = input.mode === 'child'
    ? M4_SEED.children.filter(c => c.id === input.childId) : M4_SEED.children;
  if (!selected.length) return { ok: false, code: 'NOT_FOUND' };
  const read = m4ReadStateTables_(ss);
  if (!read.ok) return read;
  return m4BuildStateFromTables_(read.tables, actor, selected, input);
}
function m4TasksFromTables_(tables) {
  return tables.tasks.filter(t => t.status === 'active')
    .map(t => ({ id: t.id, name: t.display_name, points: t.points || 0,
      rewardType: t.reward_type || 'points',
      rewardAmountMinor: t.reward_amount_minor || 0,
      rewardWallet: t.reward_wallet || 'pocket' }));
}
function m4RewardsFromTables_(tables) {
  return tables.rewards.filter(r => r.status === 'active')
    .map(r => ({ id: r.id, name: r.display_name, points: r.points }));
}
// 由已批次讀入的表組裝成人／孩子狀態：沙盒與正式模式共用。
// selected 來自沙盒的 M4_SEED 或正式模式的工作簿名冊，皆為
// { id, name, moneyAccountId, pointAccountId }。
function m4BuildStateFromTables_(tables, actor, selected, input) {
  const expenseDetails = new Map(tables.expense_details.map(detail => [detail.id, detail]));
  const taskName = id => (tables.tasks.find(t => t.id === id) || {}).display_name || '任務';
  const rewardName = id => (tables.rewards.find(r => r.id === id) || {}).display_name || '獎勵';
  const walletById = new Map(tables.wallets.map(w => [w.id, w]));
  const walletLabel = id => {
    const wallet = walletById.get(id);
    return wallet ? m9WalletLabel_(tables, wallet) : '隨身錢包';
  };
  const children = [];
  for (const c of selected) {
    // M9：moneyMinor 為隨身錢包餘額（種子直接入帳隨身錢包）；
    // 總資產與三個錢包、夢想、想要／必要統計見 m9 extras。
    const extras = m9ChildExtrasFromTables_(tables, actor, c, input.mode === 'adult');
    if (!extras.ok) return extras;
    const points = m4PointsBalanceFromTables_(tables, actor, c.id, c.pointAccountId);
    if (!points.ok) return { ok: false, code: 'CONFIGURATION', step: 'points-balance' };
    children.push({ id: c.id, name: c.name, moneyMinor: extras.wallets.pocket,
      totalMinor: extras.totalMinor, wallets: extras.wallets, walletIds: extras.walletIds,
      dreams: extras.dreams, wantNeed: extras.wantNeed,
      pendingTransfers: extras.pendingTransfers,
      pendingTaskProposals: extras.pendingTaskProposals,
      interestDue: extras.interestDue || [], interestUpcoming: extras.interestUpcoming || [],
      availablePoints: points.availablePoints, reservedPoints: points.reservedPoints,
      pendingMoney: tables.money_requests.filter(r => r.child_id === c.id && r.status === 'pending')
        .map(r => {
          const detail = expenseDetails.get(r.id);
          const request = { id: r.id, direction: r.direction, amountMinor: r.amount_minor,
            wantNeed: r.want_need || '', walletId: r.wallet_id || '',
            walletLabel: r.wallet_id ? walletLabel(r.wallet_id) : '隨身錢包' };
          if (r.direction === 'debit' && detail && detail.child_id === c.id) {
            if (detail.category) request.expenseCategory = detail.category;
            if (detail.description) request.expenseDescription = detail.description;
          }
          return request;
        }),
      pendingReports: tables.task_reports.filter(r => r.child_id === c.id && r.status === 'pending')
        .map(r => ({ id: r.id, taskName: taskName(r.task_id) })),
      redemptions: tables.redemptions.filter(r => r.child_id === c.id &&
        ['pending', 'reserved'].includes(r.status))
        .map(r => ({ id: r.id, rewardName: rewardName(r.reward_id), points: r.points, status: r.status }))
    });
  }
  return { ok: true, code: 'STATE', mode: input.mode, children,
    tasks: m4TasksFromTables_(tables), rewards: m4RewardsFromTables_(tables) };
}
// 批次讀取：每次 RPC 各表只讀一次。舊版 m4State_ 先讀 5 張表，
// 再對每位孩子各呼叫 moneyBalance_/pointsBalance_，每者又重讀
// money_ledger/point_ledger 與帳戶紀錄，同一張帳本每位孩子讀兩次。
// 這裡不跨 RPC 快取：每次呼叫都重新讀取，失效即等於重新讀取。
// 注意：不用 readAllM2Records_，因為它每次 resolve 都重讀表頭，
// 每表要 4 次呼叫（表頭值＋表頭公式＋資料值＋資料公式）；這裡把
// 表頭與資料列放在同一個範圍一次讀回，每表 2 次呼叫，驗證與
// readAllM2Records_ 相同（欄數與表頭名稱、任一儲存格不得含公式、
// 每列符合 validateM1Record_ 且 id 不重複）。
function m4ReadStateTables_(ss) {
  const tables = {};
  // M9：新增 wallets、transfers、vault_interest_rules、savings_goals 四張表，
  // 每表仍只讀一次（見 m4ReadTableOnce_ 註解）。
  for (const key of ['money_requests', 'task_reports', 'redemptions', 'tasks', 'rewards',
    'money_ledger', 'point_ledger', 'allowance_accounts', 'point_accounts',
    'wallets', 'transfers', 'vault_interest_rules', 'savings_goals']) {
    const read = m4ReadTableOnce_(ss, key);
    if (!read.ok) return { ok: false, code: 'CONFIGURATION', step: read.step || ('read-table:' + key) };
    tables[key] = read.records;
  }
  const expenseSheet = ss.getSheetByName(M1_EXPENSE_DETAILS.name);
  tables.expense_details = [];
  if (expenseSheet && expenseSheet.getLastRow() > 0) {
    const read = readAllM2Records_(ss, 'expense_details');
    if (!read.ok) return read;
    tables.expense_details = read.records;
  }
  return { ok: true, code: 'FOUND', tables };
}
function m4ReadTableOnce_(ss, tableKey) {
  const schema = M1_SCHEMA[tableKey];
  if (!schema) return { ok: false, code: 'CONFIGURATION', step: 'read-table:' + tableKey + ':no-schema' };
  const sheet = ss.getSheetByName(schema.name);
  if (!sheet || sheet.getLastColumn() !== schema.columns.length) {
    return { ok: false, code: 'CONFIGURATION',
      step: 'read-table:' + tableKey + ':column-count:' +
        (sheet ? sheet.getLastColumn() : 'missing') };
  }
  const rowCount = sheet.getLastRow() - 1;
  const range = sheet.getRange(1, 1, rowCount + 1, schema.columns.length);
  const values = range.getValues();
  const formulas = range.getFormulas();
  if (!schema.columns.every((column, index) => values[0][index] === column.name) ||
      formulas.some(row => row.some(Boolean))) {
    const badHeader = schema.columns.findIndex((column, index) =>
      values[0][index] !== column.name);
    return { ok: false, code: 'CONFIGURATION',
      step: 'read-table:' + tableKey + ':' +
        (badHeader >= 0 ? 'header:col' + (badHeader + 1) : 'formula') };
  }
  const records = values.slice(1).map(rowValues =>
    Object.fromEntries(schema.columns.map((column, index) =>
      [column.name, m1NormalizeCellValue_(column, rowValues[index])])));
  const ids = new Set();
  for (let rowIndex = 0; rowIndex < records.length; rowIndex++) {
    const record = records[rowIndex];
    const rowNumber = rowIndex + 2;
    if (ids.has(record.id)) {
      return { ok: false, code: 'CONFIGURATION',
        step: 'read-table:' + tableKey + ':row' + rowNumber + ':duplicate-id' };
    }
    if (!validateM1Record_(tableKey, record)) {
      // 指名第一個壞掉的欄位、值型別與壞值原文（診斷用）：例如
      // read-table:money_requests:row2:status:string:"approved "。
      const badField = schema.columns.find(column => {
        const value = record[column.name];
        return !(value === undefined || value === '' ? !column.required
          : validateM1Value_(column, value));
      });
      const badName = badField ? badField.name : 'invalid';
      return { ok: false, code: 'CONFIGURATION',
        step: 'read-table:' + tableKey + ':row' + rowNumber + ':' + badName +
          ':' + typeof record[badName] + ':' + m1BadValueText_(record[badName]) };
    }
    ids.add(record.id);
  }
  return { ok: true, code: 'FOUND', records };
}
// 與 pointsBalance_ 相同的驗證，改用已讀入的表在記憶體內計算：
// reserve/deliver/release/reverse 語意、reverse 只沖正 award 且點數須一致、
// 重複 request_id 與帳戶/孩子不符皆為 CONFIGURATION，負餘額亦然。
function m4PointsBalanceFromTables_(tables, actor, childId, accountId) {
  if (!authorize_(actor, 'readChild', childId).ok) return { ok: false, code: 'DENIED' };
  const account = tables.point_accounts.find(r => r.id === accountId);
  if (!account || account.child_id !== childId) return { ok: false, code: 'NOT_FOUND' };
  const ledger = tables.point_ledger;
  const byId = new Map(ledger.map(e => [e.id, e]));
  const seenRequestIds = new Set();
  let availablePoints = 0;
  let reservedPoints = 0;
  for (const e of ledger) {
    if (seenRequestIds.has(e.request_id)) return { ok: false, code: 'CONFIGURATION' };
    seenRequestIds.add(e.request_id);
    if (e.account_id !== accountId) continue;
    if (e.child_id !== childId) return { ok: false, code: 'CONFIGURATION' };
    if (e.entry_type === 'award') availablePoints += e.points;
    else if (e.entry_type === 'reserve') { availablePoints -= e.points; reservedPoints += e.points; }
    else if (e.entry_type === 'deliver') reservedPoints -= e.points;
    else if (e.entry_type === 'release') { availablePoints += e.points; reservedPoints -= e.points; }
    else if (e.entry_type === 'reverse') {
      const original = byId.get(e.reverses_entry_id);
      if (!original || original.entry_type !== 'award' || original.points !== e.points) {
        return { ok: false, code: 'CONFIGURATION' };
      }
      availablePoints -= e.points;
    } else return { ok: false, code: 'CONFIGURATION' };
    if (!Number.isSafeInteger(availablePoints) || !Number.isSafeInteger(reservedPoints)) {
      return { ok: false, code: 'CONFIGURATION' };
    }
  }
  if (availablePoints < 0 || reservedPoints < 0) return { ok: false, code: 'CONFIGURATION' };
  return { ok: true, code: 'BALANCE', availablePoints, reservedPoints };
}
function m4Dispatch_(ss, actor, input, now) {
  // 正式模式：孩子來自工作簿名冊；沙盒模式：孩子是 M4_SEED 虛構孩子。
  const production = typeof isProductionMode_ === 'function' && isProductionMode_();
  const child = production ? productionChildById_(ss, input.childId)
    : M4_SEED.children.find(c => c.id === input.childId);
  const req = input.requestId;
  switch (input.action) {
    case 'submitMoney': {
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      // M9：支出必填想要／必要；未指定錢包預設隨身錢包。
      if (input.direction === 'debit' && !['want', 'need'].includes(input.wantNeed)) {
        return { ok: false, code: 'INVALID' };
      }
      if (input.direction === 'credit' && input.wantNeed) {
        return { ok: false, code: 'INVALID' };
      }
      let walletId = input.walletId || '';
      if (!walletId) {
        const pocket = resolveWalletForType_(ss, child.id, 'pocket');
        if (!pocket.ok) return pocket;
        walletId = pocket.record.id;
      }
      return createMoneyRequest_(ss, actor, { id: deriveM2Uuid_(req, '4'), childId: child.id,
        accountId: child.moneyAccountId, direction: input.direction,
        amountMinor: input.amountMinor, walletId, wantNeed: input.wantNeed || '',
        expenseCategory: input.expenseCategory, expenseDescription: input.expenseDescription, now });
    }
    case 'approveMoney': {
      const prior = readM1Record_(ss, 'money_requests', input.targetId);
      if (prior.ok && prior.record.status === 'approved') return { ok: true, code: 'DUPLICATE' };
      return approveMoneyRequest_(ss, actor, { requestId: req, moneyRequestId: input.targetId, now });
    }
    case 'rejectMoney':
      return rejectMoneyRequest_(ss, actor, { moneyRequestId: input.targetId, now });
    case 'submitTaskReport':
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      return createTaskReport_(ss, actor, { id: deriveM2Uuid_(req, '4'), childId: child.id,
        taskId: input.targetId, now });
    case 'approveTaskReport': {
      const report = readM1Record_(ss, 'task_reports', input.targetId);
      if (!report.ok) return report;
      if (report.record.status === 'approved') return { ok: true, code: 'DUPLICATE' };
      const pointAccountId = production
        ? productionPointAccountId_(ss, report.record.child_id)
        : (M4_SEED.children.find(c => c.id === report.record.child_id) || {}).pointAccountId;
      if (!pointAccountId) return { ok: false, code: 'NOT_FOUND' };
      return approveTaskReport_(ss, actor, { requestId: req, taskReportId: input.targetId,
        accountId: pointAccountId, now });
    }
    case 'rejectTaskReport':
      return rejectTaskReport_(ss, actor, { taskReportId: input.targetId, now });
    case 'submitRedemption':
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      return createRedemption_(ss, actor, { id: deriveM2Uuid_(req, '4'), childId: child.id,
        accountId: child.pointAccountId, rewardId: input.targetId, now });
    case 'reserveRedemption': {
      const prior = readM1Record_(ss, 'redemptions', input.targetId);
      if (prior.ok && prior.record.status === 'reserved') return { ok: true, code: 'DUPLICATE' };
      return reserveRedemption_(ss, actor, { requestId: req, redemptionId: input.targetId, now });
    }
    case 'deliverRedemption': {
      const prior = readM1Record_(ss, 'redemptions', input.targetId);
      if (prior.ok && prior.record.status === 'delivered') return { ok: true, code: 'DUPLICATE' };
      return deliverRedemption_(ss, actor, { requestId: req, redemptionId: input.targetId, now });
    }
    case 'cancelRedemption': {
      const prior = readM1Record_(ss, 'redemptions', input.targetId);
      if (prior.ok && prior.record.status === 'canceled') return { ok: true, code: 'DUPLICATE' };
      return cancelRedemption_(ss, actor, { requestId: req, redemptionId: input.targetId, now });
    }
    case 'rejectRedemption': {
      const prior = readM1Record_(ss, 'redemptions', input.targetId);
      if (prior.ok && prior.record.status === 'rejected') return { ok: true, code: 'DUPLICATE' };
      return rejectRedemption_(ss, actor, { requestId: req, redemptionId: input.targetId, now });
    }
    case 'createTask': case 'createReward': {
      const table = input.action === 'createTask' ? 'tasks' : 'rewards';
      const id = deriveM2Uuid_(req, '4');
      const prior = readM1Record_(ss, table, id);
      if (prior.ok) {
        if (input.action === 'createReward') {
          return prior.record.display_name === input.displayName.trim() &&
            prior.record.points === input.points
            ? { ok: true, code: 'DUPLICATE' } : { ok: false, code: 'RECORD_CONFLICT' };
        }
        const sameReward = (prior.record.reward_type || 'points') === (input.rewardType || 'points') &&
          (prior.record.reward_amount_minor || '') === (input.rewardAmountMinor || '') &&
          (prior.record.reward_wallet || 'pocket') === (input.rewardWallet || 'pocket') &&
          (prior.record.points || '') === (input.points || '');
        return prior.record.display_name === input.displayName.trim() && sameReward
          ? { ok: true, code: 'DUPLICATE' } : { ok: false, code: 'RECORD_CONFLICT' };
      }
      if (input.action === 'createReward') {
        return createReward_(ss, actor, { id, displayName: input.displayName.trim(),
          points: input.points, now });
      }
      // M9：任務獎勵可給點數或金錢；金錢獎勵須指定金額與入帳錢包。
      return createTask_(ss, actor, { id, displayName: input.displayName.trim(),
        points: input.points, rewardType: input.rewardType || 'points',
        rewardAmountMinor: input.rewardAmountMinor,
        rewardWallet: input.rewardWallet || 'pocket', now });
    }
    case 'submitTransfer':
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      return createTransfer_(ss, actor, { id: deriveM2Uuid_(req, '4'), childId: child.id,
        fromWalletId: input.fromWallet, toWalletId: input.toWallet,
        amountMinor: input.amountMinor, now });
    case 'approveTransfer': {
      const prior = readM1Record_(ss, 'transfers', input.targetId);
      if (prior.ok && prior.record.status === 'approved') return { ok: true, code: 'DUPLICATE' };
      return approveTransfer_(ss, actor, { requestId: req, transferId: input.targetId, now });
    }
    case 'rejectTransfer':
      return rejectTransfer_(ss, actor, { transferId: input.targetId, now });
    case 'createVaultInterestRule':
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      return createVaultInterestRule_(ss, actor, { id: deriveM2Uuid_(req, '4'),
        childId: child.id, walletId: input.walletId, dueAt: input.dueAt,
        amountMinor: input.amountMinor, now });
    case 'approveVaultInterest': {
      const prior = readM1Record_(ss, 'vault_interest_rules', input.targetId);
      if (prior.ok && prior.record.status === 'issued') return { ok: true, code: 'DUPLICATE' };
      return approveVaultInterest_(ss, actor, { requestId: req, ruleId: input.targetId, now });
    }
    case 'cancelVaultInterestRule':
      return cancelVaultInterestRule_(ss, actor, { ruleId: input.targetId, now });
    case 'createDream':
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      return createDreamGoal_(ss, actor, { id: deriveM2Uuid_(req, '4'), childId: child.id,
        displayName: input.displayName.trim(), targetAmountMinor: input.targetAmountMinor, now });
    case 'createTaskProposal':
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      return createTaskProposal_(ss, actor, { id: deriveM2Uuid_(req, '4'), childId: child.id,
        displayName: input.displayName.trim(), points: input.points,
        rewardType: input.rewardType || 'points',
        rewardAmountMinor: input.rewardAmountMinor,
        rewardWallet: input.rewardWallet || 'pocket', now });
    case 'approveTaskProposal': {
      const prior = readM1Record_(ss, 'tasks', input.targetId);
      if (prior.ok && prior.record.status === 'active') return { ok: true, code: 'DUPLICATE' };
      return approveTaskProposal_(ss, actor, { taskId: input.targetId, now });
    }
    case 'rejectTaskProposal':
      return rejectTaskProposal_(ss, actor, { taskId: input.targetId, now });
    case 'issueAllowance':
      if (!child) return { ok: false, code: 'NOT_FOUND' };
      return issueAllowance_(ss, actor, { requestId: req, childId: child.id,
        amountMinor: input.amountMinor, walletId: input.walletId || '',
        walletType: input.walletType || 'pocket', now });
    default: return { ok: false, code: 'DENIED' };
  }
}
function validM4StateInput_(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const keys = Object.keys(input).sort().join(',');
  if (input.mode === 'adult') return keys === 'mode';
  return input.mode === 'child' && keys === 'childId,mode' &&
    typeof input.childId === 'string' && new RegExp(M1_UUID_PATTERN).test(input.childId);
}
function validM4ActionInput_(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !M4_ACTIONS_.includes(input.action)) return false;
  const allowed = ['action', 'requestId', 'childId', 'targetId', 'direction',
    'amountMinor', 'displayName', 'points', 'fromWallet', 'toWallet', 'walletId',
    'walletType', 'wantNeed', 'dueAt', 'rewardType', 'rewardAmountMinor',
    'rewardWallet', 'targetAmountMinor', 'expenseCategory', 'expenseDescription'];
  if (Object.keys(input).some(k => !allowed.includes(k))) return false;
  const uuid = v => typeof v === 'string' && new RegExp(M1_UUID_PATTERN).test(v);
  const yuan = v => Number.isSafeInteger(v) && v >= 100 && v <= 10000000 && v % 100 === 0;
  const timestamp = v => typeof v === 'string' && new RegExp(M1_TIMESTAMP_PATTERN).test(v) &&
    new Date(v).toISOString() === v;
  const name = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 40 &&
    !/^\s*[=+@-]/.test(v);
  if (!uuid(input.requestId)) return false;
  const needChild = ['submitMoney', 'submitTaskReport', 'submitRedemption', 'submitTransfer',
    'createTaskProposal', 'issueAllowance', 'createVaultInterestRule', 'createDream']
    .includes(input.action);
  const needTarget = ['approveMoney', 'rejectMoney', 'approveTaskReport', 'rejectTaskReport',
    'submitTaskReport', 'submitRedemption', 'reserveRedemption', 'deliverRedemption',
    'cancelRedemption', 'rejectRedemption', 'approveTransfer', 'rejectTransfer',
    'approveVaultInterest', 'cancelVaultInterestRule', 'approveTaskProposal',
    'rejectTaskProposal'].includes(input.action);
  if (needChild && !uuid(input.childId)) return false;
  if (needTarget && !uuid(input.targetId)) return false;
  if (input.walletId !== undefined && !uuid(input.walletId)) return false;
  if (input.fromWallet !== undefined && !uuid(input.fromWallet)) return false;
  if (input.toWallet !== undefined && !uuid(input.toWallet)) return false;
  if (input.walletType !== undefined && !['pocket', 'dream', 'vault'].includes(input.walletType)) {
    return false;
  }
  if (input.wantNeed !== undefined && !['want', 'need'].includes(input.wantNeed)) return false;
  for (const key of ['expenseCategory', 'expenseDescription']) {
    if (input[key] !== undefined && (input.action !== 'submitMoney' || input.direction !== 'debit' ||
        !validM2Value_(input, key))) return false;
  }
  if (input.rewardType !== undefined && !['points', 'money'].includes(input.rewardType)) {
    return false;
  }
  if (input.rewardWallet !== undefined &&
      !['pocket', 'dream', 'vault'].includes(input.rewardWallet)) {
    return false;
  }
  // 任務獎勵：點數用 points，金錢用 rewardAmountMinor（分）。
  const rewardOk = () => {
    if ((input.rewardType || 'points') === 'money') {
      return yuan(input.rewardAmountMinor) &&
        (input.points === undefined || input.points === '');
    }
    return Number.isSafeInteger(input.points) && input.points >= 1 && input.points <= 10000;
  };
  if (input.action === 'submitMoney') {
    if (input.direction === 'debit') {
      return ['want', 'need'].includes(input.wantNeed) && yuan(input.amountMinor);
    }
    return input.direction === 'credit' && input.wantNeed === undefined &&
      yuan(input.amountMinor);
  }
  if (input.action === 'submitTransfer') {
    return uuid(input.fromWallet) && uuid(input.toWallet) &&
      input.fromWallet !== input.toWallet && yuan(input.amountMinor);
  }
  if (input.action === 'createVaultInterestRule') {
    return timestamp(input.dueAt) && yuan(input.amountMinor);
  }
  if (input.action === 'createDream') {
    return name(input.displayName) && yuan(input.targetAmountMinor);
  }
  if (input.action === 'issueAllowance') {
    return yuan(input.amountMinor);
  }
  if (input.action === 'createTaskProposal') {
    return name(input.displayName) && rewardOk();
  }
  if (['createTask', 'createReward'].includes(input.action)) {
    if (!name(input.displayName)) return false;
    return input.action === 'createReward'
      ? Number.isSafeInteger(input.points) && input.points >= 1 && input.points <= 10000
      : rewardOk();
  }
  return true;
}

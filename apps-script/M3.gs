// M3 集點與獎勵：任務、完成回報、點數核准、獎勵、預留點數、兌換取消/交付。
// 僅單一已驗證擁有者模式；機構多人與孩子獨立登入維持關閉（M5 前不開放）。
// 核心函式皆為內部函式，不接受 client role/user_id；actor 由伺服器端組裝並經
// authorize_ 檢查角色與孩子範圍。點數流水只追加、不修改、不刪除；
// 核發/預留/交付/返還/沖正皆以 request_id 防重，重放不重複異動點數。
// 點數語意：award 增加可用；reserve 可用轉預留；deliver 消耗預留（可用不變）；
// release 預留返還可用；reverse 僅沖正 award（扣回可用，不可使可用為負）。

const M3_WORKBOOK_NAME = 'Growth Ledger M3 Sandbox';
const M3_FIXTURE_TIME = '2026-01-01T00:00:00.000Z';
const M3_FIXTURE = Object.freeze({
  adultId: '00000000-0000-4000-8000-000000000301',
  childId: '00000000-0000-4000-8000-000000000302',
  accountId: '00000000-0000-4000-8000-000000000303',
  taskId: '00000000-0000-4000-8000-000000000304',
  task2Id: '00000000-0000-4000-8000-000000000305',
  reportId: '00000000-0000-4000-8000-000000000306',
  report2Id: '00000000-0000-4000-8000-000000000307',
  rejectReportId: '00000000-0000-4000-8000-000000000308',
  rewardId: '00000000-0000-4000-8000-000000000309',
  reward2Id: '00000000-0000-4000-8000-000000000310',
  redemptionId: '00000000-0000-4000-8000-000000000311',
  redemption2Id: '00000000-0000-4000-8000-000000000312',
  redemption3Id: '00000000-0000-4000-8000-000000000313',
  awardRequestId: '00000000-0000-4000-8000-000000000314',
  award2RequestId: '00000000-0000-4000-8000-000000000315',
  reserveRequestId: '00000000-0000-4000-8000-000000000316',
  deliverRequestId: '00000000-0000-4000-8000-000000000317',
  reserve2RequestId: '00000000-0000-4000-8000-000000000318',
  cancelRequestId: '00000000-0000-4000-8000-000000000319',
  reserve3RequestId: '00000000-0000-4000-8000-000000000320',
  reversalRequestId: '00000000-0000-4000-8000-000000000321',
  taskPoints: 60, task2Points: 40, rewardPoints: 50, reward2Points: 20
});

// 唯一公開入口：不接受參數，僅已驗證的單一擁有者可呼叫。
function runM3SandboxCheck() {
  const ownerEmail = arguments.length === 0 ? verifiedOwnerEmail_() : '';
  if (!ownerEmail) return { ok: false, code: 'DENIED' };
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  const spreadsheet = openOrCreateM3Spreadsheet_(ownerEmail);
  if (!spreadsheet) return { ok: false, code: 'CONFIGURATION' };
  const initialized = initializeM1_(spreadsheet);
  if (!initialized.ok) return initialized;
  return runM3FixtureScenario_(spreadsheet);
}

function openM3Spreadsheet_(ownerEmail) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('M3_SPREADSHEET_ID');
    if (!id || !/^[A-Za-z0-9_-]{20,}$/.test(id)) return null;
    const spreadsheet = SpreadsheetApp.openById(id);
    const owner = spreadsheet.getOwner();
    if (spreadsheet.getName() !== M3_WORKBOOK_NAME || !owner ||
        normalizeEmail_(owner.getEmail()) !== ownerEmail) return null;
    return spreadsheet;
  } catch (error) { return null; }
}

function openOrCreateM3Spreadsheet_(ownerEmail) {
  const existingId = PropertiesService.getScriptProperties().getProperty('M3_SPREADSHEET_ID');
  if (existingId) return openM3Spreadsheet_(ownerEmail);
  try {
    const spreadsheet = SpreadsheetApp.create(M3_WORKBOOK_NAME);
    const sheets = spreadsheet.getSheets();
    if (sheets.length !== 1) return null;
    sheets[0].setName(M1_SENTINEL_SHEET);
    PropertiesService.getScriptProperties().setProperty('M3_SPREADSHEET_ID', spreadsheet.getId());
    SpreadsheetApp.flush();
    return openM3Spreadsheet_(ownerEmail);
  } catch (error) { return null; }
}

// 虛構情境（冪等可重跑）：核發 60+40=100 → 重放防重 → 預留 50 交付 →
// 預留 20 取消返還 → 點數不足預留拒絕並拒絕申請 → 回報拒絕 →
// 沖正 40 核發 → 可用 10、預留 0、流水 7 筆。
function runM3FixtureScenario_(spreadsheet) {
  try {
    const lock = LockService.getScriptLock();
    if (!lock || !lock.tryLock(5000)) return { ok: false, code: 'BUSY' };
    try {
      const ready = checkM1Schema_(spreadsheet);
      if (!ready.ok) return ready;
      const f = M3_FIXTURE;
      const now = M3_FIXTURE_TIME;
      const actor = { id: f.adultId, role: 'owner', status: 'active', childIds: [f.childId] };
      const steps = [
        () => ensureM2Record_(spreadsheet, 'adults', { id: f.adultId, display_name: '虛構成人甲', status: 'active', created_at: now, updated_at: now }),
        () => ensureM2Record_(spreadsheet, 'children', { id: f.childId, display_name: '虛構兒少甲', status: 'active', created_at: now, updated_at: now }),
        () => ensurePointAccount_(spreadsheet, actor, { id: f.accountId, childId: f.childId, now }),
        () => createTask_(spreadsheet, actor, { id: f.taskId, displayName: '虛構任務甲', points: f.taskPoints, now }),
        () => createTask_(spreadsheet, actor, { id: f.task2Id, displayName: '虛構任務乙', points: f.task2Points, now }),
        () => createTaskReport_(spreadsheet, actor, { id: f.reportId, childId: f.childId, taskId: f.taskId, now }),
        () => createTaskReport_(spreadsheet, actor, { id: f.report2Id, childId: f.childId, taskId: f.task2Id, now }),
        () => createTaskReport_(spreadsheet, actor, { id: f.rejectReportId, childId: f.childId, taskId: f.taskId, now }),
        () => approveTaskReport_(spreadsheet, actor, { requestId: f.awardRequestId, taskReportId: f.reportId, accountId: f.accountId, now }),
        () => approveTaskReport_(spreadsheet, actor, { requestId: f.award2RequestId, taskReportId: f.report2Id, accountId: f.accountId, now }),
        () => {
          const replay = approveTaskReport_(spreadsheet, actor, { requestId: f.awardRequestId, taskReportId: f.reportId, accountId: f.accountId, now });
          return replay.ok && replay.code === 'DUPLICATE' ? { ok: true, code: 'REPLAY_SAFE' } : { ok: false, code: 'REPLAY_FAILED' };
        },
        () => createReward_(spreadsheet, actor, { id: f.rewardId, displayName: '虛構獎勵甲', points: f.rewardPoints, now }),
        () => createReward_(spreadsheet, actor, { id: f.reward2Id, displayName: '虛構獎勵乙', points: f.reward2Points, now }),
        () => createRedemption_(spreadsheet, actor, { id: f.redemptionId, childId: f.childId, accountId: f.accountId, rewardId: f.rewardId, now }),
        () => reserveRedemption_(spreadsheet, actor, { requestId: f.reserveRequestId, redemptionId: f.redemptionId, now }),
        () => deliverRedemption_(spreadsheet, actor, { requestId: f.deliverRequestId, redemptionId: f.redemptionId, now }),
        () => createRedemption_(spreadsheet, actor, { id: f.redemption2Id, childId: f.childId, accountId: f.accountId, rewardId: f.reward2Id, now }),
        () => reserveRedemption_(spreadsheet, actor, { requestId: f.reserve2RequestId, redemptionId: f.redemption2Id, now }),
        () => cancelRedemption_(spreadsheet, actor, { requestId: f.cancelRequestId, redemptionId: f.redemption2Id, now }),
        () => createRedemption_(spreadsheet, actor, { id: f.redemption3Id, childId: f.childId, accountId: f.accountId, rewardId: f.rewardId, now }),
        // 可用 50，獎勵需 50 預留本可成功；先沖正後可用 10 再驗不足，故此步改在沖正後。
        () => {
          const award2 = findPointLedgerByRequestId_(spreadsheet, f.award2RequestId);
          return award2.ok
            ? reversePointEntry_(spreadsheet, actor, { requestId: f.reversalRequestId, entryId: award2.record.id, now })
            : award2;
        },
        () => {
          const attempt = reserveRedemption_(spreadsheet, actor, { requestId: f.reserve3RequestId, redemptionId: f.redemption3Id, now });
          return (!attempt.ok && attempt.code === 'INSUFFICIENT') || attempt.code === 'NOT_PENDING'
            ? { ok: true, code: 'INSUFFICIENT_SAFE' } : { ok: false, code: 'INSUFFICIENT_FAILED' };
        },
        () => rejectRedemption_(spreadsheet, actor, { requestId: f.reserve3RequestId, redemptionId: f.redemption3Id, now }),
        () => rejectTaskReport_(spreadsheet, actor, { taskReportId: f.rejectReportId, now })
      ];
      for (const step of steps) {
        const result = step();
        if (!result.ok) return { ok: false, code: result.code || 'M3_FAILED' };
      }
      SpreadsheetApp.flush();
      const balance = pointsBalance_(spreadsheet, actor, f.childId, f.accountId);
      const ledger = readAllM2Records_(spreadsheet, 'point_ledger');
      if (!balance.ok || balance.availablePoints !== 10 || balance.reservedPoints !== 0 ||
          !ledger.ok || ledger.records.length !== 7) {
        return { ok: false, code: 'M3_FAILED' };
      }
      return { ok: true, code: 'M3_VERIFIED', availablePoints: balance.availablePoints,
        reservedPoints: balance.reservedPoints, ledgerCount: ledger.records.length };
    } finally { lock.releaseLock(); }
  } catch (error) { return { ok: false, code: 'M3_FAILED' }; }
}

function ensurePointAccount_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['id', 'childId', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) return { ok: false, code: 'DENIED' };
  const child = readM1Record_(spreadsheet, 'children', input.childId);
  if (!child.ok || child.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  return ensureM2Record_(spreadsheet, 'point_accounts', {
    id: input.id, child_id: input.childId, status: 'active',
    created_at: input.now, updated_at: input.now });
}

function createTask_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['id', 'displayName', 'now'],
      ['points', 'rewardType', 'rewardAmountMinor', 'rewardWallet']) ||
      !authorize_(actor, 'manageMembers').ok) return { ok: false, code: 'DENIED' };
  // M9：獎勵分點數或金錢。點數沿用 points；金錢須給 rewardAmountMinor
  //（分），入帳錢包預設 pocket，points 欄留空。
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
  return ensureM2Record_(spreadsheet, 'tasks', {
    id: input.id, display_name: input.displayName,
    points: rewardType === 'money' ? '' : input.points,
    reward_type: rewardType,
    reward_amount_minor: rewardType === 'money' ? input.rewardAmountMinor : '',
    reward_wallet: rewardType === 'money' ? (input.rewardWallet || 'pocket') : '',
    proposed_by_child_id: '', status: 'active',
    created_at: input.now, updated_at: input.now });
}

function createReward_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['id', 'displayName', 'points', 'now']) ||
      !authorize_(actor, 'manageMembers').ok) return { ok: false, code: 'DENIED' };
  return ensureM2Record_(spreadsheet, 'rewards', {
    id: input.id, display_name: input.displayName, points: input.points, status: 'active',
    created_at: input.now, updated_at: input.now });
}

function archiveCatalogItem_(spreadsheet, actor, tableKey, input) {
  if (!validM3Input_(input, ['id', 'now']) ||
      !authorize_(actor, 'manageMembers').ok) return { ok: false, code: 'DENIED' };
  const item = readM1Record_(spreadsheet, tableKey, input.id);
  if (!item.ok) return item;
  if (item.record.status === 'archived') return { ok: true, code: 'DUPLICATE' };
  const updated = updateM2RecordStatus_(spreadsheet, tableKey, input.id, 'archived', input.now);
  return updated.ok ? { ok: true, code: 'ARCHIVED' } : updated;
}
function archiveTask_(spreadsheet, actor, input) { return archiveCatalogItem_(spreadsheet, actor, 'tasks', input); }
function archiveReward_(spreadsheet, actor, input) { return archiveCatalogItem_(spreadsheet, actor, 'rewards', input); }

function createTaskReport_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['id', 'childId', 'taskId', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) return { ok: false, code: 'DENIED' };
  const task = readM1Record_(spreadsheet, 'tasks', input.taskId);
  if (!task.ok || task.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  const child = readM1Record_(spreadsheet, 'children', input.childId);
  if (!child.ok || child.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  const existing = readM1Record_(spreadsheet, 'task_reports', input.id);
  if (existing.ok) {
    const r = existing.record;
    const same = r.child_id === input.childId && r.task_id === input.taskId &&
      r.submitted_by_type === 'adult' && r.submitted_by_id === actor.id;
    return same ? { ok: true, code: 'ALREADY_PRESENT', status: r.status }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (existing.code !== 'NOT_FOUND') return existing;
  const append = appendM1Record_(spreadsheet, 'task_reports', {
    id: input.id, child_id: input.childId, task_id: input.taskId,
    submitted_by_type: 'adult', submitted_by_id: actor.id, status: 'pending',
    created_at: input.now, updated_at: input.now });
  return append.ok ? { ok: true, code: 'CREATED', status: 'pending' } : append;
}

// 點數核准：追加 award 流水，點數取自任務設定（client 不可指定）。
// M9：金錢獎勵任務改發金錢流水到指定錢包（預設隨身錢包），點數不動。
function approveTaskReport_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['requestId', 'taskReportId', 'accountId', 'now'])) {
    return { ok: false, code: 'INVALID' };
  }
  const report = readM1Record_(spreadsheet, 'task_reports', input.taskReportId);
  if (!report.ok) return report;
  const r = report.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) return { ok: false, code: 'DENIED' };
  const task = readM1Record_(spreadsheet, 'tasks', r.task_id);
  if (!task.ok) return task;
  if ((task.record.reward_type || 'points') === 'money') {
    return approveTaskReportMoney_(spreadsheet, actor, r, task.record, input);
  }
  if (!Number.isSafeInteger(task.record.points) || task.record.points < 1) {
    return { ok: false, code: 'INVALID' };
  }
  const prior = findPointLedgerByRequestId_(spreadsheet, input.requestId);
  if (prior.ok) {
    const e = prior.record;
    const same = e.entry_type === 'award' && e.task_report_id === r.id &&
      e.child_id === r.child_id && e.account_id === input.accountId &&
      e.points === task.record.points && !e.reverses_entry_id;
    if (!same) return { ok: false, code: 'RECORD_CONFLICT' };
    const repaired = finalizeTaskApproval_(spreadsheet, actor, r, input);
    return repaired.ok ? { ok: true, code: 'DUPLICATE', entryId: e.id } : repaired;
  }
  if (prior.code !== 'NOT_FOUND') return prior;
  if (r.status !== 'pending') return { ok: false, code: 'NOT_PENDING' };
  const account = activePointAccountForChild_(spreadsheet, r.child_id, input.accountId);
  if (!account.ok) return account;
  const entry = {
    id: deriveM2Uuid_(input.requestId, '1'), child_id: r.child_id, account_id: input.accountId,
    task_report_id: r.id, redemption_id: '', request_id: input.requestId,
    entry_type: 'award', points: task.record.points, reverses_entry_id: '',
    posted_by_adult_id: actor.id, created_at: input.now };
  const append = appendM1Record_(spreadsheet, 'point_ledger', entry);
  if (!append.ok) return append;
  const finalized = finalizeTaskApproval_(spreadsheet, actor, r, input);
  return finalized.ok ? { ok: true, code: 'APPROVED', entryId: entry.id } : finalized;
}

function approveTaskReportMoney_(spreadsheet, actor, report, task, input) {
  const amount = task.reward_amount_minor;
  if (!Number.isSafeInteger(amount) || amount < 1) return { ok: false, code: 'INVALID' };
  const walletType = task.reward_wallet || 'pocket';
  const wallet = resolveWalletForType_(spreadsheet, report.child_id, walletType);
  if (!wallet.ok) return wallet;
  const accounts = readAllM2Records_(spreadsheet, 'allowance_accounts');
  if (!accounts.ok) return accounts;
  const moneyAccount = accounts.records.find(a => a.child_id === report.child_id &&
    a.status === 'active');
  if (!moneyAccount) return { ok: false, code: 'NOT_FOUND' };
  const prior = findLedgerByRequestId_(spreadsheet, input.requestId);
  if (prior.ok) {
    const e = prior.record;
    const same = e.direction === 'credit' && e.task_report_id === report.id &&
      e.child_id === report.child_id && e.account_id === moneyAccount.id &&
      e.wallet_id === wallet.record.id && e.amount_minor === amount &&
      !e.reverses_entry_id && !e.money_request_id;
    if (!same) return { ok: false, code: 'RECORD_CONFLICT' };
    const repaired = finalizeTaskApproval_(spreadsheet, actor, report, input);
    return repaired.ok ? { ok: true, code: 'DUPLICATE', entryId: e.id } : repaired;
  }
  if (prior.code !== 'NOT_FOUND') return prior;
  if (report.status !== 'pending') return { ok: false, code: 'NOT_PENDING' };
  const entry = {
    id: deriveM2Uuid_(input.requestId, '1'), child_id: report.child_id,
    account_id: moneyAccount.id, money_request_id: '', request_id: input.requestId,
    direction: 'credit', amount_minor: amount, wallet_id: wallet.record.id,
    task_report_id: report.id, reverses_entry_id: '',
    posted_by_adult_id: actor.id, created_at: input.now };
  const append = appendM1Record_(spreadsheet, 'money_ledger', entry);
  if (!append.ok) return append;
  const finalized = finalizeTaskApproval_(spreadsheet, actor, report, input);
  return finalized.ok ? { ok: true, code: 'APPROVED', entryId: entry.id } : finalized;
}

function finalizeTaskApproval_(spreadsheet, actor, report, input) {
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(input.requestId, '2'), child_id: report.child_id,
    subject_type: 'task_report', subject_id: report.id,
    reviewed_by_adult_id: actor.id, decision: 'approved', created_at: input.now });
  if (!review.ok) return review;
  if (report.status === 'approved') return { ok: true, code: 'ALREADY_APPROVED' };
  return updateM2RecordStatus_(spreadsheet, 'task_reports', report.id, 'approved', input.now);
}

function rejectTaskReport_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['taskReportId', 'now'])) return { ok: false, code: 'INVALID' };
  const report = readM1Record_(spreadsheet, 'task_reports', input.taskReportId);
  if (!report.ok) return report;
  const r = report.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) return { ok: false, code: 'DENIED' };
  if (r.status === 'rejected') return { ok: true, code: 'DUPLICATE' };
  if (r.status !== 'pending') return { ok: false, code: 'NOT_PENDING' };
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(r.id, '3'), child_id: r.child_id, subject_type: 'task_report',
    subject_id: r.id, reviewed_by_adult_id: actor.id, decision: 'rejected', created_at: input.now });
  if (!review.ok) return review;
  const updated = updateM2RecordStatus_(spreadsheet, 'task_reports', r.id, 'rejected', input.now);
  return updated.ok ? { ok: true, code: 'REJECTED' } : updated;
}

function createRedemption_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['id', 'childId', 'accountId', 'rewardId', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) return { ok: false, code: 'DENIED' };
  const account = activePointAccountForChild_(spreadsheet, input.childId, input.accountId);
  if (!account.ok) return account;
  const reward = readM1Record_(spreadsheet, 'rewards', input.rewardId);
  if (!reward.ok || reward.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  const existing = readM1Record_(spreadsheet, 'redemptions', input.id);
  if (existing.ok) {
    const r = existing.record;
    const same = r.child_id === input.childId && r.account_id === input.accountId &&
      r.reward_id === input.rewardId && r.points === reward.record.points &&
      r.submitted_by_type === 'adult' && r.submitted_by_id === actor.id;
    return same ? { ok: true, code: 'ALREADY_PRESENT', status: r.status }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (existing.code !== 'NOT_FOUND') return existing;
  // 點數快照取自獎勵目錄，client 不可指定或竄改。
  const append = appendM1Record_(spreadsheet, 'redemptions', {
    id: input.id, child_id: input.childId, account_id: input.accountId, reward_id: input.rewardId,
    submitted_by_type: 'adult', submitted_by_id: actor.id,
    points: reward.record.points, status: 'pending',
    created_at: input.now, updated_at: input.now });
  return append.ok ? { ok: true, code: 'CREATED', status: 'pending' } : append;
}

// 預留：可用點數不足拒絕（不超扣）；request_id 防重。
function reserveRedemption_(spreadsheet, actor, input) {
  return transitionRedemption_(spreadsheet, actor, input, 'reserve');
}
function deliverRedemption_(spreadsheet, actor, input) {
  return transitionRedemption_(spreadsheet, actor, input, 'deliver');
}
function cancelRedemption_(spreadsheet, actor, input) {
  return transitionRedemption_(spreadsheet, actor, input, 'cancel');
}
function rejectRedemption_(spreadsheet, actor, input) {
  return transitionRedemption_(spreadsheet, actor, input, 'reject');
}

function transitionRedemption_(spreadsheet, actor, input, action) {
  if (!validM3Input_(input, ['requestId', 'redemptionId', 'now'])) {
    return { ok: false, code: 'INVALID' };
  }
  const found = readM1Record_(spreadsheet, 'redemptions', input.redemptionId);
  if (!found.ok) return found;
  const r = found.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) return { ok: false, code: 'DENIED' };

  const entryType = { reserve: 'reserve', deliver: 'deliver', cancel: 'release', reject: 'release' }[action];
  const targetStatus = { reserve: 'reserved', deliver: 'delivered', cancel: 'canceled', reject: 'rejected' }[action];
  const prior = findPointLedgerByRequestId_(spreadsheet, input.requestId);
  if (prior.ok) {
    const e = prior.record;
    const same = e.entry_type === entryType && e.redemption_id === r.id &&
      e.child_id === r.child_id && e.account_id === r.account_id && e.points === r.points;
    if (!same) return { ok: false, code: 'RECORD_CONFLICT' };
    const repaired = finalizeRedemption_(spreadsheet, actor, r, input, action, targetStatus);
    return repaired.ok ? { ok: true, code: 'DUPLICATE', entryId: e.id } : repaired;
  }
  if (prior.code !== 'NOT_FOUND') return prior;

  if (r.status === targetStatus && (action === 'cancel' || action === 'reject')) {
    return { ok: true, code: 'DUPLICATE' };
  }
  const allowedFrom = {
    reserve: ['pending'], deliver: ['reserved'],
    cancel: ['pending', 'reserved'], reject: ['pending', 'reserved']
  }[action];
  if (!allowedFrom.includes(r.status)) return { ok: false, code: 'NOT_PENDING' };

  // pending 取消/拒絕未預留，不寫流水；其餘追加對應流水。
  const needsEntry = !(r.status === 'pending' && (action === 'cancel' || action === 'reject'));
  let entryId = '';
  if (needsEntry) {
    const account = activePointAccountForChild_(spreadsheet, r.child_id, r.account_id);
    if (!account.ok) return account;
    if (action === 'reserve') {
      const balance = pointsBalance_(spreadsheet, actor, r.child_id, r.account_id);
      if (!balance.ok) return balance;
      if (balance.availablePoints < r.points) return { ok: false, code: 'INSUFFICIENT' };
    }
    const entry = {
      id: deriveM2Uuid_(input.requestId, '1'), child_id: r.child_id, account_id: r.account_id,
      task_report_id: '', redemption_id: r.id, request_id: input.requestId,
      entry_type: entryType, points: r.points, reverses_entry_id: '',
      posted_by_adult_id: actor.id, created_at: input.now };
    const append = appendM1Record_(spreadsheet, 'point_ledger', entry);
    if (!append.ok) return append;
    entryId = entry.id;
  }
  const finalized = finalizeRedemption_(spreadsheet, actor, r, input, action, targetStatus);
  if (!finalized.ok) return finalized;
  const codes = { reserve: 'RESERVED', deliver: 'DELIVERED', cancel: 'CANCELED', reject: 'REJECTED' };
  return { ok: true, code: codes[action], entryId };
}

function finalizeRedemption_(spreadsheet, actor, redemption, input, action, targetStatus) {
  if (action === 'reject') {
    const review = ensureReview_(spreadsheet, {
      id: deriveM2Uuid_(input.requestId, '2'), child_id: redemption.child_id,
      subject_type: 'redemption', subject_id: redemption.id,
      reviewed_by_adult_id: actor.id, decision: 'rejected', created_at: input.now });
    if (!review.ok) return review;
  }
  // 重放修復只補齊未完成狀態，不把已前進的狀態倒退（例如交付後重放預留）。
  const order = { pending: 0, reserved: 1, delivered: 2, canceled: 2, rejected: 2 };
  if (order[redemption.status] >= order[targetStatus]) return { ok: true, code: 'ALREADY_FINAL' };
  return updateM2RecordStatus_(spreadsheet, 'redemptions', redemption.id, targetStatus, input.now);
}

// 沖正僅限 award：追加 reverse 流水扣回可用，不修改原流水。
function reversePointEntry_(spreadsheet, actor, input) {
  if (!validM3Input_(input, ['requestId', 'entryId', 'now'])) return { ok: false, code: 'INVALID' };
  const original = readM1Record_(spreadsheet, 'point_ledger', input.entryId);
  if (!original.ok) return original;
  const o = original.record;
  if (!authorize_(actor, 'reverseEntry', o.child_id).ok) return { ok: false, code: 'DENIED' };
  const prior = findPointLedgerByRequestId_(spreadsheet, input.requestId);
  if (prior.ok) {
    return prior.record.entry_type === 'reverse' && prior.record.reverses_entry_id === o.id
      ? { ok: true, code: 'DUPLICATE', entryId: prior.record.id }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (prior.code !== 'NOT_FOUND') return prior;
  if (o.entry_type !== 'award' || o.reverses_entry_id) return { ok: false, code: 'INVALID' };
  const ledger = readAllM2Records_(spreadsheet, 'point_ledger');
  if (!ledger.ok) return ledger;
  if (ledger.records.some(e => e.reverses_entry_id === o.id)) {
    return { ok: false, code: 'ALREADY_REVERSED' };
  }
  const balance = pointsBalance_(spreadsheet, actor, o.child_id, o.account_id);
  if (!balance.ok) return balance;
  if (balance.availablePoints < o.points) return { ok: false, code: 'INSUFFICIENT' };
  const entry = {
    id: deriveM2Uuid_(input.requestId, '1'), child_id: o.child_id, account_id: o.account_id,
    task_report_id: o.task_report_id || '', redemption_id: '', request_id: input.requestId,
    entry_type: 'reverse', points: o.points, reverses_entry_id: o.id,
    posted_by_adult_id: actor.id, created_at: input.now };
  const append = appendM1Record_(spreadsheet, 'point_ledger', entry);
  return append.ok ? { ok: true, code: 'REVERSED', entryId: entry.id } : append;
}

function pointsBalance_(spreadsheet, actor, childId, accountId) {
  if (!authorize_(actor, 'readChild', childId).ok) return { ok: false, code: 'DENIED' };
  const account = readM1Record_(spreadsheet, 'point_accounts', accountId);
  if (!account.ok || account.record.child_id !== childId) return { ok: false, code: 'NOT_FOUND' };
  const ledger = readAllM2Records_(spreadsheet, 'point_ledger');
  if (!ledger.ok) return ledger;
  const byId = new Map(ledger.records.map(e => [e.id, e]));
  const seenRequestIds = new Set();
  let availablePoints = 0;
  let reservedPoints = 0;
  for (const e of ledger.records) {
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

function activePointAccountForChild_(spreadsheet, childId, accountId) {
  const account = readM1Record_(spreadsheet, 'point_accounts', accountId);
  if (!account.ok) return account;
  if (account.record.child_id !== childId || account.record.status !== 'active') {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const child = readM1Record_(spreadsheet, 'children', childId);
  if (!child.ok || child.record.status !== 'active') return { ok: false, code: 'NOT_FOUND' };
  return { ok: true, code: 'FOUND', record: account.record };
}

function findPointLedgerByRequestId_(spreadsheet, requestId) {
  const ledger = readAllM2Records_(spreadsheet, 'point_ledger');
  if (!ledger.ok) return ledger;
  const matches = ledger.records.filter(e => e.request_id === requestId);
  if (matches.length > 1) return { ok: false, code: 'CONFIGURATION' };
  return matches.length === 1
    ? { ok: true, code: 'FOUND', record: matches[0] }
    : { ok: false, code: 'NOT_FOUND' };
}

function validM3Input_(input, allowedKeys, optionalKeys = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const allKeys = [...allowedKeys, ...optionalKeys];
  if (Object.keys(input).some(key => allKeys.indexOf(key) === -1)) return false;
  return allowedKeys.every(key => validM3Value_(input, key)) &&
    optionalKeys.every(key =>
      input[key] === undefined || input[key] === '' || validM3Value_(input, key));
}

function validM3Value_(input, key) {
  const value = input[key];
  if (key.endsWith('Id') || key === 'id') {
    return typeof value === 'string' && new RegExp(M1_UUID_PATTERN).test(value);
  }
  if (key === 'now') {
    return typeof value === 'string' && new RegExp(M1_TIMESTAMP_PATTERN).test(value) &&
      new Date(value).toISOString() === value;
  }
  if (key === 'points' || key === 'rewardAmountMinor') {
    return Number.isSafeInteger(value) && value >= 1 && value <= M1_SHEET_INTEGER_LIMIT;
  }
  if (key === 'rewardType') {
    return value === 'points' || value === 'money';
  }
  if (key === 'rewardWallet') {
    return ['pocket', 'dream', 'vault'].includes(value);
  }
  if (key === 'displayName') {
    return typeof value === 'string' && value.trim().length > 0 &&
      value.length <= M1_MAX_TEXT_LENGTH && !/^\s*[=+@-]/.test(value);
  }
  return false;
}

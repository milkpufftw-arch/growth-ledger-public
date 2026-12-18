// M2 零用錢帳本：收支申請、成人核准、不可覆寫流水、沖正、防重與併行鎖。
// 僅單一已驗證擁有者模式；機構多人與孩子獨立登入維持關閉（M5 前不開放）。
// 所有核心函式為內部函式（底線結尾），不接受 client 提交的 role / user_id；
// actor member 必須由伺服器端資料組裝，並經 authorize_ 檢查角色與孩子範圍。
// 金額一律整數最小單位（新臺幣分），禁止浮點金額。流水只追加、不修改、不刪除。

const M2_WORKBOOK_NAME = 'Growth Ledger M2 Sandbox';
const M2_FIXTURE_TIME = '2026-01-01T00:00:00.000Z';
const M2_FIXTURE = Object.freeze({
  adultId: '00000000-0000-4000-8000-000000000201',
  childId: '00000000-0000-4000-8000-000000000202',
  accountId: '00000000-0000-4000-8000-000000000203',
  creditRequestId: '00000000-0000-4000-8000-000000000204',
  debitRequestId: '00000000-0000-4000-8000-000000000205',
  rejectRequestId: '00000000-0000-4000-8000-000000000206',
  goalId: '00000000-0000-4000-8000-000000000207',
  reconciliationId: '00000000-0000-4000-8000-000000000208',
  creditApproveRequestId: '00000000-0000-4000-8000-000000000209',
  debitApproveRequestId: '00000000-0000-4000-8000-000000000210',
  reversalRequestId: '00000000-0000-4000-8000-000000000211',
  creditAmountMinor: 10000,
  debitAmountMinor: 3000,
  goalTargetMinor: 8000
});

// 唯一公開入口：不接受參數，僅已驗證的單一擁有者可呼叫。
function runM2SandboxCheck() {
  const ownerEmail = arguments.length === 0 ? verifiedOwnerEmail_() : '';
  if (!ownerEmail) {
    return { ok: false, code: 'DENIED' };
  }
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  const spreadsheet = openOrCreateM2Spreadsheet_(ownerEmail);
  if (!spreadsheet) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const initialized = initializeM1_(spreadsheet);
  if (!initialized.ok) {
    return initialized;
  }
  return runM2FixtureScenario_(spreadsheet);
}

function openM2Spreadsheet_(ownerEmail) {
  try {
    const id = PropertiesService.getScriptProperties().getProperty('M2_SPREADSHEET_ID');
    if (!id || !/^[A-Za-z0-9_-]{20,}$/.test(id)) {
      return null;
    }
    const spreadsheet = SpreadsheetApp.openById(id);
    const owner = spreadsheet.getOwner();
    if (spreadsheet.getName() !== M2_WORKBOOK_NAME || !owner ||
        normalizeEmail_(owner.getEmail()) !== ownerEmail) {
      return null;
    }
    return spreadsheet;
  } catch (error) {
    return null;
  }
}

function openOrCreateM2Spreadsheet_(ownerEmail) {
  const existingId = PropertiesService.getScriptProperties()
    .getProperty('M2_SPREADSHEET_ID');
  if (existingId) {
    return openM2Spreadsheet_(ownerEmail);
  }
  try {
    const spreadsheet = SpreadsheetApp.create(M2_WORKBOOK_NAME);
    const sheets = spreadsheet.getSheets();
    if (sheets.length !== 1) {
      return null;
    }
    sheets[0].setName(M1_SENTINEL_SHEET);
    PropertiesService.getScriptProperties()
      .setProperty('M2_SPREADSHEET_ID', spreadsheet.getId());
    SpreadsheetApp.flush();
    return openM2Spreadsheet_(ownerEmail);
  } catch (error) {
    return null;
  }
}

// 虛構資料情境（冪等，可重跑）：
// 存入 100 元 → 支出 30 元 → 重放核准不重複入帳 → 沖正支出 → 餘額 100 元
// → 儲蓄目標進度 → 對帳相符 → 另一筆申請被拒絕。
function runM2FixtureScenario_(spreadsheet) {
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
      const f = M2_FIXTURE;
      const actor = { id: f.adultId, role: 'owner', status: 'active', childIds: [f.childId] };
      const steps = [
        () => ensureM2Record_(spreadsheet, 'adults', {
          id: f.adultId, display_name: '虛構成人甲', status: 'active',
          created_at: M2_FIXTURE_TIME, updated_at: M2_FIXTURE_TIME
        }),
        () => ensureM2Record_(spreadsheet, 'children', {
          id: f.childId, display_name: '虛構兒少甲', status: 'active',
          created_at: M2_FIXTURE_TIME, updated_at: M2_FIXTURE_TIME
        }),
        () => ensureAllowanceAccount_(spreadsheet, actor, {
          id: f.accountId, childId: f.childId, now: M2_FIXTURE_TIME
        }),
        () => createMoneyRequest_(spreadsheet, actor, {
          id: f.creditRequestId, childId: f.childId, accountId: f.accountId,
          direction: 'credit', amountMinor: f.creditAmountMinor, now: M2_FIXTURE_TIME
        }),
        () => createMoneyRequest_(spreadsheet, actor, {
          id: f.debitRequestId, childId: f.childId, accountId: f.accountId,
          direction: 'debit', amountMinor: f.debitAmountMinor, wantNeed: 'need',
          now: M2_FIXTURE_TIME
        }),
        () => createMoneyRequest_(spreadsheet, actor, {
          id: f.rejectRequestId, childId: f.childId, accountId: f.accountId,
          direction: 'debit', amountMinor: 100, wantNeed: 'want', now: M2_FIXTURE_TIME
        }),
        () => approveMoneyRequest_(spreadsheet, actor, {
          requestId: f.creditApproveRequestId, moneyRequestId: f.creditRequestId,
          now: M2_FIXTURE_TIME
        }),
        () => approveMoneyRequest_(spreadsheet, actor, {
          requestId: f.debitApproveRequestId, moneyRequestId: f.debitRequestId,
          now: M2_FIXTURE_TIME
        }),
        // 重放同一核准請求：必須回傳 DUPLICATE 且不新增流水。
        () => {
          const replay = approveMoneyRequest_(spreadsheet, actor, {
            requestId: f.debitApproveRequestId, moneyRequestId: f.debitRequestId,
            now: M2_FIXTURE_TIME
          });
          return replay.ok && replay.code === 'DUPLICATE'
            ? { ok: true, code: 'REPLAY_SAFE' }
            : { ok: false, code: 'REPLAY_FAILED' };
        },
        () => {
          const debitEntry = findLedgerByRequestId_(spreadsheet, f.debitApproveRequestId);
          return debitEntry.ok
            ? reverseMoneyEntry_(spreadsheet, actor, {
              requestId: f.reversalRequestId, entryId: debitEntry.record.id,
              now: M2_FIXTURE_TIME
            })
            : debitEntry;
        },
        () => createSavingsGoal_(spreadsheet, actor, {
          id: f.goalId, childId: f.childId, accountId: f.accountId,
          displayName: '虛構儲蓄目標', targetAmountMinor: f.goalTargetMinor,
          now: M2_FIXTURE_TIME
        }),
        () => rejectMoneyRequest_(spreadsheet, actor, {
          moneyRequestId: f.rejectRequestId, now: M2_FIXTURE_TIME
        }),
        () => reconcileAccount_(spreadsheet, actor, {
          id: f.reconciliationId, childId: f.childId, accountId: f.accountId,
          observedAmountMinor: f.creditAmountMinor, now: M2_FIXTURE_TIME
        })
      ];
      for (const step of steps) {
        const result = step();
        if (!result.ok) {
          return { ok: false, code: result.code || 'M2_FAILED' };
        }
      }
      SpreadsheetApp.flush();
      const balance = moneyBalance_(spreadsheet, actor, f.childId, f.accountId);
      const ledger = readAllM2Records_(spreadsheet, 'money_ledger');
      const goal = savingsGoalProgress_(spreadsheet, actor, f.goalId);
      if (!balance.ok || balance.balanceMinor !== f.creditAmountMinor ||
          !ledger.ok || ledger.records.length !== 3 ||
          !goal.ok || !goal.reached) {
        return { ok: false, code: 'M2_FAILED' };
      }
      return {
        ok: true, code: 'M2_VERIFIED',
        balanceMinor: balance.balanceMinor, ledgerCount: ledger.records.length
      };
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return { ok: false, code: 'M2_FAILED' };
  }
}

function ensureM2Record_(spreadsheet, tableKey, record) {
  const append = appendM1Record_(spreadsheet, tableKey, record);
  return append.ok ? { ok: true, code: append.code } : append;
}

function ensureAllowanceAccount_(spreadsheet, actor, input) {
  if (!validM2Input_(input, ['id', 'childId', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const child = readM1Record_(spreadsheet, 'children', input.childId);
  if (!child.ok || child.record.status !== 'active') {
    return { ok: false, code: 'NOT_FOUND' };
  }
  return ensureM2Record_(spreadsheet, 'allowance_accounts', {
    id: input.id, child_id: input.childId, currency: 'TWD', status: 'active',
    created_at: input.now, updated_at: input.now
  });
}

function createMoneyRequest_(spreadsheet, actor, input) {
  if (!validM2Input_(input, ['id', 'childId', 'accountId', 'direction', 'amountMinor', 'now'],
      ['walletId', 'wantNeed', 'expenseCategory', 'expenseDescription']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const account = activeAccountForChild_(spreadsheet, input.childId, input.accountId);
  if (!account.ok) {
    return account;
  }
  // M9：指定錢包須屬於該孩子且啟用中；支出須選想要／必要，存入不得帶分類。
  // 支出只能從隨身錢包扣（夢想倉庫與金庫的錢要花，須先轉回隨身錢包）。
  if (input.walletId) {
    const wallet = readM1Record_(spreadsheet, 'wallets', input.walletId);
    if (!wallet.ok) return wallet;
    if (wallet.record.child_id !== input.childId || wallet.record.status !== 'active') {
      return { ok: false, code: 'NOT_FOUND' };
    }
    if (input.direction === 'debit' && wallet.record.wallet_type !== 'pocket') {
      return { ok: false, code: 'INVALID' };
    }
  }
  if (input.direction === 'debit' && !input.wantNeed) {
    return { ok: false, code: 'INVALID' };
  }
  if (input.direction === 'credit' && (input.wantNeed || input.expenseCategory || input.expenseDescription)) {
    return { ok: false, code: 'INVALID' };
  }
  const details = {
    id: input.id, child_id: input.childId, category: input.expenseCategory || '',
    description: input.expenseDescription || '', created_at: input.now
  };
  const hasDetails = !!(details.category || details.description);
  const sheet = spreadsheet.getSheetByName(M1_EXPENSE_DETAILS.name);
  const storedDetails = sheet && sheet.getLastRow() > 0
    ? readM1Record_(spreadsheet, 'expense_details', input.id) : { ok: false, code: 'NOT_FOUND' };
  if (!storedDetails.ok && storedDetails.code !== 'NOT_FOUND') return storedDetails;
  const detailsMatch = storedDetails.ok && hasDetails &&
    storedDetails.record.child_id === details.child_id &&
    storedDetails.record.category === details.category &&
    storedDetails.record.description === details.description;
  const existing = readM1Record_(spreadsheet, 'money_requests', input.id);
  if (existing.ok) {
    const r = existing.record;
    const same = r.child_id === input.childId && r.account_id === input.accountId &&
      r.direction === input.direction && r.amount_minor === input.amountMinor &&
      (r.wallet_id || '') === (input.walletId || '') &&
      (r.want_need || '') === (input.wantNeed || '') &&
      (hasDetails ? detailsMatch : !storedDetails.ok) &&
      r.submitted_by_type === 'adult' && r.submitted_by_id === actor.id;
    return same
      ? { ok: true, code: 'ALREADY_PRESENT', status: r.status }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (existing.code !== 'NOT_FOUND') return existing;
  if (storedDetails.ok && !detailsMatch) return { ok: false, code: 'RECORD_CONFLICT' };
  // 先保存明細，再建立可審核的申請。同一 ID 重試時復用已寫入的明細。
  if (hasDetails && !storedDetails.ok) {
    if (!ensureM1ExpenseSheet_(spreadsheet)) return { ok: false, code: 'CONFIGURATION' };
    const saved = appendM1Record_(spreadsheet, 'expense_details', details);
    if (!saved.ok) return saved;
  }
  if (existing.code !== 'NOT_FOUND') {
    return existing;
  }
  const append = appendM1Record_(spreadsheet, 'money_requests', {
    id: input.id, child_id: input.childId, account_id: input.accountId,
    submitted_by_type: 'adult', submitted_by_id: actor.id,
    direction: input.direction, amount_minor: input.amountMinor,
    wallet_id: input.walletId || '', want_need: input.wantNeed || '', status: 'pending',
    created_at: input.now, updated_at: input.now
  });
  return append.ok ? { ok: true, code: 'CREATED', status: 'pending' } : append;
}

// 核准：追加不可覆寫流水。requestId 防重；重放回傳 DUPLICATE，不重複入帳。
// 呼叫者必須已持有 script lock（公開入口與情境函式負責取得）。
function approveMoneyRequest_(spreadsheet, actor, input) {
  if (!validM2Input_(input, ['requestId', 'moneyRequestId', 'now'])) {
    return { ok: false, code: 'INVALID' };
  }
  const request = readM1Record_(spreadsheet, 'money_requests', input.moneyRequestId);
  if (!request.ok) {
    return request;
  }
  const r = request.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const prior = findLedgerByRequestId_(spreadsheet, input.requestId);
  if (prior.ok) {
    const e = prior.record;
    const same = e.money_request_id === r.id && e.child_id === r.child_id &&
      e.account_id === r.account_id && e.direction === r.direction &&
      e.amount_minor === r.amount_minor && (e.wallet_id || '') === (r.wallet_id || '') &&
      !e.reverses_entry_id;
    if (!same) {
      return { ok: false, code: 'RECORD_CONFLICT' };
    }
    // 中斷復原：流水已入帳但申請狀態／審核紀錄未完成時補齊，不新增流水。
    const repaired = finalizeApproval_(spreadsheet, actor, r, input);
    return repaired.ok
      ? { ok: true, code: 'DUPLICATE', entryId: e.id }
      : repaired;
  }
  if (prior.code !== 'NOT_FOUND') {
    return prior;
  }
  if (r.status !== 'pending') {
    return { ok: false, code: 'NOT_PENDING' };
  }
  const account = activeAccountForChild_(spreadsheet, r.child_id, r.account_id);
  if (!account.ok) {
    return account;
  }
  if (r.direction === 'debit') {
    // M9：指定錢包時以該錢包餘額檢查，不可透支該錢包；未指定錢包沿用帳戶餘額。
    if (r.wallet_id) {
      const walletBalance = m2WalletBalance_(spreadsheet, actor, r.child_id, r.account_id, r.wallet_id);
      if (!walletBalance.ok) {
        return walletBalance;
      }
      if (walletBalance.balanceMinor < r.amount_minor) {
        return { ok: false, code: 'INSUFFICIENT' };
      }
    } else {
      const balance = moneyBalance_(spreadsheet, actor, r.child_id, r.account_id);
      if (!balance.ok) {
        return balance;
      }
      if (balance.balanceMinor < r.amount_minor) {
        return { ok: false, code: 'INSUFFICIENT' };
      }
    }
  }
  const entry = {
    id: deriveM2Uuid_(input.requestId, '1'),
    child_id: r.child_id, account_id: r.account_id, money_request_id: r.id,
    request_id: input.requestId, direction: r.direction,
    amount_minor: r.amount_minor, wallet_id: r.wallet_id || '', task_report_id: '',
    reverses_entry_id: '',
    posted_by_adult_id: actor.id, created_at: input.now
  };
  const append = appendM1Record_(spreadsheet, 'money_ledger', entry);
  if (!append.ok) {
    return append;
  }
  const finalized = finalizeApproval_(spreadsheet, actor, r, input);
  return finalized.ok
    ? { ok: true, code: 'APPROVED', entryId: entry.id }
    : finalized;
}

// M9 審核紀錄冪等寫入：審核紀錄 ID 由 requestId 決定性衍生，重放時
// created_at 必然不同（m4Action 用真實時間），故不以整列比對；
// 只要同一 ID 的主體／決定／審核者一致即視為已寫入，不重複追加。
function ensureReview_(spreadsheet, review) {
  const existing = readM1Record_(spreadsheet, 'reviews', review.id);
  if (existing.ok) {
    const r = existing.record;
    const same = r.child_id === review.child_id &&
      r.subject_type === review.subject_type && r.subject_id === review.subject_id &&
      r.reviewed_by_adult_id === review.reviewed_by_adult_id &&
      r.decision === review.decision;
    return same
      ? { ok: true, code: 'ALREADY_PRESENT' }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (existing.code !== 'NOT_FOUND') {
    return existing;
  }
  return appendM1Record_(spreadsheet, 'reviews', review);
}

function finalizeApproval_(spreadsheet, actor, request, input) {
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(input.requestId, '2'), child_id: request.child_id,
    subject_type: 'money_request', subject_id: request.id,
    reviewed_by_adult_id: actor.id, decision: 'approved', created_at: input.now
  });
  if (!review.ok) {
    return review;
  }
  if (request.status === 'approved') {
    return { ok: true, code: 'ALREADY_APPROVED' };
  }
  return updateM2RecordStatus_(spreadsheet, 'money_requests', request.id, 'approved', input.now);
}

function rejectMoneyRequest_(spreadsheet, actor, input) {
  if (!validM2Input_(input, ['moneyRequestId', 'now'])) {
    return { ok: false, code: 'INVALID' };
  }
  const request = readM1Record_(spreadsheet, 'money_requests', input.moneyRequestId);
  if (!request.ok) {
    return request;
  }
  const r = request.record;
  if (!authorize_(actor, 'approveEntry', r.child_id).ok) {
    return { ok: false, code: 'DENIED' };
  }
  if (r.status === 'rejected') {
    return { ok: true, code: 'DUPLICATE' };
  }
  if (r.status !== 'pending') {
    return { ok: false, code: 'NOT_PENDING' };
  }
  const review = ensureReview_(spreadsheet, {
    id: deriveM2Uuid_(r.id, '3'), child_id: r.child_id,
    subject_type: 'money_request', subject_id: r.id,
    reviewed_by_adult_id: actor.id, decision: 'rejected', created_at: input.now
  });
  if (!review.ok) {
    return review;
  }
  const updated = updateM2RecordStatus_(spreadsheet, 'money_requests', r.id, 'rejected', input.now);
  return updated.ok ? { ok: true, code: 'REJECTED' } : updated;
}

// 沖正：不修改原流水，追加反向流水。已沖正、沖正沖正紀錄、餘額不足皆拒絕。
function reverseMoneyEntry_(spreadsheet, actor, input) {
  if (!validM2Input_(input, ['requestId', 'entryId', 'now'])) {
    return { ok: false, code: 'INVALID' };
  }
  const original = readM1Record_(spreadsheet, 'money_ledger', input.entryId);
  if (!original.ok) {
    return original;
  }
  const o = original.record;
  if (!authorize_(actor, 'reverseEntry', o.child_id).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const prior = findLedgerByRequestId_(spreadsheet, input.requestId);
  if (prior.ok) {
    return prior.record.reverses_entry_id === o.id
      ? { ok: true, code: 'DUPLICATE', entryId: prior.record.id }
      : { ok: false, code: 'RECORD_CONFLICT' };
  }
  if (prior.code !== 'NOT_FOUND') {
    return prior;
  }
  if (o.reverses_entry_id) {
    return { ok: false, code: 'INVALID' };
  }
  const ledger = readAllM2Records_(spreadsheet, 'money_ledger');
  if (!ledger.ok) {
    return ledger;
  }
  if (ledger.records.some(e => e.reverses_entry_id === o.id)) {
    return { ok: false, code: 'ALREADY_REVERSED' };
  }
  const direction = o.direction === 'credit' ? 'debit' : 'credit';
  if (direction === 'debit') {
    // M9：沖正扣款時同樣以原流水所屬錢包檢查，不可使該錢包為負。
    if (o.wallet_id) {
      const walletBalance = m2WalletBalance_(spreadsheet, actor, o.child_id, o.account_id, o.wallet_id);
      if (!walletBalance.ok) {
        return walletBalance;
      }
      if (walletBalance.balanceMinor < o.amount_minor) {
        return { ok: false, code: 'INSUFFICIENT' };
      }
    } else {
      const balance = moneyBalance_(spreadsheet, actor, o.child_id, o.account_id);
      if (!balance.ok) {
        return balance;
      }
      if (balance.balanceMinor < o.amount_minor) {
        return { ok: false, code: 'INSUFFICIENT' };
      }
    }
  }
  const entry = {
    id: deriveM2Uuid_(input.requestId, '1'),
    child_id: o.child_id, account_id: o.account_id,
    money_request_id: o.money_request_id || '', request_id: input.requestId,
    direction, amount_minor: o.amount_minor, wallet_id: o.wallet_id || '',
    task_report_id: o.task_report_id || '', reverses_entry_id: o.id,
    posted_by_adult_id: actor.id, created_at: input.now
  };
  const append = appendM1Record_(spreadsheet, 'money_ledger', entry);
  return append.ok ? { ok: true, code: 'REVERSED', entryId: entry.id } : append;
}

function moneyBalance_(spreadsheet, actor, childId, accountId) {
  if (!authorize_(actor, 'readChild', childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const account = readM1Record_(spreadsheet, 'allowance_accounts', accountId);
  if (!account.ok || account.record.child_id !== childId) {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const ledger = readAllM2Records_(spreadsheet, 'money_ledger');
  if (!ledger.ok) {
    return ledger;
  }
  const seenRequestIds = new Set();
  let balanceMinor = 0;
  for (const e of ledger.records) {
    if (seenRequestIds.has(e.request_id)) {
      return { ok: false, code: 'CONFIGURATION' };
    }
    seenRequestIds.add(e.request_id);
    if (e.account_id === accountId) {
      if (e.child_id !== childId) {
        return { ok: false, code: 'CONFIGURATION' };
      }
      balanceMinor += e.direction === 'credit' ? e.amount_minor : -e.amount_minor;
      if (!Number.isSafeInteger(balanceMinor)) {
        return { ok: false, code: 'CONFIGURATION' };
      }
    }
  }
  return { ok: true, code: 'BALANCE', balanceMinor };
}

// M9 錢包餘額（純函式，供 M2 核准檢查與 M9 記憶體內狀態共用）：
// wallet_id 相符的流水加總；隨身錢包另計舊版 wallet_id 空白的流水
//（舊版單一帳戶餘額歸屬隨身錢包；全新 v2 種子直接寫入隨身錢包）。
function walletBalanceFromEntries_(ledgerRecords, accountId, walletId, isPocket) {
  let balanceMinor = 0;
  for (const e of ledgerRecords) {
    if (e.account_id !== accountId) {
      continue;
    }
    if (e.wallet_id === walletId || (isPocket && !e.wallet_id)) {
      balanceMinor += e.direction === 'credit' ? e.amount_minor : -e.amount_minor;
    }
  }
  return balanceMinor;
}

// M9：讀表算出指定錢包餘額（核准／沖正前檢查用）。錢包須屬於該孩子且啟用中。
function m2WalletBalance_(spreadsheet, actor, childId, accountId, walletId) {
  if (!authorize_(actor, 'readChild', childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const wallet = readM1Record_(spreadsheet, 'wallets', walletId);
  if (!wallet.ok) {
    return wallet;
  }
  if (wallet.record.child_id !== childId || wallet.record.status !== 'active') {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const ledger = readAllM2Records_(spreadsheet, 'money_ledger');
  if (!ledger.ok) {
    return ledger;
  }
  const balanceMinor = walletBalanceFromEntries_(ledger.records, accountId, walletId,
    wallet.record.wallet_type === 'pocket');
  if (balanceMinor < 0 || !Number.isSafeInteger(balanceMinor)) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  return { ok: true, code: 'BALANCE', balanceMinor, wallet: wallet.record };
}

// M9：依錢包種類取該孩子啟用中的錢包。夢想倉庫有多個時回傳 AMBIGUOUS_WALLET，
// 呼叫端須改用明確的錢包 ID（例如指定某個夢想目標的倉庫）。
function resolveWalletForType_(spreadsheet, childId, walletType) {
  const wallets = readAllM2Records_(spreadsheet, 'wallets');
  if (!wallets.ok) {
    return wallets;
  }
  const matches = wallets.records.filter(w => w.child_id === childId &&
    w.wallet_type === walletType && w.status === 'active');
  if (matches.length === 0) {
    return { ok: false, code: 'NOT_FOUND' };
  }
  if (walletType === 'dream' && matches.length > 1) {
    return { ok: false, code: 'AMBIGUOUS_WALLET' };
  }
  return { ok: true, code: 'FOUND', record: matches[0] };
}

function createSavingsGoal_(spreadsheet, actor, input) {
  if (!validM2Input_(input, ['id', 'childId', 'accountId', 'displayName', 'targetAmountMinor', 'now']) ||
      !authorize_(actor, 'createEntry', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const account = activeAccountForChild_(spreadsheet, input.childId, input.accountId);
  if (!account.ok) {
    return account;
  }
  return ensureM2Record_(spreadsheet, 'savings_goals', {
    id: input.id, child_id: input.childId, account_id: input.accountId,
    display_name: input.displayName, target_amount_minor: input.targetAmountMinor,
    target_at: '', status: 'active',
    created_at: input.now, updated_at: input.now
  });
}

function savingsGoalProgress_(spreadsheet, actor, goalId) {
  const goal = readM1Record_(spreadsheet, 'savings_goals', goalId);
  if (!goal.ok) {
    return goal;
  }
  const balance = moneyBalance_(spreadsheet, actor, goal.record.child_id, goal.record.account_id);
  if (!balance.ok) {
    return balance;
  }
  return {
    ok: true, code: 'GOAL_PROGRESS',
    balanceMinor: balance.balanceMinor,
    targetAmountMinor: goal.record.target_amount_minor,
    reached: balance.balanceMinor >= goal.record.target_amount_minor
  };
}

function reconcileAccount_(spreadsheet, actor, input) {
  if (!validM2Input_(input, ['id', 'childId', 'accountId', 'observedAmountMinor', 'now']) ||
      !authorize_(actor, 'readChild', input.childId).ok) {
    return { ok: false, code: 'DENIED' };
  }
  const balance = moneyBalance_(spreadsheet, actor, input.childId, input.accountId);
  if (!balance.ok) {
    return balance;
  }
  if (balance.balanceMinor < 0) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const status = balance.balanceMinor === input.observedAmountMinor ? 'matched' : 'discrepancy';
  const append = ensureM2Record_(spreadsheet, 'reconciliations', {
    id: input.id, child_id: input.childId, account_id: input.accountId,
    expected_amount_minor: balance.balanceMinor,
    observed_amount_minor: input.observedAmountMinor,
    checked_by_adult_id: actor.id, status, created_at: input.now
  });
  return append.ok ? { ok: true, code: status.toUpperCase(), status } : append;
}

function activeAccountForChild_(spreadsheet, childId, accountId) {
  const account = readM1Record_(spreadsheet, 'allowance_accounts', accountId);
  if (!account.ok) {
    return account;
  }
  if (account.record.child_id !== childId || account.record.status !== 'active') {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const child = readM1Record_(spreadsheet, 'children', childId);
  if (!child.ok || child.record.status !== 'active') {
    return { ok: false, code: 'NOT_FOUND' };
  }
  return { ok: true, code: 'FOUND', record: account.record };
}

function findLedgerByRequestId_(spreadsheet, requestId) {
  const ledger = readAllM2Records_(spreadsheet, 'money_ledger');
  if (!ledger.ok) {
    return ledger;
  }
  const matches = ledger.records.filter(e => e.request_id === requestId);
  if (matches.length > 1) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  return matches.length === 1
    ? { ok: true, code: 'FOUND', record: matches[0] }
    : { ok: false, code: 'NOT_FOUND' };
}

function readAllM2Records_(spreadsheet, tableKey) {
  const target = resolveM1Table_(spreadsheet, tableKey);
  if (!target) {
    return { ok: false, code: 'CONFIGURATION', step: 'read-table:' + tableKey + ':no-table' };
  }
  const { sheet, columns } = target;
  const rowCount = sheet.getLastRow() - 1;
  if (rowCount <= 0) {
    return { ok: true, code: 'FOUND', records: [] };
  }
  const range = sheet.getRange(2, 1, rowCount, columns.length);
  if (range.getFormulas().some(row => row.some(Boolean))) {
    return { ok: false, code: 'CONFIGURATION', step: 'read-table:' + tableKey + ':formula' };
  }
  const records = range.getValues().map(values =>
    Object.fromEntries(columns.map((column, index) =>
      [column.name, m1NormalizeCellValue_(column, values[index])])));
  const ids = new Set();
  for (const record of records) {
    if (!validateM1Record_(tableKey, record) || ids.has(record.id)) {
      return { ok: false, code: 'CONFIGURATION', step: 'read-table:' + tableKey + ':bad-row' };
    }
    ids.add(record.id);
  }
  return { ok: true, code: 'FOUND', records };
}

function updateM2RecordStatus_(spreadsheet, tableKey, id, status, now) {
  const target = resolveM1Table_(spreadsheet, tableKey);
  if (!target) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const { sheet, columns } = target;
  const statusIndex = columns.findIndex(c => c.name === 'status');
  const updatedIndex = columns.findIndex(c => c.name === 'updated_at');
  if (statusIndex < 0 || updatedIndex < 0) {
    return { ok: false, code: 'CONFIGURATION' };
  }
  const rowCount = sheet.getLastRow() - 1;
  if (rowCount <= 0) {
    return { ok: false, code: 'NOT_FOUND' };
  }
  const ids = sheet.getRange(2, 1, rowCount, 1).getValues();
  const rows = ids.map((row, i) => row[0] === id ? i + 2 : 0).filter(Boolean);
  if (rows.length !== 1) {
    return { ok: false, code: rows.length ? 'CONFIGURATION' : 'NOT_FOUND' };
  }
  sheet.getRange(rows[0], statusIndex + 1, 1, 1).setValues([[status]]);
  sheet.getRange(rows[0], updatedIndex + 1, 1, 1).setValues([[now]]);
  return { ok: true, code: 'UPDATED' };
}

// 嚴格輸入檢查：只接受白名單欄位，client 夾帶 role/user_id 等欄位一律拒絕。
// optionalKeys 列出的欄位可缺席；出席時仍須通過型別檢查。
function validM2Input_(input, allowedKeys, optionalKeys = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return false;
  }
  const allKeys = [...allowedKeys, ...optionalKeys];
  if (Object.keys(input).some(key => allKeys.indexOf(key) === -1)) {
    return false;
  }
  return allowedKeys.every(key => validM2Value_(input, key)) &&
    optionalKeys.every(key =>
      input[key] === undefined || input[key] === '' || validM2Value_(input, key));
}

function validM2Value_(input, key) {
  const value = input[key];
  if (key.endsWith('Id') || key === 'id') {
    return typeof value === 'string' && new RegExp(M1_UUID_PATTERN).test(value);
  }
  if (key === 'now') {
    return typeof value === 'string' && new RegExp(M1_TIMESTAMP_PATTERN).test(value) &&
      new Date(value).toISOString() === value;
  }
  if (key === 'direction') {
    return value === 'credit' || value === 'debit';
  }
  if (key === 'wantNeed') {
    return value === 'want' || value === 'need';
  }
  if (key === 'expenseCategory' || key === 'expenseDescription') {
    const name = key === 'expenseCategory' ? 'category' : 'description';
    const column = M1_EXPENSE_DETAILS.columns.find(field => field.name === name);
    return validateM1Value_(column, value);
  }
  if (key.endsWith('Minor')) {
    const min = key === 'observedAmountMinor' ? 0 : 1;
    return Number.isSafeInteger(value) && value >= min && value <= M1_SHEET_INTEGER_LIMIT;
  }
  if (key === 'displayName') {
    return typeof value === 'string' && value.trim().length > 0 &&
      value.length <= M1_MAX_TEXT_LENGTH && !/^\s*[=+@-]/.test(value);
  }
  return false;
}

// 由 requestId 決定性衍生 UUID，使重放時 append 可辨識為同一筆。
function deriveM2Uuid_(uuid, tag) {
  const hex = uuid.replace(/-/g, '');
  const variant = '89ab'[parseInt(tag, 16) % 4];
  const derived = hex.slice(0, 12) + '5' + hex.slice(13, 16) + variant + hex.slice(17);
  return [derived.slice(0, 8), derived.slice(8, 12), derived.slice(12, 16),
    derived.slice(16, 20), derived.slice(20)].join('-');
}

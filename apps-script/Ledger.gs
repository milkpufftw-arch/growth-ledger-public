// M0 帳本骨架：追加式流水、防重複（idempotency key）、可沖正、可追溯。
// 純邏輯 + 注入的 store/lock，方便本機以虛構資料測試；M2 再接 Sheets 與 LockService。
// 金額一律用整數最小單位（分／點），禁止浮點金額。

function validateEntryInput_(input) {
  if (!input || typeof input !== 'object') return 'INVALID';
  if (typeof input.requestId !== 'string' || !input.requestId) return 'INVALID';
  if (typeof input.childId !== 'string' || !input.childId) return 'INVALID';
  if (typeof input.actorId !== 'string' || !input.actorId) return 'INVALID';
  if (!Number.isInteger(input.amount) || input.amount === 0) return 'INVALID';
  if (['credit', 'debit'].indexOf(input.kind) === -1) return 'INVALID';
  return '';
}

// store: { entries: [] }；lock: { tryLock(ms)->bool, releaseLock() }（可省略，省略時仍防重但不保證並行）
function appendEntry_(store, input, lock) {
  var invalid = validateEntryInput_(input);
  if (invalid) return { ok: false, code: invalid };
  if (lock && !lock.tryLock(5000)) return { ok: false, code: 'BUSY' };
  try {
    var existing = store.entries.filter(function (e) { return e.requestId === input.requestId; })[0];
    if (existing) return { ok: true, code: 'DUPLICATE', entry: existing };
    var entry = {
      id: 'entry-' + input.requestId,
      requestId: input.requestId,
      childId: input.childId,
      actorId: input.actorId,
      kind: input.kind,
      amount: input.amount,
      reversesId: input.reversesId || null,
      createdAt: input.createdAt || null
    };
    store.entries.push(entry);
    return { ok: true, code: 'APPENDED', entry: entry };
  } finally {
    if (lock) lock.releaseLock();
  }
}

// 沖正：不修改原紀錄，追加一筆反向紀錄。原紀錄不存在、已沖正、或沖正沖正紀錄皆拒絕。
function reverseEntry_(store, originalId, input, lock) {
  if (!input || typeof input.requestId !== 'string' || !input.requestId) {
    return { ok: false, code: 'INVALID' };
  }
  var original = store.entries.filter(function (e) { return e.id === originalId; })[0];
  if (!original) return { ok: false, code: 'NOT_FOUND' };
  if (original.reversesId) return { ok: false, code: 'INVALID' };
  var already = store.entries.some(function (e) { return e.reversesId === originalId; });
  if (already) return { ok: false, code: 'ALREADY_REVERSED' };
  return appendEntry_(store, {
    requestId: input.requestId,
    childId: original.childId,
    actorId: input.actorId,
    kind: original.kind === 'credit' ? 'debit' : 'credit',
    amount: original.amount,
    reversesId: originalId,
    createdAt: input.createdAt || null
  }, lock);
}

function balanceForChild_(store, childId) {
  return store.entries
    .filter(function (e) { return e.childId === childId; })
    .reduce(function (sum, e) { return sum + (e.kind === 'credit' ? e.amount : -e.amount); }, 0);
}

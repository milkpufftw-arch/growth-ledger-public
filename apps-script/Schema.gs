const M1_SCHEMA_VERSION = 2;
const M1_SHEET_INTEGER_LIMIT = 999999999999999;
const M1_MAX_TEXT_LENGTH = 120;
const M1_UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
const M1_TIMESTAMP_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$';

const M1_SCHEMA = Object.freeze({
  settings: m1Table_('設定', [m1Integer_('schema_version', 1)]),
  children: m1Table_('兒少名冊', [
    m1Field_('display_name', 'text'), m1Enum_('status', ['active', 'inactive'])
  ]),
  adults: m1Table_('成人成員', [
    m1Field_('display_name', 'text'), m1Enum_('status', ['active', 'inactive'])
  ]),
  care_grants: m1Table_('照顧授權', [
    m1Field_('child_id', 'uuid'), m1Field_('adult_id', 'uuid'),
    m1Field_('granted_by_adult_id', 'uuid'), m1Field_('expires_at', 'timestamp', false),
    m1Enum_('status', ['active', 'revoked'])
  ]),
  usage_grants: m1Table_('使用授權', [
    m1Enum_('subject_type', ['adult', 'child']), m1Field_('subject_id', 'uuid'),
    m1Enum_('role', ['owner', 'guardian', 'administrator', 'staff', 'reviewer', 'child']),
    m1Enum_('mode', ['adult_managed', 'guided', 'independent']),
    m1Field_('granted_by_adult_id', 'uuid'), m1Field_('expires_at', 'timestamp', false),
    m1Enum_('status', ['active', 'revoked'])
  ]),
  allowance_accounts: m1Table_('零用錢帳戶', [
    m1Field_('child_id', 'uuid'), m1Enum_('currency', ['TWD']),
    m1Enum_('status', ['active', 'archived'])
  ]),
  // M9 三個錢包：pocket 隨身錢包、dream 夢想倉庫（一個目標一個倉庫，
  // 以 dream_goal_id 綁定儲蓄目標）、vault 生錢金庫。餘額一律由金錢流水算出，
  // 不直接改餘額；種子直接以 v2 版面入帳隨身錢包（M9 重做後不再有舊帳戶遷移）。
  wallets: m1Table_('錢包', [
    m1Field_('child_id', 'uuid'), m1Enum_('wallet_type', ['pocket', 'dream', 'vault']),
    m1Field_('dream_goal_id', 'uuid', false), m1Enum_('status', ['active', 'archived'])
  ]),
  // M9 錢包轉帳申請：一律孩子申請、成人核准（含金庫提前轉出）；核准後以
  // 兩筆金錢流水入帳（從錢包扣、到錢包加），總資產不變。
  transfers: m1Table_('轉帳申請', [
    m1Field_('child_id', 'uuid'), m1Field_('from_wallet_id', 'uuid'),
    m1Field_('to_wallet_id', 'uuid'), m1Integer_('amount_minor', 1),
    m1Enum_('submitted_by_type', ['adult', 'child']), m1Field_('submitted_by_id', 'uuid'),
    m1Enum_('status', ['pending', 'approved', 'rejected', 'canceled'])
  ]),
  // M9 金庫利息規則：家長自訂到期日與金額；到期只提醒成人核准發放，不自動結算。
  vault_interest_rules: m1Table_('金庫利息規則', [
    m1Field_('child_id', 'uuid'), m1Field_('wallet_id', 'uuid'),
    m1Field_('due_at', 'timestamp'), m1Integer_('amount_minor', 1),
    m1Enum_('status', ['active', 'issued', 'canceled'])
  ]),
  money_requests: m1Table_('收支申請', [
    m1Field_('child_id', 'uuid'), m1Field_('account_id', 'uuid'),
    m1Enum_('submitted_by_type', ['adult', 'child']), m1Field_('submitted_by_id', 'uuid'),
    m1Enum_('direction', ['credit', 'debit']), m1Integer_('amount_minor', 1),
    // M9：wallet_id 指定入帳／扣款錢包（空白＝沿用舊版單一帳戶語意）；
    // want_need 支出必填（want 想要／need 必要），存入不填。
    m1Field_('wallet_id', 'uuid', false), m1EnumOpt_('want_need', ['want', 'need']),
    m1Enum_('status', ['pending', 'approved', 'rejected', 'canceled'])
  ]),
  money_ledger: m1Table_('金錢流水', [
    m1Field_('child_id', 'uuid'), m1Field_('account_id', 'uuid'),
    m1Field_('money_request_id', 'uuid', false), m1Field_('request_id', 'uuid'),
    m1Enum_('direction', ['credit', 'debit']), m1Integer_('amount_minor', 1),
    // M9：wallet_id 標明流水所屬錢包（空白＝舊版單一帳戶流水，歸屬隨身錢包）；
    // task_report_id 標明金錢任務獎勵的來源回報。
    m1Field_('wallet_id', 'uuid', false), m1Field_('task_report_id', 'uuid', false),
    m1Field_('reverses_entry_id', 'uuid', false), m1Field_('posted_by_adult_id', 'uuid')
  ], false),
  savings_goals: m1Table_('儲蓄目標', [
    m1Field_('child_id', 'uuid'), m1Field_('account_id', 'uuid'),
    m1Field_('display_name', 'text'), m1Integer_('target_amount_minor', 1),
    m1Field_('target_at', 'timestamp', false), m1Enum_('status', ['active', 'completed', 'archived'])
  ]),
  reconciliations: m1Table_('帳務核對', [
    m1Field_('child_id', 'uuid'), m1Field_('account_id', 'uuid'),
    m1Integer_('expected_amount_minor', 0), m1Integer_('observed_amount_minor', 0),
    m1Field_('checked_by_adult_id', 'uuid'), m1Enum_('status', ['matched', 'discrepancy'])
  ], false),
  tasks: m1Table_('任務設定', [
    m1Field_('display_name', 'text'),
    // M9：points 僅在獎勵為點數時使用（金錢獎勵時空白）；
    // reward_type 預設 points；money 時 reward_amount_minor 為金額（分）、
    // reward_wallet 為入帳錢包（預設 pocket）；proposed_by_child_id 有值
    // 表示孩子自創提案，status pending 待成人核准為 active。
    m1IntegerOpt_('points', 1),
    m1EnumOpt_('reward_type', ['points', 'money']),
    m1IntegerOpt_('reward_amount_minor', 1),
    m1EnumOpt_('reward_wallet', ['pocket', 'dream', 'vault']),
    m1Field_('proposed_by_child_id', 'uuid', false),
    m1Enum_('status', ['active', 'archived', 'pending'])
  ]),
  task_reports: m1Table_('任務回報', [
    m1Field_('child_id', 'uuid'), m1Field_('task_id', 'uuid'),
    m1Enum_('submitted_by_type', ['adult', 'child']), m1Field_('submitted_by_id', 'uuid'),
    m1Enum_('status', ['pending', 'approved', 'rejected', 'canceled'])
  ]),
  point_accounts: m1Table_('點數帳戶', [
    m1Field_('child_id', 'uuid'), m1Enum_('status', ['active', 'archived'])
  ]),
  point_ledger: m1Table_('點數流水', [
    m1Field_('child_id', 'uuid'), m1Field_('account_id', 'uuid'),
    m1Field_('task_report_id', 'uuid', false), m1Field_('redemption_id', 'uuid', false),
    m1Field_('request_id', 'uuid'), m1Enum_('entry_type', ['award', 'reserve', 'deliver', 'release', 'reverse']),
    m1Integer_('points', 1), m1Field_('reverses_entry_id', 'uuid', false),
    m1Field_('posted_by_adult_id', 'uuid')
  ], false),
  rewards: m1Table_('獎勵目錄', [
    m1Field_('display_name', 'text'), m1Integer_('points', 1),
    m1Enum_('status', ['active', 'archived'])
  ]),
  redemptions: m1Table_('兌換申請', [
    m1Field_('child_id', 'uuid'), m1Field_('account_id', 'uuid'), m1Field_('reward_id', 'uuid'),
    m1Enum_('submitted_by_type', ['adult', 'child']), m1Field_('submitted_by_id', 'uuid'),
    m1Integer_('points', 1), m1Enum_('status', ['pending', 'reserved', 'delivered', 'rejected', 'canceled'])
  ]),
  reviews: m1Table_('審核紀錄', [
    m1Field_('child_id', 'uuid'), m1Enum_('subject_type', ['money_request', 'task_report', 'redemption',
      // M9：transfer 轉帳、vault_interest 金庫利息、task_proposal 自創任務提案。
      'transfer', 'vault_interest', 'task_proposal']),
    m1Field_('subject_id', 'uuid'), m1Field_('reviewed_by_adult_id', 'uuid'),
    m1Enum_('decision', ['approved', 'rejected'])
  ], false),
  activity_log: m1Table_('操作日誌', [
    m1Enum_('actor_type', ['adult', 'child', 'system']), m1Field_('actor_id', 'uuid', false),
    m1Field_('child_id', 'uuid', false), m1Field_('target_id', 'uuid', false),
    m1Enum_('action', ['initialize', 'create', 'update', 'read', 'review', 'export', 'revoke']),
    m1Enum_('outcome', ['allowed', 'denied', 'failed'])
  ], false),
  auth_events: m1Table_('登入與授權', [
    m1Enum_('subject_type', ['adult', 'child']), m1Field_('subject_id', 'uuid', false),
    m1Enum_('event', ['sign_in', 'sign_out', 'session_revoked']),
    m1Enum_('outcome', ['allowed', 'denied', 'failed'])
  ], false),
  maintenance: m1Table_('資料維護', [
    m1Field_('operator_adult_id', 'uuid', false),
    m1Enum_('operation', ['initialize', 'backup', 'restore', 'migrate', 'verify']),
    m1Enum_('status', ['pending', 'completed', 'failed']),
    m1Integer_('schema_version', 1)
  ])
});

// 選用分頁與既有 v2 收支版面分開，依申請 ID 對應。
const M1_EXPENSE_DETAILS = m1Table_('支出明細', [
  m1Field_('child_id', 'uuid'),
  m1EnumOpt_('category', ['food', 'transport', 'school', 'daily', 'leisure', 'other']),
  m1Field_('description', 'text', false)
], false);

function m1TableDefinition_(tableKey) {
  if (tableKey === 'expense_details') return M1_EXPENSE_DETAILS;
  return Object.prototype.hasOwnProperty.call(M1_SCHEMA, tableKey) ? M1_SCHEMA[tableKey] : null;
}

function m1Table_(name, fields, hasUpdatedAt = true) {
  const columns = [m1Field_('id', 'uuid'), ...fields, m1Field_('created_at', 'timestamp')];
  if (hasUpdatedAt) {
    columns.push(m1Field_('updated_at', 'timestamp'));
  }
  return Object.freeze({ name, columns: Object.freeze(columns) });
}

function m1Field_(name, type, required = true) {
  return Object.freeze({ name, type, required });
}

function m1Enum_(name, values) {
  return Object.freeze({ name, type: 'enum', required: true, values: Object.freeze(values) });
}

function m1EnumOpt_(name, values) {
  return Object.freeze({ name, type: 'enum', required: false, values: Object.freeze(values) });
}

function m1Integer_(name, min) {
  return Object.freeze({ name, type: 'integer', required: true, min });
}

function m1IntegerOpt_(name, min) {
  return Object.freeze({ name, type: 'integer', required: false, min });
}

function validateM1Record_(tableKey, record) {
  const definition = m1TableDefinition_(tableKey);
  if (!definition || !record ||
      typeof record !== 'object' || Array.isArray(record)) {
    return false;
  }
  const { columns } = definition;
  if (Object.keys(record).some(key => !columns.some(column => column.name === key))) {
    return false;
  }
  return columns.every(column => {
    const value = Object.prototype.hasOwnProperty.call(record, column.name) ? record[column.name] : undefined;
    return value === undefined || value === '' ? !column.required : validateM1Value_(column, value);
  });
}

function validateM1Value_(column, value) {
  switch (column.type) {
    case 'uuid':
      return typeof value === 'string' && new RegExp(M1_UUID_PATTERN).test(value);
    case 'text':
      return typeof value === 'string' && value.trim().length > 0 && value.length <= M1_MAX_TEXT_LENGTH &&
        !/^\s*[=+@-]/.test(value) && !/[\u0000-\u001f\u007f]/.test(value);
    case 'timestamp': {
      if (typeof value !== 'string' || !new RegExp(M1_TIMESTAMP_PATTERN).test(value)) {
        return false;
      }
      const parsed = new Date(value);
      return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
    }
    case 'integer':
      return Number.isSafeInteger(value) && value >= column.min && value <= M1_SHEET_INTEGER_LIMIT;
    case 'enum':
      return column.values.includes(value);
    default:
      return false;
  }
}

// 讀回時的型別正規化（只用於讀取，不寫回、不改稽核）：
// 真實試算表在儲存格格式為「通用」時，會把 setValues 寫入的 ISO 時間字串
// 解析成 Date 物件（M9 v1→v2 遷移把 created_at／updated_at 搬到全新欄位
// 時就發生過：寫入時欄位還沒有 '@' 文字格式，之後每次讀回都是 Date，
// 嚴格的字串時間驗證便讓整張表讀取失敗）。Date 回傳其 ISO 字串；
// 整數字串（文字格式欄位裡的數字）回傳數字。其餘值原樣回傳。
// 跨 realm 也可用：用 Object.prototype.toString 判 Date，不用 instanceof。
// 列舉值另見 m1NormalizeEnumValue_：空白、大小寫、中文狀態等舊值變體。
function m1NormalizeCellValue_(column, value) {
  if (column.type === 'enum') return m1NormalizeEnumValue_(column, value);
  if (value !== null && typeof value === 'object' &&
      Object.prototype.toString.call(value) === '[object Date]') {
    if (column.type !== 'timestamp') return value;
    const time = value.getTime();
    return Number.isFinite(time) ? new Date(time).toISOString() : value;
  }
  if (column.type === 'integer' && typeof value === 'string' &&
      /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : value;
  }
  return value;
}

// 列舉舊值正規化（只用於讀取，儲存格本身不改）：2026-12-12 實測
// money_requests 第 2 列 status 是字串卻不在枚舉裡
//（`read-table:money_requests:row2:status:string`），21:08 再證實壞值
// 是種子時間 '2026-01-01T00:00:00.000Z'——v1→v2 遷移把 created_at
// 寫進 status 欄。早先「status 之前的欄位皆通過，故排除整列錯位」的
// 推論是錯的：新插的 wallet_id／want_need 欄是空的（選填），錯位可以
// 跳過它們、只在 status 露餡。去空白後在枚舉內即採用；ASCII 大小寫
// 不同但小寫後在枚舉內即採用；中文狀態只在枚舉含對應目標時對映。
// 其餘值原樣回傳，驗證仍失敗、診斷仍指名——不把不明值硬猜成合法值。
const M1_LEGACY_ENUM_TEXT_ = Object.freeze({
  '待處理': 'pending', '待核准': 'pending',
  '已核准': 'approved', '核准': 'approved',
  '已拒絕': 'rejected', '拒絕': 'rejected',
  '已取消': 'canceled', '取消': 'canceled',
  '啟用': 'active', '停用': 'inactive', '已歸檔': 'archived', '已完成': 'completed'
});
function m1NormalizeEnumValue_(column, value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (column.values.includes(trimmed)) return trimmed;
  const lowered = trimmed.toLowerCase();
  if (column.values.includes(lowered)) return lowered;
  const mapped = M1_LEGACY_ENUM_TEXT_[trimmed];
  if (mapped && column.values.includes(mapped)) return mapped;
  return value;
}

// 診斷用：把壞值截成短文字（JSON，至多 40 字元），讓截圖能直接看到
// 到底是什麼值（例如 ""、"approved "、"2026-01-01T00:00:00.000Z"）。
// 線上試算表無法由外部直接讀回，之前診斷只報型別（string）等於沒說；
// 從這版起，失敗步驟與診斷 firstBad 都附原文，不必再猜。
function m1BadValueText_(value) {
  if (typeof value !== 'string') return JSON.stringify(value);
  const text = value.length > 40 ? value.slice(0, 40) + '…' : value;
  return JSON.stringify(text);
}

function applyM1SheetValidation_(sheet, definition) {
  const rowCount = sheet.getMaxRows() - 1;
  if (rowCount < 1) {
    return;
  }
  for (const [index, column] of definition.columns.entries()) {
    const range = sheet.getRange(2, index + 1, rowCount, 1);
    const rule = SpreadsheetApp.newDataValidation().setAllowInvalid(false);
    range.setNumberFormat(column.type === 'integer' ? '0' : '@');
    if (column.type === 'enum') {
      rule.requireValueInList(column.values, true);
    } else {
      // The widest M1 schema has fewer than 26 columns, so A–Z addresses are sufficient.
      const cell = `${String.fromCharCode(65 + index)}2`;
      rule.requireFormulaSatisfied(m1ValidationFormula_(column, cell));
    }
    range.setDataValidation(rule.build());
  }
}

function m1ValidationFormula_(column, cell) {
  const noFormula = `NOT(ISFORMULA(${cell}))`;
  const ruleByType = {
    uuid: `REGEXMATCH(${cell},"${M1_UUID_PATTERN}")`,
    timestamp: `REGEXMATCH(${cell},"${M1_TIMESTAMP_PATTERN}")`,
    text: `AND(ISTEXT(${cell}),LEN(TRIM(${cell}))>0,LEN(${cell})<=${M1_MAX_TEXT_LENGTH},NOT(REGEXMATCH(${cell},"^\\s*[=+@-]")))`,
    integer: `AND(ISNUMBER(${cell}),${cell}=INT(${cell}),${cell}>=${column.min},${cell}<=${M1_SHEET_INTEGER_LIMIT})`
  };
  const rule = `AND(${noFormula},${ruleByType[column.type]})`;
  return column.required ? `=${rule}` : `=IF(${cell}="",${noFormula},${rule})`;
}

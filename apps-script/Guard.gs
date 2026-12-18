// M0 授權骨架：純邏輯、內部函式。member 必須來自伺服器端單位資料，
// 絕不接受 client 提交的 role / user_id / org ID 作為授權依據。

var PERMISSION_MATRIX_ = {
  owner: ['readChild', 'createEntry', 'approveEntry', 'reverseEntry', 'manageMembers', 'manageRoles', 'export', 'viewAudit'],
  family_adult: ['readChild', 'createEntry', 'export'],
  org_admin: ['manageMembers', 'manageRoles', 'viewAudit'],
  caregiver: ['readChild', 'createEntry'],
  reviewer: ['readChild', 'approveEntry', 'reverseEntry', 'viewAudit'],
  child_guided: [],
  child_independent: [],
  developer: [],
  suspended: []
};

// 需要孩子照顧範圍的操作（manageMembers/manageRoles 不在此列，另以角色把關）。
var CHILD_SCOPED_ACTIONS_ = ['readChild', 'createEntry', 'approveEntry', 'reverseEntry', 'export'];

// member: { id, role, status, childIds: [] }（伺服器端查得）
// 回傳 { ok, code }；任何不確定狀態一律拒絕。
function authorize_(member, action, childId) {
  if (!member || typeof member !== 'object') return { ok: false, code: 'DENIED' };
  if (member.status !== 'active') return { ok: false, code: 'DENIED' };
  var allowed = PERMISSION_MATRIX_[member.role];
  if (!allowed || allowed.indexOf(action) === -1) return { ok: false, code: 'DENIED' };
  if (CHILD_SCOPED_ACTIONS_.indexOf(action) !== -1) {
    if (typeof childId !== 'string' || !childId) return { ok: false, code: 'DENIED' };
    var scope = Array.isArray(member.childIds) ? member.childIds : [];
    // owner 的範圍仍須由單位資料列出，不因角色自動取得所有孩子。
    if (scope.indexOf(childId) === -1) return { ok: false, code: 'DENIED' };
  }
  return { ok: true, code: 'OK' };
}

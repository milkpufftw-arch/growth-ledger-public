const M0_PAGE_TITLE = 'Growth Ledger 安全驗證';

function doGet() {
  const page = verifiedOwnerEmail_()
    ? HtmlService.createHtmlOutputFromFile('Index')
    : HtmlService.createHtmlOutput(
      '<main lang="zh-Hant"><h1>無法開啟安全驗證</h1><p>請確認使用已設定的測試擁有者帳號。</p></main>'
    );
  return page.setTitle(M0_PAGE_TITLE).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function getProbeStatus() {
  if (arguments.length !== 0 || !verifiedOwnerEmail_()) {
    return { ok: false, code: 'DENIED' };
  }
  return { ok: true, code: 'OWNER_VERIFIED' };
}

function runSheetProbe() {
  const ownerEmail = arguments.length === 0 ? verifiedOwnerEmail_() : '';
  if (!ownerEmail) {
    return { ok: false, code: 'DENIED' };
  }
  if (typeof isProductionMode_ === 'function' && isProductionMode_()) return { ok: false, code: 'DENIED' };
  return probeSheet_(ownerEmail);
}

function verifiedOwnerEmail_() {
  try {
    const properties = PropertiesService.getScriptProperties();
    const ownerEmail = normalizeEmail_(properties.getProperty('M0_OWNER_EMAIL'));
    const activeEmail = normalizeEmail_(Session.getActiveUser().getEmail());
    const effectiveEmail = normalizeEmail_(Session.getEffectiveUser().getEmail());
    if (ownerEmail && ownerEmail === activeEmail && ownerEmail === effectiveEmail) {
      return ownerEmail;
    }
  } catch (error) {
    // 拒絕無法確認身分的請求，避免將 Google 服務錯誤傳到瀏覽器。
  }
  return '';
}

function normalizeEmail_(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[^\s@]+@[^\s@]+$/.test(email) ? email : '';
}

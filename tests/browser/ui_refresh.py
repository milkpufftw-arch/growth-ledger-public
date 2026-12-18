"""Exercise the actual Apps Script HTML in Chromium with fictional RPC responses."""

import argparse
from pathlib import Path
import subprocess

from playwright.sync_api import expect, sync_playwright


root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--chromium', help='Path to installed Chromium. Defaults to Playwright Chromium.')
parser.add_argument('--screenshots', type=Path, help='Directory for screenshots.')
parser.add_argument('--baseline', help='Git revision to capture before images from.')
args = parser.parse_args()
stage = 'before' if args.baseline else 'after'
if args.baseline:
    html = subprocess.check_output(
        ['git', 'show', f'{args.baseline}:apps-script/Index.html'], cwd=root, text=True
    )
else:
    html = (root / 'apps-script/Index.html').read_text(encoding='utf-8')

shim = """
(() => {
  const child = (id, name, pocket, dream, vault, points) => ({
    id, name, totalMinor: pocket + dream + vault,
    wallets: {pocket, dream, vault}, walletIds: {pocket: id + '-pocket', vault: id + '-vault'},
    availablePoints: points, reservedPoints: 0, wantNeed: {wantMinor: 4500, needMinor: 7800},
    dreams: [{name: id === 'a' ? '我的第一台腳踏車' : '海洋圖鑑', walletId: id + '-dream',
              savedMinor: dream, targetMinor: id === 'a' ? 180000 : 60000, reached: false}],
    pendingMoney: [], pendingTransfers: [], pendingReports: [], pendingTaskProposals: [],
    interestDue: [], interestUpcoming: [], redemptions: []
  });
  const children = [child('a','小禾',32000,45000,18000,75), child('b','小雨',18000,22000,10000,40)];
  children[0].pendingMoney.push({id:'m1',direction:'debit',amountMinor:4500,walletLabel:'隨身錢包',wantNeed:'want'});
  children[0].pendingReports.push({id:'t1',taskName:'整理書包'});
  children[1].pendingTransfers.push({id:'t2',fromLabel:'隨身錢包',toLabel:'夢想倉庫',amountMinor:5000});
  const tasks = [{id:'task',name:'整理書桌',rewardType:'points',points:10}];
  const rewards = [{id:'reward',name:'選一本喜歡的書',points:30}];
  const state = ({mode, childId}) => {
    if (window.failState) return {ok:false,code:'CONFIGURATION',step:'mock-read'};
    const adult = mode === 'adult';
    return {ok:true,production: adult && !!window.production,
      children: adult ? (window.emptyRoster ? [] : children) : children.filter(c => c.id === childId),
      tasks,rewards};
  };
  let view = {};
  window.calls = [];
  window.delays = {};
  window.google = {script:{get run(){
    const handlers = {};
    const runner = new Proxy({}, {get(_, key){
      if (key === 'withFailureHandler') return f => {handlers.failure = f; return runner;};
      if (key === 'withSuccessHandler') return f => {handlers.success = f; return runner;};
      return (...args) => {
        window.calls.push({key,args});
        const actionView = view;
        setTimeout(() => {
          try {
            let result;
            if (key === 'getProbeStatus') result = window.deny ? {ok:false,code:'DENIED'} : {ok:true,code:'OWNER_VERIFIED'};
            if (key === 'm4GetState') {view = args[0]; result = state(view);}
            if (key === 'm4Action') {
              const x = args[0];
              if (window.failAction) result = {ok:false,code:'INVALID'};
              else {
                if (x.action === 'approveMoney') children[0].pendingMoney.length = 0;
                if (x.action === 'submitMoney') {
                  const c = children.find(c => c.id === x.childId);
                  c.pendingMoney.push({id:'submitted',direction:x.direction,amountMinor:x.amountMinor,
                    walletLabel:'隨身錢包',wantNeed:x.wantNeed,expenseCategory:x.expenseCategory,
                    expenseDescription:x.expenseDescription});
                }
                result = {ok:true,state:state(actionView)};
              }
            }
            if (key === 'createProductionChild') {
              children.push(child('c',args[0].displayName,0,0,0,0));
              window.emptyRoster = false;
              result = {ok:true};
            }
            if (!result) throw new Error('Unexpected mock RPC ' + key);
            handlers.success(result);
          } catch(e) { handlers.failure(e); }
        }, window.delays[key] ?? 5);
      };
    }});
    return runner;
  }}};
})();
"""

def open_page(browser, width, height, setup=''):
    page = browser.new_page(viewport={'width':width,'height':height},
                            device_scale_factor=1, reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/*', lambda route: route.fulfill(content_type='text/html',
        body=html.replace('<head>', '<head><script>' + shim + setup + '</script>', 1))
        if route.request.url == 'http://localhost/growth-ledger' else route.abort())
    page.goto('http://localhost/growth-ledger')
    return page, errors

def visible(page, selector):
    expect(page.locator(selector)).to_be_visible()

def no_overflow(page):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), page.viewport_size

def capture(page, filename):
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(args.screenshots / f'{stage}-{filename}.png'))


def rpc_payload(page, method='m4Action'):
    return page.evaluate(f'calls.filter(entry => entry.key === "{method}").at(-1).args[0]')

def last_status(page, state, text):
    expect(page.locator('#statusBanner')).to_have_attribute('data-state', state)
    expect(page.locator('#status')).to_contain_text(text)

def done(name):
    print('PASS', name)

def check_workflows(browser, desktop, mobile):
    for width, height in [(320, 800), (390, 844), (768, 1024), (844, 390), (1024, 768), (1440, 1050)]:
        page, viewport_errors = open_page(browser, width, height)
        visible(page, '#adult')
        no_overflow(page)
        if width == 390:
            capture(page, 'adult-mobile')
        if width == 768:
            capture(page, 'adult-tablet')
        assert page.evaluate('document.querySelectorAll("[id]").length === new Set([...document.querySelectorAll("[id]")].map(n => n.id)).size')
        page.get_by_role('button', name='開啟小禾的孩子模式').click()
        visible(page, '#child')
        no_overflow(page)
        expect(page.locator('#childName')).to_be_focused()
        if width == 768:
            capture(page, 'child-tablet')
        if width == 1440:
            capture(page, 'child-desktop')
        assert not viewport_errors, viewport_errors
        page.close()
    done('成人與孩子 6 種視窗尺寸、無水平溢出、無重複 ID')

    expect(desktop.locator('#requestCount')).to_have_text('3')
    desktop.locator('#rosterSearch').fill('不存在')
    expect(desktop.locator('#rosterEmpty')).to_contain_text('找不到')
    desktop.locator('#rosterSearch').fill(' 小雨 ')
    expect(desktop.locator('#adultChildren article:visible')).to_have_count(1)
    expect(desktop.locator('#adultChildren article:visible')).to_contain_text('小雨')
    desktop.locator('#rosterSearch').fill('')
    desktop.locator('#reviewChild').select_option('b')
    desktop.locator('#reviewType').select_option('money')
    expect(desktop.locator('#reviewEmpty')).to_contain_text('沒有符合')
    desktop.locator('#reviewType').select_option('transfer')
    expect(desktop.locator('#reviewQueue .pending-card:visible')).to_have_count(1)
    expect(desktop.locator('#reviewQueue .pending-card:visible')).to_contain_text('50 元')
    desktop.locator('#reviewChild').select_option('')
    desktop.locator('#reviewType').select_option('money')
    desktop.get_by_role('button', name='核准：支出 45 元（隨身錢包・想要）').click()
    last_status(desktop,'success','已核准')
    expect(desktop.locator('#reviewType')).to_have_value('money')
    expect(desktop.locator('#requestCount')).to_have_text('2')
    assert rpc_payload(desktop)['targetId'] == 'm1' and rpc_payload(desktop)['requestId']
    assert desktop.evaluate('calls.filter(entry => entry.key === "m4GetState").length === 1')
    done('搜尋、組合篩選、核准請求與回傳狀態直接更新')

    desktop.get_by_role('link',name='任務與獎勵').focus()
    desktop.keyboard.press('Enter')
    assert desktop.evaluate('location.hash') == '#manageSection'
    desktop.locator('#taskRewardType').select_option('money')
    visible(desktop, '#taskMoneyField')
    expect(desktop.locator('#taskPointsField')).to_be_hidden()
    desktop.locator('#taskName').fill('照顧小盆栽')
    desktop.locator('#taskMoney').fill('20')
    desktop.locator('#taskWallet').select_option('vault')
    desktop.locator('#addTask').click()
    last_status(desktop,'success','任務已新增')
    assert {k: v for k, v in rpc_payload(desktop).items() if k != 'requestId'} == {
        'action':'createTask','displayName':'照顧小盆栽','rewardType':'money','rewardAmountMinor':2000,'rewardWallet':'vault'
    }
    expect(desktop.locator('#taskName')).to_have_value('')
    done('鍵盤導覽與金錢任務表單送出')

    expect(mobile.locator('#sandboxDetails')).to_be_hidden()
    expect(mobile.locator('#adultChildren article')).to_have_count(0)
    expect(mobile.locator('#reviewChild option')).to_have_count(1)
    mobile.locator('#openExpense').click()
    expect(mobile.get_by_role('dialog', name='提出花費')).to_be_visible()
    expect(mobile.locator('#moneyDirection')).to_be_focused()
    expect(mobile.locator('#moneyDirection')).to_have_value('debit')
    visible(mobile, '#moneyWantNeed')
    expect(mobile.locator('#moneyWallet')).to_be_hidden()
    mobile.locator('#moneyAmount').fill('25')
    mobile.locator('#submitMoney').click()
    last_status(mobile,'error','支出請選擇')
    expect(mobile.locator('#childActionStatus')).to_contain_text('支出請選擇')
    assert not mobile.evaluate('calls.some(entry => entry.key === "m4Action")')
    mobile.locator('#moneyWantNeed').select_option('need')
    mobile.get_by_label('支出類型（選填）').select_option('school')
    mobile.get_by_label('支出內容（選填）').fill('上課要用的筆記本')
    mobile.evaluate('window.failAction = true')
    mobile.locator('#submitMoney').click()
    last_status(mobile,'error','INVALID')
    expect(mobile.locator('#childActionStatus')).to_contain_text('INVALID')
    failed_id = rpc_payload(mobile)['requestId']
    expect(mobile.locator('#moneyAmount')).to_have_value('25')
    expect(mobile.locator('#expenseDescription')).to_have_value('上課要用的筆記本')
    mobile.evaluate('window.failAction = false')
    mobile.locator('#submitMoney').click()
    last_status(mobile,'success','收支申請已送出')
    assert {k: v for k, v in rpc_payload(mobile).items() if k != 'requestId'} == {
        'action':'submitMoney','childId':'a','direction':'debit','walletId':'a-pocket','wantNeed':'need',
        'amountMinor':2500,'expenseCategory':'school','expenseDescription':'上課要用的筆記本'
    }
    assert rpc_payload(mobile)['requestId'] == failed_id
    expect(mobile.locator('#childPending')).to_contain_text('25 元')
    expect(mobile.locator('#childPending')).to_contain_text('學習用品・上課要用的筆記本')
    expect(mobile.locator('#moneyAmount')).to_have_value('')
    expect(mobile.locator('#expenseDescription')).to_have_value('')
    expect(mobile.get_by_role('dialog')).to_have_count(0)
    expect(mobile.locator('#openExpense')).to_be_focused()
    mobile.locator('#openExpense').click()
    mobile.locator('#moneyWantNeed').select_option('want')
    mobile.locator('#expenseCategory').select_option('food')
    mobile.locator('#expenseDescription').fill('餐點')
    mobile.locator('#moneyDirection').select_option('credit')
    expect(mobile.locator('#expenseCategory')).to_be_hidden()
    expect(mobile.locator('#expenseDescription')).to_be_hidden()
    mobile.locator('#moneyWallet').select_option('a-dream')
    mobile.locator('#moneyAmount').fill('15')
    mobile.locator('#submitMoney').click()
    last_status(mobile,'success','收支申請已送出')
    assert 'wantNeed' not in rpc_payload(mobile) and rpc_payload(mobile)['walletId'] == 'a-dream'
    assert 'expenseCategory' not in rpc_payload(mobile) and 'expenseDescription' not in rpc_payload(mobile)
    done('兒少收支條件欄位、驗證與失敗保留、成功清空及送出資料')

    mobile.locator('#openTransfer').click()
    mobile.locator('#transferFrom').select_option('a-pocket')
    mobile.locator('#transferTo').select_option('a-pocket')
    mobile.locator('#transferAmount').fill('30')
    mobile.locator('#submitTransfer').click()
    expect(mobile.locator('#childActionStatus')).to_contain_text('請選擇兩個不同的錢包')
    mobile.locator('#transferTo').select_option('a-dream')
    mobile.locator('#transferAmount').fill('30')
    mobile.locator('#submitTransfer').click()
    last_status(mobile, 'success', '轉帳申請已送出')
    assert {k: v for k, v in rpc_payload(mobile).items() if k != 'requestId'} == {
        'action':'submitTransfer','childId':'a','fromWallet':'a-pocket','toWallet':'a-dream','amountMinor':3000
    }
    mobile.locator('#openProposal').click()
    mobile.locator('#proposalRewardType').select_option('money')
    visible(mobile, '#proposalMoney')
    expect(mobile.locator('#proposalPoints')).to_be_hidden()
    mobile.locator('#proposalName').fill('幫忙收衣服')
    mobile.locator('#proposalMoney').fill('8')
    mobile.locator('#submitProposal').click()
    last_status(mobile,'success','自創任務提案已送出')
    assert rpc_payload(mobile)['rewardAmountMinor'] == 800
    mobile.get_by_role('button',name='我完成了').click()
    last_status(mobile,'success','任務回報已送出')
    assert rpc_payload(mobile)['targetId'] == 'task'
    mobile.get_by_role('button',name='申請兌換').click()
    last_status(mobile,'success','兌換申請已送出')
    assert rpc_payload(mobile)['targetId'] == 'reward'
    done('轉帳、提案、任務回報及兌換維持原 RPC')

    mobile.locator('#openDeposit').click()
    mobile.locator('#moneyAmount').fill('99')
    mobile.evaluate('window.delays.m4Action = 500')
    mobile.locator('#submitMoney').click()
    last_status(mobile,'loading','處理中')
    mobile.locator('#exitChildFromDialog').click()
    expect(mobile.get_by_role('dialog')).to_have_count(0)
    visible(mobile,'#adult')
    expect(mobile.locator('#reviewQueue')).to_contain_text('學習用品・上課要用的筆記本')
    mobile.wait_for_function('!actionBusy')
    expect(mobile.locator('#child')).to_be_hidden()
    expect(mobile.locator('#childName')).to_have_text('')
    expect(mobile.locator('#moneyAmount')).to_have_value('')
    expect(mobile.locator('#moneyWallet option')).to_have_count(0)
    expect(mobile.locator('#adultTitle')).to_be_focused()
    last_status(mobile,'info','成人總覽已載入')
    mobile.get_by_role('button', name='開啟小雨的孩子模式').click()
    visible(mobile,'#child')
    expect(mobile.locator('#childName')).to_have_text('嗨，小雨！')
    expect(mobile.locator('#moneyAmount')).to_have_value('')
    done('結束孩子模式後清除畫面與表單，忽略延遲的舊回應')

    idle, idle_errors = open_page(browser,390,844)
    visible(idle,'#adult')
    idle.clock.install()
    idle.get_by_role('button',name='開啟小禾的孩子模式').click()
    visible(idle,'#child')
    idle.locator('#openExpense').click()
    idle.locator('#moneyAmount').fill('123')
    idle.locator('#expenseDescription').fill('鎖定時清除的測試文字')
    idle.clock.fast_forward(299000)
    idle.keyboard.press('Tab')
    idle.clock.fast_forward(299000)
    visible(idle,'#child')
    idle.clock.fast_forward(1000)
    visible(idle,'#locked')
    expect(idle.locator('#lockedTitle')).to_be_focused()
    expect(idle.locator('#childWallets')).to_have_text('')
    expect(idle.locator('#childName')).to_have_text('')
    expect(idle.locator('#moneyAmount')).to_have_value('')
    expect(idle.locator('#expenseDescription')).to_have_value('')
    expect(idle.locator('#childSpendingBars')).to_be_empty()
    expect(idle.get_by_role('dialog')).to_have_count(0)
    idle.locator('#unlock').click()
    visible(idle,'#adult')
    assert not idle_errors, idle_errors
    idle.close()
    done('鍵盤活動重設閒置計時，五分鐘後鎖定、清除與成人返回')

    empty, empty_errors = open_page(browser,768,1024,'window.production = true; window.emptyRoster = true;')
    visible(empty,'#adult')
    expect(empty.locator('#rosterEmpty')).to_contain_text('還沒有孩子')
    expect(empty.locator('#reviewEmpty')).to_contain_text('沒有待處理')
    expect(empty.locator('#sandboxDetails')).to_be_hidden()
    empty.get_by_label('孩子顯示名稱').fill('新成員')
    empty.locator('#addChild').click()
    last_status(empty,'success','孩子已建立')
    assert rpc_payload(empty,'createProductionChild')['displayName'] == '新成員'
    empty.get_by_role('button', name='開啟新成員的孩子模式').click()
    expect(empty.locator('#childName')).to_have_text('嗨，新成員！')
    assert not empty_errors, empty_errors
    empty.close()
    done('家庭正式空名冊、建立孩子的接線與顯示名稱')

    fail, fail_errors = open_page(browser,390,844,'window.failState = true; window.delays.m4GetState = 500;')
    visible(fail,'#skeleton')
    last_status(fail,'loading','正在載入')
    last_status(fail,'error','CONFIGURATION:mock-read')
    visible(fail,'#sandboxDetails')
    fail.evaluate('window.failState = false')
    fail.locator('#retryLoad').click()
    visible(fail,'#adult')
    assert not fail_errors, fail_errors
    fail.close()
    deny, deny_errors = open_page(browser,390,844,'window.deny = true;')
    last_status(deny,'error','無法驗證身分')
    assert deny.evaluate('calls.length === 1')
    expect(deny.locator('#adult')).to_be_hidden()
    assert not deny_errors, deny_errors
    deny.close()
    done('載入骨架、失敗與重試、拒絕身分及沙盒診斷入口')

    check_themes(browser)
    print('Browser smoke checks complete.')


def check_themes(browser):
    page, errors = open_page(browser, 1440, 1050)
    page.emulate_media(color_scheme='dark')
    visible(page, '#adult')
    expect(page.locator('#colorMode')).to_have_value('light')
    expect(page.locator('html')).to_have_css('color-scheme', 'light')
    expect(page.locator('#themeGrove')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#adultWorkspace > :first-child')).to_have_attribute('id', 'rosterSection')
    page.locator('#rosterSearch').fill('小禾')
    page.locator('#reviewType').select_option('money')
    page.locator('#taskName').fill('還沒送出的任務')
    page.locator('#themeOrbit').click()
    expect(page.locator('#adultWorkspace > :first-child')).to_have_attribute('id', 'reviewSection')
    expect(page.locator('#themeOrbit')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('#rosterSearch')).to_have_value('小禾')
    expect(page.locator('#reviewType')).to_have_value('money')
    expect(page.locator('#taskName')).to_have_value('還沒送出的任務')
    shares = page.locator('#adultChildren article:visible .wallet-distribution span').evaluate_all(
        'nodes => nodes.map(node => Number(node.style.flexGrow))')
    assert len(shares) == 3 and abs(sum(shares) - 1) < .00001
    assert page.evaluate('calls.length') == 2
    assert page.evaluate('Object.keys(localStorage)') == ['growth-ledger.appearance']
    page.reload()
    visible(page, '#adult')
    expect(page.locator('#themeOrbit')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('html')).to_have_css('color-scheme', 'light')
    capture(page, 'orbit-adult-desktop')
    if args.screenshots:
        page.get_by_role('button',name='開啟小禾的孩子模式').click()
        visible(page, '#child')
        capture(page, 'orbit-child-desktop')
        page.locator('#exitChild').click()
        visible(page, '#adult')
    page.set_viewport_size({'width':390, 'height':844})
    capture(page, 'orbit-adult-mobile')
    page.get_by_role('button',name='開啟小禾的孩子模式').click()
    visible(page, '#child')
    expect(page.locator('#themeOrbit')).to_be_hidden()
    expect(page.locator('.mascot .orbit-art')).to_be_visible()
    expect(page.locator('#childDreams progress')).to_have_js_property('position', .25)
    expect(page.locator('#childSpendingBars progress').last).to_have_js_property('position', 1)
    capture(page, 'orbit-child-mobile')
    page.locator('#openExpense').click()
    page.locator('#moneyAmount').fill('77')
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(page.locator('#openExpense')).to_be_focused()
    page.locator('#openExpense').click()
    expect(page.locator('#moneyAmount')).to_have_value('77')
    capture(page, 'orbit-child-expense-mobile')
    page.locator('#exitChildFromDialog').click()
    visible(page,'#adult')
    page.locator('#colorMode').select_option('dark')
    expect(page.locator('html')).to_have_css('color-scheme', 'dark')
    page.locator('#themeGrove').click()
    expect(page.locator('#adultWorkspace > :first-child')).to_have_attribute('id', 'rosterSection')
    expect(page.locator('html')).to_have_css('color-scheme', 'dark')
    page.emulate_media(color_scheme='light')
    page.reload()
    visible(page, '#adult')
    expect(page.locator('#colorMode')).to_have_value('dark')
    expect(page.locator('html')).to_have_css('color-scheme', 'dark')
    page.get_by_role('button',name='開啟小禾的孩子模式').click()
    visible(page, '#child')
    expect(page.locator('#colorMode')).to_be_hidden()
    expect(page.locator('html')).to_have_css('color-scheme', 'dark')
    page.locator('#exitChild').click()
    visible(page, '#adult')
    page.emulate_media(color_scheme='dark')
    page.locator('#colorMode').select_option('light')
    expect(page.locator('html')).to_have_css('color-scheme', 'light')
    assert page.evaluate('localStorage.getItem("growth-ledger.color-mode")') == 'light'
    assert not errors, errors
    page.close()

    for width, height in [(320,800), (390,844), (768,1024), (844,390), (1024,768), (1440,1050)]:
        orbit, errors = open_page(browser,width,height)
        if width != 768:
            orbit.emulate_media(color_scheme='dark')
        visible(orbit, '#adult')
        orbit.locator('#themeOrbit').click()
        if width != 768:
            orbit.locator('#colorMode').select_option('dark')
            expect(orbit.locator('html')).to_have_css('color-scheme', 'dark')
        no_overflow(orbit)
        if width == 768:
            capture(orbit, 'orbit-adult-tablet')
        orbit.get_by_role('button',name='開啟小禾的孩子模式').click()
        no_overflow(orbit)
        if width == 768:
            capture(orbit, 'orbit-child-tablet')
        orbit.locator('#openExpense').click()
        visible(orbit,'#childActionDialog')
        no_overflow(orbit)
        assert not errors, errors
        orbit.close()

    blocked, errors = open_page(browser,390,844,
        'Object.defineProperty(window, "localStorage", {get(){throw new DOMException("Unavailable", "SecurityError");}});')
    visible(blocked, '#adult')
    blocked.locator('#themeOrbit').click()
    blocked.locator('#colorMode').select_option('dark')
    expect(blocked.locator('html')).to_have_css('color-scheme', 'dark')
    expect(blocked.locator('#themeOrbit')).to_have_attribute('aria-pressed', 'true')
    blocked.get_by_role('button',name='開啟小禾的孩子模式').click()
    expect(blocked.locator('.mascot .orbit-art')).to_be_visible()
    assert not errors, errors
    blocked.close()
    done('雙外觀、淺色預設與獨立明暗偏好、資產比例、儲存受限及鍵盤流程')


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=args.chromium)
    desktop, errors = open_page(browser,1440,1050)
    visible(desktop,'#adult')
    capture(desktop,'adult-desktop')
    assert not errors, errors
    mobile, mobile_errors = open_page(browser,390,844)
    visible(mobile,'#adult')
    mobile.get_by_role('button',name='開啟小禾的孩子模式').click()
    visible(mobile,'#child')
    capture(mobile,'child-mobile')
    assert not mobile_errors, mobile_errors
    if args.baseline:
        print('Captured baseline adult and child.')
    else:
        check_workflows(browser, desktop, mobile)
        assert not errors and not mobile_errors, (errors, mobile_errors)

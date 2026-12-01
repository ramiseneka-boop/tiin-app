const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('daypart artwork uses one verified source and preserves manual selection', () => {
  const css = read('styles/tiin-polish.css');
  const app = read('src/tiin-v2.js');
  const sw = read('service-worker.js');

  assert.equal(css.includes('tiin-balance-day.png'), false, 'legacy PNG day artwork must not be used');
  assert.match(css, /tiin-hero-morning\.jpg/);
  assert.match(css, /tiin-hero-day\.jpg/);
  assert.match(css, /tiin-hero-evening\.jpg/);
  assert.match(app, /preference === 'auto' \? automatic : preference/);
  for (const asset of ['tiin-hero-morning.jpg', 'tiin-hero-day.jpg', 'tiin-hero-evening.jpg']) {
    assert.match(sw, new RegExp(asset.replace('.', '\\.')));
    assert.ok(fs.existsSync(path.join(root, 'assets', asset)), `${asset} must be shipped`);
  }
});

test('payment status is resolved from the paid period, not the open calendar month', () => {
  const app = read('src/tiin-settings.js');
  assert.match(app, /txns\(year, month - 1\)/);
  assert.match(app, /const paidAt=now\(\), y=paidAt\.getFullYear\(\),m=paidAt\.getMonth\(\), key=periodKey\(paidAt\)/);
  assert.match(app, /paymentScheduleId:s\.id,paymentPeriod:key/);
});

test('reports provide card drill-down and selected-period PDF export', () => {
  const report = read('src/tiin-reports.js');
  const app = read('index.html');
  const sw = read('service-worker.js');

  assert.match(report, /\[income, 'month-income'\]/);
  assert.match(report, /\[expense, 'month-expense'\]/);
  assert.match(report, /\[hero, 'lifetime-balance'\]/);
  assert.match(report, /value=\"1\"/);
  assert.match(report, /value=\"2\"/);
  assert.match(report, /value=\"3\"/);
  assert.match(report, /value=\"all\"/);
  assert.match(report, /value=\"custom\"/);
  assert.match(report, /Where \/ purpose/);
  assert.match(app, /src\/tiin-reports\.js\?v=10/);
  assert.match(sw, /src\/tiin-reports\.js/);
});

test('editing an expense waits for persistence and refreshes the factual balance', () => {
  const currency = read('src/tiin-multicurrency.js');
  const limits = read('src/tiin-limits.js');
  const categories = read('src/tiin-categories.js');
  const dashboard = read('src/tiin-v2.js');

  assert.match(currency, /oldTxns\.filter\(item => String\(item\.id\) !== String\(id\)\)/,
    'the old transaction must be removed before the edited value is inserted');
  assert.match(currency, /amount: Math\.round\(originalAmount \* rate\)/,
    'the edited base-currency amount must be persisted');
  assert.match(limits, /window\.saveEditedTx = async function \(id\)/,
    'the limit layer must preserve the asynchronous edit chain');
  assert.match(limits, /await nativeSaveEditedTx\(id\)/,
    'limit checks must wait for the edited amount');
  assert.match(categories, /await originalSaveEdited\(id\);\s*window\.render\?\.\(\)/,
    'the final edit layer must redraw totals after persistence');
  assert.match(dashboard, /tx\.type === 'income' \? amount : -amount/,
    'expenses must reduce the factual carried balance');
});

test('income, expenses and net share one day card across months', () => {
  const app = read('index.html');
  const currency = read('src/tiin-multicurrency.js');
  const source = read('src/tiin-v2.js');
  assert.match(app, /\.filter\(tx => tx\.type === 'income'\)/,
    'every factual income, including loan repayments, must appear in Received');
  assert.match(app, /window\.revealSavedTransaction\(date\)/);
  assert.match(currency, /window\.revealSavedTransaction\(date\)/);

  const start = source.indexOf('  function historyCopy()');
  const end = source.indexOf('  // === Analytics category drill-down', start);
  const records = [
    {id:'deposit-income',type:'income',amount:56000,category:'other_inc',date:'2026-12-01',wallet:'personal',comment:'Доход с депозита'},
    {id:'food',type:'expense',amount:17940,category:'food',date:'2026-12-01',wallet:'personal',comment:'Ужин'},
    {id:'health',type:'expense',amount:1172,category:'health',date:'2026-12-01',wallet:'personal',comment:'Аптека'},
    {id:'road',type:'expense',amount:2577,category:'transport',date:'2026-12-01',wallet:'personal',comment:'Такси'},
    {id:'prior-income',type:'income',amount:10000,category:'other_inc',date:'2026-11-30',wallet:'personal',comment:'Ноябрьский доход'}
  ];
  const host = {innerHTML:''};
  const scope = {
    window:{tiinLocale:()=>'ru-RU',localDateString:date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`},
    document:{getElementById:()=>host,body:{classList:{contains:()=>false}}},
    localStorage:{length:2,key:index=>index===0?'txns_2026_11':'txns_2026_10',getItem:key=>key==='txns_2026_11'?JSON.stringify(records.filter(row=>row.date.startsWith('2026-12'))):key==='txns_2026_10'?JSON.stringify(records.filter(row=>row.date.startsWith('2026-11'))):null},
    currentLang:'ru',currentYear:2026,currentMonth:11,
    filterTxnsByWallet:rows=>rows,
    EXPENSE_CATS:[{id:'food',icon:'🍽️',name:'Еда'},{id:'health',icon:'🏥',name:'Здоровье'},{id:'transport',icon:'🚗',name:'Дорога'}],
    INCOME_CATS:[{id:'other_inc',icon:'🎁',name:'Другой доход'}],
    fmt:value=>`${value} ₸`,esc:value=>String(value||''),text:ru=>ru,Date
  };
  scope.render=()=>{scope.rendered=true;};
  scope.renderTransactions=()=>scope.window.renderTransactions();
  scope.editTx=id=>{scope.edited=id;};
  scope.openTxActions=id=>{scope.menuOpened=id;};
  const totals = source.slice(source.indexOf('  function dayTotals('),source.indexOf('  window.renderTransactions = function renderTransactionsV2'));
  vm.runInNewContext(totals+source.slice(start,end),scope);
  scope.window.renderTransactions();
  assert.match(host.innerHTML,/Вся история/);
  assert.match(host.innerHTML,/data-date="2026-12-01"[\s\S]*\+56000 ₸[\s\S]*−21689 ₸[\s\S]*\+34311 ₸/);
  assert.match(host.innerHTML,/data-date="2026-12-01"[\s\S]*Ужин[\s\S]*Доход с депозита/);
  assert.match(host.innerHTML,/data-date="2026-11-30"[\s\S]*Ноябрьский доход/);
  assert.equal((host.innerHTML.match(/class="day-group"/g)||[]).length,2);
  scope.window.setExpenseHistoryPeriod('month');
  assert.equal((host.innerHTML.match(/class="day-group"/g)||[]).length,1);
  scope.window.revealSavedTransaction('2026-11-30');
  assert.equal(scope.currentMonth,10);
  assert.equal(scope.window.tiinExpenseHistoryRange.type,'all');
  assert.ok(scope.rendered);
  scope.currentMonth=11;
  scope.window.openHistoryTx('2026-11-30','prior-income');
  assert.equal(scope.currentMonth,10);
  assert.equal(scope.edited,'prior-income');
  scope.window.openHistoryTx('2026-11-30','prior-income','menu');
  assert.equal(scope.menuOpened,'prior-income');
});

test('received income drill-down includes and labels loan repayments', () => {
  const deals = read('src/tiin-deals.js');

  assert.match(deals, /const rows = monthRows\.filter\(row => row\.type === 'income'\)/,
    'received drill-down must include every factual income row');
  assert.match(deals, /row\.category === 'other_inc' \? tx\('loanReturn'\) : tx\('businessProfit'\)/,
    'loan repayments must remain visibly distinct from commercial net profit');
});

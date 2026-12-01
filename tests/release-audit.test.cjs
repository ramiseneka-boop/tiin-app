const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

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

test('manual income appears in the income KPI and opens the income day history', () => {
  const app = read('index.html');
  const currency = read('src/tiin-multicurrency.js');

  assert.match(app, /\.filter\(tx => tx\.type === 'income'\)/,
    'every factual income, including loan repayments, must appear in Received');
  assert.match(app, /window\.tiinPeriodHistoryType = type === 'income' \? 'income' : 'expense'/,
    'saving a base-currency transaction must reveal the matching daily history');
  assert.match(currency, /window\.tiinPeriodHistoryType = type === 'income' \? 'income' : 'expense'/,
    'saving a foreign-currency transaction must reveal the matching daily history');
});

test('received income drill-down includes and labels loan repayments', () => {
  const deals = read('src/tiin-deals.js');

  assert.match(deals, /const rows = monthRows\.filter\(row => row\.type === 'income'\)/,
    'received drill-down must include every factual income row');
  assert.match(deals, /row\.category === 'other_inc' \? tx\('loanReturn'\) : tx\('businessProfit'\)/,
    'loan repayments must remain visibly distinct from commercial net profit');
});

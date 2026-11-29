const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const data = new Map();
const localStorage = {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, String(value))
};
const document = {
  body: { dataset: {} },
  getElementById: () => null,
  querySelector: () => null
};
const context = {
  document, localStorage, Date, Math, JSON, Number, String, Array, Set, Map,
  currentWallet: 'all', currentTab: 'home', currentLang: 'ru',
  fmt: amount => `${Math.round(amount)} ₸`,
  getTxns: () => [], saveTxns: () => {},
  renderTab: () => {}, renderTransactions: () => {}, renderTemplates: () => {}, render: () => {},
  window: null
};
context.window = context;

data.set('tiin_deals_v1', JSON.stringify([
  { id:'business', kind:'business', title:'Commercial', amount:240000, status:'waiting', wallet:'business', payments:[], taxRate:0, vatRate:0, commissionRate:0, cost:0, labour:0, other:0 },
  { id:'loan', kind:'loan', title:'Loan', amount:200000, status:'waiting', wallet:'personal', payments:[] },
  { id:'cancelled-loan', kind:'loan', title:'Cancelled', amount:50000, status:'cancelled', wallet:'personal', payments:[] }
]));

vm.runInNewContext(fs.readFileSync('src/tiin-deals.js', 'utf8'), context);

assert.deepEqual(
  JSON.parse(JSON.stringify(context.TIINExpectedDealBreakdown('all'))),
  { businessProfit:240000, loanReturns:200000, total:440000 }
);
assert.equal(context.TIINExpectedDealIncome(2026, 10, 'all'), 440000);
assert.equal(context.TIINExpectedDealIncome(2026, 10, 'business'), 240000);
assert.equal(context.TIINExpectedDealIncome(2026, 10, 'personal'), 200000);

console.log('Expected receipts include outstanding loans without calling them profit');

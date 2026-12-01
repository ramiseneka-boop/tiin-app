const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require('node:path').join(__dirname, '../src/tiin-finance-coach.js'), 'utf8');
const start = source.indexOf('  function monthExpenses(');
const end = source.indexOf('  function setModal(', start);
assert.ok(start > 0 && end > start);

test('monthly payment forecast follows payment status without double subtraction', () => {
  const storage = new Map();
  let balance = 1_000_000;
  let rows = [];
  const schedules = [
    { id: 'rent', amount: 150_000, repeat: 'monthly', wallet: 'personal' },
    { id: 'internet', amount: 50_000, repeat: 'monthly', wallet: 'personal' },
    { id: 'old-once', amount: 90_000, repeat: 'once', date: '2026-11-01', wallet: 'personal' },
    { id: 'archived', amount: 70_000, repeat: 'monthly', archived: true, wallet: 'personal' },
    { id: 'business', amount: 30_000, repeat: 'monthly', wallet: 'business' }
  ];
  storage.set('tiin_payment_schedules_v2', JSON.stringify(schedules));
  const context = {
    currentWallet: 'personal',
    localStorage: { getItem: key => storage.get(key) || null },
    window: { isTIINLegacyAutoPayment: row => !!row.legacyAuto },
    selectedMonth: () => ({ year: 2026, month: 11 }),
    monthKey: (year, month) => `${year}-${String(month + 1).padStart(2, '0')}`,
    plan: () => ({ lifeAllocated: 200_000 }),
    txns: () => rows.filter(row => context.currentWallet === 'all' || row.wallet === context.currentWallet),
    sum: list => list.reduce((total, row) => total + row.amount, 0),
    num: value => Math.max(0, Number(value) || 0),
    isBusinessCost: () => false,
    overallBalance: () => balance,
    savingsTotal: () => 0,
    getGoals: () => [],
    Date
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);

  assert.equal(context.metrics().payments.total, 200_000);
  assert.equal(context.metrics().payments.pending, 200_000);
  assert.equal(context.metrics().reserve, 600_000);

  // A confirmed payment reduces the factual balance, while releasing its
  // forecast obligation. It must not also consume the living allocation.
  rows = [{ type: 'expense', amount: 150_000, paymentScheduleId: 'rent', paymentPeriod: '2026-12', wallet: 'personal' }];
  balance = 850_000;
  assert.equal(context.metrics().payments.pending, 50_000);
  assert.equal(context.metrics().lifeRemaining, 200_000);
  assert.equal(context.metrics().reserve, 600_000);

  schedules.push({ id: 'subscription', amount: 30_000, repeat: 'monthly', wallet: 'personal' });
  storage.set('tiin_payment_schedules_v2', JSON.stringify(schedules));
  assert.equal(context.metrics().reserve, 570_000);

  rows = [];
  balance = 1_000_000;
  assert.equal(context.metrics().payments.pending, 230_000);
  assert.equal(context.metrics().reserve, 570_000);

  // A past payment and old automatic placeholder cannot mark this month paid.
  rows = [
    { type: 'expense', amount: 150_000, paymentScheduleId: 'rent', paymentPeriod: '2026-11', wallet: 'personal' },
    { type: 'expense', amount: 50_000, paymentScheduleId: 'internet', paymentPeriod: '2026-12', legacyAuto: true, wallet: 'personal' }
  ];
  assert.equal(context.metrics().payments.pending, 230_000);
  context.currentWallet = 'business';
  assert.equal(context.metrics().payments.pending, 30_000);
});

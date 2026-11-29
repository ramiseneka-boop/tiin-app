const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const start = source.indexOf('function buildTIINLedgerAudit()');
const end = source.indexOf('\nfunction getAllTags()', start);
assert.ok(start >= 0 && end > start, 'ledger audit source must be present');

function storage(values) {
  const map = new Map(Object.entries(values));
  return {
    get length() { return map.size; },
    key(index) { return [...map.keys()][index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; }
  };
}

const context = {
  localStorage: storage({
    txns_2026_9: JSON.stringify([{ id:7, type:'income', amount:25000, date:'2026-11-03', comment:'old synced copy' }]),
    txns_2026_10: JSON.stringify([{ id:7, type:'income', amount:25000, date:'2026-11-03', comment:'moved operation' }, { id:8, type:'expense', amount:5000, date:'2026-11-04' }])
  }),
  isActualTransaction: () => true,
  window: {}
};
vm.createContext(context);
vm.runInContext(source.slice(start, end), context);

const audit = context.window.TIINLedgerAudit();
assert.equal(audit.rawCount, 3);
assert.equal(audit.canonicalCount, 2);
assert.equal(audit.duplicates.length, 1);
assert.equal(audit.duplicateNetImpact, 25000);
assert.equal(audit.allHistoryNet, 20000);
assert.equal(context.window.getAccountingTxns(2026, 9).length, 0);
assert.deepEqual(Array.from(context.window.getAccountingTxns(2026, 10), tx => tx.id), [7, 8]);

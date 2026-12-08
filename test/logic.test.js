const assert = require('assert');
const { suggestQuote } = require('../src/suggest');

// Day list needs no database, so test it by requiring the file with a stubbed db.
require.cache[require.resolve('../src/db')] = { exports: {}, loaded: true, id: 'x', filename: 'x', children: [], paths: [] };
const { dayList } = require('../src/bookingUtils');

assert.deepStrictEqual(dayList('2026-12-30', 3), ['2026-12-30', '2026-12-31', '2027-01-01']);
assert.deepStrictEqual(dayList('2026-02-27', 2), ['2026-02-27', '2026-02-28']);

const rc = { per_km: 120, per_day: 20000, min_charge: 30000,
  fixed_routes: [{ from: 'Karachi', to: 'Hyderabad', price: 45000, two_way: true }] };

let q = suggestQuote(rc, { from: ' karachi', to: 'HYDERABAD', days: 1 });
assert.strictEqual(q.amount, 45000); assert.strictEqual(q.basis, 'fixed_route');

q = suggestQuote(rc, { from: 'Hyderabad', to: 'Karachi', days: 2 });          // reverse + extra day
assert.strictEqual(q.amount, 65000);

q = suggestQuote(rc, { from: 'Karachi', to: 'Hunza', distance_km: 1800, days: 3 });
assert.strictEqual(q.amount, 216000); assert.strictEqual(q.basis, 'distance');  // 1800 x 120

q = suggestQuote(rc, { from: 'A', to: 'B', distance_km: 50, days: 1 });          // 6000 < 20000 daily < 30000 minimum
assert.strictEqual(q.amount, 30000);

assert.strictEqual(suggestQuote(rc, { from: 'A', to: 'B', days: 1 }).amount, 30000);  // only daily minimum known
assert.strictEqual(suggestQuote({ per_km: 100, fixed_routes: [] }, { from: 'A', to: 'B', days: 1 }), null);
assert.strictEqual(suggestQuote(null, {}), null);
console.log('logic.test.js: all checks passed');

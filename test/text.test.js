const assert = require('assert');
const { normPlate, contactBlocked } = require('../src/text');

assert.strictEqual(normPlate('khi-4821'), 'KHI4821');
assert.strictEqual(normPlate(' KHI 4821 '), 'KHI4821');

assert.ok(contactBlocked('call me 03001234567'));
assert.ok(contactBlocked('+92 300 1234567'));
assert.ok(contactBlocked('mail me at ali@gmail.com'));
assert.ok(contactBlocked('mera whatsapp number lelo'));
assert.ok(contactBlocked('zero teen zero zero ek do teen char paanch chhe'));
assert.ok(!contactBlocked('Pickup at 10 am from Clifton, 28 seats needed'));
assert.ok(!contactBlocked('Date is 12 12 2026'));
console.log('text.test.js: all checks passed');

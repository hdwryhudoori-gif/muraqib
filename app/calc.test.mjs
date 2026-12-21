import assert from 'node:assert/strict';
import { purchaseOptions, repairTotals, batteryClass, testsFor, missingPhotos } from './calc.js';

// Spec example: 2000 - 250 - 100 - 50 - 300 - 100 = 1200
const o = purchaseOptions({ expected_sale: 2000, parts: 250, labor: 100, expenses: 50, margin: 300, risk: 100, extra_margin: 100, market_min: 1900 });
assert.equal(o.medium.total, 1200);
assert.equal(o.conservative.sale, 1900);
assert.equal(o.conservative.total, 1900 - 250 - 100 - 50 - 400 - 100);
assert.equal(o.max.total, 2000 - 250 - 100 - 50 - 150 - 100);
assert.ok(o.conservative.total <= o.medium.total && o.medium.total <= o.max.total);
assert.equal(purchaseOptions({ expected_sale: 100, parts: 500 }).medium.total, 0, 'never negative');
assert.equal(purchaseOptions({ expected_sale: 2000, margin: 0 }).conservative.sale, 2000, 'no market -> expected');

// Spec repair example: 350 + 180 + 220 parts, 100 labor, 30 other
const t = repairTotals([
  { kind: 'part', qty: 1, unit_price: 350, unit_cost: 200 }, { kind: 'part', qty: 1, unit_price: 180, unit_cost: 90 },
  { kind: 'part', qty: 1, unit_price: 220, unit_cost: 120 }, { kind: 'labor', qty: 1, unit_price: 100 },
  { kind: 'other', qty: 1, unit_price: 30, unit_cost: 30 }, { kind: 'discount', qty: 1, unit_price: 50 }], 15);
assert.equal(t.partsPrice, 750); assert.equal(t.labor, 100); assert.equal(t.other, 30); assert.equal(t.discount, 50);
assert.equal(t.subtotal, 830); assert.equal(t.vat, 124.5); assert.equal(t.total, 954.5);
assert.equal(t.costTotal, 440); assert.equal(t.margin, 390);

const R = { excellent: 95, very_good: 90, good: 85, weak: 80 };
assert.equal(batteryClass(96, false, R), 'excellent'); assert.equal(batteryClass(90, false, R), 'very_good');
assert.equal(batteryClass(85, false, R), 'good'); assert.equal(batteryClass(82.4, false, R), 'weak');
assert.equal(batteryClass(79, false, R), 'replace'); assert.equal(batteryClass(99, true, R), 'replace');
assert.equal(batteryClass(null, false, R), 'unverifiable');

const cat = [{ code: 'scr_touch' }, { code: 'btn_action', min_product: 'iPhone16' }, { code: 'cam_extra' }];
assert.deepEqual(testsFor(cat, 'full', 'iPhone15,2').map(x => x.code), ['scr_touch', 'cam_extra']);
assert.deepEqual(testsFor(cat, 'full', 'iPhone16,1').map(x => x.code), ['scr_touch', 'btn_action', 'cam_extra']);
assert.deepEqual(testsFor(cat, 'quick', null).map(x => x.code), ['scr_touch']);

assert.equal(missingPhotos([{ slot: 'front', phase: 'before' }], [{ slot: 'back', phase: 'before' }]).length, 9);
console.log('calc tests: all passed');

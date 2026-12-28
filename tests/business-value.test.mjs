import test from 'node:test';
import assert from 'node:assert/strict';
import {businessMetrics} from '../diagnostics.mjs';

const base = {
  decisions: 10, orders: 3, orderRate: .3, meanOrderSeconds: 128,
  recommendations: 8, adopted: 2, adoptionRate: .25, unverifiable: 1,
  interventions: 4, interventionRate: .4,
  modelCosts: {state:'complete', completedRequests: 6, fullyPriced: 5, withoutModel: 1,
    knownCosts: {USD: .00014}, pendingUsage: false, missingRecords: 0},
};

test('conversion and adoption use distinct denominators, excluding unconfirmed adoption', () => {
  const data = businessMetrics(base);
  assert.deepEqual(data.metrics.map(row => row[1]), ['30.0%', '2 分 8 秒', '25.0%', '40.0%']);
  assert.equal(data.cost, 'USD 0.00014');
  assert.equal(data.warnings.length, 1);
});

test('empty decisions, zero confirmed orders, no calls and missing usage remain distinct', () => {
  const row = {...base, decisions: 0, recommendations: 0, orders: 0, unverifiable: 0};
  const empty = businessMetrics({...row, modelCosts: {...base.modelCosts, state: 'no_requests', knownCosts: {}}});
  assert.deepEqual(empty.metrics.map(metric => metric[1]), ['—', '—', '—', '—']);
  const noCalls = businessMetrics({...row, decisions: 4, orderRate: 0,
    modelCosts: {...base.modelCosts, state: 'no_calls', knownCosts: {}}});
  assert.equal(noCalls.metrics[0][1], '0.0%');
  assert.notEqual(noCalls.cost, empty.cost);
  const unknown = businessMetrics({...row, modelCosts: {...base.modelCosts, state: 'incomplete', knownCosts: {}}});
  assert.notEqual(unknown.cost, noCalls.cost);
  assert.ok(unknown.warnings.length);
});

test('incomplete usage preserves currency subtotals and warns instead of adding unlike currencies', () => {
  const data = businessMetrics({...base, unverifiable: 0, modelCosts: {...base.modelCosts,
    state: 'incomplete', knownCosts: {CNY: 1.25, USD: .2}, missingRecords: 1}});
  assert.equal(data.cost, 'CNY 1.25 / USD 0.20');
  assert.ok(data.warnings.length);
});

import {comparisonText, parseTimings, timingTemplate} from '../diagnostics.mjs';

test('only whitelisted anonymous times leave the browser, blank template rows are ignored', () => {
  const template = timingTemplate();
  const csv = template.replace(',,纯人工,,', ',比价,纯人工,2025-04-01 10:20:00,300')
                      .replace(',,助手辅助,,', ',比价,助手辅助,2025-04-01 10:22:00,120');
  const batch = parseTimings(csv);
  assert.equal(batch.rows.length, 2);
  assert.equal(batch.rows[0].taskKey, batch.rows[1].taskKey);
  assert.equal(batch.rows[1].measuredAt, '2025-04-01T10:22:00+08:00');
  assert.throws(() => parseTimings(csv.replace('比价', '客户资料')));
  assert.throws(() => parseTimings(csv.replace('2025-04-01', '2025-04-31')));
  assert.throws(() => parseTimings(template));
});

test('missing observations never show savings and an actual slowdown stays visible', () => {
  assert.equal(comparisonText({pairs: 0, unpaired: 4}).title, undefined);
  const info = comparisonText({pairs: 1, manualSeconds: 60, assistedSeconds: 90, savedSeconds: -30, savedRatio: -.5});
  assert.match(info.title, /多用.*50\.0%/);
});

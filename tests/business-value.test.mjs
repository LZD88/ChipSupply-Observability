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

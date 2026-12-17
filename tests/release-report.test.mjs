import assert from 'node:assert/strict';
import test from 'node:test';
import {effectRows} from '../releases.mjs';

test('成功率与负反馈按百分点展示，耗时下降和成功率提高方向相同', () => {
  const before = {successRate:.8, negativeRate:.02, p95Seconds:3, unitCost:.000072, currency:'CNY'};
  const after = {successRate:.9, negativeRate:.04, p95Seconds:2, unitCost:.000045, currency:'CNY'};
  const delta = {successRate:.1, negativeRate:.02, p95Seconds:-1, unitCost:-.000027};
  const rows = effectRows({before,after,delta});
  assert.deepEqual(rows.map(x=>x.tone),['improved','improved','improved','regressed']);
  assert.match(rows[0].change,/^\+10\.00 /);
  assert.equal(rows[2].change,'-0.000027 CNY');
});
test('可用的费用仍展示，跨币种和缺失的指标不显示差值', () => {
  const before = {unitCost:0, currency:'USD'}, after = {unitCost:1, currency:'CNY'};
  const rows = effectRows({before,after,delta:{unitCost:null}});
  assert.equal(rows[2].left,'0.000000 USD');
  assert.equal(rows[2].right,'1.000000 CNY');
  assert.ok(rows.every(row=>!row.tone && row.change==='—'));
});

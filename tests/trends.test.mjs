import test from 'node:test';
import assert from 'node:assert/strict';

import { ratedCoverage, trendScales, trendValue } from '../trends.mjs';

test('通过率不跨越无判定轮次，也不连接同数但不同的样本',()=>{
  const ok={sampleCount:10,ratedCount:10,passedCount:8};
  const timeout={...ok,ratedCount:0,passedCount:0};
  const partial={...ok,ratedCount:5,passedCount:5,passConnects:false};
  const changed={...partial,passedCount:4};
  const comparable={...changed,passConnects:true};
  const points=[ok,timeout,partial,changed,comparable];
  assert.deepEqual(points.map(ratedCoverage),[1,0,.5,.5,.5]);
  assert.deepEqual(trendScales(points,'pass'),[[ok],[timeout],[partial],[changed,comparable]]);
});

test('missing coverage or new prices cannot share a cost scale',()=>{
  const earlier={cost:{value:0.4,currency:'CNY'},costConnects:false};
  const samePrice={cost:{value:0.3,currency:'CNY'},costConnects:true};
  const missing={cost:null,costConnects:false};
  const later={cost:{value:0.1,currency:'USD'},costConnects:false};
  assert.deepEqual(trendScales([earlier,samePrice,missing,later],'cost'),[[earlier,samePrice],[missing],[later]]);
  assert.equal(trendValue(missing,'cost'),null);
  assert.equal(trendValue({sampleCount:0,passedCount:0},'pass'),null);
});

test('通过率只统计已有判定的样本', () => {
  assert.equal(trendValue({sampleCount:1,ratedCount:0,passedCount:0},'pass'),null);
  assert.equal(trendValue({sampleCount:2,ratedCount:1,passedCount:1},'pass'),1);
});

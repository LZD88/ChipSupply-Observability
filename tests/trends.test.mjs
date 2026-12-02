import test from 'node:test';
import assert from 'node:assert/strict';

import { trendScales, trendValue } from '../trends.mjs';

test('missing coverage or new prices cannot share a cost scale',()=>{
  const earlier={cost:{value:0.4,currency:'CNY'},costConnects:false};
  const samePrice={cost:{value:0.3,currency:'CNY'},costConnects:true};
  const missing={cost:null,costConnects:false};
  const later={cost:{value:0.1,currency:'USD'},costConnects:false};
  assert.deepEqual(trendScales([earlier,samePrice,missing,later],'cost'),[[earlier,samePrice],[missing],[later]]);
  assert.equal(trendValue(missing,'cost'),null);
  assert.equal(trendValue({sampleCount:0,passedCount:0},'pass'),null);
});

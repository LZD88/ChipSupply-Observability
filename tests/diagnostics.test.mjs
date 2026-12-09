import test from 'node:test';
import assert from 'node:assert/strict';
import { alertRequestFilters, routeQueries, sampleLabel, usageLabel } from '../diagnostics.mjs';
import { creationToken } from '../workbench.mjs';
test('route quantiles use raw histogram aggregation and disclose small samples',()=>{
  assert.match(routeQueries('lightweight').p95,/route="lightweight"/);
  assert.match(routeQueries('').p95,/sum by \(le\)/);
  assert.doesNotMatch(routeQueries('').p95,/avg/);
  assert.match(sampleLabel(1),/样本较少/);assert.equal(sampleLabel(null),'尚未采集');
});
test('usage never labels missing prices as free',()=>{
  assert.match(usageLabel(undefined),/尚未采集/);
  assert.match(usageLabel({usageState:'complete',costState:'complete',inputTokens:100,outputTokens:20,usageCalls:1,modelCalls:1,estimatedCost:0.00014,currency:'USD'}),/0.000140 USD/);
  assert.match(usageLabel({usageState:'complete',costState:'unavailable',inputTokens:100,outputTokens:20,usageCalls:1,modelCalls:1,accountingVersion:'invocation-v2'}),/费用未知/);
  assert.match(usageLabel({usageState:'partial',costState:'partial',inputTokens:100,outputTokens:20,usageCalls:1,modelCalls:2}),/小计/);
  assert.match(usageLabel({usageState:'not-applicable'}),/未调用模型/);
});
test('creation retry reuses a token and rejects expired retry identity',()=>{
  const a=creationToken('/tasks',{fixture:'retry-test'},100);
  const b=creationToken('/tasks',{fixture:'retry-test'},200);
  assert.equal(a.key,b.key);
  assert.notEqual(a.key,creationToken('/tasks',{fixture:'different'},200).key);
  assert.throws(()=>creationToken('/tasks',{fixture:'retry-test'},86400101),/24 小时/);
});
test('alert drilldowns freeze the exact completed sample window without implicit permissions',()=>{
  const window={start:'2026-12-02T09:00:23.000Z',end:'2026-12-02T09:05:23.000Z'};
  assert.deepEqual(alertRequestFilters({...window,kind:'failure'}),{
    ...window,completion_window:'true',completed_only:'true',sort:'recent',outcome:'failure',
  });
  assert.deepEqual(alertRequestFilters({...window,kind:'slow',thresholdSeconds:10}),{
    ...window,completion_window:'true',completed_only:'true',sort:'slowest',min_duration:'10',min_duration_exclusive:'true',
  });
  assert.equal(alertRequestFilters({...window,kind:'worker_offline'}),null);
  assert.equal(alertRequestFilters({...window,end:'2026-12-02T09:05:00Z',kind:'failure'}),null);
});
test('first-answer alerts drill down to their own route and answer ordering',()=>{
  const window={start:'2026-12-02T09:00:23.000Z',end:'2026-12-02T09:05:23.000Z'};
  for(const [route,thresholdSeconds] of [['standard_quote',5],['lightweight',10]]){
    assert.deepEqual(alertRequestFilters({...window,kind:'first_answer',route,thresholdSeconds}),{
      ...window,completion_window:'true',route,sort:'first_answer',
    });
  }
  assert.equal(alertRequestFilters({...window,kind:'first_answer',route:'constructor',thresholdSeconds:5}),null);
  assert.equal(alertRequestFilters({...window,kind:'first_answer',route:'standard_quote'}),null);
  assert.deepEqual(alertRequestFilters({...window,kind:'first_answer_target',route:'standard_quote',thresholdSeconds:5}),{
    ...window,completion_window:'true',route:'standard_quote',first_answer_missed:'true',
  });
});

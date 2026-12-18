import test from 'node:test';import assert from 'node:assert/strict';
import {timelineRows} from '../investigation.mjs';import {routeQueries} from '../diagnostics.mjs';import {conclusionText,attributionRows} from '../conclusions.mjs';import {metricPresentation} from '../quality.mjs';
import {readFetch} from '../read-fetch.mjs';
test('transport retry is bounded and never repeats a write',async()=>{
 const original=global.fetch;let count=0;global.fetch=async()=>{count++;if(count===1)throw new TypeError('network');return {ok:true};};
 try{await readFetch('/read');assert.equal(count,2);count=0;await assert.rejects(readFetch('/write',{method:'PUT'}));assert.equal(count,1);}finally{global.fetch=original;}
});
test('timeline preserves overlapping intervals and rejects corrupt input',()=>{
 const rows=timelineRows([{stage:'tool',start:1,end:9},{stage:'model',start:2,end:5,parent:'tool'},{start:8,end:2},{start:NaN,end:2}],10);
 assert.equal(rows.length,2);assert.equal(rows[0].left,10);assert.equal(rows[0].width,80);assert.equal(rows[1].depth,1);assert.equal(rows[1].left,20);
});
test('window queries and conclusion do not invent comparative confidence',()=>{
 assert.match(routeQueries('sandbox',60).p95,/\[60m\]/);assert.doesNotMatch(routeQueries('',60).p95,/avg/);
 assert.match(conclusionText({analysis:{conclusion:'INCOMPLETE',sampleCount:2,failedCases:1}},null),/没有兼容基线/);
 assert.match(conclusionText({analysis:{conclusion:'PASSED_OBSERVED',sampleCount:1,failedCases:0}},{comparison:{paired:{pairedCount:1,improved:0,regressed:0,sufficient:false}}}),/样本较少/);
});
test('known subtotal and judge expenses use identical accounting presentation',()=>{
 const accounting={accountingVersion:'invocation-v2',knownCosts:{CNY:.1,USD:.2},costState:'partial',modelCalls:2,usageCalls:2,accountingScopes:['agent-only']};
 const result=metricPresentation({name:'estimated_model_cost',accounting});assert.match(result.value,/小计/);assert.match(result.value,/CNY/);assert.match(result.value,/USD/);
 assert.match(metricPresentation({name:'advisory_review_cost',accounting:{...accounting,costState:'not-applicable'}}).value,/未调用/);
});

test('归因保留执行轮次、未知原因和推断标记', () => {
  assert.deepEqual(attributionRows({}), []);
  const [row] = attributionRows({attributions:[{category:'prompt',inferred:true,scenarioId:'demo',repetition:2,evidence:'test'}]});
  assert.equal(row.caseKey,'demo:2');
  assert.match(row.label,/线索/);
  assert.match(row.detail,/test/);
});

import {caseStatus,regressionItems} from '../quality.mjs';
import {comparisonRows} from '../workbench.mjs';

test('待核对样本不标作通过或零分，已有的失败保持失败', () => {
  const pending={status:'PASSED',assertions:[{type:'business_contract',status:'NOT_EVALUATED'}]};
  assert.equal(caseStatus(pending),'PENDING_REVIEW');
  assert.equal(caseStatus({...pending,status:'FAILED'}),'FAILED');
  const report={cases:[pending],analysis:{conclusion:'PENDING_REVIEW',sampleCount:1,pendingCount:1,failedCases:0}};
  assert.match(conclusionText(report),/待复核/);
  const row=comparisonRows(report,{quality:null,pendingCount:1})[0];
  for(const value of row.slice(1)) assert.match(value,/待复核/);
  const side={sampleCount:1,ratedCount:0,pendingCount:1,passRate:null,passedCount:0};
  const [summary]=regressionItems({comparison:{scenarioSummaries:[{scenarioId:'a',before:side,after:side}]}});
  assert.doesNotMatch(summary.label,/%/);
});

import {latencyText,pairedText} from '../conclusions.mjs';
test('执行异常不作为回答质量退步或加速', () => {
  const paired={pairedCount:1,executionErrorPairs:1,latencyPairs:0,latencyExcluded:1,regressed:0,improved:0};
  assert.match(pairedText(paired),/异常/);
  assert.doesNotMatch(latencyText(paired),/ms/);
  const comparison={paired,scenarioDiffs:[{assertionRegression:true,qualityComparable:false}]};
  assert.equal(regressionItems({comparison}).length,0);
  assert.match(latencyText({...paired,latencyPairs:1,latencyMeanDeltaMs:0}),/0 ms/);
});

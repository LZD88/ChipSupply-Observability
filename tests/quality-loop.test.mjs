import test from 'node:test';import assert from 'node:assert/strict';
import {feedbackSummary,calibrationSummary} from '../quality-loop.mjs';
import {alertPresentation,deliveryPresentation} from '../alerts.mjs';
test('queue summary distinguishes unavailable delivery from an empty queue',()=>{
 const ready={status:'available',backlog:0,dead:0,oldestWaitSeconds:0};
 assert.equal(deliveryPresentation(ready).tone,'clear');
 assert.equal(deliveryPresentation({status:'disabled'}),null);
 const unavailable=deliveryPresentation({status:'unavailable'});
 assert.equal(unavailable.tone,'warning');
 assert.ok(unavailable.message);
 assert.equal(unavailable.backlog,undefined);
 assert.equal(deliveryPresentation({...ready,backlog:-1}).tone,'warning');
 const active=deliveryPresentation({...ready,backlog:52,oldestWaitSeconds:125});
 assert.equal(active.tone,'pending');
 assert.equal(active.backlog,52);
 assert.match(active.wait,/2\s*分\s*5\s*秒/);
 assert.match(deliveryPresentation({...ready,backlog:1,oldestWaitSeconds:45}).wait,/45\s*秒/);
 assert.equal(deliveryPresentation({...ready,dead:1}).tone,'warning');
});
test('feedback and calibration retain human evidence and small sample limits',()=>{
 assert.match(feedbackSummary({category:'evidence_mismatch',state:'APPROVED',failureId:'one'}),/已审核.*已进入回归/);
 assert.match(calibrationSummary({sampleCount:0}),/尚无有效配对/);
 assert.match(calibrationSummary({sampleCount:3,disagreementCount:1}),/3.*1.*分歧/);
 assert.match(alertPresentation({status:'UNKNOWN',label:'失败率',durationSeconds:120,minSamples:20}),/数据不足.*120.*20/);
});

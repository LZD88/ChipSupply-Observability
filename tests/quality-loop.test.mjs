import test from 'node:test';import assert from 'node:assert/strict';
import {feedbackSummary,calibrationSummary} from '../quality-loop.mjs';
import {alertPresentation} from '../alerts.mjs';
test('feedback and calibration retain human evidence and small sample limits',()=>{
 assert.match(feedbackSummary({category:'evidence_mismatch',state:'APPROVED',failureId:'one'}),/已审核.*已进入回归/);
 assert.match(calibrationSummary({sampleCount:0}),/尚无有效配对/);
 assert.match(calibrationSummary({sampleCount:3,disagreementCount:1}),/3.*1.*分歧/);
 assert.match(alertPresentation({status:'UNKNOWN',label:'失败率',durationSeconds:120,minSamples:20}),/数据不足.*120.*20/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {flameRows} from '../investigation.mjs';
import {slowdownText} from '../diagnostics.mjs';

test('nested sandbox operations and parallel tools have distinct tracks',()=>{
  const rows = flameRows([{stage:'tool',start:0,end:10,intervalId:'p'},
    {stage:'sandbox',start:1,end:4,parent:'p'}, {stage:'model',start:2,end:7},
    {stage:'tool',start:7,end:14}],10);
  assert.deepEqual(rows.map(r=>r.lane),[0,1,2,1]);
  assert.equal(rows[3].width,30);
  assert.equal(rows[1].seconds,3);
});
test('only a slowdown with supported candidates produces component observations',()=>{
  const data={counts:[25,25],previous:2,current:6,state:'slower',
    candidates:[{kind:'model',name:'example',current:4,previous:1,count:20,previousCount:22}]};
  assert.ok(slowdownText(data).some(t=>t.includes('example')));
  assert.equal(slowdownText({...data,state:'insufficient'}).length,1);
});

test('rising share and unchanged route latency are both visible', () => {
  const data = {state:'slower',counts:[200,200],current:10,previous:1,candidates:[],
    routeShifts:[{route:'sandbox',previousShare:.05,share:.1,previous:10,current:10}]};
  assert.ok(slowdownText(data).some(line => line.includes('5.0%') && line.includes('10.0%')));
});

test('pending requests suppress latency and regression verdicts', () => {
  const lines = slowdownText({state:'incomplete',counts:[null,null],current:1,previous:1,candidates:[]});
  assert.equal(lines.length, 1);
  assert.match(lines[0], /补齐/);
  assert.doesNotMatch(lines[0], /P95|变慢/);
});

test('input safety delay is shown with its own increase', () => {
  const data = {state:'slower',counts:[20,20],current:5,previous:1,
    candidates:[{kind:'input_check',name:'input_check',current:4.1,previous:.1,count:20,previousCount:20}]};
  assert.ok(slowdownText(data).some(line => line.includes('输入安全检查') && line.includes('4.00')));
});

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

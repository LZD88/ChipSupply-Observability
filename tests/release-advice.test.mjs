import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseAdvice} from '../releases.mjs';

test('only show advice for the displayed release and revision',()=>{
  const state={canary:'v2',releaseId:'active',revision:4};
  const releaseAdviceData={...state,action:'rollback',reason:'P95'};
  const snapshot={releaseAdvice:releaseAdviceData};
  assert.equal(releaseAdvice(state,snapshot).tone,'firing');
  assert.equal(releaseAdvice(state,{releaseAdvice:{...releaseAdviceData,action:'promote'}}).tone,'ok');
  assert.equal(releaseAdvice({...state,releaseId:'next'},snapshot).tone,'pending');
  assert.equal(releaseAdvice(state,{}),null);
  assert.equal(releaseAdvice({...state,revision:5},snapshot).tone,'pending');
  assert.equal(releaseAdvice({...state,canary:null},snapshot),null);
});

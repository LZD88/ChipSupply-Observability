import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingDrafts,draftPayload} from '../workbench.mjs';

test('inbox contains only pending drafts and unfinished imports',()=>{
  const rows=['PENDING','REJECTED','APPROVED','IMPORTING'].map(state=>({snapshot:{draft:{state}}}));
  assert.deepEqual(pendingDrafts(rows),[rows[0],rows[3]]);
});

test('approval uses the selected scenario and retry keeps the previously approved one',()=>{
  const row={request_id:'a',snapshot:{draft:{state:'PENDING',scenarioId:'light-chat'}}};
  assert.throws(()=>draftPayload(row,'',false));
  assert.deepEqual(draftPayload(row,'',true),{requestId:'a',action:'reject'});
  assert.equal(draftPayload(row,'light-read',false).scenarioId,'light-read');
  row.snapshot.draft.state='IMPORTING';
  assert.equal(draftPayload(row,'',false).scenarioId,'light-chat');
  assert.equal(draftPayload(row,'light-read',false).scenarioId,'light-chat');
});

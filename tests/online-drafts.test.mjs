import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingDrafts,draftPayload,draftSearchPath,draftPagination} from '../workbench.mjs';

test('search preserves literal query characters and requests pending rows across pages', () => {
  const url = new URL(draftSearchPath(2, '  库存 & 5% +A  '), 'http://localhost');
  assert.equal(url.pathname, '/online-failures');
  assert.deepEqual(Object.fromEntries(url.searchParams), {pending:'true', page:'2', size:'50', q:'库存 & 5% +A'});
  assert.equal(new URL(draftSearchPath(1, '  '), url).searchParams.has('q'), false);
});

test('draft navigation stops on the last page even with a full batch', () => {
  assert.deepEqual(draftPagination({page:1, size:50, total:50}), {pages:1, previous:false, next:false});
  assert.deepEqual(draftPagination({page:1, size:50, total:51}), {pages:2, previous:false, next:true});
  assert.deepEqual(draftPagination({page:2, size:50, total:51}), {pages:2, previous:true, next:false});
});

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

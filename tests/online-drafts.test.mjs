import test from 'node:test';
import assert from 'node:assert/strict';
import {pendingDrafts} from '../workbench.mjs';

test('inbox contains only pending drafts and unfinished imports',()=>{
  const rows=['PENDING','REJECTED','APPROVED','IMPORTING'].map(state=>({snapshot:{draft:{state}}}));
  assert.deepEqual(pendingDrafts(rows),[rows[0],rows[3]]);
});

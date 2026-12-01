import test from 'node:test';import assert from 'node:assert/strict';
import {dashboardLocation} from '../navigation.mjs';
test('evidence deep links select evaluation view and reject malformed run identifiers',()=>{
 const id='11111111-1111-4111-8111-111111111111';
 assert.deepEqual(dashboardLocation('#evaluations?runId='+id),{view:'#evaluations',runId:id});
 assert.equal(dashboardLocation('#evaluations?runId=untrusted').runId,null);
 assert.equal(dashboardLocation('#overview?requestId='+id).view,'#overview');
});

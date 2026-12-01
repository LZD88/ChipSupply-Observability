import test from 'node:test';import assert from 'node:assert/strict';
import {rewriteAssistantLink} from '../links.mjs';
test('configured assistant origin keeps evidence fragment and leaves other services',()=>{
 global.location={hostname:'localhost'};
 assert.equal(rewriteAssistantLink('http://localhost:3000/#prompt-releases','http://localhost:3003'),'http://localhost:3003/#prompt-releases');
 assert.equal(rewriteAssistantLink('http://localhost:8082/','http://localhost:3003'),'http://localhost:8082/');
 delete global.location;
});

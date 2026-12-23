import test from 'node:test';
import assert from 'node:assert/strict';
import {budgetNotices} from '../diagnostics.mjs';

test('notices fire once per day, account, rule and warning level',()=>{
  const seen = new Set();
  const rules = [{dimension:'model',target:'flash',unit:'tokens',limit:100,state:'warning'}];
  const data = {owner:'a',day:'2026-12-22',rules};
  assert.equal(budgetNotices(data,seen).length,1);
  assert.equal(budgetNotices(data,seen).length,0);
  rules[0].state = 'exceeded';
  assert.equal(budgetNotices(data,seen).length,1);
  assert.equal(budgetNotices({...data,owner:'b'},seen).length,1);
  assert.equal(budgetNotices({...data,day:'2026-12-23'},seen).length,1);
});

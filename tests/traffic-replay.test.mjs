import test from 'node:test';
import assert from 'node:assert/strict';
import { trafficRequest, trafficPairs } from '../workbench.mjs';

test('回放只提交样本标识和版本，两侧沿用同一默认执行配置', () => {
  assert.deepEqual(trafficRequest(['a', 'b'], '', 'next'), {
    sampleIds: ['a', 'b'], confirmed: true,
    baseline: { promptVersion: null }, candidate: { promptVersion: 'next' }
  });
});
test('禁止提交空选择、重复、超量和相同版本', () => {
  for (const ids of [[], ['a','a'], [1,2,3,4,5,6]]) assert.throws(() => trafficRequest(ids, 'v1', 'v2'));
  assert.throws(() => trafficRequest(['a'], 'v1', 'v1'));
});

test('两版回答按场景和轮次配对，缺少一侧时保留另一侧的回答', () => {
  const reply = (id, text) => ({scenarioId:id, repetition:1, input:{fixture:{question:id}}, result:{output:text}});
  const pairs = trafficPairs([reply('1','a'), reply('2','b')], [reply('2','c'),reply('3','d')]);
  assert.equal(pairs[0].rightVerdict.status,'MISSING');
  assert.deepEqual(pairs.map(({question,left,right}) => ({question,left,right})), [
    {question:'1',left:'a',right:null}, {question:'2',left:'b',right:'c'}, {question:'3',left:null,right:'d'}
  ]);
});

test('同一问题按轮次展示各自的待复核、失败依据和异常', () => {
  const reply = (repetition, status, result, assertions=[]) => ({scenarioId:'stock', repetition, status, result, assertions});
  const reason = '10000 × 2 = 20000';
  const failed = reply(1,'FAILED',{output:'示例',businessQuality:{checks:[{passed:false,evidence:reason}]}},
    [{type:'business_contract',status:'FAILED',diagnostic:reason}]);
  const pending = reply(1,'PASSED',{businessQuality:{pending:1}},[{status:'NOT_EVALUATED',type:'business_contract',diagnostic:'需补充交期'}]);
  const [first,second] = trafficPairs([pending,reply(2,'PASSED',{output:'ok'})],[
    reply(2,'TIMED_OUT',{reason:'timeout'}),failed]);
  assert.equal(first.leftVerdict.status,'PENDING_REVIEW');
  assert.deepEqual(first.leftVerdict.evidence,['需补充交期']);
  assert.equal(first.rightVerdict.status,'FAILED');
  assert.deepEqual(first.rightVerdict.evidence,[reason]);
  assert.equal(second.rightVerdict.status,'TIMED_OUT');
  assert.equal(second.rightVerdict.evidence.length,1);
});

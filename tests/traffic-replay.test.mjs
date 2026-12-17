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
  assert.deepEqual(trafficPairs([reply('1','a'), reply('2','b')], [reply('2','c'),reply('3','d')]), [
    {question:'1',left:'a',right:null}, {question:'2',left:'b',right:'c'}, {question:'3',left:null,right:'d'}
  ]);
});

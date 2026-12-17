import test from 'node:test';
import assert from 'node:assert/strict';
import { trafficRequest } from '../workbench.mjs';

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

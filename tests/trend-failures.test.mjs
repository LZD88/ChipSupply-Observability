import test from 'node:test';
import assert from 'node:assert/strict';
import {failureGroups} from '../trends.mjs';

test('execution failures remain visible on a trend without incorrect answers', () => {
  const errors = [{scenarioId:'slow', failedRuns:2}];
  const [group] = failureGroups({repeatedFailures:[], repeatedExecutionErrors:errors});
  assert.equal(group.type, 'execution');
  assert.deepEqual(group.items, errors);
  assert.equal(failureGroups({repeatedFailures:errors})[0].type, 'answer');
});

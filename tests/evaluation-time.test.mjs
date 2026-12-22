import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluationTime} from '../conclusions.mjs';

test('a cross-day instant is shown in Beijing time for UTC, legacy and offset reports', () => {
  for (const stamp of ['2026-12-20T17:15:09.123456', '2026-12-20T17:15:09Z', '2026-12-21T01:15:09+08:00',
                       '2026-12-20 17:15:09.123456', '2026-12-21T01:15:09+0800']) {
    assert.equal(evaluationTime(stamp), '2026-12-21 01:15');
    assert.equal(evaluationTime(stamp, 'second'), '2026-12-21 01:15:09');
    assert.equal(evaluationTime(stamp, 'day'), '12/21');
  }
  assert.equal(evaluationTime('2026-12-31T16:00:00Z'), '2027-01-01 00:00');
  assert.equal(evaluationTime(null), '—');
});

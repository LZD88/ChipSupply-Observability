import test from 'node:test';
import assert from 'node:assert/strict';
import {localDateInput, diagnosticInstant, diagnosticWindow, successLabel} from '../diagnostics.mjs';

test('Beijing filter and old UTC records agree even outside China', () => {
  const date = localDateInput('2026-12-31 16:30:01');
  assert.equal(date,'2027-01-01T00:30:01');
  assert.equal(diagnosticInstant(date),'2026-12-31T16:30:01.000Z');
  assert.equal(diagnosticInstant('2027-01-01T00:30'),'2026-12-31T16:30:00.000Z');
});
test('all failed, idle and missing telemetry are distinct', () => {
  assert.equal(new Set([successLabel(0, 12),successLabel(null,0),successLabel(null,null)]).size,3);
  assert.equal(parseFloat(successLabel(0, 12)),0);
});

test('end-only historical filters use the same Beijing hour for chart and detail', () => {
  const range = diagnosticWindow({end:'2026-05-03T00:15',minutes:60});
  assert.equal(range.start,'2026-05-02T15:15:00.000Z');
  assert.equal(range.time*1000, Date.parse('2026-05-02T16:15:00Z'));
  assert.equal(Date.parse(range.end)-Date.parse(range.start),range.minutes*60000);
});

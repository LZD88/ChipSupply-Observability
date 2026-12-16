import test from 'node:test';
import assert from 'node:assert/strict';
import {costMetrics,savingsLabel} from '../diagnostics.mjs';

test('separate currencies and unknown prices never read as zero cost',()=>{
  const base={priced:2,requests:3,calls:5,subtotals:{USD:.00014,CNY:.2},average:null,currency:null};
  const metrics=costMetrics(base);
  assert.equal(metrics.coverage,'66.7%');
  assert.equal(metrics.billed,'2/3');
  assert.equal(metrics.total,'USD 0.00014 / CNY 0.20');
  assert.equal(metrics.average,'—');
  assert.equal(costMetrics({...base,priced:0,subtotals:{}}).total,'—');
  assert.equal(costMetrics({...base,subtotals:{USD:0}}).total,'USD 0.00');
});

test('per-request savings and increases have different directions and incomparable periods stay blank',()=>{
  assert.equal(savingsLabel({savingRate:.5}).tone,'cost-down');
  assert.equal(savingsLabel({savingRate:-.5}).tone,'cost-up');
  assert.equal(savingsLabel({reason:'different_basis',savingRate:.8}).label,'—');
  assert.equal(savingsLabel({savingRate:null}).label,'—');
});

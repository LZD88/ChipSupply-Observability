import test from 'node:test';
import assert from 'node:assert/strict';
import {costQuery,costMetrics,savingsLabel,emptyCostWindows} from '../diagnostics.mjs';

test('费用历史缺失时保留提示，不能当作没有请求或费用持平',()=>{
  const zero={requests:0,noCalls:0};
  const row={current:zero,previous:zero,reason:'incomplete_history',savingRate:0};
  assert.equal(emptyCostWindows(row),false);
  assert.equal(savingsLabel(row).label,'—');
});

test('费用明细沿用原时间窗和范围，模型名不改变查询参数',()=>{
  const query = new URLSearchParams(costQuery('chat +&A',{boundary:'start',until:'end',allUsers:false}));
  assert.deepEqual(Object.fromEntries(query),{model:'chat +&A',start:'start',end:'end',all_users:'false'});
});

test('separate currencies and unknown prices never read as zero cost',()=>{
  const base={priced:2,requests:3,calls:5,subtotals:{USD:.00014,CNY:.2},average:null,currency:null};
  const metrics=costMetrics(base);
  assert.equal(metrics.coverage,'66.7%');
  assert.equal(metrics.billed,'2/3');
  assert.equal(metrics.total,'USD 0.00014 / CNY 0.20');
  assert.equal(metrics.average,'—');
  assert.equal(costMetrics({...base,priced:0,subtotals:{}}).total,'—');
  assert.equal(costMetrics({...base,subtotals:{USD:0}}).total,'USD 0.00');
  assert.equal(costMetrics({...base,subtotals:{USD:1e-9}}).total,'USD <0.00000001');
});

test('per-request savings and increases have different directions and incomparable periods stay blank',()=>{
  assert.equal(savingsLabel({savingRate:.5}).tone,'cost-down');
  assert.equal(savingsLabel({savingRate:-.5}).tone,'cost-up');
  assert.equal(savingsLabel({reason:'different_basis',savingRate:.8}).label,'—');
  assert.equal(savingsLabel({savingRate:null}).label,'—');
  assert.equal(savingsLabel({savingRate:0}).label,'持平');
  assert.equal(savingsLabel({reason:'constructor'}).note,savingsLabel({reason:'unsupported'}).note);
});

test('missing counts and subtotals do not invent charges, zero coverage or an empty dashboard',()=>{
  const incomplete=costMetrics({requests:3,average:.2,currency:'USD'});
  assert.equal(incomplete.average,'USD 0.20');
  assert.equal(incomplete.total,'—');
  assert.equal(incomplete.billed,'—/3');
  assert.equal(incomplete.coverage,'—');
  assert.equal(costMetrics(null).calls,'—');
  assert.equal(costMetrics({requests:3,priced:0}).coverage,'0.0%');
  const zero={requests:0,noCalls:0};
  assert.equal(emptyCostWindows({current:zero,previous:zero}),true);
  assert.equal(emptyCostWindows({current:{requests:3},previous:zero}),false);
  assert.equal(emptyCostWindows({current:{requests:0,noCalls:null},previous:zero}),false);
  assert.equal(emptyCostWindows({current:zero}),false);
});

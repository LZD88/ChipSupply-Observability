import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnosticQueries,coverageLabel} from '../diagnostics.mjs';
import {queryBatch} from '../prometheus.mjs';

test('coverage uses each selected window with the same historical end and one batch',async()=>{
 const captured=[];
 const fetcher=async path=>{captured.push(new URL(path,'http://test'));return {ok:true,json:async()=>({status:'success',data:{result:[]}})};};
 for(const minutes of [5,60])await queryBatch(diagnosticQueries(minutes),{time:1700000000,fetcher});
 assert.equal(captured.length,2);
 for(const [index,minutes] of [5,60].entries()) {
  assert.equal(captured[index].searchParams.get('time'),'1700000000');
  const queries=diagnosticQueries(minutes);
  for(const key of ['known','missing','partial','unavailable']){
   assert.match(queries[key],/^sum\(increase\(/);
   assert.ok(queries[key].includes(`[${minutes*60}s]`));
  }
  // Other populations retain their existing route-specific definitions.
  assert.match(queries.route_p95,/sum by \(le,route\)/);
  assert.match(queries.success,/status=~"success\|failure"/);
 }
 assert.notEqual(captured[0].searchParams.get('query'),captured[1].searchParams.get('query'));
});

test('fractional reset-adjusted increments stay fractional and missing events stay unknown',()=>{
 const resetEstimate=coverageLabel({known:3.75,missing:1.25,partial:0,unavailable:1.5});
 assert.match(resetEstimate,/3\.8\/5\.0.*75\.0%/);
 assert.match(resetEstimate,/Prometheus 估算/);
 assert.match(resetEstimate,/费用未知/);
 for(const sample of [{known:0,missing:0,partial:0,unavailable:0},{known:2,missing:null},{known:null,missing:null},{known:-1,missing:2},{known:NaN,missing:1}]) {
  const label=coverageLabel(sample);assert.doesNotMatch(label,/100\.0%|免费/);
  assert.match(label,/不适用|未知/);
 }
 assert.match(coverageLabel({known:5,missing:0,partial:null,unavailable:null}),/100\.0%.*未知.*未知/);
});

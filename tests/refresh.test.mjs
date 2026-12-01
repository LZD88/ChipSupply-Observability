import test from 'node:test';import assert from 'node:assert/strict';
import {combinedExpression,queryBatch,metricNumber} from '../prometheus.mjs';
import {latestRefresh,createRefreshCoordinator} from '../refresh.mjs';
import {diagnosticQueries} from '../diagnostics.mjs';
test('route and summary metrics use one pinned request, deduplicate equal expressions',async()=>{
 let requests=0,url;const fetcher=async value=>{requests++;url=new URL(value,'http://local');return {ok:true,json:async()=>({status:'success',data:{result:[{metric:{dashboard_key:'count'},value:[123,'20']},{metric:{dashboard_key:'route_count',route:'sandbox'},value:[123,'4']}]}})}};
 const data=await queryBatch(diagnosticQueries(60),{time:123,fetcher});assert.equal(requests,1);assert.equal(url.searchParams.get('time'),'123');assert.equal(metricNumber(data.route_count,'sandbox'),4);assert.equal(metricNumber(data.route_count,'resume'),null);assert.equal(metricNumber(data.count),20);
 const merged=combinedExpression({a:'sum(x)',b:'sum(x)',c:'sum(y)'});assert.equal((merged.expression.match(/label_replace/g)||[]).length,2);assert.deepEqual(merged.aliases,[['a','b'],['c']]);
});
test('stale work is aborted and cannot publish after a newer window',async()=>{
 let releaseFirst,firstSignal;const rendered=[];const refresh=latestRefresh(async({signal,current},window)=>{if(window===1){firstSignal=signal;await new Promise(resolve=>releaseFirst=resolve);}if(current())rendered.push(window);});
 const before=refresh.run(1);await refresh.run(2);assert.equal(firstSignal.aborted,true);releaseFirst();await before;assert.deepEqual(rendered,[2]);
});
test('one coordinator stops hidden and folded jobs and restarts them when visible',async()=>{
 let now=0,visible=true,expanded=false,requests=0,legacy=0;const coordinator=createRefreshCoordinator({visible:()=>visible,clock:()=>now});
 coordinator.add('main',async()=>requests++);coordinator.add('legacy',async()=>legacy++,()=>expanded);
 await coordinator.tick();assert.equal(requests,1);assert.equal(legacy,0);await coordinator.tick();assert.equal(requests,1);
 expanded=true;await coordinator.tick(true);assert.equal(legacy,1);visible=false;now=10000;await coordinator.tick(true);assert.equal(requests,2);assert.equal(legacy,1);
 visible=true;expanded=false;await coordinator.tick();assert.equal(requests,3);assert.equal(legacy,1);
});

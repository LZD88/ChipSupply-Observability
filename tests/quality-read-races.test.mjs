import test from 'node:test';
import assert from 'node:assert/strict';
import {createQualityReads} from '../quality.mjs';
import {createQualityLoopReads,singleMutation} from '../quality-loop.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const run=(id,status='COMPLETED')=>({runId:id,status,suiteId:'suite',executionMode:'rule-contract'});
function harness(request) {
 const values={reports:[],related:[],lists:[],errors:[],states:[],selection:[],timers:[]};let active=true;
 const reads=createQualityReads({request,active:()=>active,report:value=>values.reports.push(value.runId),related:(r,b,c,m)=>values.related.push([r.runId,b?.runId,c,m]),list:(_,selected)=>values.lists.push(selected),state:state=>values.states.push(state),error:error=>values.errors.push(error.message),selection:id=>values.selection.push(id),schedule:callback=>{values.timers.push(callback);return values.timers.length;},unschedule:()=>{}});
 return {reads,values,leave(){active=false;reads.cancel();}};
}

test('actual report chain rejects late A failure, stale baseline and stale cleanup after B',async()=>{
 const a=deferred();let signalA;
 const h=harness((path,signal)=>{if(path==='/runs/A'){signalA=signal;return a.promise;}if(path.startsWith('/baselines'))return Promise.resolve({runId:'B'});return Promise.resolve(run('B'));});
 const before=h.reads.select('A');await h.reads.select('B');
 assert.equal(signalA.aborted,true);a.reject(new Error('A failed late'));await before;
 assert.deepEqual(h.values.reports,['B']);assert.deepEqual(h.values.errors,[]);assert.equal(h.values.states.at(-1),'ready');
 const baselineA=deferred();
 const next=harness(path=>path==='/runs/A'?Promise.resolve(run('A')):path==='/runs/B'?Promise.resolve(run('B')):path.startsWith('/baselines')?baselineA.promise:Promise.resolve({}));
 const first=next.reads.select('A');await flush();const second=next.reads.select('B');baselineA.resolve({runId:'B'});await Promise.all([first,second]);assert.deepEqual(next.values.reports,['A','B']);assert.deepEqual(next.values.related.map(item=>item[0]),['B']);
});

test('late lists preserve a newer selection/deep link, and late list errors do not clear it',async()=>{
 for(const reject of [false,true]) {
  const list=deferred();let listSignal;
  const h=harness((path,signal)=>{if(path.startsWith('/runs?')){listSignal=signal;return list.promise;}if(path.startsWith('/baselines'))return Promise.resolve({runId:'B'});return Promise.resolve(run('B'));});
  const loading=h.reads.loadRuns();await h.reads.select('B');
  if(reject)list.reject(new Error('old list failed'));else list.resolve({items:[run('A')]});await loading;
  assert.equal(h.reads.selected,'B');assert.deepEqual(h.values.reports,['B']);assert.deepEqual(h.values.errors,[]);
  if(!reject)assert.deepEqual(h.values.lists,['B']);
 }
 const old=deferred(),fresh=deferred();let count=0,signal;
 const h=harness((path,s)=>path.startsWith('/runs?')?(++count===1?(signal=s,old.promise):fresh.promise):path.startsWith('/baselines')?Promise.resolve({runId:'deep-C'}):Promise.resolve(run('deep-C')));
 const initial=h.reads.loadRuns('A'),newer=h.reads.loadRuns('deep-C');fresh.resolve({items:[run('B')]});await newer;old.resolve({items:[run('A')]});await initial;
 assert.equal(signal.aborted,true);assert.deepEqual(h.values.reports,['deep-C']);assert.equal(h.reads.selected,'deep-C');
});

test('leaving cancels report/list and an already queued polling callback cannot restart',async()=>{
 const pending=deferred();let requests=0,signal;
 const h=harness((path,s)=>{requests++;if(path==='/runs/A'){signal=s;return pending.promise;}return Promise.resolve({runId:'A'});});
 const before=h.reads.select('A');h.leave();pending.reject(new Error('late'));await before;assert.equal(signal.aborted,true);assert.deepEqual(h.values.errors,[]);assert.deepEqual(h.values.reports,[]);
 const polling=harness(path=>Promise.resolve(path.startsWith('/baselines')?{runId:'A'}:run('A','RUNNING')));await polling.reads.select('A');polling.leave();const reports=polling.values.reports.length;await polling.values.timers[0]();assert.equal(polling.values.reports.length,reports);
});

test('calibration A to B to C retains only C pending, with one transport and fenced finally',async()=>{
 const a=deferred(),c=deferred(),published=[],errors=[],busy=[],calls=[];let signalA;
 const reads=createQualityLoopReads({request:(path,method,body,signal)=>{calls.push(path);assert.equal(method,'GET');if(path.endsWith('A')){signalA=signal;return a.promise;}return c.promise;},calibration:(_,id)=>published.push(id),error:error=>errors.push(error.message),busy:(name,value,key)=>busy.push([name,value,key])});
 const pa=reads.calibration('A'),pb=reads.calibration('B'),pc=reads.calibration('C');assert.equal(signalA.aborted,true);assert.equal(calls.length,1);await pb;
 a.reject(new Error('A failed late'));await pa;await flush();assert.deepEqual(calls,['/calibration?run_id=A','/calibration?run_id=C']);
 assert.deepEqual(busy,[['calibration',true,'A'],['calibration',true,'C']]);c.resolve({items:[]});await pc;
 assert.deepEqual(published,['C']);assert.deepEqual(errors,[]);assert.deepEqual(busy.at(-1),['calibration',false,'C']);
});

test('read navigation during a mutation never resends the mutation or loses latest calibration',async()=>{
 const write=deferred();let writes=0;const published=[];
 const mutation=singleMutation(async()=>{writes++;await write.promise;});
 const a=deferred();const reads=createQualityLoopReads({request:path=>path.endsWith('A')?a.promise:Promise.resolve({}),calibration:(_,id)=>published.push(id)});
 const saving=mutation();await mutation();const first=reads.calibration('A');reads.calibration('B');const latest=reads.calibration('C');a.resolve({});await first;await latest;write.resolve();await saving;
 assert.equal(writes,1);assert.deepEqual(published,['C']);
});

test('a failed or delayed baseline cannot block the running report or its next poll',async()=>{
 const baseline=deferred();let count=0;
 const h=harness(path=>path.startsWith('/runs/')?Promise.resolve(run('A',++count===1?'RUNNING':'COMPLETED')):baseline.promise);
 const loading=h.reads.select('A');await flush();
 assert.deepEqual(h.values.reports,['A']);
 assert.equal(h.values.timers.length,1);
 baseline.reject(Object.assign(new Error('offline'),{status:503}));await loading;
 assert.equal(h.values.states.at(-1),'ready');assert.deepEqual(h.values.errors,[]);
 assert.ok(h.values.related[0][3]);
 await h.values.timers[0]();
 assert.equal(count,2);assert.deepEqual(h.values.reports,['A','A']);
});

test('comparison outage preserves the loaded baseline and publishes the report only once',async()=>{
 const h=harness(async path=>{
   if(path.startsWith('/runs/'))return run('A');
   if(path.startsWith('/baselines/'))return {runId:'B'};
   throw Object.assign(new Error('offline'),{status:503});
 });
 await h.reads.select('A');
 assert.deepEqual(h.values.reports,['A']);assert.deepEqual(h.values.errors,[]);
 const [,baseline,comparison,message]=h.values.related.at(-1);
 assert.equal(baseline,'B');assert.equal(comparison,null);assert.ok(message);
});

test('polling supersedes a still pending baseline and ignores its late response',async()=>{
 const old=deferred();let polls=0;
 const h=harness(path=>{
   if(path.startsWith('/runs/'))return Promise.resolve(run('A',++polls===1?'RUNNING':'COMPLETED'));
   return polls===1?old.promise:Promise.resolve({runId:'A'});
 });
 const loading=h.reads.select('A');await flush();
 await h.values.timers[0]();
 old.resolve({runId:'stale'});await loading;
 assert.equal(polls,2);assert.deepEqual(h.values.related.map(row=>row[1]),['A']);
});

test('an expired session while loading the baseline still requests login',async()=>{
 const h=harness(async path=>{
   if(path.startsWith('/runs/'))return run('A','RUNNING');
   throw Object.assign(new Error('expired'),{status:401});
 });
 await h.reads.select('A');assert.deepEqual(h.values.errors,['expired']);
 await h.values.timers[0]();
 assert.equal(h.values.reports.length,1);
});

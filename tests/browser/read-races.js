/* Evaluate in a dedicated center QA tab. All API writes are intercepted in
 * this tab, all fixtures are synthetic, and no evaluation/model is started. */
(async()=>{
 const original=window.fetch,originalHash=location.hash,$=id=>document.getElementById(id),checks=[];
 const ids=['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc'];
 const wait=async predicate=>{for(let index=0;index<300;index++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error('read-race fixture timed out');};
 const assert=(value,message)=>{if(!value)throw new Error(message);checks.push(message);};
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
 const report=id=>({runId:id,suiteId:'fixture',suiteVersion:1,executionMode:'rule-contract',status:'COMPLETED',manifest:{environment:'isolated-test'},cases:[],metrics:[],reviews:{},analysis:{conclusion:'NO_SAMPLES',sampleCount:0,failedCases:0}});
 let slowA=false,slowList=false,slowCalibration=false,writes=0,calibrationCalls=[],reviewStarted=false;
 window.fetch=async(input,options={})=>{
  const url=new URL(typeof input==='string'?input:input.url,location.href),method=options.method||input.method||'GET';
  if(!['GET','HEAD'].includes(method)){
   writes++;
   if(url.pathname.endsWith('/review')){reviewStarted=true;await pause(200);return response({revision:2});}
   return response({detail:'QA fixture blocks every API write'},409);
  }
  if(!url.pathname.startsWith('/api/'))return original(input,options);
  if(!url.pathname.startsWith('/api/evaluations'))return response({detail:'QA fixture'},403);
  const path=url.pathname.slice('/api/evaluations'.length);
  if(path==='/runs'){if(slowList){slowList=false;await pause(200);}return response({items:ids.map(report),total:3});}
  if(path.startsWith('/runs/')){const id=path.split('/')[2];if(slowA&&id===ids[0]){await pause(200);return response({detail:'late A failure'},503);}return response(report(id));}
  if(path.startsWith('/baselines/'))return response({detail:'no fixture baseline'},404);
  if(path==='/governance')return response({canMaintain:true,items:[{suiteId:'fixture',title:'Synthetic suite',version:1,revision:1,state:'REVIEWED',category:'general',difficulty:'easy',purpose:'regression',source:'fixture',scenarios:[]}]});
  if(path==='/feedback')return response({canMaintain:true,total:1,items:[{feedbackId:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',requestId:ids[0],category:'incorrect',state:'PENDING',owner:'fixture',revision:1,note:'Synthetic feedback',question:'fixture question',answer:'fixture answer'}]});
  if(path==='/calibration'){const id=url.searchParams.get('run_id')||'';calibrationCalls.push(id);if(slowCalibration&&id===ids[0])await pause(200);return response({sampleCount:0,disagreementCount:0,limitation:'Synthetic calibration '+id,items:[],groups:[]});}
  return response({detail:'Synthetic endpoint unavailable'},403);
 };
 const open=id=>window.dispatchEvent(new CustomEvent('evaluation-open-run',{detail:{runId:id}}));
 try{
  location.hash='evaluations?runId='+ids[1];window.dispatchEvent(new HashChangeEvent('hashchange'));
  await wait(()=>$('quality-run-select').value===ids[1]&&$('quality-state').dataset.state==='ready');
  assert(true,'deep-linked report B loads');
  slowA=true;open(ids[0]);await pause(20);open(ids[1]);await wait(()=>$('quality-run-select').value===ids[1]&&$('quality-state').dataset.state==='ready');await pause(250);
  assert($('quality-state').dataset.state==='ready'&&$('quality-run-select').value===ids[1],'late A error cannot replace B');
  slowList=true;$('quality-refresh').click();await pause(20);$('quality-run-select').value=ids[2];$('quality-run-select').dispatchEvent(new Event('change'));await pause(250);
  assert($('quality-run-select').value===ids[2]&&$('quality-state').dataset.state==='ready','late list keeps latest C selection');
  $('quality-loop').open=true;await wait(()=>$('quality-feedback-list').querySelector('textarea'));
  const draft=$('quality-feedback-list').querySelector('textarea');draft.value='keep fixture draft';draft.dispatchEvent(new Event('input'));
  slowCalibration=true;calibrationCalls=[];
  window.dispatchEvent(new CustomEvent('evaluation-selection',{detail:{runId:ids[0]}}));await pause(20);
  window.dispatchEvent(new CustomEvent('evaluation-selection',{detail:{runId:ids[1]}}));
  window.dispatchEvent(new CustomEvent('evaluation-selection',{detail:{runId:ids[2]}}));
  await wait(()=>$('quality-calibration').dataset.runId===ids[2]);
  assert(!calibrationCalls.includes(ids[1]),'busy calibration drains latest C and merges B');
  $('quality-loop-refresh').click();await pause(80);
  assert($('quality-feedback-list').querySelector('textarea').value==='keep fixture draft','manual refresh preserves feedback draft');
  const submit=[...$('quality-feedback-list').querySelectorAll('button')].find(button=>button.textContent==='采纳并待导入');submit.click();submit.click();await wait(()=>reviewStarted);
  open(ids[1]);location.hash='overview';await pause(250);
  assert(writes===1,'leaving during review performs one mocked write');
  assert($('quality-view').hidden,'leaving hides report and cancels its reads');
  location.hash='evaluations?runId='+ids[2];await wait(()=>$('quality-run-select').value===ids[2]&&$('quality-state').dataset.state==='ready');
  assert(true,'returning loads the current deep link');
  assert(document.documentElement.scrollWidth<=innerWidth+1,'current viewport has no horizontal overflow');
  return {passed:checks.length,checks,writes,viewport:innerWidth};
 }finally{window.fetch=original;location.hash=originalHash;}
})()

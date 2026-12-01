import {readFetch} from './read-fetch.mjs';
import {latestPendingRead} from './refresh.mjs';
const categories={incorrect:'事实错误',missing_conditions:'遗漏条件',evidence_mismatch:'与证据不一致',unhelpful:'未解决问题'};
const states={PENDING:'待审核',APPROVED:'已审核',REJECTED:'未采纳',DRAFT:'草稿',REVIEWED:'可用于评测',RETIRED:'已停用'};
export function feedbackSummary(item){return `${categories[item.category]||item.category} · ${states[item.state]||item.state}${item.failureId?' · 已进入回归':''}`;}
export function calibrationSummary(data){return data.sampleCount?`${data.sampleCount} 个有效配对 · ${data.disagreementCount} 个分歧，需查看具体案例`:'尚无有效配对；先开启辅助评分，再完成人工复核。';}
const node=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text??'';if(cls)el.className=cls;return el;};
function select(values,value,label){const control=document.createElement('select');control.setAttribute('aria-label',label);for(const [key,text] of values){const option=node('option',text);option.value=key;control.append(option);}control.value=value;return control;}
function label(text,control){const el=node('label',text);el.append(control);return el;}
async function api(path,method='GET',body,signal){const response=await readFetch('/api/evaluations'+path,{method,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Requested-With':'DeepAgent'},body:body?JSON.stringify(body):undefined,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});const data=await response.json();if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:`操作失败（${response.status}）`);return data;}
function openRun(id){window.dispatchEvent(new CustomEvent('evaluation-open-run',{detail:{runId:id}}));}

export function createQualityLoopReads({request=api,active=()=>true,feedback=()=>{},governance=()=>{},calibration=()=>{},error=()=>{},busy=()=>{}}={}) {
 const domains=[];
 const domain=(name,path,publish)=>{
  const reader=latestPendingRead(async({signal,current},key)=>{
   if(!active())return;
   const valid=()=>current()&&active();busy(name,true,key);
   try{const data=await request(path(key),'GET',undefined,signal);if(valid())publish(data,key);}
   catch(failure){if(valid())error(failure,name,key);}
   finally{if(valid())busy(name,false,key);}
  });domains.push([name,reader]);return key=>reader.run(key);
 };
 return {
  feedback:domain('feedback',page=>`/feedback?page=${page}&size=10`,feedback),
  governance:domain('governance',()=>'/governance',governance),
  calibration:domain('calibration',runId=>'/calibration'+(runId?'?run_id='+encodeURIComponent(runId):''),calibration),
  cancel(){for(const [name,reader] of domains){reader.cancel();busy(name,false);}},
 };
}

export function singleMutation(work,busy=()=>{}) {
 let writeBusy=false;
 return async(...args)=>{
  if(writeBusy)return;
  writeBusy=true;busy(true);
  try{return await work(...args);}finally{writeBusy=false;busy(false);}
 };
}

export function bootQualityLoop(){
 const disclosure=document.getElementById('quality-loop');if(!disclosure)return;
 const $=id=>document.getElementById(id);let page=1,runId='',governanceData,loadSequence=0,readError=false;
 const drafts=new Map();
 const active=()=>disclosure.open&&!$('quality-view').hidden&&!document.hidden;
 const status=text=>{$('quality-loop-status').textContent=text;};
 const mutate=singleMutation(async(work,errorNode)=>{try{await work();}catch(error){errorNode.textContent=error.message;}},value=>{disclosure.dataset.writeBusy=String(value);disclosure.querySelectorAll('button[data-write="true"]').forEach(button=>{button.disabled=value||button.dataset.allowed!=='true';});});
 function button(text,work,allowed=true,write=false,errorNode){const el=node('button',text,'wb-secondary');el.type='button';el.disabled=!allowed||write&&disclosure.dataset.writeBusy==='true';el.dataset.write=String(write);el.dataset.allowed=String(allowed);el.onclick=()=>write?mutate(work,errorNode):work();return el;}
 function remember(key,controls){const draft=drafts.get(key);controls.forEach((control,index)=>{if(draft)control.value=draft[index];const save=()=>drafts.set(key,controls.map(item=>item.value));control.addEventListener('input',save);control.addEventListener('change',save);});}
 function saved(key,values){if(JSON.stringify(drafts.get(key))===JSON.stringify(values))drafts.delete(key);}
 function renderFeedback(data,loadedPage){
  const host=$('quality-feedback-list');host.replaceChildren();
  for(const item of data.items){
   const card=node('article',null,'quality-loop-card');card.append(node('h3',feedbackSummary(item)),node('p',`${item.owner} · ${String(item.createdAt||'').replace('T',' ')} · 修订 ${item.revision}`,'diagnostic-note'),node('p',item.note||'用户未补充说明。'));
   const resultStatus=node('p','','diagnostic-note');resultStatus.setAttribute('role','status');card.append(resultStatus);
   const quote=document.createElement('details');quote.append(node('summary','用户提供的脱敏问题与回答'),node('p','以下为用户提交内容，不能替代原始调用证据。','diagnostic-note'),node('h4','问题'),node('pre',item.question,'wb-evidence'),node('h4','回答'),node('pre',item.answer,'wb-evidence'));card.append(quote);
   const source=node('a','查看请求证据');source.href='#overview?requestId='+encodeURIComponent(item.requestId);card.append(source);
   if(item.failureId){card.append(node('p','已归档为隔离回归案例。'));if(item.sourceRunId)card.append(button('查看来源报告',()=>openRun(item.sourceRunId)));}
   else if(data.canMaintain){
    const note=document.createElement('textarea');note.maxLength=1000;note.placeholder='审核依据（必填）';note.setAttribute('aria-label','反馈审核依据');note.value=item.reviewNote||'';card.append(label('审核依据',note));remember('feedback:'+item.feedbackId,[note]);
    for(const [state,title] of [['APPROVED','采纳并待导入'],['REJECTED','不采纳']])card.append(button(title,async()=>{if(!note.value.trim())throw new Error('请填写审核依据。');const submitted=note.value;await api(`/feedback/${item.feedbackId}/review`,'PUT',{revision:item.revision,state,note:submitted.trim()});resultStatus.textContent='审核已保存，原执行结果保持不变。';saved('feedback:'+item.feedbackId,[submitted]);await reads.feedback(page);},true,true,resultStatus));
    if(item.state==='APPROVED'){
     const templates=(governanceData?.items||[]).find(s=>s.suiteId==='agent-real')?.scenarios||[];
     const template=select(templates.map(s=>[s.id,s.title||s.id]),templates[0]?.id,'回归检查模板');card.append(label('选择已有检查模板',template));
     remember('template:'+item.feedbackId,[template]);
     card.append(button('导入隔离回归',async()=>{if(!template.value)throw new Error('暂无可用检查模板。');await api(`/feedback/${item.feedbackId}/import`,'POST',{scenarioId:template.value,title:`用户反馈 · ${categories[item.category]||item.category}`});resultStatus.textContent='已导入；回放使用固定测试数据，不能代表真实业务复现。';await reads.feedback(page);},!!templates.length,true,resultStatus));
    }
   }else card.append(node('p','审核和导入需要评测维护权限。','diagnostic-note'));
   host.append(card);
  }
  if(!data.items.length)host.append(node('p','暂无可见反馈。可在采购助手已完成的回答下提交问题。'));
  $('quality-feedback-page').textContent=`第 ${loadedPage} 页 · 共 ${data.total} 条`;$('quality-feedback-prev').disabled=loadedPage===1;$('quality-feedback-next').disabled=loadedPage*10>=data.total;
 }
 function renderGovernance(data){
  governanceData=data;const host=$('quality-suite-list');host.replaceChildren();
  for(const item of governanceData.items){
   const card=node('details',null,'quality-loop-card');card.append(node('summary',`${item.title} · v${item.version} · ${states[item.state]||item.state}`));
   card.append(node('p',`套件 ${item.suiteId} · ${item.scenarios?.length||0} 个场景 · 管理修订 ${item.revision}`,'diagnostic-note'),node('p','管理信息与不可变场景内容分开保存；训练用途不能作为回归或验收依据。','diagnostic-note'));
   const category=select([['general','综合'],['query','问答/查询'],['procurement','采购'],['approval','审批'],['recovery','异常恢复']],item.category,'套件分类');
   const difficulty=select([['easy','简单'],['medium','中等'],['hard','困难']],item.difficulty,'套件难度');
   const purpose=select([['regression','回归检查'],['acceptance','验收'],['training','训练素材']],item.purpose,'套件用途');
   const state=select([['DRAFT','草稿'],['REVIEWED','已审核'],['RETIRED','停用']],item.state,'套件审核状态');
   const source=document.createElement('input');source.value=item.source;source.maxLength=120;source.setAttribute('aria-label','套件来源');
   const controls=[category,difficulty,purpose,state,source],key=`suite:${item.suiteId}@${item.version}`;remember(key,controls);
   const fields=node('div',null,'quality-loop-fields');fields.append(label('分类',category),label('难度',difficulty),label('用途',purpose),label('审核',state),label('来源',source));card.append(fields);
   for(const control of [category,difficulty,purpose,state,source])control.disabled=!governanceData.canMaintain;
   const resultStatus=node('p','','diagnostic-note');resultStatus.setAttribute('role','status');card.append(resultStatus);
   card.append(button('保存套件管理',async()=>{const values=controls.map(control=>control.value);await api(`/governance/${encodeURIComponent(item.suiteId)}/${item.version}`,'PUT',{revision:item.revision,category:values[0],difficulty:values[1],purpose:values[2],state:values[3],source:values[4].trim()});resultStatus.textContent='套件管理已保存，原始场景和历史报告保持不变。';saved(key,values);await reads.governance();},governanceData.canMaintain,true,resultStatus));host.append(card);
  }
 }
 function renderCalibration(data,selectedRun){
  const host=$('quality-calibration');host.dataset.runId=selectedRun;host.replaceChildren(node('p',selectedRun?'当前报告 '+selectedRun.slice(0,8):'全部可见报告'),node('p',calibrationSummary(data)),node('p',data.limitation,'diagnostic-note'));
  for(const group of data.groups||[])host.append(node('p',`${group.model} · ${group.rubricVersion} · ${group.sampleCount} 个样本 / ${group.disagreementCount} 个分歧`));
  for(const item of (data.items||[]).filter(item=>item.disagreement))host.append(button(`${item.scenarioId} #${item.repetition} · 人工与模型意见不同`,()=>openRun(item.runId)));
 }
 const reads=createQualityLoopReads({active,feedback:renderFeedback,governance:renderGovernance,calibration:renderCalibration,
  error:(error,name)=>{readError=true;status(error.message);if(name==='calibration')$('quality-calibration').replaceChildren(node('p',error.message));},
  busy:(name,value)=>{disclosure.dataset[name+'ReadBusy']=String(value);}});
 async function load(){if(!active())return;const sequence=++loadSequence;readError=false;status('正在读取反馈、套件与校准证据…');const selectedRun=runId;const calibration=reads.calibration(selectedRun);await reads.governance();if(!active()||sequence!==loadSequence)return;await Promise.all([reads.feedback(page),calibration]);if(active()&&sequence===loadSequence&&!readError)status('反馈引用为用户提交；人工审核不修改原断言，导入后仍须隔离回放验证。');}
 disclosure.addEventListener('toggle',()=>{if(disclosure.open)load();else{++loadSequence;reads.cancel();}});$('quality-loop-refresh').onclick=load;
 $('quality-feedback-prev').onclick=()=>{page=Math.max(1,page-1);reads.feedback(page);};$('quality-feedback-next').onclick=()=>{page++;reads.feedback(page);};
 window.addEventListener('hashchange',()=>{if(active())load();else reads.cancel();});
 document.addEventListener('visibilitychange',()=>{if(active())load();else reads.cancel();});
 window.addEventListener('evaluation-selection',event=>{runId=event.detail.runId;if(active())reads.calibration(runId);else reads.cancel();});
 window.addEventListener('evaluation-report',event=>{runId=event.detail.runId;if(active())reads.calibration(runId);});
}
if(typeof document!=='undefined')bootQualityLoop();

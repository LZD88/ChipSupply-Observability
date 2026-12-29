import {refreshCoordinator} from './refresh.mjs';
const statuses={UNKNOWN:'数据不足 / 不可用',PENDING:'持续观察中',FIRING:'需要处理',RECOVERING:'恢复观察中',OK:'未触发',RECOVERED:'已恢复'};
const deliveryStatuses={PENDING:'等待发送',SENDING:'发送中',SENT:'已送达',DEAD:'发送失败'};
export function alertPresentation(rule){
 let target='';
 if(rule.targetSeconds) target=` · ${rule.targetSeconds} 秒内首答占比 ≥ ${(rule.threshold*100).toLocaleString()}%`;
 else if(rule.route&&rule.unit==='seconds') target=` · P95 目标 ≤ ${rule.threshold} 秒`;
 else if(rule.id==='inbox_wait') target=` · 最久等待 ${Number.isFinite(rule.value)?Math.floor(rule.value)+' 秒':'未知'} · 上限 ${rule.threshold} 秒`;
 return `${statuses[rule.status]||rule.status} · ${rule.label}${target} · 持续 ${rule.durationSeconds} 秒${rule.minSamples?'，至少 '+rule.minSamples+' 个样本':''}`;
}
function investigationButton(item) {
 const button=document.createElement('button');
 button.type='button';button.className='wb-secondary';button.textContent='查看当时请求';
 button.onclick=()=>window.dispatchEvent(new CustomEvent('diagnostic-alert-window',{
  detail:{...item.investigation,label:item.label},
 }));
 return button;
}
export function deliveryPresentation(outbox){
 if(!outbox || outbox.status==='disabled')return null;
 const {backlog,dead,oldestWaitSeconds}=outbox;
 if(outbox.status!=='available'||![backlog,dead,oldestWaitSeconds].every(n=>Number.isSafeInteger(n)&&n>=0)){
  return {tone:'warning',message:'通知队列暂不可用，无法确认送达情况。'};
 }
 const minutes=Math.floor(oldestWaitSeconds/60);
 const wait=minutes ? `${minutes} 分 ${oldestWaitSeconds%60} 秒` : `${oldestWaitSeconds} 秒`;
 let tone='clear';
 if(dead)tone='warning';
 else if(backlog)tone='pending';
 return {tone,backlog,dead,wait};
}
export function bootAlerts(){
 const host=document.getElementById('alert-rules');if(!host)return;
 const node=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el;};
 const summary=document.getElementById('alert-delivery-summary');
 let lastSummary;
 function renderDelivery(outbox){
  if(!summary)return;
  const view=deliveryPresentation(outbox);
  const signature=JSON.stringify(view);
  if(signature===lastSummary)return;
  lastSummary=signature;
  summary.hidden=!view;
  if(!view){summary.replaceChildren();return;}
  summary.className='delivery-summary '+view.tone;
  if(view.message){summary.textContent=view.message;return;}
  const items=[['待送达（含发送中）',view.backlog],['已失败（保留期内）',view.dead],['最长等待',view.wait]];
  summary.replaceChildren(node('strong','通知队列'),...items.map(([label,value])=>{
   const item=node('span',label);item.append(node('b',String(value)));return item;
  }));
 }
 refreshCoordinator.add('alerts',async({signal,current})=>{
  try{const response=await fetch('/telemetry/alerts',{signal,cache:'no-store'});if(!response.ok)throw new Error();const data=await response.json();if(!current())return;
   renderDelivery(data.outbox);
   host.replaceChildren(...data.rules.map(rule=>{
    const row=node('div','','alert-rule '+rule.status.toLowerCase());row.append(node('span',alertPresentation(rule)));
    if(rule.investigation&&['PENDING','FIRING','RECOVERING'].includes(rule.status))row.append(investigationButton(rule));
    return row;
   }));if(data.unavailable)host.append(node('p','当前部署未启用持久化告警采样，状态未知。','diagnostic-note'));
   document.getElementById('alert-freshness').textContent=data.sampledAt?'采样于 '+new Date(data.sampledAt).toLocaleString()+' · 30 秒检查一次':'尚未采样';
   const events=document.getElementById('alert-history');events.replaceChildren(...data.events.slice(0,30).map(event=>{
    const row=node('div','','alert-event');
    row.append(node('span',`${new Date(event.at).toLocaleString()} · ${event.label} · ${statuses[event.status]||event.status}`));
    if(event.investigation)row.append(investigationButton(event));
    return row;
   }));if(!data.events.length)events.append(node('p','尚无状态变化。缺数据不会自动判为恢复。'));
   const deliveries=document.getElementById('alert-deliveries');deliveries.replaceChildren(...(data.deliveries||[]).slice(0,30).map(item=>node('div',`${new Date(item.updated_at*1000).toLocaleString()} · ${item.rule} · ${deliveryStatuses[item.status]||item.status} · 尝试 ${item.attempts} 次${item.last_error_code?' · '+item.last_error_code:''}`,'alert-event')));
   if(!(data.deliveries||[]).length)deliveries.append(node('p',data.deliveriesUnavailable?'通知发送历史暂不可用，Outbox 数据库读取失败；告警采样仍会继续。':data.notificationsEnabled?'尚无通知发送记录。':'未配置 Webhook 通知。','diagnostic-note'));
  }catch(error){if(current()){
   if(summary&&!summary.hidden)renderDelivery({status:'unavailable'});
   document.getElementById('alert-freshness').textContent='告警采样服务不可用；不能据此判断已恢复。';
  }}
 },()=>!document.getElementById('live-view').hidden&&!['#evaluations','#releases'].includes(location.hash.split('?')[0]),30000);refreshCoordinator.tick();
}
if(typeof document!=='undefined')bootAlerts();

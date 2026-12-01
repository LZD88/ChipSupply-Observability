import {refreshCoordinator} from './refresh.mjs';
const statuses={UNKNOWN:'数据不足 / 不可用',PENDING:'持续观察中',FIRING:'需要处理',RECOVERING:'恢复观察中',OK:'未触发',RECOVERED:'已恢复'};
export function alertPresentation(rule){return `${statuses[rule.status]||rule.status} · ${rule.label} · 持续 ${rule.durationSeconds} 秒${rule.minSamples?'，至少 '+rule.minSamples+' 个样本':''}`;}
export function bootAlerts(){
 const host=document.getElementById('alert-rules');if(!host)return;
 const node=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el;};
 refreshCoordinator.add('alerts',async({signal,current})=>{
  try{const response=await fetch('/telemetry/alerts',{signal,cache:'no-store'});if(!response.ok)throw new Error();const data=await response.json();if(!current())return;
   host.replaceChildren(...data.rules.map(rule=>node('p',alertPresentation(rule),'alert-rule '+rule.status.toLowerCase())));if(data.unavailable)host.append(node('p','当前部署未启用持久化告警采样，状态未知。','diagnostic-note'));
   document.getElementById('alert-freshness').textContent=data.sampledAt?'采样于 '+new Date(data.sampledAt).toLocaleString()+' · 30 秒检查一次':'尚未采样';
   const events=document.getElementById('alert-history');events.replaceChildren(...data.events.slice(0,30).map(e=>node('p',`${new Date(e.at).toLocaleString()} · ${e.label} · ${statuses[e.status]||e.status}`)));if(!data.events.length)events.append(node('p','尚无状态变化。缺数据不会自动判为恢复。'));
  }catch(error){if(current())document.getElementById('alert-freshness').textContent='告警采样服务不可用；不能据此判断已恢复。';}
 },()=>!document.getElementById('live-view').hidden&&!['#evaluations','#releases'].includes(location.hash.split('?')[0]),30000);refreshCoordinator.tick();
}
if(typeof document!=='undefined')bootAlerts();

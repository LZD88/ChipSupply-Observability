import {renderTimeline} from './investigation.mjs';
const routes = {direct:'固定安全回复',lightweight:'简单问答与查询',sandbox:'复杂采购与沙箱',resume:'继续审批流程',unclassified:'安全检查阶段'};
const outcomes = {success:'已完成',failure:'处理失败',rejected:'未通过检查',interrupted:'等待确认',cancelled:'已停止'};
export function routeQueries(route,minutes=5) {
  minutes=Number.isFinite(Number(minutes))&&Number(minutes)>=.016&&Number(minutes)<=10080?Number(minutes):5;
  const selector = route ? `{route="${route}"}` : '';
  const range=Number.isInteger(minutes)?`${minutes}m`:`${Math.ceil(minutes*60)}s`;
  const buckets = `sum by (le) (rate(agent_application_duration_v2_seconds_bucket${selector}[${range}]))`;
  return {count:`sum(increase(agent_application_duration_v2_seconds_count${selector}[${range}]))`,
    p50:`histogram_quantile(0.5, ${buckets})`,p95:`histogram_quantile(0.95, ${buckets})`,
    answer:`histogram_quantile(0.95, sum by (le) (rate(agent_answer_first_v2_seconds_bucket${selector}[${range}])))`};
}
export function sampleLabel(count) { return count == null ? '尚未采集' : count < 20 ? `约 ${count.toFixed(1)} 次 · 样本较少，直方图估算` : `约 ${count.toFixed(1)} 次 · 直方图估算`; }
export function usageLabel(usage) {
  if (!usage) return '本次用量尚未采集';
  if (usage.usageState === 'not-applicable') return '本次未调用模型';
  const tokens = usage.inputTokens == null ? 'Token 未采集' : `${usage.inputTokens + usage.outputTokens} Token${usage.usageState === 'complete' ? '' : '（已知小计）'}`;
  const cost = usage.costState === 'complete' ? `${usage.estimatedCost.toFixed(6)} ${usage.currency}` : usage.costState === 'partial' ? '费用仅有部分小计' : '费用未知（缺单价或用量）';
  return `${tokens} · ${cost} · 用量覆盖 ${usage.usageCalls}/${usage.modelCalls} 次调用 · ${usage.accountingVersion || '旧口径'}`;
}
const node = (tag,text,className) => {const el=document.createElement(tag);el.textContent=text ?? '';if(className)el.className=className;return el;};
const seconds = n => n == null ? '未采集' : n < 1 ? `${Math.round(n*1000)} ms` : `${n.toFixed(2)} 秒`;
async function metric(expression) {
  const params=new URLSearchParams({query:expression});
  const end=typeof document!=='undefined'&&document.getElementById('request-end')?.value;
  if(end)params.set('time',new Date(end).getTime()/1000);
  const response=await fetch('/prometheus/api/v1/query?'+params,{signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new Error('指标暂不可用');
  const payload=await response.json();const value=payload.data?.result?.[0]?.value?.[1];
  return value == null || !Number.isFinite(Number(value)) ? null : Number(value);
}
async function api(path) {
  const response=await fetch('/api/diagnostics/requests'+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(8000)});
  if(!response.ok) throw new Error(response.status===401?'先登录采购助手，再返回此页刷新。':response.status===403?'当前账号未开通跨账号诊断权限。':response.status===404?'该版本尚未采集此记录，或记录已过期。':`诊断服务暂不可用（${response.status}）`);
  return response.json();
}
export function bootDiagnostics() {
  const $=id=>document.getElementById(id);if(!$('route-diagnostics'))return;
  let page=1, sequence=0, refreshing=false, detailSequence=0;
  let quick='all';
  const windowMinutes=()=>{const start=$('request-start').value,end=$('request-end').value;return start?Math.max(1/60,Math.min(10080,((end?new Date(end):new Date())-new Date(start))/60000)):Number($('diagnostic-window').value);};
  function applyQuick(value){quick=value;page=1;$('request-outcome').value=value==='failure'?'failure':'';$('request-sort').value=value==='slow'?'slowest':'recent';load();document.querySelector('.request-filters').scrollIntoView({behavior:'smooth',block:'center'});}
  async function metrics() {
    if(refreshing||document.hidden||$('live-view').hidden)return;
    refreshing=true;
    try {
      const cards=await Promise.all(Object.entries({'':'全部路径',...routes}).map(async([route,label])=>{
        const queries=routeQueries(route,windowMinutes()), result=await Promise.allSettled(Object.values(queries).map(metric));
        const [count,p50,p95,answer]=result.map(r=>r.status==='fulfilled'?r.value:null);
        const card=node('article',null,'diagnostic-route');card.append(node('h3',label),node('strong',`P95 ${seconds(p95)}`),node('p',`P50 ${seconds(p50)} · 首答案 P95 ${seconds(answer)}`),node('small',sampleLabel(count)));
        if(count != null && count<20)card.classList.add('low-sample');return card;

      }));
      $('route-diagnostics').replaceChildren(...cards);
      cards.forEach((card,index)=>{card.tabIndex=0;card.setAttribute('role','button');card.title='查看此路径请求';const go=()=>{$('request-route-filter').value=['',...Object.keys(routes)][index];page=1;load();$('request-diagnostic-list').scrollIntoView({behavior:'smooth'});};card.onclick=go;card.onkeydown=e=>{if(e.key==='Enter')go();};});
      const queries=routeQueries('',windowMinutes());
      const range=`${Math.ceil(windowMinutes()*60)}s`;
      const success=`sum(increase(agent_application_duration_v2_seconds_count{status="success"}[${range}])) / sum(increase(agent_application_duration_v2_seconds_count{status=~"success|failure"}[${range}]))`;
      const values=await Promise.allSettled([queries.count,success,queries.answer,queries.p95].map(metric));
      $('request-overview').replaceChildren(...['请求量','完成成功率','首答案 P95','全程 P95'].map((label,i)=>{const item=node('button',null,'request-overview-card');item.type='button';const value=values[i].status==='fulfilled'?values[i].value:null;item.append(node('span',label),node('strong',value==null?'未采集':i===0?'约 '+value.toFixed(1):i===1?(value*100).toFixed(1)+'%':seconds(value)));item.onclick=()=>applyQuick(i===1?'failure':i>1?'slow':'all');return item;}));
      const [known,missing,partial,unavailable]=await Promise.allSettled([
        'sum(agent_model_calls_v2_total{coverage="known"})','sum(agent_model_calls_v2_total{coverage="missing"})',
        'sum(agent_model_cost_coverage_v2_total{state="partial"})','sum(agent_model_cost_coverage_v2_total{state="unavailable"})'
      ].map(metric));
      const val=r=>r.status==='fulfilled'?r.value:null;
      $('usage-coverage').textContent=val(known)==null&&val(missing)==null?'新版用量尚未采集；旧版费用不与新版直接比较。':`用量覆盖 ${val(known)??0}/${(val(known)??0)+(val(missing)??0)} 次调用 · ${val(partial)??0} 次请求费用不完整 · ${val(unavailable)??0} 次费用未知。费用按模型与币种配置，已知小计不等于完整总额。`;
      $('diagnostic-freshness').textContent=`${$('request-start').value?'所选时间段':'最近 '+windowMinutes().toFixed(0)+' 分钟'} · ${new Date().toLocaleTimeString()} 查询 · application-v2`;
    } finally {refreshing=false;}
  }
  async function detail(id) {
    const ticket=++detailSequence;$('diagnostic-detail').hidden=false;$('diagnostic-detail').open=true;
    $('diagnostic-detail-content').replaceChildren(node('p','正在读取本次处理…'));
    try {
      const data=await api('/'+encodeURIComponent(id));if(ticket!==detailSequence)return;
      const host=$('diagnostic-detail-content');host.replaceChildren(node('p',`${routes[data.route]||data.route} · ${outcomes[data.outcome]||data.outcome} · 全程 ${seconds(data.durationSeconds)}`),node('p',usageLabel(data.usage)),node('p',`首流事件 ${seconds(data.firstEventSeconds)} · 首答案 ${seconds(data.firstAnswerSeconds)}`),node('p',`查询编号 ${data.requestId}`,'diagnostic-id'));
      renderTimeline(host,data);
      if(data.links?.decisionId) {const url=new URL(location.href);url.port='3000';url.pathname='/';url.hash='';url.search=new URLSearchParams({decisionId:data.links.decisionId});const a=node('a','打开决策证据 ↗');a.href=url.href;a.target='_blank';a.rel='noopener';host.append(a);}
      if(data.links?.orderId) {const url=new URL(location.href);url.port='8082';url.pathname='/';url.search='';url.hash='orders';const a=node('a',`前往 ERP 核对订单 ${data.links.orderId} ↗`);a.href=url.href;a.target='_blank';a.rel='noopener';host.append(a);}
      if(data.links?.langfuseTraceId) {
        try {
          const response=await fetch('/telemetry/langfuse/status',{signal:AbortSignal.timeout(4000),cache:'no-store'});
          const service=await response.json();
          if(ticket!==detailSequence)return;
          const url=service.baseUrl?new URL(service.baseUrl):null;
          if(service.available&&url&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password) {
            url.pathname=`/project/${encodeURIComponent(service.projectId)}/traces/${encodeURIComponent(data.links.langfuseTraceId)}`;url.hash='';url.search='';
            const a=node('a','打开模型调用追踪 ↗');a.href=url.href;a.target='_blank';a.rel='noopener';host.append(a);
          } else host.append(node('p','模型追踪服务暂不可用，本地诊断仍可查看。','diagnostic-note'));
        } catch {host.append(node('p','模型追踪状态未知，本地诊断仍可查看。','diagnostic-note'));}
      } else host.append(node('p','本次未采集模型调用追踪；可继续查看本地阶段和用量。','diagnostic-note'));
      host.append(node('p','追踪与 ERP 使用各自权限；对应服务不可用或追踪过期时，本地处理记录仍可查看。','diagnostic-note'));
    } catch(error) {if(ticket===detailSequence)$('diagnostic-detail-content').replaceChildren(node('p',error.message,'wb-error'));}
  }
  async function load() {
    const ticket=++sequence;const params=new URLSearchParams({page,size:20,all_users:$('diagnostic-all-users').checked});
    params.set('minutes',Math.ceil(windowMinutes()));params.set('sort',$('request-sort').value);
    for(const [id,key] of [['request-outcome','outcome'],['request-model','model'],['request-id-search','request_id']])if($(id).value)params.set(key,$(id).value.trim());
    for(const [id,key] of [['request-start','start'],['request-end','end']])if($(id).value)params.set(key,new Date($(id).value).toISOString());
    if(quick==='slow')params.set('min_duration',$('request-slow-target').value||10);
    if(quick==='tool')params.set('tool_error','true');
    if($('request-route-filter').value)params.set('route',$('request-route-filter').value);
    try {
      const data=await api('?'+params);if(ticket!==sequence)return;
      const list=$('request-diagnostic-list');list.replaceChildren();
      for(const request of data.items){const row=node('button',null,'diagnostic-row');row.type='button';row.append(node('span',routes[request.route]||request.route),node('span',outcomes[request.outcome]||request.outcome),node('b',seconds(request.durationSeconds)),node('small',String(request.createdAt||'').replace('T',' ')),node('span','查看详情 →'));row.addEventListener('click',()=>detail(request.requestId));list.append(row);}
      $('diagnostic-status').textContent=data.items.length?`共 ${data.total} 条可见记录 · 最长保留 7 天，容量不足时较早记录会提前清理`:'暂无可见处理记录；发送一次问题后刷新。';
      $('diagnostic-page').textContent=`第 ${page} 页`;$('diagnostic-prev').disabled=page===1;$('diagnostic-next').disabled=page*20>=data.total;
    } catch(error) {if(ticket===sequence){$('request-diagnostic-list').replaceChildren();$('diagnostic-status').textContent=error.message;}}
  }
  $('diagnostic-refresh').onclick=()=>{load();metrics();};
  $('refresh').addEventListener('click',()=>{load();metrics();});
  document.querySelectorAll('[data-request-quick]').forEach(button=>button.onclick=()=>{document.querySelectorAll('[data-request-quick]').forEach(x=>x.classList.toggle('active',x===button));applyQuick(button.dataset.requestQuick);});
  $('request-filter-form').onsubmit=e=>{e.preventDefault();page=1;load();metrics();};
  $('request-filter-reset').onclick=()=>{$('request-filter-form').reset();$('request-route-filter').value='';quick='all';page=1;load();};
  $('diagnostic-window').onchange=()=>{$('request-start').value='';$('request-end').value='';page=1;load();metrics();};
  $('request-route-filter').onchange=$('diagnostic-all-users').onchange=()=>{page=1;load();};
  $('diagnostic-prev').onclick=()=>{page--;load();};$('diagnostic-next').onclick=()=>{page++;load();};
  const fromHash=()=>{const id=new URLSearchParams(location.hash.split('?')[1]||'').get('requestId');if(id&&/^[a-f0-9-]{36}$/.test(id))detail(id);};
  window.addEventListener('hashchange',()=>{if(!$('live-view').hidden){metrics();load();fromHash();}});
  load();metrics();fromHash();setInterval(()=>{if(!document.hidden&&!$('live-view').hidden){metrics();load();}},10000);
}
if(typeof document!=='undefined')bootDiagnostics();

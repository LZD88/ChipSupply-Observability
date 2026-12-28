import {evaluationTime} from './conclusions.mjs';
import {setServiceLink} from './links.mjs';
import {renderTimeline} from './investigation.mjs';
import {queryBatch,metricNumber} from './prometheus.mjs';
import {latestRefresh,refreshCoordinator} from './refresh.mjs';
const routes = {direct:'固定安全回复',lightweight:'简单问答与查询',standard_quote:'标准采购比价',sandbox:'复杂采购与沙箱',resume:'继续审批流程',unclassified:'安全检查阶段'};
const outcomes = {success:'已完成',failure:'处理失败',rejected:'未通过检查',interrupted:'等待确认',cancelled:'已停止'};
const firstAnswerTargets = {standard_quote: 5, lightweight: 10};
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
export function diagnosticQueries(minutes) {
  const range=`${Math.ceil(minutes*60)}s`,overall=routeQueries('',minutes);
  const targetSamples=`sum by (route) (increase(agent_first_answer_target_total[${range}]))`;
  const targetMet=`sum by (route) (increase(agent_first_answer_target_total{result="met"}[${range}]))`;
  const completed = `sum(increase(agent_application_duration_v2_seconds_count{status=~"success|failure"}[${range}]))`;
  const successes = `sum(increase(agent_application_duration_v2_seconds_count{status="success"}[${range}]))`;
  return {...overall,
    route_count:`sum by (route) (increase(agent_application_duration_v2_seconds_count[${range}]))`,
    route_p50:`histogram_quantile(0.5, sum by (le,route) (rate(agent_application_duration_v2_seconds_bucket[${range}])))`,
    route_p95:`histogram_quantile(0.95, sum by (le,route) (rate(agent_application_duration_v2_seconds_bucket[${range}])))`,
    route_answer:`histogram_quantile(0.95, sum by (le,route) (rate(agent_answer_first_v2_seconds_bucket[${range}])))`,
    route_answer_target:`(${targetMet} or 0 * ${targetSamples}) / ${targetSamples}`,
    completed, success: `(${successes} or 0 * ${completed}) / (${completed} > 0)`,
    known:`sum(increase(agent_model_calls_v2_total{coverage="known"}[${range}]))`,missing:`sum(increase(agent_model_calls_v2_total{coverage="missing"}[${range}]))`,
    partial:`sum(increase(agent_model_cost_coverage_v2_total{state="partial"}[${range}]))`,unavailable:`sum(increase(agent_model_cost_coverage_v2_total{state="unavailable"}[${range}]))`};
}
export function coverageLabel({known,missing,partial,unavailable}) {
  const valid=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
  const count=value=>valid(value)?'约 '+value.toFixed(1):'未知';
  const total=valid(known)&&valid(missing)?known+missing:null;
  const usage=total===0?'所选窗口无模型调用，用量覆盖不适用':total==null?'用量覆盖未知（缺采集）':`用量覆盖约 ${known.toFixed(1)}/${total.toFixed(1)} 次调用（${(known/total*100).toFixed(1)}%）`;
  return `${usage} · ${count(partial)} 次请求费用不完整 · ${count(unavailable)} 次费用未知。窗口内计数器增量为 Prometheus 估算；缺单价或用量时费用未知，已知小计不等于完整总额。`;
}
export function alertRequestFilters(window) {
  if(!window||typeof window.start!=='string'||typeof window.end!=='string'||!['failure','slow','first_answer','first_answer_target'].includes(window.kind))return null;
  const start=new Date(window.start),end=new Date(window.end);
  if(end.getTime()-start.getTime()!==300000)return null;
  if(window.kind!=='failure'&&(!Number.isFinite(window.thresholdSeconds)||window.thresholdSeconds<=0||window.thresholdSeconds>86400))return null;
  const timeWindow={start:start.toISOString(),end:end.toISOString(),completion_window:'true'};
  if(window.kind==='first_answer'){
    if(typeof window.route!=='string'||!Object.hasOwn(routes,window.route))return null;
    return {...timeWindow,route:window.route,sort:'first_answer'};
  }
  if(window.kind==='first_answer_target'){
    if(!Object.hasOwn(firstAnswerTargets,window.route))return null;
    return {...timeWindow,route:window.route,first_answer_missed:'true'};
  }
  return {
    ...timeWindow,completed_only:'true',
    sort:window.kind==='slow'?'slowest':'recent',
    ...(window.kind==='failure'?{outcome:'failure'}:{
      min_duration:String(window.thresholdSeconds),min_duration_exclusive:'true',
    }),
  };
}
export function localDateInput(utc) {
  const value = evaluationTime(utc, 'second');
  return value === '—' ? '' : value.replace(' ', 'T');
}
export function diagnosticInstant(local) {
  const stamp = Date.parse(local + '+08:00');
  if (!Number.isFinite(stamp)) throw new RangeError('请输入有效的北京时间');
  return new Date(stamp).toISOString();
}
export function successLabel(value, completed) {
  if (value != null) return (value * 100).toFixed(1) + '%';
  return completed === 0 ? '无已完成请求' : '未采集';
}
async function api(path,signal,resource='requests') {
  const response=await fetch('/api/diagnostics/'+resource+path,{credentials:'same-origin',cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)});
  if (response.status === 422 && resource === 'slowdown') throw new Error('请选择最近七天内的时段。');
  if(!response.ok) throw new Error(response.status===401?'先登录采购助手，再返回此页刷新。':response.status===403?'当前账号未开通跨账号诊断权限。':response.status===404?'该版本尚未采集此记录，或记录已过期。':`诊断服务暂不可用（${response.status}）`);
  return response.json();
}
function liveDiagnosticsVisible(){
  return !document.getElementById('live-view').hidden && !['#evaluations','#releases'].includes(location.hash.split('?')[0]);
}
export function orderLinkPath(id) {
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return null;
  const value = String(id);
  if (!/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) return null;
  return '/#orders?orderId=' + value;
}

export function slowdownText(data) {
  if (data.state === 'incomplete') return ['本期或上期的请求记录尚未补齐，暂停比较耗时。数据补齐后将恢复分析。'];
  const count = data.counts.join(' / ');
  if (data.state === 'detail_missing') return ['部分明细已清理，请选择至少一分钟的时段查看历史汇总。'];
  if (data.state === 'too_many') return ['请求超过 2,000 条，请缩短时间范围后分析。'];
  if (data.aggregation === 'minute' && data.state === 'insufficient') {
    const value = !Number.isFinite(data.current) ? '暂无记录' : 'P95 '+seconds(data.current);
    return ['本期 '+data.counts[0]+' 条 · '+value, '上期 '+data.counts[1]+' 条 · 每期至少需要 20 条。历史汇总从启用时开始，记录不足时暂不比较。'];
  }
  if (data.state === 'insufficient') return ['本期 / 上期 '+count+' 条，每期至少需要 20 条已结束的请求。'];
  const title = '全程 P95 从 '+seconds(data.previous)+' 到 '+seconds(data.current)+' · 两期样本 '+count;
  if (data.state !== 'slower') return [title+' · 未发现明显变慢'];
  const kinds = {route:'路径',tool:'工具',model:'模型',sandbox:'沙箱',preparation:'准备环境',
    classification:'识别请求',input_check:'输入安全检查'};
  const rows = data.candidates.map(c => {
    const name = c.kind==='route' ? routes[c.name] : c.name===c.kind ? '' : c.name;
    return kinds[c.kind]+' '+(name || '')+' · '+seconds(c.previous)+' → '+seconds(c.current)+
      ' · 增加 '+seconds(c.current-c.previous)+'（本期 '+c.count+' 条，上期 '+c.previousCount+' 条）';
  });
  const shifts = (data.routeShifts || []).map(change => {
    const share = ratio => (ratio*100).toFixed(1)+'%';
    const latency = !Number.isFinite(change.previous) ? '上期样本不足，无法判断这条路径是否变慢' :
      '路径 P95 '+seconds(change.previous)+' → '+seconds(change.current);
    return (routes[change.route] || change.route)+'占比 '+share(change.previousShare)+' → '+
      share(change.share)+' · '+latency;
  });
  const text = [title+' · 明显变慢'];
  if (shifts.length) text.push('较慢路径的请求占比上升', ...shifts);
  if (rows.length) text.push('同期耗时增加', ...rows);
  if (!rows.length && !shifts.length) text.push('现有样本不足以解释变化。');
  if (data.aggregation === 'minute') text.push('历史汇总仅含路径，查看模型和工具耗时请缩短时段。');
  else if (rows.length || shifts.length) text.push('这些变化可能同时发生。可打开慢请求的火焰图核对具体耗时。');
  return text;
}

export function diagnosticWindow({start, end, minutes, alert}, now = Date.now()) {
  const right = alert?.end || (end ? diagnosticInstant(end) : new Date(Math.floor(now/1000)*1000).toISOString());
  const left = alert?.start || (start ? diagnosticInstant(start)
    : new Date(Date.parse(right)-Number(minutes)*60000).toISOString());
  const span = (Date.parse(right)-Date.parse(left))/60000;
  if (!Number.isFinite(span) || span <= 0) throw new RangeError('开始时间必须早于结束时间');
  if (span > 10080) throw new RangeError('请选择不超过七天的时段');
  return {start:left, end:right, minutes:span, time:Date.parse(right)/1000};
}

export function bootDiagnostics() {
  const $=id=>document.getElementById(id);if(!$('route-diagnostics'))return;
  let page=1, sequence=0, detailSequence=0,listController;
  let quick='all',alertFilters=null;
  const selectedWindow = () => diagnosticWindow({start:$('request-start').value,
    end:$('request-end').value, minutes:$('diagnostic-window').value, alert:alertFilters});
  function clearAlert() {
    if(!alertFilters)return;
    if(alertFilters.route)$('request-route-filter').value='';
    alertFilters=null;$('request-alert-context').hidden=true;
    for(const id of ['request-start','request-end','request-outcome','request-sort','request-route-filter'])$(id).disabled=false;
  }
  function resetFilters() {
    clearAlert();$('request-filter-form').reset();$('request-route-filter').value='';quick='all';page=1;
  }
  function applyQuick(value){clearAlert();quick=value;page=1;$('request-outcome').value=value==='failure'?'failure':'';$('request-sort').value=value==='first_answer'?'first_answer':value==='slow'||value==='duration'?'slowest':'recent';load();document.querySelector('.request-filters').scrollIntoView({behavior:'smooth',block:'center'});}
  const investigation = latestRefresh(async ({signal,current}) => {
    const target = $('slowdown-evidence');
    try {
      const {start,end} = selectedWindow();
      const params = new URLSearchParams({start,end,all_users:$('diagnostic-all-users').checked});
      const evidence = await api('?'+params, signal, 'slowdown');
      if (!current()) return;
      const scope = params.get('all_users')==='true' ? '全部账号' : '我的请求';
      target.replaceChildren(node('strong', scope+' · '+evaluationTime(evidence.start || start)+' 至 '+evaluationTime(evidence.end || end)+'（北京）'+
          (evidence.aggregation === 'minute' ? ' · 按完整分钟汇总，历史覆盖可能不全' : '')),
        ...slowdownText(evidence).map(t => node('p', t)));
      target.dataset.state = evidence.state;
    } catch (e) {
      if (!current()) return;
      delete target.dataset.state;
      target.replaceChildren(node('p',e.message || '慢请求分析暂不可用，请稍后重试。'));
    }
  });
  const metricRefresh=latestRefresh(async({signal,current})=>{
    if(document.hidden||$('live-view').hidden)return;
    try {
      const {minutes,time} = selectedWindow();
      const data=await queryBatch(diagnosticQueries(minutes),{signal,time});if(!current())return;
      const cards=Object.entries({'':'全部路径',...routes}).map(([route,label])=>{
        const [count,p50,p95,answer]=['count','p50','p95','answer'].map(key=>metricNumber(data[route?'route_'+key:key],route||undefined));
        const card=node('article',null,'diagnostic-route');card.append(node('h3',label),node('strong',`P95 ${seconds(p95)}`),node('p',`P50 ${seconds(p50)} · 首答案 P95 ${seconds(answer)}`),node('small',sampleLabel(count)));
        if(Object.hasOwn(firstAnswerTargets,route)) {
          const rate=metricNumber(data.route_answer_target,route);
          const text=rate==null?'暂无有效样本':(rate*100).toFixed(1)+'%';
          card.append(node('p',`${firstAnswerTargets[route]} 秒内首答达标率 ${text}`));
        }
        if(count != null && count<20)card.classList.add('low-sample');return card;

      });
      $('route-diagnostics').replaceChildren(...cards);
      cards.forEach((card,index)=>{card.tabIndex=0;card.setAttribute('role','button');card.title='查看此路径请求';const go=()=>{if(alertFilters?.route)clearAlert();$('request-route-filter').value=['',...Object.keys(routes)][index];page=1;load();$('request-diagnostic-list').scrollIntoView({behavior:'smooth'});};card.onclick=go;card.onkeydown=e=>{if(e.key==='Enter')go();};});
      const values=['count','success','answer','p95'].map(key=>metricNumber(data[key]));
      $('request-overview').replaceChildren(...['请求量','完成成功率','首答案 P95','全程 P95'].map((label,i)=>{const item=node('button',null,'request-overview-card');item.type='button';const value=values[i];item.append(node('span',label),node('strong',i===1?successLabel(value,metricNumber(data.completed)):value==null?'未采集':i===0?'约 '+value.toFixed(1):seconds(value)));item.onclick=()=>applyQuick(['all','failure','first_answer','duration'][i]);return item;}));
      const [known,missing,partial,unavailable]=['known','missing','partial','unavailable'].map(key=>metricNumber(data[key]));
      $('usage-coverage').textContent=coverageLabel({known,missing,partial,unavailable});
      $('diagnostic-freshness').textContent=`${($('request-start').value || $('request-end').value)?'所选时间段':'最近 '+minutes.toFixed(0)+' 分钟'} · ${evaluationTime(new Date(time*1000).toISOString(),'second')+' 北京时间'} 查询 · application-v2`;
    } catch(error){if(current())$('diagnostic-freshness').textContent=error instanceof RangeError ? error.message : '指标暂不可用；保留上次结果，等待重试。';}
  });
  const metrics=()=>metricRefresh.run();
  async function detail(id) {
    const ticket=++detailSequence;$('diagnostic-detail').hidden=false;$('diagnostic-detail').open=true;
    $('diagnostic-detail-content').replaceChildren(node('p','正在读取本次处理…'));
    try {
      const data=await api('/'+encodeURIComponent(id));if(ticket!==detailSequence)return;
      const host=$('diagnostic-detail-content');host.replaceChildren(node('p',`${routes[data.route]||data.route} · ${outcomes[data.outcome]||data.outcome} · 全程 ${seconds(data.durationSeconds)}`),node('p',usageLabel(data.usage)),node('p',`首流事件 ${seconds(data.firstEventSeconds)} · 首答案 ${seconds(data.firstAnswerSeconds)}`),node('p',`查询编号 ${data.requestId}`,'diagnostic-id'));
      renderTimeline(host,data);
      const linked=node('button','查看反馈、审批与回归关联','wb-secondary');linked.type='button';linked.onclick=async()=>{linked.disabled=true;try{const response=await fetch('/api/feedback/requests/'+encodeURIComponent(id)+'/evidence',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(8000)});const evidence=await response.json();if(!response.ok)throw new Error(typeof evidence.detail==='string'?evidence.detail:'关联证据暂不可用');if(ticket!==detailSequence)return;const box=node('div',null,'quality-loop-card');box.append(node('p',evidence.limitation,'diagnostic-note'));for(const event of evidence.events||[])box.append(node('p',`${String(event.created_at||'').replace('T',' ')} · ${event.event_type}`));if(evidence.orderClaim)box.append(node('p',`订单执行 ${evidence.orderClaim.claim_state} · ${evidence.orderClaim.order_number||'尚未关联订单号'}`));if(evidence.feedback){box.append(node('p',`反馈 ${evidence.feedback.state}${evidence.feedback.failureId?' · 已导入回归':''}`));if(evidence.feedback.sourceRunId){const view=node('button','打开回归来源报告','wb-secondary');view.onclick=()=>{location.hash='evaluations';window.dispatchEvent(new CustomEvent('evaluation-open-run',{detail:{runId:evidence.feedback.sourceRunId}}));};box.append(view);}}if(!evidence.events?.length&&!evidence.orderClaim&&!evidence.feedback)box.append(node('p','尚无关联的审批、订单或反馈案例。'));linked.replaceWith(box);}catch(error){if(ticket===detailSequence){linked.disabled=false;linked.textContent=error.message;}}};host.append(linked);
      if(data.links?.decisionId) {
        const a=node('a','打开决策证据 ↗');
        setServiceLink(a,'assistant','/?'+new URLSearchParams({decisionId:data.links.decisionId}));
        a.target='_blank';a.rel='noopener';host.append(a);
      }
      const orderPath = orderLinkPath(data.links?.orderId);
      if(orderPath) {
        const a=node('a','前往 ERP 核对订单 '+data.links.orderId+' ↗');
        setServiceLink(a,'erp',orderPath);a.target='_blank';a.rel='noopener';host.append(a);
      }
      if(data.links?.langfuseTraceId) {
        try {
          const response=await fetch('/telemetry/langfuse/status',{signal:AbortSignal.timeout(4000),cache:'no-store'});
          const service=await response.json();
          if(ticket!==detailSequence)return;
          const url=service.baseUrl?new URL(service.baseUrl):null;
          if(service.available&&url&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password) {
            url.pathname=`/project/${encodeURIComponent(service.projectId)}/traces/${encodeURIComponent(data.links.langfuseTraceId)}`;url.hash='';url.search='';
            const a=node('a','打开模型调用追踪 ↗');
            if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname))a.dataset.fallbackOrigin=url.origin;
            setServiceLink(a,'langfuse',url.pathname);
            a.target='_blank';a.rel='noopener';host.append(a);
          } else host.append(node('p','模型追踪服务暂不可用，本地诊断仍可查看。','diagnostic-note'));
        } catch {host.append(node('p','模型追踪状态未知，本地诊断仍可查看。','diagnostic-note'));}
      } else host.append(node('p','本次未采集模型调用追踪；可继续查看本地阶段和用量。','diagnostic-note'));
      host.append(node('p','追踪与 ERP 使用各自权限；对应服务不可用或追踪过期时，本地处理记录仍可查看。','diagnostic-note'));
    } catch(error) {if(ticket===detailSequence)$('diagnostic-detail-content').replaceChildren(node('p',error.message,'wb-error'));}
  }
  async function load() {
    listController?.abort();listController=new AbortController();
    const ticket=++sequence;
    try {
    const {start,end,minutes} = selectedWindow();
    const params=new URLSearchParams({start,end,page,size:20,completion_window:true,all_users:$('diagnostic-all-users').checked});
    params.set('minutes',Math.max(5,Math.ceil(minutes)));params.set('sort',$('request-sort').value);
    for(const [id,key] of [['request-outcome','outcome'],['request-model','model'],['request-id-search','request_id']])if($(id).value)params.set(key,$(id).value.trim());
    if(quick==='slow')params.set('min_duration',$('request-slow-target').value||10);
    if(quick==='tool')params.set('tool_error','true');
    if($('request-route-filter').value)params.set('route',$('request-route-filter').value);
    if(alertFilters)for(const [key,value] of Object.entries(alertFilters))params.set(key,value);
      const data=await api('?'+params,listController.signal);if(ticket!==sequence)return;
      if(alertFilters&&data.completionWindow!==true)throw new Error('助手版本暂未支持告警完成时间筛选，请更新后再查。');
      if(alertFilters?.first_answer_missed&&data.firstAnswerMissed!==true)throw new Error('助手版本暂未支持首答未达标筛选，请更新后再查。');
      const list=$('request-diagnostic-list');list.replaceChildren();
      for(const request of data.items){const row=node('button',null,'diagnostic-row');row.type='button';const firstAnswer=params.get('sort')==='first_answer'||params.has('first_answer_missed');row.append(node('span',routes[request.route]||request.route),node('span',outcomes[request.outcome]||request.outcome),node('b',firstAnswer?(request.firstAnswerSeconds==null?'未收到首答':`首答 ${seconds(request.firstAnswerSeconds)}`):seconds(request.durationSeconds)),node('small',evaluationTime(request.createdAt,'second')),node('span','查看详情 →'));row.addEventListener('click',()=>detail(request.requestId));list.append(row);}
      $('diagnostic-status').textContent=data.items.length?`共 ${data.total} 条可见记录 · 最长保留 7 天，容量不足时较早记录会提前清理`:alertFilters?'当时没有可见的匹配明细。聚合指标仍可能有样本，明细可能未留存或超出当前账号范围。':'暂无可见处理记录。';
      $('diagnostic-page').textContent=`第 ${page} 页`;$('diagnostic-prev').disabled=page===1;$('diagnostic-next').disabled=page*20>=data.total;
    } catch(error) {if(ticket===sequence&&error.name!=='AbortError'){$('request-diagnostic-list').replaceChildren();$('diagnostic-status').textContent=error.message;}}
  }
  const refreshAnalysis = () => {
    delete $('slowdown-evidence').dataset.state;
    $('slowdown-evidence').textContent = '正在对比前一时段…';
    return investigation.run();
  };
  $('diagnostic-all-users').addEventListener('change', refreshAnalysis);
  for (const id of ['diagnostic-refresh','request-filter-reset','request-alert-clear'])
    $(id).addEventListener('click', () => queueMicrotask(refreshAnalysis));
  $('request-filter-form').addEventListener('submit',refreshAnalysis);
  $('diagnostic-window').addEventListener('change', () => queueMicrotask(refreshAnalysis));
  refreshCoordinator.add('slowdown', ({signal}) => {
    signal.addEventListener('abort',()=>investigation.cancel(),{once:true});
    return investigation.run();
  }, liveDiagnosticsVisible, 60000);
  $('diagnostic-refresh').onclick=()=>{load();metrics();};
  document.querySelectorAll('[data-request-quick]').forEach(button=>button.onclick=()=>{document.querySelectorAll('[data-request-quick]').forEach(x=>x.classList.toggle('active',x===button));applyQuick(button.dataset.requestQuick);});
  $('request-filter-form').onsubmit=e=>{e.preventDefault();page=1;load();metrics();};
  $('request-filter-reset').onclick=()=>{resetFilters();load();metrics();};
  $('request-alert-clear').onclick=()=>{resetFilters();load();metrics();};
  $('diagnostic-window').onchange=()=>{clearAlert();$('request-start').value='';$('request-end').value='';page=1;load();metrics();};
  $('request-route-filter').onchange=$('diagnostic-all-users').onchange=()=>{page=1;load();};
  $('diagnostic-prev').onclick=()=>{page--;load();};$('diagnostic-next').onclick=()=>{page++;load();};
  window.addEventListener('diagnostic-alert-window',event=>{
    const filters=alertRequestFilters(event.detail);
    if(!filters)return;
    resetFilters();alertFilters=filters;
    $('request-start').value=localDateInput(filters.start);$('request-end').value=localDateInput(filters.end);
    $('request-outcome').value=filters.outcome||'';$('request-sort').value=filters.sort||'recent';
    $('request-route-filter').value=filters.route||'';$('request-route-filter').disabled=Boolean(filters.route);
    for(const id of ['request-start','request-end','request-outcome','request-sort'])$(id).disabled=true;
    $('request-alert-context').hidden=false;
    let description=`全程超过 ${filters.min_duration} 秒的已结束请求`;
    if(filters.outcome)description='失败请求';
    if(filters.first_answer_missed)description=`首答超过 ${event.detail.thresholdSeconds} 秒或未收到首答的已结束请求`;
    else if(filters.route)description='有首答的请求，按首答耗时降序';
    $('request-alert-text').textContent=`${event.detail.label} · ${evaluationTime(filters.start,'second')} 至 ${evaluationTime(filters.end,'second')+' 北京时间'} · ${description}`;
    document.querySelectorAll('[data-request-quick]').forEach(button=>button.classList.remove('active'));
    ++detailSequence;$('diagnostic-detail').hidden=true;
    load();metrics();refreshAnalysis();$('request-alert-context').scrollIntoView({behavior:'smooth',block:'start'});
    $('request-alert-context').focus({preventScroll:true});
  });
  window.addEventListener('cost-request-selected', event => {
    detail(event.detail);
    $('diagnostic-detail').scrollIntoView({block:'start', behavior:'smooth'});
  });
  const fromHash=()=>{const id=new URLSearchParams(location.hash.split('?')[1]||'').get('requestId');if(id&&/^[a-f0-9-]{36}$/.test(id))detail(id);};
  window.addEventListener('hashchange',()=>{metricRefresh.cancel();listController?.abort();queueMicrotask(()=>{if(!$('live-view').hidden)fromHash();});});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){metricRefresh.cancel();listController?.abort();}});
  refreshCoordinator.add('diagnostics',async({signal})=>{signal.addEventListener('abort',()=>{metricRefresh.cancel();listController?.abort();},{once:true});await Promise.all([metrics(),load()]);},liveDiagnosticsVisible);
  refreshCoordinator.tick();fromHash();
}
const tasks={lookup:'查询业务数据',compare:'采购比价',order:'采购下单',chat:'日常问答',follow_up:'继续审批',other:'其他任务',unknown:'未标记任务'};
const costReasons={no_samples:'缺少对照样本',missing_prices:'计价不完整',different_basis:'计价口径不同',zero_baseline:'上期均价为零',incomplete_history:'有费用记录缺失，暂不比较'};
function amount(currency,value) {
  if(typeof currency!=='string' || !currency.trim() || !Number.isFinite(value) || value<0)return '—';
  if(value>0 && value<1e-8)return currency+' <0.00000001';
  return currency+' '+value.toLocaleString('zh-CN',{maximumFractionDigits:8,minimumFractionDigits:2});
}
function countOrUnknown(value){
  return Number.isSafeInteger(value) && value>=0 ? value : '—';
}
export function emptyCostWindows(total){
  return total?.reason !== 'incomplete_history' &&
    [total?.current,total?.previous].every(period=>period?.requests===0 && period.noCalls===0);
}
export function costMetrics(period) {
  const subtotals=period?.subtotals;
  const totals=subtotals && typeof subtotals==='object' && !Array.isArray(subtotals)
    ? Object.entries(subtotals).map(([unit,value])=>amount(unit,value)) : [];
  const requests=countOrUnknown(period?.requests);
  const priced=countOrUnknown(period?.priced);
  const valid=typeof requests==='number' && requests>0 && typeof priced==='number' && priced<=requests;
  return {
    total:totals.join(' / ') || '—',
    average:amount(period?.currency,period?.average),
    billed:priced+'/'+requests,
    coverage:valid?(priced/requests*100).toFixed(1)+'%':'—',
    calls:countOrUnknown(period?.calls),
  };
}
export function savingsLabel(row) {
  const rate=row?.savingRate,reason=row?.reason;
  if(reason || !Number.isFinite(rate)){
    const known=typeof reason==='string' && Object.hasOwn(costReasons,reason);
    return {label:'—',note:known?costReasons[reason]:'不可比'};
  }
  if(Math.abs(rate)<1e-10)return {label:'持平',note:'与上期相比'};
  const percent=Math.abs(rate)*100;
  return {label:(rate>0?'节省 ':'增加 ')+(percent<.1?'<0.1':percent.toFixed(1))+'%',
    tone:rate>0?'cost-down':'cost-up',note:'与上期相比'};
}
function costName(dimension,name) {
  if(dimension==='model')return name==='unknown'?'未识别模型':name;
  const labels=dimension==='task'?tasks:routes;
  return Object.hasOwn(labels,name)?labels[name]:'未分类';
}
export function costQuery(model, data) {
  return '?' + new URLSearchParams({model, start:data.boundary, end:data.until, all_users:String(data.allUsers)});
}

function renderCostTable(rows,dimension,inspect) {
  const table=node('table');
  const headers=[{model:'模型',task:'任务类型',route:'执行路径'}[dimension],'已计价 / 请求数','估算小计','单次均价','均价变化'];
  // Keep native table relationships when narrow screens use a grid for the rows.
  table.setAttribute('role','table');
  table.setAttribute('aria-label','按'+headers[0]+'对比费用');
  const head=table.createTHead();
  head.setAttribute('role','rowgroup');
  const top=head.insertRow();
  top.setAttribute('role','row');
  headers.forEach((label,index)=>{
    const column=node('th',label);
    column.id='cost-column-'+index;
    column.scope='col';
    column.setAttribute('role','columnheader');
    top.append(column);
  });
  const body=table.createTBody();
  body.setAttribute('role','rowgroup');
  for(const [rowIndex,row] of rows.entries()){
    const tr=body.insertRow();
    tr.setAttribute('role','row');
    const heading=node('th',costName(dimension,row.name));
    if (dimension === 'model' && row.current?.priced > 0) {
      const button = node('button', heading.textContent + ' ↗', 'cost-model-link');
      button.type = 'button';
      button.title = '按费用查看本期请求和调用链';
      button.onclick = () => inspect(row.name);
      heading.replaceChildren(button);
    }
    heading.id='cost-row-'+rowIndex;
    heading.scope='row';
    heading.setAttribute('role','rowheader');
    tr.append(heading);
    const a=costMetrics(row.current),b=costMetrics(row.previous),delta=savingsLabel(row);
    const cells=[
      [a.billed+' · '+a.calls+' 次调用','上期 '+b.billed+' · '+b.calls+' 次调用'],
      [a.total,'上期 '+b.total],[a.average,'上期 '+b.average],[delta.label,delta.note,delta.tone]
    ];
    cells.forEach(([value,note,tone],index)=>{
      const cell=node('td',null,tone);
      cell.setAttribute('role','cell');
      cell.headers=heading.id+' '+top.cells[index+1].id;
      const label=node('span',headers[index+1],'cost-cell-label');
      label.setAttribute('aria-hidden','true');
      cell.append(label,value,node('small',note));
      tr.append(cell);
    });
  }
  return table;
}

function orderDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds > 0 && seconds < 0.1) return '<0.1 秒';
  if (seconds < 59.95) return Number(seconds.toFixed(1)) + ' 秒';
  const rounded = Math.round(seconds);
  if (rounded < 3600) return Math.floor(rounded / 60) + ' 分' + (rounded % 60 ? ' ' + rounded % 60 + ' 秒' : '');
  return Number((seconds / 3600).toFixed(1)) + ' 小时';
}

export function businessMetrics(data) {
  const rate = (value, count) => count > 0 && Number.isFinite(value) && value >= 0 && value <= 1
    ? (value * 100).toFixed(1) + '%' : '—';
  const {decisions, orders, recommendations, adopted, interventions, modelCosts: costs} = data;
  const metrics = [
    ['比价转化率', rate(data.orderRate, decisions),
      decisions ? orders + ' 单 / ' + decisions + ' 次比价' : '暂无比价决策'],
    ['平均下单用时', orders > 0 ? orderDuration(data.meanOrderSeconds) : '—',
      orders ? '已建单 ' + orders + ' 笔' : '暂无已确认订单'],
    ['推荐采纳率', rate(data.adoptionRate, recommendations),
      recommendations ? adopted + ' 单 / ' + recommendations + ' 次推荐' : '暂无可用推荐'],
    ['人工介入率', rate(data.interventionRate, decisions),
      decisions ? interventions + ' 次 / ' + decisions + ' 次比价' : '暂无比价决策'],
  ];
  const totals = Object.entries(costs.knownCosts).map(([currency, value]) => amount(currency, value));
  const warnings = [];
  if (data.unverifiable > 0) warnings.push(data.unverifiable + ' 笔建单缺少物料证据，暂未计入采纳。');
  if (costs.state === 'incomplete') {
    if (costs.pendingUsage) warnings.push('部分用量等待核对。');
    if (costs.missingRecords > 0) warnings.push('缺少 ' + costs.missingRecords + ' 条计价记录。');
    warnings.push('费用只列已知小计，未完整计价或涉及多种币种。');
  }
  const cost = costs.state === 'no_calls' ? '未调用模型' : costs.state === 'no_requests' ? '暂无已完成请求'
    : totals.join(' / ') || '费用未知';
  const note = '同期 ' + costs.completedRequests + ' 条请求 · ' + costs.fullyPriced + ' 条完整计价 · '
    + costs.withoutModel + ' 条未调用模型';
  return {metrics, cost, note, warnings};
}

const timingHeader = '匿名任务编号,任务类型,完成方式,完成时间,用时秒';

export function timingTemplate() {
  const rows = [timingHeader];
  for (let i = 0; i < 10; i++) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const id = Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') +
      b.toString(16).padStart(2, '0')).join('');
    rows.push(id + ',,纯人工,,', id + ',,助手辅助,,');
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}

export function parseTimings(text) {
  const [header, ...lines] = text.trim().split(/\r?\n/);
  if (header !== timingHeader) throw new Error('表头不匹配，请使用下载的 UTF-8 CSV 模板。');
  const rows = [];
  const types = new Map([['比价', 'quote'], ['下单', 'order'], ['复核', 'review']]);
  const methods = new Map([['纯人工', 'manual'], ['助手辅助', 'assisted']]);
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const fields = line.split(',').map(v => v.trim());
    const [taskKey, type, mode, stamp, seconds] = fields;
    const operation = types.get(type), method = methods.get(mode);
    if (fields.length === 5 && !type && !stamp && !seconds && method) continue;
    const fail = () => { throw new Error('第 ' + (i + 2) + ' 行格式有误，请检查匿名编号、任务类型、方式、时间和秒数。'); };
    if (fields.length !== 5 || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(taskKey)
        || !operation || !method || !/^[1-9]\d{0,4}$/.test(seconds) || Number(seconds) > 86400
        || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(stamp)) fail();
    const iso = stamp.replace(' ', 'T');
    const measuredAt = iso + '+08:00';
    if (!Number.isFinite(Date.parse(measuredAt)) || Date.parse(measuredAt) > Date.now()
        || new Date(iso + 'Z').toISOString().slice(0, 19) !== iso) fail();
    rows.push({taskKey, operation, method, measuredAt, seconds: Number(seconds)});
  }
  if (!rows.length || rows.length > 200) throw new Error('请填写 1 至 200 条实测记录。');
  return {source: 'measured', rows};
}

export function comparisonText(comparison) {
  const {pairs, unpaired, manualSeconds, assistedSeconds, savedSeconds, savedRatio} = comparison || {};
  if (!pairs || ![manualSeconds, assistedSeconds, savedSeconds, savedRatio].every(Number.isFinite)) {
    return {detail: unpaired ? unpaired + ' 条记录还缺少同任务对照，暂不计算用时变化。'
      : '所选时段没有配对实测记录。导入同一任务的两种用时后，即可对照。'};
  }
  const change = savedSeconds > 0 ? '少用' : '多用';
  return {
    title: savedSeconds === 0 ? '两种方式总用时相同'
      : '助手辅助共' + change + ' ' + orderDuration(Math.abs(savedSeconds)) + '（' + (Math.abs(savedRatio) * 100).toFixed(1) + '%）',
    detail: '来自导入的 ' + pairs + ' 组同任务实测' + (unpaired ? ' · ' + unpaired + ' 条未配对，未计入' : '') + ' · 仅代表本次样本',
    bars: [['纯人工', manualSeconds], ['助手辅助', assistedSeconds]],
  };
}

function displayComparison(target, data) {
  const summary = comparisonText(data);
  target.replaceChildren();
  if (summary.title) {
    const title = node('strong', summary.title);
    title.toggleAttribute('data-slower', data.savedSeconds < 0);
    target.append(title);
    for (const [label, seconds] of summary.bars) {
      const line = node('div', '', 'timing-bar'), track = node('i'), bar = node('b');
      bar.style.width = (seconds / Math.max(data.manualSeconds, data.assistedSeconds) * 100) + '%';
      track.setAttribute('aria-hidden', 'true');
      track.append(bar);
      line.append(node('span', label), track, node('span', orderDuration(seconds)));
      target.append(line);
    }
  }
  target.append(node('span', summary.detail));
}

function bindTimingImport($, refresh) {
  const form = $('timing-form'), input = $('timing-file'), button = $('timing-open');
  const notice = $('timing-notice'), submit = $('timing-submit');
  const feedback = (message, error = false) => {
    notice.textContent = message;
    notice.toggleAttribute('data-error', error);
  };
  button.onclick = () => {
    form.hidden = !form.hidden;
    button.setAttribute('aria-expanded', String(!form.hidden));
    feedback('');
  };
  $('timing-template').onclick = () => {
    const url = URL.createObjectURL(new Blob([timingTemplate()], {type: 'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = '采购用时对照.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  input.onchange = () => {
    $('timing-confirm').checked = false;
    $('timing-selected').textContent = input.files[0] ? '已选择文件' : '限 200 条，64 KB 以内';
    feedback('');
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    feedback('正在核对记录…');
    try {
      const file = input.files[0];
      if (!file || file.size > 65536) throw new Error('请选择 64 KB 以内的 CSV 文件。');
      const batch = parseTimings(await file.text());
      const response = await fetch('/api/diagnostics/business-value/import', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000),
        headers: {'Content-Type': 'application/json', 'X-Requested-With': 'DeepAgent'},
        body: JSON.stringify(batch),
      });
      if (!response.ok) {
        throw new Error(({401: '登录已过期，请重新登录。', 403: '当前账号没有实测导入权限。',
          409: '同一任务已有不同记录，整批未导入。请核对匿名编号和完成方式。',
          422: '数据格式有误，请核对时间和用时。'})[response.status] || '导入未确认，请刷新后核对。');
      }
      const data = await response.json();
      form.reset();
      form.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      $('timing-selected').textContent = '限 200 条，64 KB 以内';
      feedback('新增 ' + data.inserted + ' 条，已存在 ' + data.duplicates + ' 条。按记录完成时间统计。');
      refresh();
    } catch (error) {
      feedback(error.name === 'Error' ? error.message : '导入结果未确认，请刷新后核对。重复导入不会重复计数。', true);
    } finally {
      submit.disabled = false;
    }
  };
}

function bootBusinessValue() {
  const $ = id => document.getElementById(id);
  const results = $('value-results');
  if (!results) return;
  function clear(text) {
    results.hidden = true;
    $('value-period').textContent = '';
    $('value-status').textContent = text;
    $('value-metrics').replaceChildren();
    $('value-spend').replaceChildren();
    $('timing-summary').replaceChildren();
    $('timing-notice').textContent = '';
    $('value-warning').textContent = '';
  }
  const latest = latestRefresh(async ({signal, current}) => {
    const params = new URLSearchParams({hours: $('value-hours').value, all_users: $('value-scope').value});
    try {
      const data = await api('?' + params, signal, 'business-value');
      if (!current()) return;
      const {metrics, cost, note, warnings} = businessMetrics(data);
      $('value-metrics').replaceChildren(...metrics.map(([label, value, detail]) => {
        const item = node('article');
        item.append(node('span', label), node('strong', value), node('small', detail));
        return item;
      }));
      $('value-spend').replaceChildren(node('span', '模型费用估算'), node('strong', cost), node('small', note));
      const shortTime = stamp => evaluationTime(stamp).slice(5);
      $('value-period').textContent = '北京时间 ' + shortTime(data.since) + ' 至 ' + shortTime(data.until);
      $('value-status').textContent = '';
      $('value-warning').textContent = warnings.join(' ');
      displayComparison($('timing-summary'), data.timingComparison);
      $('timing-open').hidden = !data.canImportTimings || data.allUsers;
      if ($('timing-open').hidden) {
        $('timing-form').hidden = true;
        $('timing-open').setAttribute('aria-expanded', 'false');
      }
      results.hidden = false;
    } catch (error) {
      if (current()) clear(error.name === 'Error' ? error.message : '暂时无法读取采购成效，请稍后刷新。');
    }
  });
  bindTimingImport($, () => latest.run());
  $('value-scope').onchange = $('value-hours').onchange = $('value-refresh').onclick = () => {
    clear('正在读取采购记录…');
    latest.run();
  };
  refreshCoordinator.add('business-value', ({signal}) => {
    signal.addEventListener('abort', () => latest.cancel(), {once: true});
    return latest.run();
  }, liveDiagnosticsVisible, 60000);
}

function bootCosts(){
  const $=id=>document.getElementById(id);
  if(!$('cost-results'))return;
  let data,dimension='model';
  const buttons=document.querySelectorAll('[data-cost]');
  const dimensions={
    model:{empty:'此时段未记录模型调用。',detail:'同一请求使用多个模型时分别计入各模型，行数不相加。'},
    task:{empty:'此时段未记录任务类型。',detail:'按问题和处理方式归类，历史记录可能未标记。'},
    route:{empty:'此时段未记录执行路径。',detail:'按实际处理方式归类。'},
  };
  let detailTicket = 0;
  const panel = $('cost-drilldown');
  function resetDetails() {
    ++detailTicket;
    panel.hidden = true;
    panel.replaceChildren();
  }
  async function inspect(model) {
    const ticket = ++detailTicket;
    panel.hidden = false;
    panel.replaceChildren(node('p','正在读取高成本请求…'));
    panel.scrollIntoView({block:'nearest'});
    try {
      const result = await api(costQuery(model,data), AbortSignal.timeout(15000), 'costs');
      if(ticket !== detailTicket) return;
      const close = node('button','收起','wb-secondary');
      close.type = 'button';
      close.onclick = resetDetails;
      panel.replaceChildren(node('strong',model+' · 本期高成本请求'), close,
        node('p','仅列出仍有明细的请求，每种币种最多 10 条，仅计该模型费用。未完整计价 '+result.excluded+' 条。','diagnostic-note'));
      if(!result.items.length) panel.append(node('p','当前范围内没有完整计价的请求。'));
      for(const item of result.items){
        const row = node('button',null,'cost-request');
        row.type = 'button';
        row.append(node('strong',amount(item.currency,item.amount)),
          node('span',evaluationTime(item.createdAt,'second')+' · '+(routes[item.route]||item.route)+' · '+item.calls+' 次调用'),
          node('span',item.requestId.slice(0,8)+' · 查看调用链 →'));
        row.onclick = () => window.dispatchEvent(new CustomEvent('cost-request-selected',{detail:item.requestId}));
        panel.append(row);
      }
    } catch(error) {
      if(ticket===detailTicket) panel.replaceChildren(node('p',error.message||'请求暂时不可用','wb-error'));
    }
  }
  function group(){
    resetDetails();
    for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.cost===dimension));
    if(!data)return;
    const {empty,detail}=dimensions[dimension];
    const source=data.groups?.[dimension];
    const rows=Array.isArray(source)?source.filter(row=>typeof row?.name==='string'):[];
    const hint=Array.isArray(source) && !source.length ? empty : '这个分组的数据暂时无法读取。';
    $('cost-groups').replaceChildren(rows.length?renderCostTable(rows,dimension,inspect):node('p',hint));
    const current=countOrUnknown(data.total?.current?.noCalls);
    const previous=countOrUnknown(data.total?.previous?.noCalls);
    $('cost-note').textContent=detail+'成功和失败请求的费用单独保存，清理明细不影响汇总。按调用时单价估算，分币种统计完整计价的请求。未调用模型的请求另计，本期 '+current+' 条，上期 '+previous+' 条。';
  }
  function render(){
    const {current,previous}=data.total??{};
    const a=costMetrics(current),b=costMetrics(previous),delta=savingsLabel(data.total);
    const time=stamp=>Number.isFinite(Date.parse(stamp))
      ? new Date(stamp).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}) : '—';
    const hours=countOrUnknown(data.hours);
    $('cost-period').textContent=(data.allUsers?'全部账号':'我的请求')+' · '+time(data.boundary)+' 至 '+time(data.until)+' · 对比此前 '+hours+' 小时';
    if(emptyCostWindows(data.total)){
      $('cost-summary').replaceChildren();
      $('cost-groups').replaceChildren();
      $('cost-note').textContent='';
      $('cost-status').textContent='两个时段均无已完成的请求记录。';
      $('cost-results').hidden=true;
      return;
    }
    const metrics=[['估算小计',a.total,'上期 '+b.total],['单次均价',a.average,'上期 '+b.average],
      ['均价变化',delta.label,delta.note,delta.tone],['计价覆盖率',a.coverage,'已计价 '+a.billed+' · 上期 '+b.coverage]];
    $('cost-summary').replaceChildren(...metrics.map(([label,value,note,tone])=>{
      const card=node('article',label);
      card.append(node('strong',value,tone),node('small',note));
      return card;
    }));
    group();
    $('cost-status').textContent=data.incomplete ? '时段内有费用记录缺失，仅显示已记录部分，暂停全部环比。' : '';
    $('cost-results').hidden=false;
  }
  const latest=latestRefresh(async({signal,current})=>{
    const params=new URLSearchParams({hours:$('cost-hours').value,all_users:$('cost-scope').value});
    try {
      const result=await api('?'+params,signal,'costs');
      if(!current())return;
      data=result;
      render();
    }catch(error){
      if(!current())return;
      clear(error.name==='Error'?error.message:'成本数据暂时无法读取，请稍后刷新。');
    }
  });
  function clear(message){
    resetDetails();
    data=null;
    $('cost-results').hidden=true;
    $('cost-period').textContent='';
    $('cost-summary').replaceChildren();
    $('cost-groups').replaceChildren();
    $('cost-note').textContent='';
    $('cost-status').textContent=message;
  }
  for(const button of buttons)button.onclick=()=>{
    if(!Object.hasOwn(dimensions,button.dataset.cost))return;
    dimension=button.dataset.cost;
    group();
  };
  $('cost-hours').onchange=$('cost-scope').onchange=$('cost-refresh').onclick=()=>{
    clear('正在读取成本记录…');
    latest.run();
  };
  refreshCoordinator.add('costs',({signal})=>{
    signal.addEventListener('abort',()=>latest.cancel(),{once:true});
    return latest.run();
  },liveDiagnosticsVisible,60000);
}
const budgetLabels = {normal:'正常',warning:'接近上限',exceeded:'已达上限',unknown:'数据不全'};
const budgetTarget = r => r.dimension === 'user' ? '全部请求' : r.dimension === 'task' ?
  (tasks[r.target] || r.target) : r.target;

export function budgetNotices(data, seen) {
  const notices = [];
  for (const rule of data.rules) {
    if (!['warning','exceeded'].includes(rule.state)) continue;
    const key = JSON.stringify([data.owner,data.day,rule.dimension,rule.target,rule.unit,rule.limit,rule.state]);
    if (seen.has(key)) continue;
    seen.add(key);
    notices.push(budgetTarget(rule)+' · '+rule.unit+' '+budgetLabels[rule.state]);
  }
  return notices;
}

function bootBudgets() {
  const $ = id => document.getElementById(id);
  const form = $('budget-form'), scope = $('budget-scope'), list = $('budget-list');
  const unit = $('budget-unit'), limit = $('budget-limit'), notice = $('budget-notice');
  const seen = new Set();
  let saving = false;
  function configure() {
    $('budget-model-field').hidden = scope.value !== 'model';
    $('budget-model').required = scope.value === 'model';
    $('budget-task-field').hidden = scope.value !== 'task';
    limit.min = limit.step = unit.value === 'tokens' ? '1' : '0.00000001';
  }
  function toggle(open, editing=false) {
    for (const field of [scope,unit,$('budget-model'),$('budget-task')]) field.disabled = editing;
    if (open && !editing) {
      form.reset();
      configure();
    }
    form.querySelector('[type=submit]').textContent = editing ? '更新上限' : '保存预算';
    form.hidden = !open;
    $('budget-toggle').setAttribute('aria-expanded',String(open));
    $('budget-toggle').textContent = open ? '收起设置' : '设置预算';
  }
  for (const [value,label] of Object.entries(tasks)) $('budget-task').add(new Option(label,value));
  scope.onchange = unit.onchange = configure;
  $('budget-toggle').onclick = () => toggle(form.hidden);
  function render(data) {
    $('budget-day').textContent = data.day+' · '+data.owner+' · 每分钟更新';
    const alerts = budgetNotices(data, seen);
    if (alerts.length) notice.textContent = alerts.join('，');
    else if (!saving) notice.textContent = '';
    list.replaceChildren();
    if (!data.rules.length) list.append(node('p','尚未设置预算，可按账号、模型或任务添加上限。'));
    for (const rule of data.rules) {
      const row = node('article');
      row.dataset.state = rule.state;
      const progress = document.createElement('progress');
      progress.max = rule.limit;
      progress.value = Math.min(rule.limit,rule.used);
      progress.setAttribute('aria-label',budgetTarget(rule)+' 预算进度');
      const value = rule.incomplete ? (rule.used ? '至少 '+rule.used : '未完整计量') : String(rule.used);
      const badge = node('strong',budgetLabels[rule.state]+(rule.incomplete && rule.state !== 'unknown' ? ' · 计量不全':''));
      const edit = node('button','修改','wb-secondary'), remove = node('button','删除','wb-secondary');
      edit.type = remove.type = 'button';
      edit.onclick = () => {
        scope.value=rule.dimension; unit.value=rule.unit; limit.value=rule.limit;
        if(rule.dimension==='model') $('budget-model').value=rule.target;
        if(rule.dimension==='task') $('budget-task').value=rule.target;
        configure(); toggle(true,true); limit.focus();
      };
      remove.onclick = () => {
        if (window.confirm('取消这条每日预算提醒？')) save(rule,null);
      };
      row.append(node('b',budgetTarget(rule)),node('span',value+' / '+rule.limit+' '+rule.unit),
        progress,badge,edit,remove);
      list.append(row);
    }
  }
  const latest = latestRefresh(async ({signal,current}) => {
    if (saving) return;
    try {
      const data = await api('',signal,'budgets');
      if (current()) render(data);
    } catch (error) {
      if (current()) { list.replaceChildren(); $('budget-day').textContent=''; toggle(false); notice.textContent=error.message; }
    }
  });
  async function save(rule, next) {
    if (saving) return;
    saving = true;
    $('budget-toggle').disabled = true;
    form.inert = list.inert = true;
    latest.cancel();
    const {dimension,target,unit} = rule;
    notice.textContent = '正在保存…';
    try {
      const response = await fetch('/api/diagnostics/budgets',{method:'PUT',credentials:'same-origin',
        headers:{'Content-Type':'application/json','X-Requested-With':'DeepAgent'},
        signal:AbortSignal.timeout(15000),body:JSON.stringify({dimension,target,unit,limit:next})});
      if (!response.ok) throw new Error(response.status===422 ? '请检查名称、计量单位和上限。':'保存失败，请刷新并检查登录状态。');
      render(await response.json());
      notice.textContent = next===null ? '已删除提醒' : '预算已保存';
      toggle(false);
    } catch(error) { notice.textContent = error.message; }
    finally {
      saving = false;
      $('budget-toggle').disabled = false;
      form.inert = list.inert = false;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const target = scope.value==='model' ? $('budget-model').value.trim() :
      scope.value==='task' ? $('budget-task').value : '';
    save({dimension:scope.value,target,unit:unit.value},limit.value);
  };
  $('cost-refresh').addEventListener('click',()=>latest.run());
  refreshCoordinator.add('budgets',({signal})=>{
    signal.addEventListener('abort',()=>latest.cancel(),{once:true});
    return latest.run();
  },liveDiagnosticsVisible,60000);
}
if(typeof document!=='undefined'){bootBusinessValue();bootCosts();bootBudgets();bootDiagnostics();}

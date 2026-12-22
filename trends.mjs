import {readFetch} from './read-fetch.mjs';
import {latestRefresh} from './refresh.mjs';

const byId = id => document.getElementById(id);
const modes = {'rule-contract':'采购规则', 'workflow-safety':'审批模拟', 'prompt-candidate':'发布评测', experiment:'真实调用'};
const metricNames = {pass:'样本通过率', latency:'样本耗时 P95', cost:'主执行估算费用'};
const day = new Intl.DateTimeFormat('zh-CN', {month:'numeric',day:'numeric'});
const timestamp = new Intl.DateTimeFormat('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const amount = new Intl.NumberFormat('zh-CN', {maximumSignificantDigits:6});

function node(tag, text, className) {
  const element = document.createElement(tag);
  if(text)element.textContent = text;
  if(className)element.className = className;
  return element;
}

export function trendValue(point, metric) {
  const rated = point.ratedCount ?? point.sampleCount;
  if(metric==='pass')return rated>0?point.passedCount/rated:null;
  if(metric==='latency')return point.p95Ms;
  return point.cost?.value??null;
}

export function trendScales(points, metric) {
  const groups = [];
  for(const point of points) {
    const previous=groups.at(-1);
    const connects=metric==='cost'?point.costConnects:metric==='latency'?point.latencyConnects:true;
    const bothUnknown=previous&&trendValue(point,metric)==null&&trendValue(previous.at(-1),metric)==null;
    if(!previous||(!connects&&!bothUnknown))groups.push([]);
    groups.at(-1).push(point);
  }
  return groups;
}

function formatMetric(point, metric) {
  const value=trendValue(point,metric);
  if(value==null)return metric==='cost'?'费用未知':'样本不足';
  if(metric==='pass')return `${(100*value).toFixed(1)}%`;
  if(metric==='latency')return value<1000?`${value} ms`:`${(value/1000).toFixed(2)} 秒`;
  return `${amount.format(value)} ${point.cost.currency}`;
}

function metricChart(points, metric, openRun) {
  const values=points.map(point=>trendValue(point,metric)).filter(value=>value!=null);
  const maximum=metric==='pass'?1:Math.max(0,...values);
  const chart=node('div','','trend-chart');
  chart.setAttribute('aria-label',metricNames[metric]+'，按运行时间排列');
  const plot=node('div','','trend-plot');
  plot.style.setProperty('--point-count',String(points.length));
  const line=document.createElementNS('http://www.w3.org/2000/svg','svg');
  line.setAttribute('viewBox',`0 0 ${points.length*100} 50`);
  line.setAttribute('preserveAspectRatio','none');
  line.setAttribute('aria-hidden','true');
  const coordinates=[];
  for(const [index,point] of points.entries()) {
    const date=new Date(point.createdAt);
    const value=trendValue(point,metric);
    const button=node('button','','trend-point');
    button.type='button';
    button.title=`${timestamp.format(date)} · ${point.passedCount}/${point.ratedCount ?? point.sampleCount} 通过${point.pendingCount ? ` · ${point.pendingCount} 待复核` : ''} · ${point.variant.promptVersion||point.variant.codeRevision?.slice(0,8)||'查看报告'}`;
    button.setAttribute('aria-label',button.title+' · '+formatMetric(point,metric)+' · 打开报告');
    button.onclick=()=>openRun(point.runId);
    const track=node('span','','trend-track');
    const marker=node('span','',value==null?'trend-gap':'trend-marker');
    if(value!=null){
      const fraction=maximum>0?value/maximum:0;
      coordinates.push(`${index*100+50},${46-42*fraction}`);
      marker.style.top=`${92-84*fraction}%`;
    }
    track.append(marker);
    button.append(node('strong',formatMetric(point,metric)),track,node('small',day.format(date)));
    plot.append(button);
  }
  if(coordinates.length>1){
    const path=document.createElementNS('http://www.w3.org/2000/svg','polyline');
    path.setAttribute('points',coordinates.join(' '));
    path.setAttribute('vector-effect','non-scaling-stroke');
    line.append(path);
  }
  plot.prepend(line);
  chart.append(plot);
  return chart;
}

export function failureGroups(segment) {
  return [
    {type:'answer', label:'回答多次未通过', items:segment.repeatedFailures},
    {type:'execution', label:'多次执行异常', items:segment.repeatedExecutionErrors},
  ].filter(group => group.items?.length);
}

function render(data, metric, openRun) {
  const host=byId('trend-series');
  host.replaceChildren();
  for(const segment of data.series) {
    const first=segment.points[0];
    if(!first)continue;
    const group=node('section','','trend-segment');
    group.append(node('h3',first.suiteTitle));
    group.append(node('p',`套件 v${first.suiteVersion} · ${modes[first.executionMode]||first.executionMode} · ${segment.points.length} 次运行`,'diagnostic-note'));
    if(segment.breakReasons.length)group.append(node('p',segment.breakReasons.join('、')+'，从这里单独展示。','trend-boundary'));
    const scales=trendScales(segment.points,metric);
    for(const [index,points] of scales.entries()) {
      if(index>0)group.append(node('p',metric==='cost'?'费用覆盖或计价口径变化':'样本耗时覆盖变化','trend-boundary'));
      group.append(metricChart(points,metric,openRun));
    }
    for (const {label, items} of failureGroups(segment)) {
      const details = items.map(item => `${item.scenarioId}（${item.failedRuns} 次运行）`).join('、');
      group.append(node('p', label + ' · ' + details, 'diagnostic-note trend-failures'));
    }
    host.append(group);
  }
}

export function bootTrends() {
  const panel=byId('evaluation-trend');
  if(!panel)return;
  const status=byId('trend-status'),suite=byId('trend-suite'),metric=byId('trend-metric'),limit=byId('trend-limit');
  const active=()=>panel.open&&location.hash.split('?')[0]==='#evaluations'&&!document.hidden;
  const suiteTitles=new Map();
  let data=null;
  const openRun=runId=>{
    window.dispatchEvent(new CustomEvent('evaluation-open-run',{detail:{runId}}));
    byId('quality-run-select').scrollIntoView({behavior:'smooth',block:'center'});
  };
  const update=()=>{
    if(data)render(data,metric.value,openRun);
  };
  const reads=latestRefresh(async({signal,current},selectedSuite,selectedLimit)=>{
    status.textContent='正在读取已完成报告…';byId('trend-series').replaceChildren();data=null;
    try{
      const query=new URLSearchParams({limit:selectedLimit});
      if(selectedSuite)query.set('suite_id',selectedSuite);
      const response=await readFetch('/api/evaluations/trends?'+query,{
        credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),
      });
      if(!current()||!active())return;
      if(response.status===401)throw new Error('请先登录采购助手。');
      if(response.status===403)throw new Error('当前账号没有评测查看权限。');
      if(response.status===404)throw new Error('助手版本尚未提供评测趋势。');
      const next=await response.json();
      if(!current()||!active())return;
      if(!response.ok)throw new Error(typeof next.detail==='string'?next.detail:'趋势暂时不可用。');
      for(const item of next.suites)suiteTitles.set(item.suiteId,item.title);
      const options=[suite.options[0]];
      for(const [id,title] of suiteTitles) {
        const option=node('option',title);option.value=id;options.push(option);
      }
      suite.replaceChildren(...options);suite.value=selectedSuite;
      data=next;update();
      status.textContent=next.series.length===0?'这个范围内还没有已完成的评测。':
        `${next.hasMore?`展示最近 ${next.limit} 次已完成运行。 `:''}按时间排列，点击数据点可查看原报告。套件、测试数据、执行模式或样本变化时单独展示。`;
    }catch(error){
      if(current()&&active())status.textContent=error.name==='TimeoutError'?'趋势读取超时，请刷新重试。':error.message;
    }
  });
  const refresh=()=>active()?reads.run(suite.value,limit.value):reads.cancel();
  panel.addEventListener('toggle',refresh);
  suite.onchange=refresh;limit.onchange=refresh;metric.onchange=update;byId('trend-refresh').onclick=refresh;
  window.addEventListener('hashchange',refresh);
  document.addEventListener('visibilitychange',refresh);
}

if(typeof document!=='undefined')bootTrends();

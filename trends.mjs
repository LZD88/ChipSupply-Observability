import {evaluationTime, scenarioProgress} from './conclusions.mjs';
import {readFetch} from './read-fetch.mjs';
import {latestRefresh} from './refresh.mjs';

const byId = id => document.getElementById(id);
const modes = {'rule-contract':'采购规则', 'workflow-safety':'审批模拟', 'prompt-candidate':'发布评测', experiment:'真实调用'};
const metricNames = {pass:'样本通过率', latency:'样本耗时 P95', cost:'主执行估算费用'};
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

function configurationChanged(before, after) {
  const a = before.variant || {}, b = after.variant || {};
  return (a.providerId ?? null) !== (b.providerId ?? null) ||
    (a.modelConfigFingerprint ?? null) !== (b.modelConfigFingerprint ?? null);
}

function configurationLabel(variant) {
  const id = variant?.modelConfigFingerprint;
  return [variant?.providerId, id && '配置 '+id.slice(0,4)+'…'+id.slice(-4)].filter(Boolean).join(' · ');
}

export function trendScales(points, metric) {
  const groups = [];
  for(const point of points) {
    const previous=groups.at(-1);
    const prior=previous?.at(-1);
    const full=p=>p && (p.ratedCount ?? p.sampleCount)===p.sampleCount;
    const passLink=point.passConnects ?? (full(point) && full(prior));
    const connects=metric==='cost'?point.costConnects:metric==='latency'?point.latencyConnects:
      passLink && prior && trendValue(point,metric)!=null && trendValue(prior,metric)!=null;
    const bothUnknown=prior&&trendValue(point,metric)==null&&trendValue(prior,metric)==null;
    if(!previous || configurationChanged(prior,point) || (!connects && !bothUnknown))groups.push([]);
    groups.at(-1).push(point);
  }
  return groups;
}

export function ratedCoverage(point) {
  const rated = point.ratedCount ?? point.sampleCount;
  return point.sampleCount > 0 ? rated / point.sampleCount : null;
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
  const segments=metric==='pass'?trendScales(points,metric):[points];
  const coordinates=[];
  for(const [index,point] of points.entries()) {
    const value=trendValue(point,metric);
    const button=node('button','','trend-point');
    button.type='button';
    button.title=`${evaluationTime(point.createdAt)} · ${scenarioProgress(point)} · ${point.variant.promptVersion||String(point.variant.codeRevision ?? '').slice(0,8)||'查看报告'}`;
    const config = configurationLabel(point.variant);
    if (config) button.title+=' · '+config;
    button.onclick=()=>openRun(point.runId);
    const track=node('span','','trend-track');
    const marker=node('span','',value==null?'trend-gap':'trend-marker');
    if(value!=null){
      const fraction=maximum>0?value/maximum:0;
      coordinates[index]=`${index*100+50},${46-42*fraction}`;
      marker.style.top=`${92-84*fraction}%`;
    }
    track.append(marker);
    button.append(node('strong',formatMetric(point,metric)),track,node('small',evaluationTime(point.createdAt, 'day')));
    if(metric==='pass'){
      const coverage=ratedCoverage(point);
      const caption=coverage==null?'无样本':`有效 ${point.ratedCount??point.sampleCount}/${point.sampleCount}`;
      button.append(node('small',caption,'trend-coverage'));
      button.title+=' · '+caption+(coverage==null?'':`（${(coverage*100).toFixed(1)}%）`);
    }
    button.setAttribute('aria-label',button.title+' · '+formatMetric(point,metric)+' · 打开报告');
    plot.append(button);
  }
  let offset=0;
  for(const segment of segments){
    const pointsInSegment=coordinates.slice(offset,offset+segment.length).filter(Boolean);
    offset+=segment.length;
    if(pointsInSegment.length<2)continue;
    const path=document.createElementNS('http://www.w3.org/2000/svg','polyline');
    path.setAttribute('points',pointsInSegment.join(' '));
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

// A segment already has the same suite, environment and set of scenario/repetition keys.
function versionKey(point) {
  const v = point.variant || {};
  return JSON.stringify([v.modelId, v.providerId, v.modelConfigFingerprint,
    v.promptVersion, v.skillVariant, v.codeRevision]);
}

function eligible(point) {
  const count = point.ratedCount ?? point.sampleCount;
  return Number.isInteger(count) && count >= 5 && count === point.sampleCount &&
    point.sufficient !== false && !point.pendingCount && !point.executionErrorCount &&
    Number.isInteger(point.passedCount) && point.passedCount >= 0 && point.passedCount <= count &&
    Number.isFinite(point.p95Ms) && (point.variant?.modelId || point.variant?.promptVersion || point.variant?.codeRevision);
}

export function runSpread(points, point) {
  const matching = points.filter(p => versionKey(p) === versionKey(point));
  const rates = matching.filter(eligible).map(p => trendValue(p, 'pass'));
  return {total:matching.length, runs:rates.length,
    min:rates.length ? Math.min(...rates) : null, max:rates.length ? Math.max(...rates) : null};
}

export function rankVersions(points) {
  const latest = new Map();
  let priceGroup = 0;
  for (const point of points) {
    // A new model configuration breaks the line but can still share the same prices.
    if (!(point.priceConnects ?? point.costConnects)) priceGroup++;
    const key = versionKey(point);
    const prior = latest.get(key)?.point;
    if (prior && Date.parse(point.createdAt) < Date.parse(prior.createdAt)) continue;
    latest.set(key, {point, priceGroup});
  }
  const ready = [], excluded = [];
  for (const item of latest.values()) {
    const p = item.point;
    if (!eligible(p)) {
      excluded.push(p);
    } else ready.push(item);
  }
  const comparableCost = ready.length > 1 && ready.every(({point,priceGroup}) =>
    Number.isFinite(point.cost?.value) && point.cost?.currency &&
    priceGroup === ready[0].priceGroup && point.cost.currency === ready[0].point.cost.currency);
  const compare = (a,b) => trendValue(b,'pass') - trendValue(a,'pass') || a.p95Ms - b.p95Ms ||
    (comparableCost ? a.cost.value - b.cost.value : 0);
  const sorted = ready.map(r=>r.point).sort(compare);
  let rank = 0;
  const rows = sorted.map((point,i) => {
    if (!i || compare(sorted[i-1],point)) rank = i+1;
    return {rank,point};
  });
  return {rows,excluded,comparableCost};
}

function versionBoard(points, openRun) {
  const {rows,excluded,comparableCost} = rankVersions(points);
  const board = node('section','','version-board');
  board.append(node('h4','版本排行榜'));
  const note = rows.length < 2 ? '当前可比版本不足两个，暂不评出优胜版本。' :
    '先比通过率，再比 P95 耗时。' + (comparableCost ? '两项相同时，估算费用低的排在前面。' :
      '费用不全或计价口径不同，不参与排名。');
  board.append(node('p',note+' 每版取最近一次，至少 5 条有效样本才排名。点选版本查看报告。','diagnostic-note'));
  board.append(node('p','95% 置信区间按本次有效回答估算。重复评测可能相关，名次和区间不能证明线上提升。','diagnostic-note'));
  const pct = value => (value*100).toFixed(1)+'%';
  function entry(point, rank) {
    const b = node('button','','version-row');
    b.type = 'button';
    const v = point.variant || {};
    const name = [v.modelId,configurationLabel(v),v.promptVersion && '提示词 '+v.promptVersion,
      v.skillVariant,String(v.codeRevision ?? '').slice(0,8)].filter(Boolean).join(' · ') || '未记录版本';
    const info = node('span',name);
    info.append(node('small',evaluationTime(point.createdAt)+' · '+scenarioProgress(point)));
    const count = point.ratedCount ?? point.sampleCount;
    const interval = point.interval;
    if (Number.isFinite(interval?.low) && Number.isFinite(interval?.high)) {
      info.append(node('small','95% 置信区间 '+pct(interval.low)+' – '+pct(interval.high)));
    }
    if (count < 5) info.append(node('small','有效回答 '+count+' 条，样本不足'));
    const spread = runSpread(points, point);
    if (spread.runs > 1) {
      info.append(node('small',spread.runs+' / '+spread.total+' 次可比运行 · 通过率范围 '+
        pct(spread.min)+' – '+pct(spread.max)+' · 波动 '+((spread.max-spread.min)*100).toFixed(1)+' 个百分点'));
    } else info.append(node('small','可比运行不足两次，暂不能判断稳定性'));
    b.append(node('b',rank && rows.length > 1 ? String(rank) : '—'),info,
      node('span',rank ? '通过率 '+formatMetric(point,'pass') : '暂不排名 · '+formatMetric(point,'pass')),
      node('span','P95 '+formatMetric(point,'latency')),node('span',formatMetric(point,'cost')));
    b.onclick = () => openRun(point.runId);
    board.append(b);
  }
  for (const {point,rank} of rows) entry(point,rank);
  if (excluded.length) {
    board.append(node('p','下列版本样本不足、存在异常或待复核，或缺少关键数据，暂不排名。','diagnostic-note'));
    for (const point of excluded) entry(point,null);
  }
  return board;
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
    group.append(versionBoard(segment.points,openRun));
    if(metric==='pass')group.append(node('p','模型配置或有效样本变化、整轮没有判定时，折线断开。每个点下方显示有效数 / 总数。','diagnostic-note'));
    const scales=metric==='pass'?[segment.points]:trendScales(segment.points,metric);
    for(const [index,points] of scales.entries()) {
      if(index>0) {
        const reason = configurationChanged(scales[index-1].at(-1), points[0]) ? '模型配置变化' :
          metric==='cost' ? '费用覆盖或计价口径变化' : '样本耗时覆盖变化';
        group.append(node('p',reason,'trend-boundary'));
      }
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

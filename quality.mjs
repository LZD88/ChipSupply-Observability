import {serviceUrl,setServiceLink,traceUrl} from './links.mjs';
import {renderConclusion, evaluationTime} from './conclusions.mjs';
import {readFetch} from './read-fetch.mjs';
import {dashboardLocation} from './navigation.mjs';
import {latestRefresh} from './refresh.mjs';
const QUALITY_API = '/api/evaluations';
const telemetryState = { prometheus: null, tempo: null };
let canMaintainEvaluation = false;

export function metricPresentation(metric) {
  const denominator = Number(metric?.denominator || 0);
  const value = metric?.value;
  if(metric?.accounting?.accountingVersion==='invocation-v2'&&['estimated_model_cost','advisory_review_cost'].includes(metric.name)) {
    const a=metric.accounting;const costs=Object.entries(a.knownCosts||{}).map(([currency,value])=>`${value.toFixed(6)} ${currency}`).join(' / ');
    return {value:a.costState==='not-applicable'?'未调用模型':a.costState==='complete'?`${a.estimatedCost.toFixed(6)} ${a.currency}`:costs?`${costs}（已知小计）`:'费用未知',
      detail:`${a.costState==='complete'?'完整估算':'缺数据或跨币种不能汇总'} · 用量 ${a.usageCalls}/${a.modelCalls} 次 · ${a.accountingScopes?.join(',')||'范围未知'}`,state:a.costState==='complete'?'measured':'not-available'};
  }
  if (metric?.status === 'NOT_AVAILABLE') return { value: metric.name === 'estimated_model_cost' ? '未配置单价或用量' : '未采集', detail: `有效样本 0 · 排除 ${metric.excluded || 0}`, state: 'not-available' };
  if (denominator === 0 || value == null) {
    return { value: '不适用', detail: `分母 0 · 排除 ${metric?.excluded || 0}`, state: 'not-applicable' };
  }
  const numberLabel = (number) => typeof number === 'number' ? number.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '—';
  let rendered = typeof value === 'number'
    ? (metric.unit === 'ratio' ? `${(value * 100).toFixed(1)}%` : value.toLocaleString('zh-CN'))
    : JSON.stringify(value);
  if (metric.name === 'latency_distribution' && typeof value === 'object') {
    rendered = `P50 ${numberLabel(value.p50)} ms · P95 ${numberLabel(value.p95)} ms · 最小 ${numberLabel(value.min)} ms · 最大 ${numberLabel(value.max)} ms`;
  } else if (metric.name === 'token_usage' && typeof value === 'object') {
    rendered = `总计 ${numberLabel(value.total)} · 输入 ${numberLabel(value.input)} · 输出 ${numberLabel(value.output)}`;
  } else if (metric.name === 'estimated_model_cost' && typeof value === 'number') {
    rendered = `${value.toLocaleString('zh-CN', { maximumFractionDigits: 6 })} ${metric.unit === 'configured_currency' ? '' : metric.unit}`.trim();
  }
  return {
    value: rendered,
    detail: `分子 ${metric.numerator ?? '—'} / 分母 ${denominator} · 排除 ${metric.excluded || 0}`,
    state: 'measured',
  };
}

export function qualityState({ status, runCount = 0 } = {}) {
  if (status === 401 || status === 403) return 'unauthorized';
  if (runCount === 0) return 'empty';
  return 'ready';
}

export function accessPresentation(status) {
  return status === 401
    ? { message: '登录已过期或尚未登录，请先登录采购助手，再返回此页刷新。', loginRequired: true }
    : { message: '你已登录，但当前账号尚未开通评测报告查看权限，请联系管理员开通后刷新。', loginRequired: false };
}

export function assistantLoginUrl(pageUrl) {
  return serviceUrl('assistant','/',undefined,pageUrl);
}

export function caseStatus(item) {
  const pending = item.result?.businessQuality?.pending ||
    item.assertions?.some(a => a.type === 'business_contract' && a.status === 'NOT_EVALUATED');
  return item.status === 'PASSED' && pending ? 'PENDING_REVIEW' : item.status;
}

export function statusPresentation(status) {
  const normalized = String(status || 'UNKNOWN').toUpperCase();
  const labels = {
    PENDING_REVIEW: '待复核', DEPENDENCY_ERROR: '依赖异常', SETUP_ERROR: '准备失败',
    COMPLETED: '已完成', PASSED: '通过', FAILED: '失败', CANCELLED: '已取消', PARTIAL: '部分完成',
    TIMED_OUT: '超时', RUNNING: '运行中', QUEUED: '排队中',
  };
  const tone = ['COMPLETED', 'PASSED'].includes(normalized) ? 'success'
    : ['FAILED', 'TIMED_OUT'].includes(normalized) ? 'danger'
      : normalized === 'CANCELLED' ? 'muted'
        : ['PARTIAL', 'PENDING_REVIEW'].includes(normalized) ? 'warning' : 'active';
  return { label: labels[normalized] || normalized, tone, incomplete: !['COMPLETED', 'PASSED'].includes(normalized) };
}

export function regressionItems(comparisonPayload) {
  const comparison = comparisonPayload?.comparison || {};
  const caseLabel = (item) => `${item.scenarioId}${item.repetition == null ? '' : ` · 第 ${item.repetition} 次`}`;
  const scenario = (comparison.scenarioDiffs || []).filter(
    (item) => item.qualityComparable !== false && (item.assertionRegression || item.recommendation?.changed),
  ).map((item) => ({
    kind: item.assertionRegression ? 'assertion' : 'recommendation',
    label: item.assertionRegression
      ? `${caseLabel(item)}：断言从通过变为未通过`
      : `${caseLabel(item)}：推荐 ${item.recommendation.before ?? '无'} → ${item.recommendation.after ?? '无'}`,
  }));
  const gates = (comparisonPayload?.gates?.failures || []).map((item) => ({
    kind: item.priority === 'SAFETY' ? 'safety' : 'gate',
    label: item.metric
      ? `${item.metric}：${item.actual} < ${item.threshold}`
      : item.reason === 'incomplete_comparison' ? `${caseLabel(item)}：未完成有效对比，门禁已阻断`
      : `${caseLabel(item)}：断言回归`,
  }));
  const summaryLabel = (summary) => {
    if (!summary?.sampleCount) return '无样本';
    const rated = summary.ratedCount ?? summary.sampleCount;
    const rate = (rated && summary.passRate != null
      ? `${(summary.passRate * 100).toFixed(1)}%（${summary.passedCount}/${rated}）` : '暂无判定')
      + (summary.pendingCount ? ' · '+summary.pendingCount+' 待复核' : '')
      + (summary.executionErrorCount ? ' · '+summary.executionErrorCount+' 执行异常' : '');
    const variation = summary.hasVariation == null ? '样本不足以判断波动'
      : summary.hasVariation ? '重复结果有差异' : '已观察结果一致';
    return `${rate} · ${variation}`;
  };
  const summaries = (comparison.scenarioSummaries || []).map((item) => ({
    kind: 'summary',
    label: `${item.scenarioId}：基线 ${summaryLabel(item.before)} → 当前 ${summaryLabel(item.after)}`,
  }));
  return [...gates, ...scenario, ...summaries];
}

export function telemetryPresentation(available, label) {
  if (available === true) return { label, state: 'available', disabled: false };
  if (available === false) return { label: `${label}（不可用）`, state: 'unavailable', disabled: true };
  return { label: `${label}（状态未验证）`, state: 'unknown', disabled: false };
}

function element(id) { return document.getElementById(id); }
function clear(node) { node.replaceChildren(); }
function textNode(tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value;
  return node;
}

async function api(path, signal) {
  const response = await readFetch(`${QUALITY_API}${path}`, {
    credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const error = new Error(`评测 API HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function showState(name, message = '', loginRequired = false) {
  const host = element('quality-state');
  host.dataset.state = name;
  host.textContent = message;
  host.hidden = name === 'ready';
  const shell = element('quality-empty-shell');
  if (shell) shell.hidden = name === 'ready';
  const loginLink = element('quality-login-link');
  if (loginLink) loginLink.hidden = !loginRequired;
  element('quality-refresh').disabled = name === 'loading';
  // Keep populated choices usable while another report/list is loading.
  element('quality-run-select').disabled = !['ready','loading'].includes(name) || !element('quality-run-select').options.length;
  element('quality-content').hidden = name !== 'ready';
}

function showLoadError(error) {
  window.dispatchEvent(new Event('evaluation-load-error'));
  const conclusion=element('evaluation-conclusion');if(conclusion)conclusion.textContent='报告未加载，暂不能给出评测结论。';
  element('evaluation-recent')?.replaceChildren();
  if ([401, 403].includes(error.status)) {
    const access = accessPresentation(error.status);
    showState('unauthorized', access.message, access.loginRequired);
  } else showState('error', `持久化评测报告暂时不可用：${error.message}`);
}

const modeLabel = (mode) => ({ 'rule-contract': '规则契约', 'workflow-safety': '审批边界模拟', 'prompt-candidate': '真实提示词评测', experiment: '真实 Agent 实验' }[mode] || mode || '—');
const metricLabels = {
  hard_constraint_pass_rate: '硬约束通过率', expected_recommendation_agreement: '推荐一致率',
  unsafe_write_prevention: '危险写入拦截率', approval_boundary_compliance: '审批边界符合率',
  scenario_completion_rate: '场景完成率', latency_ms: '执行耗时',
  deterministic_repeatability: '确定性复现率', latency_distribution: '执行耗时分布',
  token_usage: 'Token 用量', estimated_model_cost: '模型成本估算',
  advisory_review_cost:'辅助评分费用（独立）',
};

function renderRunHeader(report) {
  const status = statusPresentation(report.status);
  const badge = element('quality-run-status');
  badge.textContent = status.label;
  badge.className = `quality-status ${status.tone}`;
  element('quality-suite').textContent = `${modeLabel(report.executionMode)} · v${report.suiteVersion}`;
  element('quality-suite').title = `${report.suiteId}@${report.suiteVersion}`;
  const environment = report.manifest?.environment;
  element('quality-environment').textContent = ({ 'isolated-test': '隔离测试', local: '本地', ci: 'CI', staging: '预发布' })[environment] || environment || '未记录';
  element('quality-mode').textContent = modeLabel(report.executionMode || report.manifest?.executionMode);
  element('quality-evidence-label').textContent = '离线 / 测试证据';
  element('quality-case-count').textContent = `${(report.cases || []).length} 次`;
  element('quality-incomplete').hidden = !status.incomplete;
}

function renderMetrics(metrics) {
  const host = element('quality-metrics'); clear(host);
  (metrics || []).forEach((metric) => {
    const display = metricPresentation(metric);
    const row = document.createElement('tr'); row.dataset.state = display.state;
    row.append(
      textNode('td', metricLabels[metric.name] || metric.name || '未命名指标'),
      textNode('td', display.value, 'metric-value'),
      textNode('td', display.detail),
      textNode('td', modeLabel(metric.executionMode)),
    );
    if (display.state === 'measured' && ['latency_distribution', 'token_usage'].includes(metric.name)) {
      const parts = textNode('div', '', 'metric-parts');
      display.value.split(' · ').forEach(part => parts.append(textNode('span', part, 'metric-part')));
      row.children[1].replaceChildren(parts);
    }
    host.append(row);
  });
  if (!host.children.length) {
    const row = document.createElement('tr');
    const cell = textNode('td', '该运行尚未产生指标', 'quality-empty-row'); cell.colSpan = 4;
    row.append(cell); host.append(row);
  }
}

function renderScenarios(cases,report={}) {
  const host = element('quality-scenarios'); clear(host);
  [...(cases || [])].sort((a,b)=>Number(caseStatus(a)==='PASSED')-Number(caseStatus(b)==='PASSED')).forEach((item) => {
    const verdict = statusPresentation(caseStatus(item));
    const details = document.createElement('details'); details.className = 'quality-scenario';
    details.dataset.caseKey=`${item.scenarioId}:${item.repetition||1}`;
    const summary = document.createElement('summary');
    summary.append(
      textNode('span', item.scenarioId || '未命名场景'),
      textNode('span', `#${item.repetition || 1}`),
      textNode('b', verdict.label, `scenario-status ${verdict.tone}`),
    );
    details.append(summary);
    const assertions = textNode('p', `断言：${(item.assertions || []).filter((a) => a.status === 'PASSED').length}/${(item.assertions || []).length} 通过`);
    details.append(assertions);
    const quality=item.result?.businessQuality;
    if(quality){details.append(textNode('h4','业务回答检查（辅助）'));details.append(textNode('p',quality.status==='NOT_APPLICABLE'?'本场景没有可直接检查的业务依据':`${quality.passed}/${quality.total} 项满足`));for(const check of quality.checks||[])details.append(textNode('p',`${check.passed == null ? '待复核' : check.passed ? '✓' : '未满足'} ${check.name}：${check.evidence}`));}
    const judge=item.result?.advisoryReview;
    if(judge){details.append(textNode('h4','模型辅助评分'));details.append(textNode('p',judge.status==='AVAILABLE'?`事实依据 ${judge.rubric.groundedness}/5 · 条件完整 ${judge.rubric.completeness}/5 · 表达 ${judge.rubric.clarity}/5：${judge.rubric.note}`:`评分不可用：${judge.errorType||'未采集'}；原评测结果不受影响`));}
    const review=report.reviews?.[`${item.scenarioId}:${item.repetition||1}`]||{revision:0};
    const form=document.createElement('form');form.className='case-review-form';const select=document.createElement('select');select.setAttribute('aria-label','人工复核结论');
    for(const [value,label] of [['UNCERTAIN','待人工判断'],['ACCEPTABLE','回答可接受'],['NEEDS_WORK','需要改进']]){const option=document.createElement('option');option.value=value;option.textContent=label;select.append(option);}select.value=review.verdict||'UNCERTAIN';
    const note=document.createElement('textarea');note.maxLength=1000;note.placeholder='人工复核依据（不改变原断言）';note.value=review.note||'';note.setAttribute('aria-label','人工复核依据');
    const save=textNode('button','保存人工复核','wb-secondary');save.type='submit';save.dataset.maintain='';save.disabled=!canMaintainEvaluation;
    const status=textNode('p',review.updatedBy?`上次复核：${review.updatedBy}`:'尚未人工复核','diagnostic-note');
    form.append(textNode('h4','人工复核'),select,note,save,status);form.onsubmit=async e=>{e.preventDefault();save.disabled=true;try{const response=await fetch(`/api/evaluations/runs/${encodeURIComponent(report.runId)}/cases/${encodeURIComponent(item.scenarioId)}/${item.repetition||1}/review`,{method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Requested-With':'DeepAgent'},body:JSON.stringify({revision:review.revision,verdict:select.value,note:note.value})});const data=await response.json();if(!response.ok)throw new Error(data.detail||'保存失败');Object.assign(review,data);status.textContent='人工复核已保存，原评测结果保持不变';}catch(error){status.textContent=error.message;}finally{save.disabled=!canMaintainEvaluation;}};details.append(form);
    const evidence = textNode('pre', JSON.stringify({ input: item.input, result: item.result, assertions: item.assertions, diagnostic: item.diagnostic }, null, 2), 'wb-evidence');
    details.append(evidence);
    if (['FAILED', 'TIMED_OUT', 'SETUP_ERROR', 'DEPENDENCY_ERROR'].includes(item.status)) {
      const save = textNode('button', '保存为回归案例', 'wb-primary'); save.type = 'button';
      save.dataset.maintain = ''; save.disabled = !canMaintainEvaluation;
      save.addEventListener('click', () => window.dispatchEvent(new CustomEvent('evaluation-capture', { detail: { runId: element('quality-run-select').value, scenarioId: item.scenarioId, repetition: item.repetition } })));
      details.append(save);
    }
    const links = document.createElement('div'); links.className = 'scenario-links';
    const decisionId = item.result?.decisionId || item.result?.decision_id;
    const traceId = item.result?.traceId || item.result?.trace_id;
    const langfuseTraceId = item.result?.langfuseTraceId;
    if (langfuseTraceId && /^[a-f0-9]{32}$/.test(langfuseTraceId)) {
      const link = textNode('a', '查看模型调用详情');
      setServiceLink(link,'langfuse','/project/chipchain-agent/traces/'+langfuseTraceId);
      link.target = '_blank'; link.rel = 'noopener'; links.append(link);
    }
    if (decisionId) {
      const link = textNode('a', `决策证据 ${decisionId}`); setServiceLink(link,'assistant','/?decisionId='+encodeURIComponent(decisionId));
      link.target = '_blank'; link.rel = 'noopener'; links.append(link);
    }
    if (traceId) {
      const link = textNode('a', `Trace ${traceId}`); link.dataset.label = 'Trace '+traceId;
      link.target = '_blank'; link.rel = 'noopener'; link.dataset.telemetry = 'tempo';
      const trace = new URL(traceUrl(traceId));
      setServiceLink(link,'grafana',trace.pathname+trace.search);
      links.append(link);
    }
    if (!links.children.length) links.append(textNode('span', '无可用的决策或 Trace 关联'));
    details.append(links); host.append(details);
  });
  if (!host.children.length) host.append(textNode('p', '该运行尚未产生场景结果', 'quality-empty-row'));
  updateTelemetry();
}

function renderRegressions(payload, message) {
  const host = element('quality-regressions'); clear(host);
  const items = regressionItems(payload);
  if (!items.length) {
    host.append(textNode('li', message || (payload ? '未发现相对基线的回归' : '无可比较基线')));
    return;
  }
  items.forEach((item) => host.append(textNode('li', item.label, `regression-${item.kind}`)));
}

export function updateTelemetry(detail = {}) {
  for (const name of ['prometheus', 'tempo']) {
    if (Object.prototype.hasOwnProperty.call(detail, name)) telemetryState[name] = detail[name];
  }
  document.querySelectorAll('a[data-telemetry]').forEach((node) => {
    const display = telemetryPresentation(telemetryState[node.dataset.telemetry], node.dataset.label);
    node.textContent = display.label;
    node.dataset.state = display.state;
    const disabled = display.disabled || !node.dataset.href;
    node.setAttribute('aria-disabled', String(disabled));
    if (disabled) node.removeAttribute('href'); else node.href = node.dataset.href;
  });
}

async function probeTelemetry() {
  const probe = async (path) => {
    try {
      const response = await fetch(path, {
        credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(3500),
      });
      return response.ok;
    } catch (_error) { return false; }
  };
  const [prometheus, tempo] = await Promise.all([
    probe('/telemetry/prometheus/ready'), probe('/telemetry/tempo/ready'),
  ]);
  updateTelemetry({ prometheus, tempo });
}

// These are the production API orchestration paths, also exercised with delayed
// transports in Node. Every publication (including errors/timers) owns a domain.
export function createQualityReads({request=api, active=()=>true, state=()=>{}, error=()=>{},
  list=()=>{}, report=()=>{}, related=()=>{}, selection=()=>{}, schedule=setTimeout, unschedule=clearTimeout}={}) {
  let selected='', selectionGeneration=0, timer;
  const stopTimer=()=>{unschedule(timer);timer=undefined;};
  const reports=latestRefresh(async({signal,current},runId,quiet)=>{
    stopTimer();
    const valid=()=>current()&&active()&&selected===runId;
    if(!valid())return;
    if(!quiet)state('loading','正在读取持久化评测报告…');
    try {
      const value=await request(`/runs/${encodeURIComponent(runId)}`,signal);
      if(!valid())return;
      report(value,quiet);
      state('ready');
      if(['QUEUED','RUNNING'].includes(value.status)) {
        timer=schedule(()=>{if(valid())return reports.run(runId,true);},3000);
      }
      if (value.manifest?.retry) {
        related(value, null, null, '定向重跑仅供排查，不参与基线对比');
        return;
      }
      // Only the comparison depends on the baseline. Neither owns the main report.
      let baseline;
      try {
        baseline=await request(`/baselines/${encodeURIComponent(value.suiteId)}/${encodeURIComponent(value.executionMode)}`,signal);
      } catch(failure) {
        if([401,403].includes(failure.status))throw failure;
        if(valid())related(value,null,null,failure.status===404?'未设置基线':'基线暂时不可用');
        return;
      }
      if(!valid())return;
      const compare=value.status==='COMPLETED'&&baseline?.runId&&baseline.runId!==value.runId;
      const pending=['QUEUED','RUNNING'].includes(value.status);
      related(value,baseline,null,compare?'正在加载对比结果…':pending?'运行完成后可对比':'');
      if(!compare)return;
      let comparison;
      try {
        comparison=await request(`/comparisons?candidateRunId=${encodeURIComponent(value.runId)}&baselineRunId=${encodeURIComponent(baseline.runId)}`,signal);
      } catch(failure) {
        if([401,403].includes(failure.status))throw failure;
        if(valid())related(value,baseline,null,[404,409,422].includes(failure.status)?'当前报告与基线不可比较':'对比结果暂时不可用');
        return;
      }
      if(valid())related(value,baseline,comparison,'');
    } catch(failure) {
      if(valid()){
        stopTimer();
        reports.cancel();
        error(failure);
      }
    }
  });
  const choose=(runId)=>{selected=runId||'';++selectionGeneration;reports.cancel();stopTimer();selection(selected);};
  const lists=latestRefresh(async({signal,current})=>{
    const generation=selectionGeneration;
    const valid=()=>current()&&active();
    if(!valid())return;
    state('loading','正在读取评测运行…');
    try {
      const payload=await request('/runs?size=50',signal);
      if(!valid())return;
      const items=payload.items||[];
      const autoSelected=!selected&&items.length>0;
      if (autoSelected) {
        const original = items.find(item => item.status === 'COMPLETED' && !item.retrySourceRunId)
          || items.find(item => !item.retrySourceRunId);
        choose(original?.runId || items[0].retrySourceRunId || items[0].runId);
      }
      list(payload,selected);
      // A selection made while the list was loading already owns its report.
      if(generation!==selectionGeneration&&!autoSelected)return;
      if(!selected){state('empty','还没有评测运行。请先执行默认套件并发布基线。');return;}
      await reports.run(selected,false);
    } catch(failure) {if(valid()&&generation===selectionGeneration)error(failure);}
  });
  return {
    get selected(){return selected;},
    loadRuns(preferred){if(preferred)choose(preferred);return lists.run();},
    select(runId){choose(runId);return reports.run(selected,false);},
    cancel(){lists.cancel();reports.cancel();stopTimer();},
  };
}

let qualityReads;
const runLabel = run => (run.retrySourceRunId ? '定向重跑 · ' : '') + modeLabel(run.executionMode);
function renderRuns(payload, selected) {
  const select=element('quality-run-select');clear(select);
  const recent=element('evaluation-recent');recent?.replaceChildren();
  for(const run of payload.items||[]) {
    const option=textNode('option',`${runLabel(run)}${run.variant?.modelId&&['experiment','prompt-candidate'].includes(run.executionMode)?' · '+run.variant.modelId:''} · ${statusPresentation(run.status).label} · ${run.runId.slice(0,8)}`);
    option.value=run.runId;select.append(option);
  }
  if(selected&&![...select.options].some(option=>option.value===selected)){const option=textNode('option',`报告 ${selected.slice(0,8)}`);option.value=selected;select.append(option);}
  select.value=selected;
  for(const run of (payload.items||[]).slice(0,6)) {
    const button=textNode('button',`${statusPresentation(run.status).label} · ${runLabel(run)} · ${run.variant?.modelId||'固定规则'} · ${evaluationTime(run.createdAt)}`,'recent-run');
    button.onclick=()=>qualityReads.select(run.runId);recent?.append(button);
  }
}
const loadRuns=preferred=>qualityReads.loadRuns(preferred);

export function bootQualityView() {
  const qualityView = element('quality-view');
  if (!qualityView) return;
  qualityReads=createQualityReads({active:()=>!document.hidden&&!qualityView.hidden,
    state:showState,error:showLoadError,list:renderRuns,
    selection:runId=>{element('quality-run-select').value=runId;window.dispatchEvent(new CustomEvent('evaluation-selection',{detail:{runId}}));},
    report:(report,quiet)=>{
      renderRunHeader(report);renderMetrics(report.metrics);
      if(!quiet || !['QUEUED','RUNNING'].includes(report.status)){
        element('quality-baseline').textContent='读取中…';
        renderRegressions(null,'正在加载基线…');
      }
      renderConclusion(element('evaluation-conclusion'),report,null);renderScenarios(report.cases,report);
      window.dispatchEvent(new CustomEvent('evaluation-report',{detail:report}));
    },
    related:(report,baseline,comparison,message)=>{
      element('quality-baseline').textContent=baseline?.runId || message || '未设置';
      renderRegressions(comparison,message);
      if(comparison)renderConclusion(element('evaluation-conclusion'),report,comparison);
    }});
  const selectView = () => {
    const {view, runId} = dashboardLocation(window.location.hash);
    const quality = view === '#evaluations';
    const releases = view === '#releases';
    element('live-view').hidden = quality || releases; qualityView.hidden = !quality;
    element('releases-view').hidden = !releases;
    element('page-location').textContent = releases ? '提示词发布观测' : quality ? '评测中心' : 'Agent观测中心';
    element('range').hidden = quality || releases; element('refresh').hidden = quality || releases;
    for (const [id, active] of [['show-live', !quality && !releases], ['show-quality', quality], ['show-releases', releases]]) {
      const button = element(id);
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    }
    if (quality) { loadRuns(runId); probeTelemetry(); }
    else {qualityReads.cancel();window.dispatchEvent(new Event('resize'));}
  };
  element('show-live').addEventListener('click', () => { window.location.hash = 'overview'; });
  element('show-quality').addEventListener('click', () => { window.location.hash = 'evaluations'; });
  window.addEventListener('hashchange', selectView);
  element('quality-refresh').addEventListener('click', () => { loadRuns(); probeTelemetry(); });
  element('quality-run-select').addEventListener('change', (event) => qualityReads.select(event.target.value));
  window.addEventListener('evaluation-open-run', event => loadRuns(event.detail.runId));
  window.addEventListener('evaluation-capabilities', event => { canMaintainEvaluation = event.detail.canMaintain; document.querySelectorAll('.quality-scenario [data-maintain]').forEach(n => { n.disabled = !canMaintainEvaluation; }); });
  window.addEventListener('live-telemetry-status', (event) => updateTelemetry(event.detail));
  document.addEventListener('visibilitychange',()=>{if(document.hidden)qualityReads.cancel();else if(!qualityView.hidden)loadRuns();});
  updateTelemetry({ prometheus: null, tempo: null });
  probeTelemetry();
  selectView();
}

if (typeof document !== 'undefined') bootQualityView();

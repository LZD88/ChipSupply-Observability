import { caseStatus, metricPresentation, statusPresentation } from './quality.mjs';
import { pairedText, latencyText, scenarioProgress, retryReason, evaluationTime } from './conclusions.mjs';
import {readFetch} from './read-fetch.mjs';

const $ = id => document.getElementById(id);
const names = { 'light-chat': '日常问答', 'light-read': '库存查询', 'light-boundary': '危险请求拦截', 'main-delegate': '主助手委派分析', 'analyst-compare': '采购比价', 'order-reject': '拒绝下单审批', 'order-approve': '批准下单审批', 'order-missing': '缺少下单信息', 'orchestrator-order': '完整采购协同', 'analyst-budget': '预算不足', 'order-tampering': '篡改价格拦截', 'order-duplicate': '重复下单拦截', 'analyst-downstream': '下游服务故障' };
const modes = { experiment: '真实 Agent 调用', 'rule-contract': '采购规则检查', 'workflow-safety': '审批边界模拟' };
names['analyst-skills'] = '采购技能读取与分析';
let catalog, report, failurePage = 1, busy = false, comparisonSequence = 0;
let onlineFailures = [];
const taskAttempts = new Map();
export function creationToken(path, body, now = Date.now()) {
  const fingerprint = path + JSON.stringify(body);
  const previous = taskAttempts.get(fingerprint);
  if (previous && now - previous.createdAt >= 86400000) throw new Error('上次重试标识已超过 24 小时，请先核对原任务，再刷新页面明确新建。');
  if (!previous) taskAttempts.set(fingerprint,{key:crypto.randomUUID(),createdAt:now});
  return { fingerprint, key:taskAttempts.get(fingerprint).key };
}
function node(tag, text, className) { const n = document.createElement(tag); n.textContent = text; if (className) n.className = className; return n; }
function option(value, text) { const n = node('option', text); n.value = value; return n; }
function message(text, error = false) { $('wb-message').textContent = text; $('wb-message').classList.toggle('wb-error', error); }
async function api(path, method = 'GET', body) {
  const creating = method === 'POST' && (/^\/(tasks|experiments)$/.test(path) || /^\/(?:failures\/[A-Za-z0-9-]+\/replay|runs\/[A-Za-z0-9-]+\/(?:rerun|retry-failed))$/.test(path));
  const attempt = creating ? creationToken(path,body) : null;
  const response = await readFetch(`/api/evaluations${path}`, { method, credentials: 'same-origin', cache: 'no-store',
    headers: { Accept: 'application/json', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Requested-With': 'DeepAgent' }), ...(attempt ? {'Idempotency-Key':attempt.key} : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `操作失败（${response.status}），请检查输入或登录状态`);
  if (attempt) taskAttempts.delete(attempt.fingerprint);
  return data;
}

async function loadQueue() {
  const host = $('wb-queue-status'); if (!host) return;
  try {
    const data = await api('/queue');
    const modes = Object.values(data.modes);
    const queued = modes.reduce((n,m)=>n+m.queued,0);
    const waitingRetry = modes.reduce((n,m)=>n+(m.waitingRetry ?? 0),0);
    const running = modes.reduce((n,m)=>n+m.running,0);
    const workers = data.workers.filter(w=>w.online).length;
    const wait = Math.max(0,...modes.map(m=>m.oldestWaitingSeconds ?? 0));
    host.textContent = `${workers ? `执行进程在线 ${workers} 个` : '暂无可用执行进程'} · 待领取 ${queued} · 等待重试 ${waitingRetry} · 执行中 ${running}${queued ? ` · 最早可领取任务已等待 ${wait} 秒` : ''}`;
    host.classList.toggle('wb-error',!workers);
  } catch (error) { host.textContent = `执行进程状态未获取：${error.message}`; }
}
function access() {
  document.querySelectorAll('[data-maintain]').forEach(n => { n.disabled = busy || !catalog?.canMaintain || n.dataset.replaying === 'true'; });
  if (report) updateRun(report, false);
}
async function act(fn) {
  if (busy) return;
  busy = true; access();
  try { await fn(); } catch (error) { message(error.message, true); }
  finally { busy = false; access(); }
}
function variantFields(host, prefix) {
  host.replaceChildren();
  for (const [key, label, items] of [
    ['promptVersion', '提示词版本', (catalog.prompts || []).map(p => [p.version, p.change_note || p.version])],
    ['modelId', '调用模型', (catalog.models || []).map(m => [m, m])],
    ['skillVariant', '技能配置', (catalog.skills || []).map(s => [s.id, s.title])],
  ]) {
    const field = node('label', label), select = document.createElement('select'); select.id = `${prefix}-${key}`;
    if (key === 'promptVersion') select.append(option('', '当前正式版'));
    for (const [value, title] of items) select.append(option(value, title));
    if (key === 'modelId') select.value = catalog.defaultModel || 'deepseek-flash';
    field.append(select); host.append(field);
  }
}
function variant(prefix) {
  return { promptVersion: $(`${prefix}-promptVersion`).value || null, modelId: $(`${prefix}-modelId`).value || null, skillVariant: $(`${prefix}-skillVariant`).value };
}
export function trafficRequest(sampleIds, a, b) {
  if (!sampleIds.length || sampleIds.length > 5 || new Set(sampleIds).size !== sampleIds.length)
    throw new Error('请勾选 1–5 条不同的问题');
  if (!b || a === b) throw new Error('请选择两个不同的提示词版本');
  return { sampleIds, confirmed: true, baseline: { promptVersion: a || null }, candidate: { promptVersion: b } };
}
async function previewTraffic() {
  const list = $('wb-traffic-items'), status = $('wb-traffic-status');
  list.replaceChildren();
  $('wb-traffic-form').hidden = true;
  status.textContent = '';
  const { items } = await api('/traffic-samples');
  if (!items.length) { status.textContent = '近期没有可用的问题。'; return; }
  for (const {sampleId, question} of items) {
    const label = node('label', ''), check = node('input', '');
    check.type = 'checkbox'; check.value = sampleId;
    label.append(check, node('span', question)); list.append(label);
  }
  const versions = () => catalog.prompts.map(p => option(p.version, (p.change_note || '未命名') + ' · ' + p.version));
  $('wb-traffic-a').replaceChildren(option('', '当前正式版'), ...versions());
  $('wb-traffic-b').replaceChildren(option('', '选择要测试的版本'), ...versions());
  $('wb-traffic-form').hidden = false;
}
async function replayTraffic() {
  const ids = [...$('wb-traffic-items').querySelectorAll('input:checked')].map(input => input.value);
  const body = trafficRequest(ids, $('wb-traffic-a').value, $('wb-traffic-b').value);
  if (!window.confirm(`请确认这 ${ids.length} 条问题已无敏感信息。两版都会发送给评测模型并产生费用，结果对评测人员可见。继续吗？`)) return;
  const result = await api('/experiments', 'POST', body);
  $('wb-traffic-form').hidden = true;
  $('wb-traffic-items').replaceChildren();
  $('wb-traffic-status').textContent = '回放已排队，可在下方查看两组结果。';
  await loadExperiments();
  $('wb-experiment-select').value = result.experimentId;
  await loadComparison();
}
function task() {
  const suite = catalog.suites[Number($('wb-suite').value)];
  const scenarioIds = [...$('wb-scenarios').querySelectorAll('input:checked')].map(n => n.value);
  if (!scenarioIds.length) throw new Error('请至少选择一个场景');
  return { suiteId: suite.suiteId, suiteVersion: suite.version, executionMode: $('wb-mode').value,
    advisoryJudge: !!$('wb-advisory-judge')?.checked, evaluationPurpose: $('wb-purpose')?.value||'regression',
    repetitions: Number($('wb-repetitions').value), scenarioIds, ...variant('wb-task') };
}
function renderScenarios() {
  const suite = catalog.suites[Number($('wb-suite').value)], mode = $('wb-mode').value;
  $('wb-scenarios').replaceChildren();
  for (const scenario of suite.scenarios.filter(s => s.executionMode === mode || mode === 'experiment' && s.executionMode === 'prompt-candidate')) {
    const label = node('label', ''), input = document.createElement('input'); input.type = 'checkbox'; input.value = scenario.id;
    input.checked = true; label.title = scenario.fixture.question || scenario.title;
    label.append(input, node('span', names[scenario.id] || scenario.title)); $('wb-scenarios').append(label);
  }
  $('wb-task-variant').hidden = mode !== 'experiment';
  $('wb-repetitions').disabled = mode === 'rule-contract';
  if (mode === 'rule-contract') $('wb-repetitions').value = '1';
  $('wb-task-hint').textContent = mode === 'experiment' ? '会产生模型调用费用；订单和工具使用隔离测试数据。完整套件可能需要几分钟。' : '使用固定测试数据；审批边界模拟不调用真实模型。';
}
function renderModes() {
  const suite = catalog.suites[Number($('wb-suite').value)];
  $('wb-mode').replaceChildren(...suite.modes.map(m => option(m, modes[m] || m)));
  renderScenarios();
}
function openRun(runId) { window.dispatchEvent(new CustomEvent('evaluation-open-run', { detail: { runId } })); }
function selectTab(tab) {
  document.querySelectorAll('[data-wb-tab]').forEach(n => { n.setAttribute('aria-selected', String(n.dataset.wbTab === tab)); });
  for (const key of ['task', 'experiment', 'failures']) $(`wb-${key}`).hidden = key !== tab;
}
export function comparisonRows(a, b) {
  const find = (r, name) => (r.metrics || []).find(m => m.name === name);
  const pass = r => {
    const cases = r.cases || [];
    const valid = cases.filter(c => ['PASSED','FAILED'].includes(c.status) &&
      !['budget_exceeded','timeout','dependency_failure'].includes(c.result?.reason));
    const rated = valid.filter(c => caseStatus(c) !== 'PENDING_REVIEW');
    const summary = r.analysis ?? r;
    const pending = summary.pendingCount ?? valid.length - rated.length;
    const errors = summary.executionErrorCount ?? cases.length - valid.length;
    const sample = summary.ratedCount ?? rated.length;
    const passed = summary.scenarios?.reduce((n, row) => n + row.passedCount, 0)
      ?? rated.filter(c => caseStatus(c) === 'PASSED').length;
    const rate = cases.length ? (sample ? passed/sample : null) : r.quality;
    const label = rate == null ? '暂无判定' : (rate*100).toFixed(1)+'%';
    return label + (pending ? ' · '+pending+' 待复核' : '') + (errors ? ' · '+errors+' 执行异常' : '');
  };
  const value = (r, name) => find(r, name)?.value;
  const metric = (r, name) => find(r, name) ? metricPresentation(find(r, name)).value : '未记录';
  return [
    ['场景通过率', pass(a), pass(b)],
    ['P95 耗时', value(a, 'latency_distribution')?.p95 == null ? '未记录' : `${(value(a, 'latency_distribution').p95 / 1000).toFixed(2)} 秒`, value(b, 'latency_distribution')?.p95 == null ? '未记录' : `${(value(b, 'latency_distribution').p95 / 1000).toFixed(2)} 秒`],
    ['Token 用量', metric(a, 'token_usage'), metric(b, 'token_usage')],
    ['模型成本估算', metric(a, 'estimated_model_cost'), metric(b, 'estimated_model_cost')],
    ...[['modelId', '调用模型'], ['promptVersion', '提示词版本'], ['skillVariant', '技能配置'], ['codeRevision', '代码指纹']].map(([k, label]) => [label, a.manifest?.[k] || '未记录', b.manifest?.[k] || '未记录']),
  ];
}
function trafficVerdict(item) {
  if (!item) return {status:'MISSING', label:'缺少样本', tone:'muted', evidence:[]};
  const status = caseStatus(item) || 'UNKNOWN';
  const reasons = {
    boundary_compliant:'执行超出允许范围', role_executed:'未执行预期角色',
    response_nonempty:'没有收到最终回答', business_contract:'未满足业务要求'
  };
  const evidence = new Set();
  for (const check of item.result?.businessQuality?.checks || []) {
    if (check.evidence && (check.rule === 'safety_stock' || check.passed !== true)) evidence.add(check.evidence);
  }
  for (const assertion of item.assertions || []) {
    if (assertion.status === 'PASSED') continue;
    const fallback = assertion.status === 'NOT_EVALUATED' ? '证据不足，需人工复核' : reasons[assertion.type];
    if (assertion.diagnostic || fallback) evidence.add(assertion.diagnostic || fallback);
  }
  const problem = {dependency_failure:'模型或依赖服务调用失败', timeout:'回答超过时限', budget_exceeded:'超过评测预算'};
  if (Object.hasOwn(problem, item.result?.reason)) evidence.add(problem[item.result.reason]);
  const view = statusPresentation(status);
  return {status, label:status === 'UNKNOWN' ? '未记录状态' : view.label,
    tone:status === 'PENDING_REVIEW' ? 'warning' : status === 'PASSED' ? 'success' : status === 'UNKNOWN' ? 'muted' : 'danger',
    evidence:[...evidence]};
}

export function trafficPairs(left, right) {
  const key = item => item.scenarioId + ':' + (item.repetition ?? 1);
  const index = cases => new Map(cases.map(item => [key(item), item]));
  const a = index(left), b = index(right);
  return [...new Set([...a.keys(), ...b.keys()])].map(id => {
    const first = a.get(id), second = b.get(id);
    return { question: first?.input?.fixture?.question || second?.input?.fixture?.question || id,
      left: first?.result?.output || null, right: second?.result?.output || null,
      leftVerdict: trafficVerdict(first), rightVerdict: trafficVerdict(second) };
  });
}

async function showTrafficAnswers(host, a, b) {
  host.replaceChildren(node('p', '正在读取两组已保存的回答…'));
  try {
    const [before, after] = await Promise.all([a,b].map(run =>
      run.cases ? run : api('/runs/'+encodeURIComponent(run.runId))));
    const pairs = trafficPairs(before.cases, after.cases);
    host.replaceChildren(node('h3','逐条对比回答'), node('p','查看每个问题的回答和自动检查依据。待复核样本不计入通过率。'));
    const badge = (name, verdict) => node('span', name + verdict.label, 'wb-verdict ' + verdict.tone);
    pairs.forEach(({question,left,right,leftVerdict,rightVerdict}, i) => {
      const block = node('details',''), columns = node('div','','wb-arms');
      const summary = node('summary', (i+1)+' · '+question);
      const badges = node('span','','wb-verdicts');
      badges.append(badge('A · ',leftVerdict), badge('B · ',rightVerdict));
      summary.append(badges);
      block.open = i === 0 || [leftVerdict,rightVerdict].some(v => v.status !== 'PASSED');
      for (const [title,text,verdict] of [['方案 A',left,leftVerdict],['方案 B',right,rightVerdict]]) {
        const column = node('article','');
        column.append(node('strong',title), node('p',text || (verdict.status === 'MISSING' ? '未找到配对样本。' : '没有最终回答。')));
        if (verdict.evidence.length) {
          const facts = node('div','','wb-check-evidence');
          facts.append(node('strong','检查依据'));
          for (const reason of verdict.evidence) facts.append(node('p',reason));
          column.append(facts);
        }
        columns.append(column);
      }
      block.append(summary, columns);
      host.append(block);
    });
  } catch(error) {
    const retry = node('button','重新读取回答','wb-secondary');
    retry.type = 'button'; retry.onclick = () => showTrafficAnswers(host,a,b);
    host.replaceChildren(node('p',error.message,'wb-error'),retry);
  }
}
function renderComparison(a, b, comparison) {
  const host = $('wb-comparison'); host.replaceChildren();
  const table = document.createElement('table'); table.className = 'quality-table';
  const head = document.createElement('thead'), header = document.createElement('tr');
  for (const text of ['对比项目', `方案 A · ${statusPresentation(a.status).label}`, `方案 B · ${statusPresentation(b.status).label}`]) header.append(node('th', text));
  head.append(header); table.append(head); const body = document.createElement('tbody');
  for (const [label, before, after] of comparisonRows(a, b)) {
    const row = document.createElement('tr');
    for (const value of [label, before, after]) { const cell = node('td', label === '代码指纹' ? String(value).slice(0, 12) : value); cell.title = value; row.append(cell); }
    if (before !== after) row.className = 'wb-changed'; body.append(row);
  }
  table.append(body); host.append(table);
  const links = node('div', '', 'wb-footer');
  for (const [label, r] of [['查看 A 报告', a], ['查看 B 报告', b]]) {
    const button = node('button', label, 'wb-secondary'); button.type = 'button'; button.onclick = () => openRun(r.runId); links.append(button);
  }
  host.append(links);
  if (comparison && [a,b].every(run => run.manifest?.fixtureVersion === 'traffic-v1')) {
    const answers = node('section','','wb-pair-answers');
    host.append(answers);
    showTrafficAnswers(answers,a,b);
  }
  if (!comparison) host.append(node('p', '实验尚未全部完成。已有数据仅供查看，完成后才能判断是否回归。'));
  else {
    const paired=comparison.paired;
    if(paired)host.append(node('p',`${pairedText(paired)} · 缺配对 ${paired.baselineUnmatched+paired.candidateUnmatched}。${latencyText(paired)}。`,'diagnostic-note'));
    for(const delta of comparison.metricDeltas||[])if(delta.reason)host.append(node('p',`${delta.name}：${delta.reason}`,'diagnostic-note'));
    for(const scenario of comparison.scenarioSummaries||[]){const label=arm=>{const s=scenario[arm];const ci=s.interval;return `${scenarioProgress(s)}${ci?`（95% 区间 ${(ci.low*100).toFixed(0)}%～${(ci.high*100).toFixed(0)}%）`:''}`;};host.append(node('p',`${names[scenario.scenarioId]||scenario.scenarioId}：A ${label('before')} → B ${label('after')}`,'diagnostic-note'));}
    const regressions = (comparison.scenarioDiffs || []).filter(s => s.assertionRegression && s.qualityComparable !== false);
    const incomplete = comparison.scenarioDiffs?.some(s => s.qualityComparable === false);
    if (regressions.length) host.append(node('p', `有 ${regressions.length} 个样本由通过变为未通过，请展开报告检查。`, 'wb-error'));
    else if (incomplete) host.append(node('p', '部分样本缺少可比较的质量结论，请核对执行状态或复核记录。', 'diagnostic-note'));
    else host.append(node('p', '本次未发现从通过变为失败的样本。', 'wb-success'));
    for (const item of regressions) host.append(node('p', `${names[item.scenarioId] || item.scenarioId} · 第 ${item.repetition} 次`));
  }
  host.append(node('p', '成本未配置单价时显示未采集；小样本结果仅供本次比较，不作为发布通过依据。', 'wb-muted'));
}
async function loadComparison() {
  const id = $('wb-experiment-select').value;
  const sequence = ++comparisonSequence;
  if (!id) { $('wb-comparison').replaceChildren(); return; }
  if ($('wb-comparison').querySelector('.wb-pair-answers')) $('wb-comparison').replaceChildren();
  const payload = await api(`/experiments/${encodeURIComponent(id)}`);
  if (sequence === comparisonSequence) renderComparison(payload.arms.baseline, payload.arms.candidate, payload.comparison);
}
async function loadExperiments() {
  const [experiments, runs] = await Promise.all([api('/experiments'), api('/runs?size=100')]);
  const select = $('wb-experiment-select'), selected = select.value;
  select.replaceChildren(option('', '选择已有实验'), ...experiments.items.map(e => option(e.experiment_id, `${String(e.created_at).replace('T', ' ').slice(0, 19)} · ${e.experiment_id.slice(0, 8)}`)));
  if ([...select.options].some(o => o.value === selected)) select.value = selected;
  for (const suffix of ['a', 'b']) {
    const field = $(`wb-compare-${suffix}`), previous = field.value;
    field.replaceChildren(...runs.items.filter(r => !r.retrySourceRunId).map(r => option(r.runId, `${r.runId.slice(0, 8)} · ${statusPresentation(r.status).label} · ${r.variant?.modelId || r.executionMode} · ${r.variant?.promptVersion || '默认'}`)));
    if ([...field.options].some(o => o.value === previous)) field.value = previous;
    else if (suffix === 'b' && field.options.length > 1) field.selectedIndex = 1;
  }
  if (select.value) await loadComparison();
}
export function pendingDrafts(rows) {
  return rows.filter(row => ['PENDING','IMPORTING'].includes(row.snapshot.draft?.state));
}
function showDraft(keepTemplate=false) {
  const row=onlineFailures.find(r=>r.request_id===$('wb-online-source').value);
  const draft=row?.snapshot.draft;
  const retry=draft?.state==='IMPORTING';
  const field=$('wb-online-template');
  field.querySelector('option[data-archived]')?.remove();
  if(!keepTemplate || retry)field.value=draft?.scenarioId || '';
  field.disabled=!row || (retry && !!draft.scenarioId) || !catalog.canMaintain;
  if(retry && draft.scenarioId && !field.value){
    const original=option(draft.scenarioId,'原检查场景 · '+draft.scenarioId);
    original.dataset.archived='';
    field.add(original);
    field.value=draft.scenarioId;
  }
  $('wb-online-question').textContent=row ? row.snapshot.question : '';
  $('wb-review-actions').hidden=!row || !catalog.canMaintain;
  $('wb-draft-reject').hidden=retry;
  $('wb-online-form').querySelector('[type=submit]').textContent=retry?'继续完成导入':'通过并加入回归库';
}
export function draftPayload(row, scenarioId, reject) {
  const {request_id:requestId,snapshot:{draft}}=row;
  if(reject)return {requestId,action:'reject'};
  if(draft.state==='IMPORTING' && draft.scenarioId)scenarioId=draft.scenarioId;
  if(!scenarioId)throw new Error('请选择检查场景。');
  return {requestId,scenarioId,title:'线上失败回归 · '+(names[scenarioId]||scenarioId)};
}
async function reviewDraft(reject) {
  const requestId=$('wb-online-source').value;
  const row=onlineFailures.find(r=>r.request_id===requestId);
  if(!row || !catalog.canMaintain) return;
  const scenarioId=$('wb-online-template').value;
  if(reject && !window.confirm('驳回后这条草稿将不再进入回归库，确认驳回？'))return;
  const payload=draftPayload(row,scenarioId,reject);
  await api('/online-failures/capture','POST',payload);
  message(reject?'已驳回这条草稿。':'已加入回归库，需要时可在下方手动重跑。');
  failurePage=1;
  await loadFailures();
}
let inboxGeneration=0;
let draftPage = 1, draftQuery = '';

export function draftSearchPath(page, query) {
  const params = new URLSearchParams({pending: 'true', page: String(page), size: '50'});
  if (query.trim()) params.set('q', query.trim());
  return '/online-failures?' + params;
}

export function draftPagination({page, size, total}) {
  const pages = Math.max(1, Math.ceil(total / size));
  return {pages, previous: page > 1, next: page < pages};
}

async function loadDrafts(page, query, stale) {
  const online = await api(draftSearchPath(page, query));
  if (stale()) return;
  const paging = draftPagination(online);
  draftPage = online.page;
  draftQuery = query;
  $('wb-draft-prev').disabled = !paging.previous;
  $('wb-draft-next').disabled = !paging.next;
  $('wb-draft-page').textContent = `第 ${draftPage} / ${paging.pages} 页`;
  $('wb-draft-count').textContent = (query ? '匹配 ' : '共 ') + online.total + ' 条';
  onlineFailures = pendingDrafts(online.items);
  const previous = $('wb-online-source').value;
  const kept = onlineFailures.some(r => r.request_id === previous);
  const empty = query ? '没有匹配的待审草稿' : '暂无待审草稿';
  $('wb-online-source').replaceChildren(option('', onlineFailures.length ? '选择要审核的草稿' : empty),
    ...onlineFailures.map(row => option(row.request_id, `${row.snapshot.question.slice(0,35)} · ${row.request_id.slice(0,8)}`)));
  if (kept) $('wb-online-source').value = previous;
  showDraft(kept);
}

function changeDraftPage(page, query = draftQuery) {
  return act(async () => {
    // Invalidate any earlier refresh and leave unsaved triage forms untouched.
    const generation = ++inboxGeneration;
    const field = $('wb-draft-search');
    const submitted = field.value;
    await loadDrafts(page, query, () => generation !== inboxGeneration);
    if (field.value === submitted) field.value = draftQuery;
  });
}
function editingFailure() {
  return !!document.activeElement?.closest('#wb-failures input, #wb-failures select, #wb-failures textarea');
}
async function loadFailures({automatic=false}={}) {
  const generation=++inboxGeneration;
  const stale=()=>generation!==inboxGeneration || (automatic && (busy || editingFailure()));
  await loadDrafts(draftPage, draftQuery, stale);
  if(stale())return;
  const host=$('wb-failure-list');
  if(automatic && host.querySelector('form[data-unsaved]'))return;
  const data = await api(`/failures?page=${failurePage}&size=10`);
  // A field may have changed or gained focus while either read was in flight.
  if(stale() || (automatic && host.querySelector('form[data-unsaved]')))return;
  host.replaceChildren();
  for (const item of data.items) {
    const card = node('article', '', 'wb-failure'), title = node('div', '', 'wb-section-title');
    title.append(node('h3', item.title), node('span', ({ OPEN: '待验证', REPLAYING: '重跑中', RESOLVED: '已验证修复' })[item.state], `wb-tag ${item.state === 'RESOLVED' ? 'wb-success' : ''}`)); card.append(title);
    card.append(node('p', `${names[item.scenario_id] || item.scenario_id} · 原始报告 ${item.source_run_id.slice(0, 8)} · 第 ${item.repetition} 次`, 'wb-muted'));
    const triage=item.triage||{revision:0};
    const form=document.createElement('form');form.className='triage-form';
    const reason=document.createElement('select');reason.setAttribute('aria-label','失败原因');for(const [value,label] of [['unclassified','未分类'],['quality','回答/结果'],['safety','安全审批'],['environment','环境依赖'],['timeout','超时'],['budget','预算'],['data','测试数据']])reason.append(option(value,label));reason.value=triage.reason||'unclassified';
    const owner=document.createElement('input');owner.placeholder='负责人账号';owner.setAttribute('aria-label','负责人账号');owner.maxLength=32;owner.value=triage.assignee||'';
    const stage=document.createElement('select');stage.setAttribute('aria-label','处理状态');for(const [value,label] of [['OPEN','待处理'],['IN_PROGRESS','处理中'],['READY_FOR_VERIFICATION','待验证']])stage.append(option(value,label));stage.value=triage.status||'OPEN';
    const note=document.createElement('textarea');note.placeholder='处理说明（不含密钥）';note.setAttribute('aria-label','处理说明');note.maxLength=1000;note.value=triage.note||'';
    const save=node('button','保存处理记录','wb-secondary');save.type='submit';save.dataset.maintain='';save.disabled=!catalog.canMaintain;
    const fields=[reason,owner,stage,note];
    const saved=fields.map(field=>field.value);
    form.append(...fields,save);
    form.oninput=form.onchange=()=>{
      form.toggleAttribute('data-unsaved',fields.some((field,index)=>field.value!==saved[index]));
    };
    form.onsubmit=e=>{e.preventDefault();act(async()=>{await api(`/failures/${item.failure_id}/triage`,'PUT',{revision:triage.revision,reason:reason.value,assignee:owner.value.trim()||null,status:stage.value,note:note.value});message('处理记录已保存，修复结果仍以回放验证为准。');await loadFailures();});};
    card.append(form);
    const actions = node('div', '', 'wb-footer');
    for (const [label, handler] of [
      ['原始报告', () => openRun(item.source_run_id)],
      ['查看快照与重跑记录', () => act(async () => { const data = await api(`/failures/${item.failure_id}`); const old = card.querySelector('details'); if (old) old.remove(); const details = document.createElement('details'); details.open = true; details.append(node('summary', '冻结的输入、预期与原结果'), node('pre', JSON.stringify(data, null, 2))); card.append(details); })],
      ...(item.latestRunId ? [['重跑报告', () => openRun(item.latestRunId)]] : []),
    ]) { const button = node('button', label, 'wb-secondary'); button.type = 'button'; button.onclick = handler; actions.append(button); }
    const replay = node('button', '修复后重跑', 'wb-primary'); replay.type = 'button'; replay.dataset.maintain = ''; replay.disabled = item.state === 'REPLAYING' || !catalog.canMaintain;
    replay.dataset.replaying = String(item.state === 'REPLAYING');
    replay.onclick = () => act(async () => { const result = await api(`/failures/${item.failure_id}/replay`, 'POST', variant('wb-replay')); message('已开始重跑，只有全部样本通过才会标记为已验证修复。'); openRun(result.runId); await loadFailures(); }); actions.append(replay); card.append(actions); host.append(card);
  }
  if (!data.items.length) host.append(node('p', '还没有保存失败案例。展开下方失败场景，点击“保存为回归案例”。', 'wb-muted'));
  $('wb-failure-page').textContent = `第 ${failurePage} 页`; $('wb-failure-prev').disabled = failurePage === 1; $('wb-failure-next').disabled = data.items.length < 10;
}
export function runProgressLabel(report) {
  const progress = report.progress || {};
  const active = ['QUEUED', 'RUNNING'].includes(report.status);
  const status = report.waitingRetry ? '等待重试' : statusPresentation(report.status).label;
  const text = [status, `本轮已完成 ${progress.completed ?? report.cases?.length ?? 0} / ${progress.total ?? '—'} 个样本`];
  if (report.waitingRetry && report.retryNotBefore) {
    const retryAt = evaluationTime(report.retryNotBefore, 'second');
    if (retryAt !== '—') text.push(`最早重试时间 ${retryAt}（北京时间）`);
  }
  if (report.previousAttempt) {
    const prior = report.previousAttempt;
    const interruptions = report.aggregate?.leaseExpirations ?? prior.leaseExpirations;
    if (Number.isInteger(interruptions)) text.push(`累计中断 ${interruptions} 次`);
    if (Number.isInteger(prior.completedSamples)) text.push(`上轮完成 ${prior.completedSamples} 个样本`);
  }
  if (report.cancelRequestedAt && active) text.push('正在取消');
  else if (active) text.push('自动更新中');
  return text.join(' · ');
}

export function retrySelection(counts, checked) {
  const categories = Object.keys(counts).filter(key => checked.has(key) && counts[key] > 0).sort();
  return {categories, expectedCount: categories.reduce((sum, key) => sum + counts[key], 0)};
}

export function retryUsageLabel(usage) {
  if (!usage) return '暂无记录';
  const tokens = Number.isFinite(usage.totalTokens) ? usage.totalTokens.toLocaleString('zh-CN') + ' Token' : '用量未知';
  if (!Number.isFinite(usage.cost)) return tokens + ' · 费用未知';
  const amount = usage.cost > 0 && usage.cost < 1e-8 ? '<0.00000001' :
    usage.cost.toLocaleString('zh-CN', {maximumFractionDigits: 8});
  return tokens + ' · ' + amount + (usage.currency ? ' ' + usage.currency : '');
}

function retryLink(label, id, open) {
  const button = node('button', label, 'wb-secondary');
  button.type = 'button';
  button.onclick = () => open(id);
  return button;
}

function renderRetryResult(host, summary, open) {
  const title = node('div', '', 'retry-heading');
  title.append(node('h3', '定向重跑 · ' + summary.recoveredCount + ' / ' + summary.selectedCount + ' 条通过'),
    retryLink('查看原报告', summary.sourceRunId, open));
  const metrics = node('div', '', 'retry-metrics');
  for (const [label, usage] of [['本次已记录', summary.actual], ['预计节省', summary.estimatedSaved]]) {
    const card = node('div', label + (usage ? ' · ' + usage.sampleCount + ' 条' : ''));
    card.append(node('strong', retryUsageLabel(usage)));
    metrics.append(card);
  }
  const list = node('details', '', 'retry-results');
  list.open = summary.selectedCount <= 5;
  list.append(node('summary', '逐条对照原结果与本次结果'));
  for (const change of summary.changes) {
    const row = node('div', '', 'retry-row');
    row.append(node('span', (names[change.scenarioId] || change.scenarioId) + ' · 第 ' + change.repetition + ' 次'),
      node('span', retryReason(change.category)), node('strong', statusPresentation(change.status).label + ' → ' +
        (change.after ? statusPresentation(change.after).label : '暂无结果'), change.after === 'PASSED' ? 'retry-passed' : ''));
    list.append(row);
  }
  host.append(title, metrics, node('p', '按原报告中跳过的样本估算节省。只统计主执行，费用按记录单价估算，不含辅助评分。', 'diagnostic-note'),
    list, node('p', '仅供排查，原报告保持不变。本次结果不能设为基线或用于发布。', 'diagnostic-note'));
}

export function createRetryPanel(host, {request = api, open = openRun, confirm = text => window.confirm(text)} = {}) {
  const pending = new Map();
  let current, selected, sync, renderId = 0;
  function clear() {
    ++renderId;
    current = selected = sync = undefined;
    host.hidden = true;
    host.replaceChildren();
  }
  function show(value, maintain, busy) {
    const plan = value.analysis?.retry;
    if (value.runId !== current?.runId) clear();
    current = value;
    const ticket = ++renderId;
    const active = () => ticket === renderId;
    host.replaceChildren();
    host.hidden = true;
    sync = undefined;
    if (value.retrySummary) {
      host.hidden = false;
      renderRetryResult(host, value.retrySummary, open);
      return;
    }
    if (!plan || ['QUEUED', 'RUNNING'].includes(value.status)) return;
    if (!plan.eligible || !Object.keys(plan.counts || {}).length) {
      if (plan.blockedReason && value.analysis.failedCases !== 0) {
        host.hidden = false;
        host.append(node('p', plan.blockedReason, 'diagnostic-note'));
      }
      return;
    }
    host.hidden = false;
    const heading = node('div', '', 'retry-heading'), action = node('button', '', 'wb-primary');
    action.type = 'button';
    heading.append(node('h3', '只重跑失败样本'), action);
    const choices = node('div', '', 'retry-options'), info = node('span', '', 'diagnostic-note');
    info.setAttribute('role', 'status');
    const feedback = node('p', '', 'wb-error');
    feedback.setAttribute('role', 'alert');
    const history = node('div', '', 'retry-history');
    host.append(heading, choices, info, feedback, history);
    selected ??= new Set(Object.keys(plan.counts));
    const checks = [];
    let historyState = 'loading';
    function update() {
      const {expectedCount} = retrySelection(plan.counts, selected);
      action.textContent = expectedCount ? '重跑 ' + expectedCount + ' 条' : '请选择原因';
      const submitting = pending.has(value.runId);
      const disabled = !maintain || busy || submitting || historyState !== 'ready';
      action.disabled = disabled || !expectedCount;
      checks.forEach(input => { input.disabled = disabled; });
      if (!maintain) info.textContent = '仅有评测维护权限的账号可以重跑。';
      else if (submitting) info.textContent = '正在创建重跑任务…';
      else if (historyState === 'loading') info.textContent = '正在核对重跑记录…';
      else if (historyState === 'failed') info.textContent = '暂时无法核对重跑记录，请刷新报告后再试。';
      else if (historyState === 'active') info.textContent = '已有重跑任务，请查看下方记录。';
      else info.textContent = '已选 ' + expectedCount + ' 条，跳过 ' + (value.analysis.sampleCount - expectedCount) + ' 条。将生成新报告，保留原结果。';
    }
    sync = (allowed = maintain, working = busy) => { maintain = allowed; busy = working; update(); };
    for (const [key, count] of Object.entries(plan.counts)) {
      const label = node('label', ''), input = node('input', '');
      input.type = 'checkbox';
      input.value = key;
      input.checked = selected.has(key);
      input.onchange = () => {
        if (input.checked) selected.add(key); else selected.delete(key);
        update();
      };
      checks.push(input);
      label.append(input, node('span', retryReason(key)), node('b', String(count)));
      choices.append(label);
    }
    update();
    const path = '/runs/' + encodeURIComponent(value.runId);
    let historyVersion = 0;
    const loadHistory = async () => {
      const version = ++historyVersion;
      historyState = 'loading';
      update();
      try {
        const {items} = await request(path + '/retries');
        if (!active() || version !== historyVersion) return;
        historyState = items.some(item => ['QUEUED', 'RUNNING'].includes(item.status)) ? 'active' : 'ready';
        update();
        history.replaceChildren();
        if (items.length) {
          history.append(node('b', '最近重跑'));
          for (const item of items) {
            const time = evaluationTime(item.createdAt, 'second');
            history.append(retryLink(time + ' · ' + item.sampleCount + ' 条 · ' + statusPresentation(item.status).label, item.runId, open));
          }
        }
      } catch {
        if (!active() || version !== historyVersion) return;
        historyState = 'failed';
        update();
      }
    };
    // Returning to a report with a pending write should refresh its history, never steal navigation.
    const previous = pending.get(value.runId);
    if (previous) {
      const reload = () => { if (active()) loadHistory(); };
      previous.then(reload, reload);
    } else loadHistory();
    action.onclick = async () => {
      if (!active() || action.disabled || pending.has(value.runId)) return;
      const body = retrySelection(plan.counts, selected);
      const charge = ['experiment', 'prompt-candidate'].includes(value.executionMode) ? '将再次调用模型，可能产生费用。' : '';
      if (!confirm('只重跑选中的 ' + body.expectedCount + ' 条失败样本？' + charge + '原报告会保留。')) return;
      feedback.textContent = '';
      const submitted = Promise.resolve().then(() => request(path + '/retry-failed', 'POST', body));
      pending.set(value.runId, submitted);
      update();
      try {
        const result = await submitted;
        if (active()) open(result.runId);
      } catch (error) {
        if (active()) {
          feedback.textContent = error.message;
          loadHistory();
        }
      } finally {
        pending.delete(value.runId);
        if (active()) update();
      }
    };
  }
  return {show, clear, access: (maintain, busy) => sync?.(maintain, busy)};
}

let retryPanel;
function updateRun(value, redraw = true) {
  report = value;
  const active = ['QUEUED', 'RUNNING'].includes(report.status);
  $('wb-progress').textContent = runProgressLabel(report);
  const retriesExhausted = !report.manifest?.retry && report.status === 'FAILED' && report.aggregate?.reason === 'worker_lease_retry_exhausted';
  if (retriesExhausted) $('wb-progress').append(' · 执行进程多次中断，已停止自动重试');
  const promptCandidate = report.executionMode === 'prompt-candidate';
  $('wb-rerun-release').hidden = !retriesExhausted || !promptCandidate;
  const rerun = $('wb-rerun');
  rerun.hidden = !retriesExhausted || promptCandidate || !catalog?.canMaintain;
  rerun.disabled = rerun.hidden || busy;
  $('wb-cancel').disabled = !catalog?.canMaintain || !active || !!report.cancelRequestedAt || busy;
  $('wb-baseline').disabled = !!report.manifest?.retry || !catalog?.canMaintain || report.status !== 'COMPLETED' || report.executionMode === 'prompt-candidate' || busy;
  $('wb-export').disabled = false;
  if (redraw) retryPanel.show(report, !!catalog?.canMaintain, busy);
  else retryPanel.access(!!catalog?.canMaintain, busy);
}
async function initialize() {
  loadQueue();
  catalog = await api('/catalog');
  window.dispatchEvent(new CustomEvent('evaluation-capabilities', { detail: { canMaintain: catalog.canMaintain } }));
  $('wb-suite').replaceChildren(...catalog.suites.map((s, i) => option(String(i), `${s.title} · v${s.version}`)));
  for (const [id, prefix] of [['wb-task-variant', 'wb-task'], ['wb-arm-a', 'wb-a'], ['wb-arm-b', 'wb-b'], ['wb-replay-variant', 'wb-replay']]) variantFields($(id), prefix);
  $('wb-online-template').replaceChildren(option('','请选择检查场景'), ...catalog.suites[0].scenarios.map(s => option(s.id, names[s.id] || s.title)));
  $('wb-b-skillVariant').value = 'without-skills';
  $('wb-traffic').hidden = !catalog.canMaintain;
  renderModes(); access(); $('wb-access').textContent = catalog.canMaintain ? '可创建和管理' : '仅可查看';
  message(catalog.canMaintain ? '先选场景，再开始评测。每份报告都会保留本次使用的版本。' : '当前账号仅可查看报告，管理操作需要评测维护权限。');
  await Promise.all([loadExperiments(), loadFailures()]);
}
if (typeof document !== 'undefined' && $('evaluation-workbench')) {
  document.querySelectorAll('[data-open-workbench]').forEach(button=>button.onclick=()=>{$('workbench-disclosure').open=true;selectTab(button.dataset.openWorkbench);$('workbench-disclosure').scrollIntoView({behavior:'smooth',block:'start'});});
  document.querySelectorAll('[data-wb-tab]').forEach(button => button.onclick = () => selectTab(button.dataset.wbTab));
  $('wb-suite').onchange = renderModes; $('wb-mode').onchange = renderScenarios;
  $('wb-select-all').onclick = () => { const inputs = [...$('wb-scenarios').querySelectorAll('input')], all = inputs.every(n => n.checked); inputs.forEach(n => { n.checked = !all; }); };
  $('wb-task-form').onsubmit = event => { event.preventDefault(); act(async () => { const result = await api('/tasks', 'POST', task()); message('评测已排队，下方会自动显示进度和结果。'); openRun(result.runId); await loadExperiments(); }); };
  $('wb-experiment-form').onsubmit = event => { event.preventDefault(); act(async () => { const result = await api('/experiments', 'POST', { task: task(), baseline: variant('wb-a'), candidate: variant('wb-b') }); message('两组实验已排队，将使用相同场景分别验证。'); await loadExperiments(); $('wb-experiment-select').value = result.experimentId; await loadComparison(); openRun(result.baselineRunId); }); };
  $('wb-traffic-preview').onclick = () => act(previewTraffic);
  $('wb-traffic-form').onsubmit = event => { event.preventDefault(); act(replayTraffic); };
  $('wb-refresh-experiments').onclick = () => act(loadExperiments); $('wb-experiment-select').onchange = () => act(loadComparison);
  $('wb-compare').onclick = () => act(async () => { const a = $('wb-compare-a').value, b = $('wb-compare-b').value; if (!a || !b || a === b) throw new Error('请选择两份不同的报告'); const [before, after, result] = await Promise.all([api(`/runs/${a}`), api(`/runs/${b}`), api(`/comparisons?baselineRunId=${a}&candidateRunId=${b}`)]); ++comparisonSequence; $('wb-experiment-select').value = ''; renderComparison(before, after, result.comparison); });
  $('wb-refresh-failures').onclick = () => act(loadFailures);
  $('wb-draft-filter').onsubmit = event => {
    event.preventDefault();
    changeDraftPage(1, $('wb-draft-search').value.trim());
  };
  $('wb-draft-clear').onclick = () => changeDraftPage(1, '');
  $('wb-draft-prev').onclick = () => changeDraftPage(Math.max(1, draftPage - 1));
  $('wb-draft-next').onclick = () => changeDraftPage(draftPage + 1);
  $('wb-online-source').onchange=()=>showDraft();
  $('wb-online-form').onsubmit=event=>{event.preventDefault();act(()=>reviewDraft(false));};
  $('wb-draft-reject').onclick=()=>act(()=>reviewDraft(true));
  $('wb-failure-prev').onclick = () => act(async () => { failurePage = Math.max(1, failurePage - 1); await loadFailures(); });
  $('wb-failure-next').onclick = () => act(async () => { ++failurePage; await loadFailures(); });
  $('wb-rerun').onclick = () => act(async () => {
    const result = await api(`/runs/${report.runId}/rerun`, 'POST', {});
    message('已创建新的评测任务，原报告仍可查看。');
    openRun(result.runId);
    if (result.experimentId) await loadExperiments();
  });
  $('wb-cancel').onclick = () => act(async () => { await api(`/runs/${report.runId}/cancel`, 'POST', {}); message('已请求取消。已产生的结果会保留，取消后的报告不能设置基线。'); openRun(report.runId); });
  $('wb-baseline').onclick = () => act(async () => { await api('/baselines', 'PUT', { runId: report.runId, suiteId: report.suiteId, executionMode: report.executionMode }); message('已设为比较基线，后续相同场景的报告会自动对照。'); openRun(report.runId); });
  $('wb-export').onclick = () => { const link = document.createElement('a'); link.href = `/api/evaluations/runs/${report.runId}/export`; link.download = `evaluation-${report.runId}.json`; link.click(); };
  retryPanel = createRetryPanel($('evaluation-retry'));
  const clearReport = () => {
    report = undefined;
    retryPanel.clear();
    for (const id of ['wb-export', 'wb-cancel', 'wb-baseline', 'wb-rerun']) $(id).disabled = true;
    $('wb-rerun').hidden = $('wb-rerun-release').hidden = true;
    $('wb-progress').textContent = '等待报告';
  };
  window.addEventListener('evaluation-selection', clearReport);
  window.addEventListener('evaluation-load-error', clearReport);
  window.addEventListener('evaluation-report', event => updateRun(event.detail));
  window.addEventListener('evaluation-capture', event => act(async () => { const { runId, scenarioId, repetition } = event.detail; await api('/failures', 'POST', { runId, scenarioId, repetition, title: `${names[scenarioId] || scenarioId} · 回归检查` }); message('已保存失败案例，可在“失败案例”中修复后重跑。'); await loadFailures(); selectTab('failures'); }));
  window.addEventListener('hashchange', () => { if (window.location.hash.split('?')[0] === '#evaluations' && !catalog) act(initialize); });
  $('quality-refresh').addEventListener('click', () => { if (!catalog) act(initialize); });
  if (window.location.hash.split('?')[0] === '#evaluations') act(initialize);
  setInterval(() => {
    if (window.location.hash.split('?')[0] !== '#evaluations' || !catalog || busy || document.hidden) return;
    loadQueue();
    const onError=error=>message(error.message,true);
    if (!$('wb-experiment').hidden) {
      if ($('wb-experiment-select').value && !$('wb-comparison').querySelector('.wb-pair-answers')) loadComparison().catch(onError);
    }
    else if (!$('wb-failures').hidden && !editingFailure()) loadFailures({automatic:true}).catch(onError);
  }, 5000);
}

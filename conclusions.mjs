const labels={PENDING_REVIEW:'有样本待复核',INCOMPLETE:'评测尚未完整结束',NEEDS_ATTENTION:'有问题需要处理',PASSED_OBSERVED:'本次样本通过',NO_SAMPLES:'尚无有效样本'};
const groups={environment:'环境/依赖',quality:'回答或业务结果',safety:'安全与审批',timeout:'超时',budget:'超预算',cancelled:'取消'};
const node=(tag,text,cls)=>{const n=document.createElement(tag);n.textContent=text||'';if(cls)n.className=cls;return n;};
export function pairedText(pair) {
 const parts = [`配对 ${pair.pairedCount}`, `改善 ${pair.improved}`, `退步 ${pair.regressed}`];
 if (pair.executionErrorPairs) parts.push(`执行异常 ${pair.executionErrorPairs} 对`);
 if (pair.pendingPairs) parts.push(`待复核 ${pair.pendingPairs} 对`);
 if (!pair.sufficient) parts.push('样本较少');
 return parts.join(' · ');
}

export function latencyText(pair) {
 const count = pair.latencyPairs ?? 0;
 const excluded = pair.latencyExcluded ? `，排除 ${pair.latencyExcluded} 对` : '';
 if (!count || pair.latencyMeanDeltaMs == null) return '无可比较的回答耗时' + excluded;
 const interval = pair.latencyInterval;
 const suffix = interval ? `，95% 描述区间 ${interval.low.toFixed(0)}～${interval.high.toFixed(0)} ms` : '，不足 5 对，不展示区间';
 return `耗时均值差 ${pair.latencyMeanDeltaMs.toFixed(0)} ms（${count} 对${excluded}）` + suffix;
}

export function conclusionText(report,comparison){
 const analysis=report.analysis;
 if(!analysis)return '旧报告未附结论分析，可查看原始指标与证据。';
 const parts=[labels[analysis.conclusion]||analysis.conclusion,`${analysis.sampleCount} 个执行样本 · ${analysis.failedCases} 个未通过/未完成`];
 if(analysis.pendingCount)parts.push(`${analysis.pendingCount} 个待复核，未计入通过率`);
 if(report.manifest?.retry)return '定向重跑 · 仅供排查 · ' + parts.join('，');
 if(!comparison)parts.push('没有兼容基线结论，不能判断相对改善');
 else if(comparison.comparison?.paired)parts.push(pairedText(comparison.comparison.paired));
 return parts.join('；');
}
const sources = {...groups, model:'模型调用或回答', prompt:'提示词', tool:'工具调用', data:'数据源', timeout:'超时', other:'执行状态', unknown:'待排查'};
export const retryReason = category => Object.hasOwn(sources, category) ? sources[category] : '待排查';
export function attributionRows(analysis) {
  return (analysis?.attributions || []).map(item => ({
    label: retryReason(item.category) + (item.inferred ? ' · 线索' : ''),
    caseKey: item.scenarioId + ':' + item.repetition,
    detail: item.scenarioId + ' · 第 ' + item.repetition + ' 次 · ' + item.evidence,
  }));
}
function renderAttribution(host, analysis) {
  const rows = attributionRows(analysis);
  if (!rows.length) return;
  const section = node('details', '', 'attribution-list');
  section.open = rows.length <= 3;
  section.append(node('summary', '失败归因 · ' + rows.length + ' 条记录'));
  for (const row of rows) {
    const item = node('div');
    const button = node('button', '查看证据', 'wb-secondary');
    button.type = 'button';
    button.onclick = () => {
      const target = document.querySelector('[data-case-key="' + CSS.escape(row.caseKey) + '"]');
      if (target) { target.open = true; target.scrollIntoView({block:'center'}); }
    };
    item.append(node('strong', row.label), node('span', row.detail), button);
    section.append(item);
  }
  host.append(section);
}
export function scenarioProgress(s) {
 const rated = s.ratedCount ?? s.sampleCount;
 const verdict = rated ? `${s.passedCount}/${rated} 通过` : '暂无判定';
 return verdict + (s.pendingCount ? ' · '+s.pendingCount+' 待复核' : '')
   + (s.executionErrorCount ? ' · '+s.executionErrorCount+' 执行异常' : '');
}

export function renderConclusion(host,report,comparison){
 if(!host)return;host.replaceChildren(node('h3',conclusionText(report,comparison)));
 const counts = report.analysis?.retry?.counts;
 const groupsToShow = counts && Object.keys(counts).length ? counts : report.analysis?.failureGroups || {};
 for (const [key, count] of Object.entries(groupsToShow)) host.append(node('span', retryReason(key) + ' ' + count, 'conclusion-tag'));
 renderAttribution(host,report.analysis);
 const pairs=comparison?.comparison?.paired;
 if(pairs)host.append(node('p',`未配对：基线 ${pairs.baselineUnmatched} / 当前 ${pairs.candidateUnmatched}。${latencyText(pairs)}。`,'diagnostic-note'));
 for(const metric of comparison?.comparison?.metricDeltas||[]){if(metric.name==='estimated_model_cost')host.append(node('p',metric.comparable&&metric.delta!=null?`同口径主执行费用：${metric.before.toFixed(6)} → ${metric.after.toFixed(6)}，变化 ${metric.delta>=0?'+':''}${metric.delta.toFixed(6)}（币种见费用指标）。`:`费用变化：${metric.reason||'缺少可比较费用，不能计算节省率'}`,'diagnostic-note'));}
 const regressions=comparison?.comparison?.scenarioDiffs?.filter(x=>x.assertionRegression && x.qualityComparable !== false)||[];
 for(const item of regressions){const button=node('button',`查看退步：${item.scenarioId} · 第 ${item.repetition} 次`,'wb-secondary');button.onclick=()=>{const target=document.querySelector(`[data-case-key="${CSS.escape(item.scenarioId+':'+item.repetition)}"]`);if(target){target.open=true;target.scrollIntoView({behavior:'smooth',block:'center'});}};host.append(button);}
 const weak=report.analysis?.scenarios?.filter(s=>!s.sufficient)||[];
 if(weak.length)host.append(node('p',`${weak.length} 个场景少于 5 次执行；不能据此宣称稳定。重复运行也不等于独立业务样本。`,'diagnostic-note'));
 const stability=document.createElement('details');stability.className='scenario-stability';stability.append(node('summary','各场景的样本与波动'));
 for(const scenario of report.analysis?.scenarios||[]){const ci=scenario.interval;stability.append(node('p',`${scenario.scenarioId}：${scenarioProgress(scenario)}${ci?`，成功率 95% Wilson 区间 ${(ci.low*100).toFixed(1)}%～${(ci.high*100).toFixed(1)}%`:''}；${scenario.hasVariation==null?'单次样本无法判断波动':scenario.hasVariation?'重复结果有差异':'已观察结果一致'}。`,'diagnostic-note'));}
 if(report.analysis?.scenarios?.length)host.append(stability);
 host.append(node('p','规则检查、真实模型实验、人工意见分别呈现；此结论不替代提示词发布门禁。','diagnostic-note'));
}

const beijingClock = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
});

export function evaluationTime(value, precision = 'minute') {
  if (typeof value !== 'string' || !value.trim()) return '—';
  const raw = value.trim().replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T')
    .replace(/\.(\d{3})\d+/, '.$1').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const instant = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : raw + 'Z');
  if (!Number.isFinite(instant.getTime())) return '—';
  const parts = Object.fromEntries(beijingClock.formatToParts(instant).map(p => [p.type, p.value]));
  const {year, month, day, hour, minute, second} = parts;
  if (precision === 'day') return month + '/' + day;
  const time = year + '-' + month + '-' + day + ' ' + hour + ':' + minute;
  return precision === 'second' ? time + ':' + second : time;
}

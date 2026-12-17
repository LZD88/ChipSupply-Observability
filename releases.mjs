export function releaseNumber(value, suffix = '') { return value == null ? '—' : `${Number(value).toFixed(2)}${suffix}`; }
const labels = { stable: '稳定版', canary: '试用版', historical: '历史版本', direct: '直接回复', legacy: '旧会话' };
function node(tag, text, className) { const el = document.createElement(tag); if (text != null) el.textContent = text; if (className) el.className = className; return el; }
async function api(path) {
  const response = await fetch(`/api/prompt-releases/${path}`, { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) { const error = new Error([401, 403].includes(response.status) ? '请先登录采购助手，并开通 prompt:view 权限。' : `发布记录暂时不可用（${response.status}），请稍后刷新。`); error.status = response.status; throw error; }
  return response.json();
}
export function releaseAdvice(state, observations) {
  const item = observations.releaseAdvice;
  if (!state.canary || !item) return null;
  if (!item.releaseId || item.revision == null || item.revision !== state.revision || item.releaseId !== state.releaseId)
    return {title:'继续观察',reason:'试用版本有变化，请刷新后再判断。',tone:'pending'};
  const title = {promote:'全面发布',rollback:'回滚',observe:'继续观察'}[item.action];
  const tone = {rollback:'firing', promote:'ok', observe:'pending'}[item.action];
  return {title:title || '继续观察', reason:item.reason, tone:tone || 'pending'};
}
export function effectRows({ before, after, delta }) {
  const format = (key, value, currency, change=false) => {
    if (value == null) return '—';
    const rate = key.endsWith('Rate');
    const suffix = rate ? (change ? ' 个百分点' : '%') : key === 'unitCost' ? ' '+currency : ' 秒';
    const digits = key === 'unitCost' ? 6 : 2;
    const display = Number((value * (rate ? 100 : 1)).toFixed(digits));
    return (change && display > 0 ? '+' : '') + display.toFixed(digits) + suffix;
  };
  return [['successRate','成功率'], ['p95Seconds','P95 耗时'], ['unitCost','平均单次费用'], ['negativeRate','负反馈率']]
    .map(([key,label]) => {
      const difference = delta[key];
      const better = key === 'successRate' ? difference > 0 : difference < 0;
      const tone = !difference ? '' : better ? 'improved' : 'regressed';
      return { label, tone, left:format(key,before[key],before.currency), right:format(key,after[key],after.currency),
        change:format(key,difference,after.currency,true) };
    });
}

function renderReport(host, report) {
  if (!report) { host.replaceChildren(node('p','暂无正式发布记录。试用版本转为正式版后，这里会自动生成对比。')); return; }
  if (report.expired) { host.replaceChildren(node('p','本次发布已超出 30 天的样本保留期。')); return; }
  const {before, after} = report;
  const time = value => String(value).replace('T',' ').slice(0,19);
  host.replaceChildren(node('p', `${time(report.promotedAt)} 正式上线 · ${before.version} → ${after.version}`, 'effect-version'),
    node('p', `统计范围 ${time(report.start)} 至 ${time(report.end)}，前后等长，单侧最多 24 小时。${report.stopped ? '已在后续发布变更时截止。' : ''}`));
  const wrap = node('div',null,'table-scroll'), table = node('table'), header = node('tr');
  for (const field of ['指标',`上线前 · ${before.completedCount} 次`,`上线后 · ${after.completedCount} 次`,'变化']) header.append(node('th',field));
  table.append(header);
  for (const item of effectRows(report)) {
    const row = node('tr');
    row.append(node('td',item.label), node('td',item.left), node('td',item.right), node('td',item.change,item.tone));
    table.append(row);
  }
  wrap.append(table); host.append(wrap);
  const n = Math.min(before.completedCount,after.completedCount);
  if (n < 20) host.append(node('p', n ? '至少一侧不足 20 次，变化仅供参考。' : '尚未收集到两侧的完整请求，请稍后刷新。', 'effect-hint'));
  host.append(node('p', `仅统计这次发布中正式版成功或失败的请求。负反馈按请求去重（上线前 ${before.negativeCount} 次，上线后 ${after.negativeCount} 次），占各自完整请求的比例。反馈可能延迟。`),
    node('p', `有耗时记录 ${before.durationSamples} / ${after.durationSamples} 次，完整计价 ${before.costSamples} / ${after.costSamples} 次（前 / 后）。数据缺失或计价口径不一致时不计算相应差值。`));
}

export function bootReleaseView() {
  const view = document.getElementById('releases-view'); if (!view) return;
  let generation = 0;
  let reportSequence = 0;
  const selector = document.getElementById('effect-release'), host = document.getElementById('effect-report');
  async function loadEffect() {
    const current = ++reportSequence;
    host.replaceChildren(node('p','正在统计正式发布效果…'));
    try {
      const suffix = selector.value ? '?releaseId='+encodeURIComponent(selector.value) : '';
      const {report} = await api('report'+suffix);
      if (current === reportSequence) renderReport(host, report);
    } catch (error) {
      if (current === reportSequence) host.replaceChildren(node('p', error.message, 'release-error'));
    }
  }
  selector.addEventListener('change',loadEffect);

  async function load() {
    if (window.location.hash.split('?')[0] !== '#releases') return;
    const current = ++generation;
    ++reportSequence; selector.disabled = true; host.replaceChildren();
    const status = document.getElementById('release-status'); status.replaceChildren(node('p', '正在读取持久化发布记录…'));
    try {
      const [state, observations, history] = await Promise.all([api('state'), api('observations'), api('history')]);
      if (generation !== current) return;
      const selected = selector.value;
      selector.replaceChildren(new Option('最近一次正式发布',''));
      for (const entry of history.events) {
        const target = entry.event?.after;
        if (entry.action === 'promote' && target?.releaseId) {
          selector.append(new Option(String(entry.created_at).replace('T',' ').slice(0,16)+' · '+target.stable,target.releaseId));
        }
      }
      if ([...selector.options].some(item => item.value === selected)) selector.value = selected;
      selector.disabled = selector.options.length < 2;
      loadEffect();
      const advice = releaseAdvice(state, observations);
      if (advice) {
        const banner = node('div', null, 'alert-rule '+advice.tone);
        banner.append(node('strong', '发布建议 · '+advice.title), node('div', advice.reason),
          node('small', '此建议不会执行发布操作。'));
        status.replaceChildren(banner);
      } else {
        const hint = state.canary ? '试用进行中，暂无发布建议。' :
          state.status === 'PROMOTED' ? '已正式上线，效果见下方报告。' : '当前没有进行中的试用。';
        status.replaceChildren(node('p', state.enabled ? hint+' · 数据来自 MySQL' : '发布开关关闭 · 当前仅查看已有记录。'));
      }
      const cards = document.getElementById('release-cards'); cards.replaceChildren();
      for (const [title, value, detail] of [['稳定版本', state.stable, '默认使用'], ['试用版本', state.canary || '暂无', `${state.percentage}% 新会话`], ['发布状态', state.status, `修订 ${state.revision}`]]) { const card = node('article', null, 'kpi accent-green'); card.append(node('span', title), node('strong', value), node('small', detail)); cards.append(card); }
      const table = document.getElementById('release-comparison'); table.replaceChildren();
      const header = node('tr'); ['分组', '完整请求', '成功率', 'P50', 'P95', '有用量 / 完整请求', '估算费用 USD', '样本状态'].forEach(t => header.append(node('th', t))); table.append(header);
      for (const [arm, data] of Object.entries(observations.cohorts)) { const row = node('tr'); [labels[arm] || arm, data.completedCount, releaseNumber(data.successRate == null ? null : data.successRate * 100, '%'), releaseNumber(data.p50Seconds, 's'), releaseNumber(data.p95Seconds, 's'), `${data.usageSamples} / ${data.completedCount}`, releaseNumber(data.estimatedCostUsd), data.sufficient ? '样本充足' : '样本不足'].forEach(v => row.append(node('td', String(v)))); table.append(row); }
      const pending = document.getElementById('release-pending'); pending.replaceChildren();
      for (const item of observations.pendingApprovals) pending.append(node('p', `${item.version} · ${item.count} 个会话待审批，恢复时沿用原版本。`));
      const timeline = document.getElementById('release-history'); timeline.replaceChildren();
      for (const gate of history.gates) { const entry = node('details'); entry.append(node('summary', `${gate.candidate_version} · ${gate.passed ? '门禁通过' : '门禁阻止'} · ${gate.created_at}`), node('pre', JSON.stringify(gate.evidence, null, 2))); timeline.append(entry); }
      for (const event of history.events) timeline.append(node('p', `${event.created_at} · ${event.actor} · ${event.action} · 修订 ${event.revision}`));
      if (!history.gates.length && !history.events.length) timeline.append(node('p', '暂无门禁或发布记录。'));
    } catch (error) { if (generation === current) {
      for (const id of ['release-cards', 'release-comparison', 'release-pending', 'release-history']) document.getElementById(id).replaceChildren();
      status.replaceChildren(node('p', error.message, 'release-error'));
    } }
  }
  document.getElementById('show-releases').addEventListener('click', () => { window.location.hash = 'releases'; });
  window.addEventListener('hashchange', load);
  const refresh = node('button', '刷新发布记录', 'release-refresh'); refresh.type = 'button'; refresh.addEventListener('click', load); view.querySelector('.intro').append(refresh);
  load();
}
if (typeof document !== 'undefined') bootReleaseView();

export function timelineRows(stages,duration) {
  const total=Number.isFinite(duration)&&duration>0?duration:1;
  return (stages||[]).filter(s=>Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>=s.start).map(s=>({
    ...s,left:Math.min(100,Math.max(0,s.start/total*100)),width:Math.max(.003,(Math.min(total,s.end)-Math.max(0,s.start))/total)*100,
    seconds:s.end-s.start,depth:s.parent?1:0
  }));
}
const stageNames = {input_check:'输入安全检查',classification:'识别请求',preparation:'准备环境',
  model:'模型推理',tool:'工具调用',sandbox:'沙箱执行',standard_quote:'标准比价'};

export function flameRows(stages, duration) {
  const lanes = [], rows = [];
  for (const item of timelineRows(stages,duration).sort((a,b)=>a.start-b.start || b.end-a.end)) {
    const start = Math.max(0,item.start), end = Math.min(duration,item.end);
    if (!(end > start)) continue;
    const parent = rows.findLast(r => r.end >= end && r.start <= start &&
      (item.parent ? r.intervalId === item.parent : (r.start < start || r.end > end)));
    let lane = parent ? parent.lane + 1 : 0;
    while (lanes[lane] > start) lane++;
    lanes[lane] = end;
    rows.push({...item,start,end,lane,seconds:end-start,width:(end-start)/duration*100});
  }
  return rows;
}

function flameChart(host, data) {
  const rows = flameRows(data.stages,data.durationSeconds);
  if (!rows.length) return;
  const chart = document.createElement('div'), selection = document.createElement('p');
  chart.className = 'flame-chart';
  selection.setAttribute('aria-live','polite');
  selection.className = 'flame-caption';
  function paint(from, until) {
    chart.replaceChildren();
    const root = document.createElement('button');
    root.type = 'button';
    root.className = 'flame-root';
    root.textContent = (from || until < data.durationSeconds ? '返回完整请求' : '请求全程') +
      ' · ' + data.durationSeconds.toFixed(2) + ' 秒';
    root.onclick = () => paint(0,data.durationSeconds);
    chart.append(root);
    selection.textContent = '点击色块可查看时长和放大区间。蓝色为模型，青色为工具，橙色为沙箱。';
    const lanes = new Map();
    for (const row of rows) {
      const a = Math.max(row.start,from), b = Math.min(row.end,until);
      if (b <= a) continue;
      if (!lanes.has(row.lane)) {
        const lane = document.createElement('div');
        lane.className = 'flame-lane';
        lanes.set(row.lane,lane);
      }
      const label = (stageNames[row.stage] || '处理阶段') + (row.name ? ' · ' + row.name : '');
      const block = document.createElement('button');
      block.type = 'button';
      block.dataset.kind = row.stage;
      block.style.left = (a-from)/(until-from)*100+'%';
      block.style.width = (b-a)/(until-from)*100+'%';
      block.textContent = label+' '+row.seconds.toFixed(2)+'s';
      block.title = label+' · '+row.start.toFixed(3)+' 至 '+row.end.toFixed(3)+' 秒 · 耗时 '+
        row.seconds.toFixed(3)+' 秒'+(row.status==='error'?' · 执行失败':'');
      block.setAttribute('aria-label',block.title);
      block.onfocus = block.onmouseenter = () => { selection.textContent = block.title; };
      block.onclick = () => { paint(row.start,row.end); selection.textContent=block.title; };
      lanes.get(row.lane).append(block);
    }
    for (const [,lane] of [...lanes].sort(([a],[b])=>a-b)) chart.append(lane);
  }
  paint(0,data.durationSeconds);
  host.append(chart,selection);
}

export function renderTimeline(host,data) {
  const rows=timelineRows(data.stages,data.durationSeconds);
  const names = stageNames;
  const section=document.createElement('section');section.className='request-timeline';section.setAttribute('aria-label','请求耗时时间轴');
  const heading=document.createElement('h3');heading.textContent='请求耗时火焰图';section.append(heading);
  const hint=document.createElement('p');hint.className='diagnostic-note';hint.textContent=`横轴为请求开始后经过的时间；重叠代表同时执行，不能相加。${data.firstAnswerSeconds==null?'未产生主答案':`主答案从 ${data.firstAnswerSeconds.toFixed(2)} 秒开始`}。`;section.append(hint);
  flameChart(section,data);
  const details = document.createElement('details'), summary = document.createElement('summary');
  summary.textContent = '逐项查看耗时（'+rows.length+'）';
  if (rows.length) { details.append(summary); section.append(details); }
  for(const row of rows){
    const item=document.createElement('div');item.className='timeline-row'+(row.status==='error'?' timeline-error':'');
    const label=document.createElement('span');label.textContent=`${names[row.stage]||'处理阶段'}${row.name?' · '+row.name:''}${row.parent?'（嵌套）':''}`;
    const track=document.createElement('div');track.className='timeline-track';
    const bar=document.createElement('i');bar.style.left=row.left+'%';bar.style.width=Math.min(row.width,100-row.left)+'%';bar.title=`${row.start.toFixed(2)}–${row.end.toFixed(2)} 秒`;track.append(bar);
    if(data.firstAnswerSeconds!=null){const mark=document.createElement('b');mark.style.left=Math.min(100,data.firstAnswerSeconds/Math.max(data.durationSeconds,.001)*100)+'%';mark.title='主答案开始';track.append(mark);}
    const time=document.createElement('small');time.textContent=`${row.seconds.toFixed(2)} 秒${row.status==='error'?' · 出错':row.status==='incomplete'?' · 未完成':''}`;
    item.append(label,track,time);details.append(item);
  }
  if(!rows.length){const p=document.createElement('p');p.textContent='此记录未采集阶段区间，可查看总耗时与已有用量。';section.append(p);}
  host.append(section);
}

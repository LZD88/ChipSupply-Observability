export function timelineRows(stages,duration) {
  const total=Number.isFinite(duration)&&duration>0?duration:1;
  return (stages||[]).filter(s=>Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.end>=s.start).map(s=>({
    ...s,left:Math.min(100,Math.max(0,s.start/total*100)),width:Math.max(.003,(Math.min(total,s.end)-Math.max(0,s.start))/total)*100,
    seconds:s.end-s.start,depth:s.parent?1:0
  }));
}
export function renderTimeline(host,data) {
  const rows=timelineRows(data.stages,data.durationSeconds);
  const names={input_check:'安全检查',classification:'识别请求',preparation:'准备环境',model:'模型处理',tool:'业务工具',standard_quote:'标准比价'};
  const section=document.createElement('section');section.className='request-timeline';section.setAttribute('aria-label','请求耗时时间轴');
  const heading=document.createElement('h3');heading.textContent='时间用在哪里';section.append(heading);
  const hint=document.createElement('p');hint.className='diagnostic-note';hint.textContent=`横轴为请求开始后经过的时间；重叠代表同时执行，不能相加。${data.firstAnswerSeconds==null?'未产生主答案':`主答案从 ${data.firstAnswerSeconds.toFixed(2)} 秒开始`}。`;section.append(hint);
  for(const row of rows){
    const item=document.createElement('div');item.className='timeline-row'+(row.status==='error'?' timeline-error':'');
    const label=document.createElement('span');label.textContent=`${names[row.stage]||'处理阶段'}${row.name?' · '+row.name:''}${row.parent?'（嵌套）':''}`;
    const track=document.createElement('div');track.className='timeline-track';
    const bar=document.createElement('i');bar.style.left=row.left+'%';bar.style.width=Math.min(row.width,100-row.left)+'%';bar.title=`${row.start.toFixed(2)}–${row.end.toFixed(2)} 秒`;track.append(bar);
    if(data.firstAnswerSeconds!=null){const mark=document.createElement('b');mark.style.left=Math.min(100,data.firstAnswerSeconds/Math.max(data.durationSeconds,.001)*100)+'%';mark.title='主答案开始';track.append(mark);}
    const time=document.createElement('small');time.textContent=`${row.seconds.toFixed(2)} 秒${row.status==='error'?' · 出错':row.status==='incomplete'?' · 未完成':''}`;
    item.append(label,track,time);section.append(item);
  }
  if(!rows.length){const p=document.createElement('p');p.textContent='此记录未采集阶段区间，可查看总耗时与已有用量。';section.append(p);}
  host.append(section);
}

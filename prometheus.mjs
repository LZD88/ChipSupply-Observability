export function combinedExpression(expressions) {
  const unique = new Map();
  for(const [key, expression] of Object.entries(expressions)) {
    if(!/^[A-Za-z0-9_]{1,64}$/.test(key))throw new Error('invalid metric key');
    const current=unique.get(expression);if(current)current.push(key);else unique.set(expression,[key]);
  }
  return {expression:[...unique].map(([expression,keys])=>`label_replace((${expression}), "dashboard_key", "${keys[0]}", "", "")`).join(' or '), aliases:[...unique.values()]};
}
export async function queryBatch(expressions,{signal,time=Math.floor(Date.now()/1000),fetcher=fetch}={}) {
  const {expression,aliases}=combinedExpression(expressions);
  if(!expression)return {};
  const response=await fetcher('/prometheus/api/v1/query?'+new URLSearchParams({query:expression,time:String(time)}),{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000),cache:'no-store'});
  if(!response.ok)throw new Error(`Prometheus HTTP ${response.status}`);
  const payload=await response.json();if(payload.status!=='success')throw new Error('指标暂不可用');
  const result=Object.fromEntries(Object.keys(expressions).map(key=>[key,[]]));
  for(const row of payload.data?.result||[]) {
    const key=row.metric?.dashboard_key;if(!Object.hasOwn(result,key))continue;
    const {dashboard_key:_,...metric}=row.metric;result[key].push({...row,metric});
  }
  for(const keys of aliases)for(const key of keys.slice(1))result[key]=result[keys[0]];
  return result;
}
export function metricNumber(rows,route) {
  const row=route===undefined?rows?.[0]:rows?.find(row=>row.metric?.route===route);
  const raw=row?.value?.[1];return raw==null||raw===''||!Number.isFinite(Number(raw))?null:Number(raw);
}

// Only public origins belong here. Internal proxy endpoints may not be reachable from the browser.
const ports={assistant:3000,erp:8082,grafana:3001,prometheus:9090,rabbitmq:15672,
  higress:18001,nacos:18848,langfuse:13000}
let configured={}

export function serviceUrl(service,path='/',config=configured,page=location.href) {
  if(!Object.hasOwn(ports,service))throw new Error('Unknown service')
  const target=new URL(page)
  const port=config?.assistantPort
  target.port=service==='assistant'&&Number.isInteger(port)&&port>0&&port<=65535?port:ports[service]
  let origin=target.origin
  const value=config?.[service+'Url']
  if(typeof value==='string' && /^https?:\/\/[^\s\\/?#@]+\/?$/i.test(value)){
    try {
      const url=new URL(value)
      if(url.hostname && url.port!=='0')origin=url.origin
    } catch { /* An invalid override does not disable other links. */ }
  }
  const result=new URL(path,origin)
  if(result.origin!==origin)throw new Error('Expected a service-relative path')
  return result.href
}

export function traceUrl(traceId,config=configured,page=location.href) {
  const left=JSON.stringify({datasource:'tempo',queries:[{refId:'A',query:traceId,queryType:'traceql'}],
    range:{from:'now-1h',to:'now'}})
  return serviceUrl('grafana','/explore?left='+encodeURIComponent(left),config,page)
}

export function setServiceLink(link,service,path='/') {
  link.dataset.service=service
  link.dataset.path=path
  const overrides=service==='langfuse'&&link.dataset.fallbackOrigin
    ? {langfuseUrl:link.dataset.fallbackOrigin,...configured} : configured
  const href=serviceUrl(service,path,overrides)
  if(link.dataset.telemetry){
    link.dataset.href=href
    if(link.getAttribute('aria-disabled')!=='false'){
      link.removeAttribute('href')
      return
    }
  }
  link.href=href
}

if(typeof document!=='undefined'){
  const update=()=>document.querySelectorAll('a[data-service]').forEach(link=>{
    try {setServiceLink(link,link.dataset.service,link.dataset.path)}
    catch {link.removeAttribute('href');delete link.dataset.href}
  })
  update()
  fetch('/telemetry/links',{cache:'no-store',signal:AbortSignal.timeout(3000)})
    .then(response=>response.ok?response.json():null)
    .then(config=>{if(config){configured=config;update()}}).catch(()=>{})
}

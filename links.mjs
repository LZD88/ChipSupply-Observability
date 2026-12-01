// Local native deployments can select another assistant port without stale cross-app links.
export function rewriteAssistantLink(value, origin) {
  try {
    const link = new URL(value), target = new URL(origin)
    if (link.port !== '3000' || !['localhost', '127.0.0.1', location.hostname].includes(link.hostname)) return value
    return target.origin + link.pathname + link.search + link.hash
  } catch { return value }
}
if (typeof document !== 'undefined') {
  fetch('/telemetry/links', {cache:'no-store',signal:AbortSignal.timeout(3000)}).then(r=>r.ok?r.json():null).then(config=>{
    if(!config?.assistantUrl)return
    const update=()=>{for(const link of document.querySelectorAll('a[href]')){const previous=link.href,next=rewriteAssistantLink(previous,config.assistantUrl);if(next!==previous)link.href=next}}
    update();new MutationObserver(update).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['href']})
  }).catch(()=>{})
}

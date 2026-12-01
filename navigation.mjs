export function dashboardLocation(hash) {
  const [route, query = ''] = String(hash).split('?')
  const params = new URLSearchParams(query)
  const runId = params.get('runId')
  return { view: ['#evaluations', '#releases'].includes(route) ? route : '#overview',
    runId: runId && /^[a-f0-9-]{36}$/.test(runId) ? runId : null }
}

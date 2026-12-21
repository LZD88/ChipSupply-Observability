import {updateTelemetry} from '../quality.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {serviceUrl,traceUrl,setServiceLink} from '../links.mjs'

const page='http://vm.example.test:3002/#overview'

test('public service origins preserve paths, evidence and trace queries',()=>{
  const config={assistantUrl:'http://vm.example.test:3003',grafanaUrl:'https://grafana.example.test/'}
  assert.equal(serviceUrl('assistant','/#prompt-releases',config,page),'http://vm.example.test:3003/#prompt-releases')
  assert.equal(serviceUrl('erp','/#orders',config,page),'http://vm.example.test:8082/#orders')
  const url=new URL(traceUrl('a/b?c&d',config,page))
  assert.equal(url.origin,'https://grafana.example.test')
  assert.equal(url.pathname,'/explore')
  assert.equal(JSON.parse(url.searchParams.get('left')).queries[0].query,'a/b?c&d')
})

test('unset and invalid origins use the browser host and preserve the target service port',()=>{
  for(const grafanaUrl of [null,'file:///tmp','http://user@host','https://host/path','http://host:90000']){
    assert.equal(new URL(traceUrl('abc',{grafanaUrl},page)).origin,'http://vm.example.test:3001')
  }
  assert.equal(serviceUrl('prometheus','/targets',{},page),'http://vm.example.test:9090/targets')
  assert.equal(serviceUrl('assistant','/',{assistantPort:3005},page),'http://vm.example.test:3005/')
  assert.equal(serviceUrl('rabbitmq','/',{},'http://localhost:3002'),'http://localhost:15672/')
})

test('trace follows the VM origin and the active health probe through outage and recovery',()=>{
  global.location=new URL(page)
  const link={
    dataset:{telemetry:'tempo',label:'Trace A'},
    getAttribute(name){return this[name]},
    setAttribute(name,value){this[name]=value},
    removeAttribute(name){delete this[name]},
  }
  global.document={querySelectorAll:()=>[link]}
  try {
    setServiceLink(link,'grafana','/explore?left=abc')
    updateTelemetry({tempo:false})
    assert.equal(link.href,undefined)
    updateTelemetry({tempo:true})
    assert.equal(link.href,'http://vm.example.test:3001/explore?left=abc')
    assert.equal(link['aria-disabled'],'false')
    updateTelemetry({tempo:false})
    setServiceLink(link,'grafana',link.dataset.path)
    assert.equal(link.href,undefined)
    updateTelemetry({tempo:true})
    assert.equal(link.href,link.dataset.href)
  } finally {delete global.location;delete global.document}
})

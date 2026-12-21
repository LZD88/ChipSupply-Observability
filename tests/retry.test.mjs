import test from 'node:test';
import assert from 'node:assert/strict';
import { createRetryPanel, retrySelection, retryUsageLabel } from '../workbench.mjs';
import { createQualityReads } from '../quality.mjs';

const counts = {timeout:5, model:3};
const source = id => ({runId:id, status:'COMPLETED', executionMode:'experiment',
  analysis:{sampleCount:100, retry:{eligible:true, counts}}});
const flush = () => new Promise(resolve => setImmediate(resolve));

// Use a small DOM boundary. The panel owns all selection, cost and request behavior.
class Element {
  constructor(tag) { this.tag = tag; this.children = []; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  find(tag) { return [this, ...this.children.flatMap(item => item.find('*'))].filter(n => tag === '*' || n.tag === tag); }
}
function setup(t, options) {
  globalThis.document = {createElement: tag => new Element(tag)};
  t.after(() => {delete globalThis.document;});
  const host = new Element('section');
  return {host, panel:createRetryPanel(host, options)};
}

test('100 samples with two failure groups only select the requested 8, 5 or 0 attempts', () => {
  assert.deepEqual(retrySelection(counts, new Set(['timeout','model'])), {categories:['model','timeout'],expectedCount:8});
  assert.equal(retrySelection(counts, new Set(['timeout'])).expectedCount, 5);
  assert.equal(retrySelection(counts, new Set()).expectedCount, 0);
});

test('only a confirmed selection posts, with the same idempotency key after a lost response', async t => {
  const writes = [], opened = [];
  let confirm = false;
  const previous = globalThis.fetch;
  t.after(() => {globalThis.fetch = previous;});
  globalThis.fetch = async (path, options) => {
    if (options.method === 'GET') return Response.json({items:[]});
    writes.push({path, ...options});
    if (writes.length === 1) throw new TypeError('connection lost');
    return Response.json({runId:'child'}, {status:202});
  };
  const {host, panel} = setup(t, {open:id=>opened.push(id), confirm:()=>confirm});
  panel.show(source('first'), false, false);
  await flush();
  const button = host.find('button')[0], model = host.find('input')[1];
  assert.equal(button.disabled, true);
  panel.access(true, false);
  model.checked = false;
  model.onchange();
  panel.access(true, true);
  assert.equal(button.disabled, true);
  panel.access(true, false);
  await button.onclick();
  assert.equal(writes.length, 0);
  confirm = true;
  await Promise.all([button.onclick(), button.onclick()]);
  assert.equal(writes.length, 1);
  await flush();
  await button.onclick();
  assert.equal(writes.length, 2);
  assert.deepEqual(opened, ['child']);
  assert.equal(writes[0].path, '/api/evaluations/runs/first/retry-failed');
  assert.deepEqual(JSON.parse(writes[0].body), {categories:['timeout'], expectedCount:5});
  assert.equal(writes[0].headers['X-Requested-With'], 'DeepAgent');
  assert.ok(writes[0].headers['Idempotency-Key']);
  assert.equal(writes[0].headers['Idempotency-Key'], writes[1].headers['Idempotency-Key']);
});

test('history is scoped to the current report, blocks another active retry and links back', async t => {
  const opened = [];
  let resolve;
  const pending = new Promise(done => {resolve = done;});
  const request = path => path.includes('/old/') ? pending : Promise.resolve({items:[
    {runId:'child', sampleCount:8, status:'RUNNING', createdAt:'2026-01-01T00:00:00'}]});
  const {host, panel} = setup(t, {request, open:id=>opened.push(id)});
  panel.show(source('old'), true, false);
  const input = host.find('input')[0];
  input.checked = false; input.onchange();
  panel.show(source('new'), true, false);
  resolve({items:[]});
  await flush();
  assert.equal(host.find('input').every(n=>n.checked), true);
  assert.equal(host.find('button')[0].disabled, true);
  host.find('button')[1].onclick();
  panel.show({runId:'child', retrySummary:{sourceRunId:'new', selectedCount:1, recoveredCount:1,
    changes:[{scenarioId:'light-chat', repetition:2, category:'timeout',status:'TIMED_OUT',after:'PASSED'}]}}, true, false);
  assert.equal(host.find('input').length, 0);
  host.find('button')[0].onclick();
  assert.deepEqual(opened, ['child', 'new']);
  panel.clear();
  assert.equal(host.hidden, true);
  assert.equal(host.children.length, 0);
});

test('unknown usage and unpriced usage remain distinct from a known zero', () => {
  assert.notEqual(retryUsageLabel({}), retryUsageLabel({totalTokens:0,cost:0}));
  assert.match(retryUsageLabel({totalTokens:1380, cost:0.00184, currency:'CNY'}), /1,380 Token.*0\.00184 CNY/);
  assert.match(retryUsageLabel({totalTokens:15, cost:null}), /15 Token.*未知/);
});

test('diagnostic children poll until complete without fetching a baseline', async () => {
  const paths = [], published = [];
  let poll;
  const reads = createQualityReads({request:async path=>{
    paths.push(path);
    return {runId:'child', status:paths.length===1?'RUNNING':'COMPLETED',manifest:{retry:{sourceRunId:'original'}}};
  }, schedule:fn=>{poll=fn;}, report:r=>published.push(r.status)});
  await reads.select('child');
  await poll();
  assert.deepEqual(paths, ['/runs/child','/runs/child']);
  assert.deepEqual(published, ['RUNNING','COMPLETED']);
});

test('a pending retry only locks its source and cannot navigate on return to that source', async t => {
  let complete;
  const pending = new Promise(done => {complete = done;});
  const opened = [];
  let done = false;
  const request = (path, method) => {
    if (method === 'POST') return pending;
    return {items: done ? [{runId:'child', sampleCount:8, status:'QUEUED'}] : []};
  };
  const {host, panel} = setup(t, {request, confirm:()=>true, open:id=>opened.push(id)});
  const first = source('A');
  panel.show(first, true, false);
  await flush();
  const saving = host.find('button')[0].onclick();
  assert.equal(host.find('button')[0].disabled, true);
  panel.show(source('B'), true, false);
  await flush();
  assert.equal(host.find('button')[0].disabled, false);
  panel.show(first, true, false);
  assert.equal(host.find('button')[0].disabled, true);
  done = true;
  complete({runId:'child'});
  await saving;
  await flush();
  assert.deepEqual(opened, []);
  assert.equal(host.find('button')[0].disabled, true);
  host.find('button')[1].onclick();
  assert.deepEqual(opened, ['child']);
});

test('unavailable history and blocked sources cannot launch another paid task', async t => {
  let writes = 0;
  const request = async (_path, method) => {
    if (method === 'POST') ++writes;
    throw new Error('offline');
  };
  const {host, panel} = setup(t, {request, confirm:()=>true});
  panel.show(source('first'), true, false);
  const button = host.find('button')[0];
  assert.equal(button.disabled, true);
  await flush();
  await button.onclick();
  assert.equal(writes, 0);
  assert.equal(button.disabled, true);
  panel.show({runId:'blocked',analysis:{retry:{eligible:false,blockedReason:'blocked'}}}, true, false);
  assert.equal(host.hidden, false);
  assert.equal(host.find('button').length, 0);
});

test('the default report is the original even when only its diagnostic retry completed', async () => {
  const child = {runId:'child',retrySourceRunId:'original',status:'COMPLETED'};
  const original = {runId:'original',status:'FAILED'};
  for (const items of [[child, original], [child]]) {
    const reads = createQualityReads({request:async path => path.startsWith('/runs?') ? {items} : original});
    await reads.loadRuns();
    assert.equal(reads.selected, 'original');
  }
});

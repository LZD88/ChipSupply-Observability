import test from 'node:test';
import assert from 'node:assert/strict';
import {rankVersions,runSpread,trendScales} from '../trends.mjs';

function point(modelId, passedCount, p95Ms, value, overrides={}) {
  return {variant:{modelId,promptVersion:'v1'},sampleCount:10,ratedCount:10,passedCount,p95Ms,
    cost:{value,currency:'CNY'},costConnects:true,...overrides};
}

test('latest version ranks by quality, then latency and only comparable cost',()=>{
  const a=point('a',10,400,3), b=point('b',9,200,1), c=point('c',10,400,2), d=point('d',10,500,1);
  const data=rankVersions([point('b',10,1,0),a,b,c,d]);
  assert.deepEqual(data.rows.map(r=>r.point),[c,a,d,b]);
  assert.ok(data.comparableCost);
  const changed=rankVersions([a,{...c,costConnects:false}]);
  assert.deepEqual(changed.rows.map(r=>r.rank),[1,1]);
});
test('missing prices never mean free and incomplete versions remain visible outside ranking',()=>{
  const bad=point('bad',1,20,1,{ratedCount:1,executionErrorCount:9});
  const unknown=point('unknown',10,200,1,{cost:null});
  const data=rankVersions([bad,unknown,point('ok',10,200,1),point('none',10,null,1)]);
  assert.equal(data.excluded.length,2);
  assert.deepEqual(data.rows.map(r=>r.rank),[1,1]);
  assert.equal(data.comparableCost,false);
});

test('late older evidence cannot replace the latest pending version',()=>{
  const old = point('a',10,100,0,{createdAt:'2026-12-01T10:00:00Z'});
  const recent = {...old,createdAt:'2026-12-02T10:00:00Z',pendingCount:1,ratedCount:9};
  const result = rankVersions([recent,old]);
  assert.deepEqual(result.excluded,[recent]);
  assert.equal(result.rows.length,0);
});

test('a one millisecond difference on one sample never decides the winner', () => {
  const one = {sampleCount:1,ratedCount:1};
  const points = [point('a',1,100,1,one), point('b',1,101,1,one)];
  const result = rankVersions(points);
  assert.deepEqual(result.excluded, points);
  assert.equal(result.rows.length,0);
});

test('spread measures only eligible runs of the same version', () => {
  const current = point('a',9,101,1);
  const points = [point('a',6,99,1),point('a',1,10,1,{executionErrorCount:9}),
    point('b',1,200,1),current];
  assert.deepEqual(runSpread(points,current),{total:3,runs:2,min:.6,max:.9});
});

test('model settings separate versions, ranges and lines even with a shared fingerprint prefix', () => {
  const run = (passed, fingerprint) => point('flash',passed,100,1,{
    variant:{modelId:'flash',providerId:'gateway',promptVersion:'v1',modelConfigFingerprint:fingerprint},
    passConnects:false,latencyConnects:false,costConnects:false,priceConnects:true,
  });
  const a = run(9,'a'.repeat(64)), b = run(5,'a'.repeat(63)+'b');
  const points = [a,b];
  assert.ok(rankVersions(points).comparableCost);
  assert.deepEqual(rankVersions(points).rows.map(row => row.point), [a,b]);
  assert.deepEqual(runSpread(points,a), {total:1,runs:1,min:.9,max:.9});
  assert.equal(rankVersions([...points,run(8,null)]).rows.length, 3);
  for (const metric of ['pass','latency','cost']) {
    assert.deepEqual(trendScales(points,metric), [[a],[b]]);
  }
});

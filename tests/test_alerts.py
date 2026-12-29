import json
from pathlib import Path
import sys,tempfile,unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from alerts import AlertStore,AlertSampler,HEALTH_MAX_AGE_SECONDS,MAX_PENDING_OUTBOX,QUERIES,RULES
from alert_outbox import AlertOutbox

class AlertTests(unittest.TestCase):
 def test_samples_duration_unknown_recovery_and_restart(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'alerts.json')
   bad={'samples':30,'failures':10,'p95':12,'workers':0,'waiting':400,'inbox_wait':301,'canary_auto_rollback':1,
        'standard_quote_first_answer':6,'standard_quote_first_answer_samples':20,
        'lightweight_first_answer':11,'lightweight_first_answer_samples':20,
        'standard_quote_first_answer_target':.8,'standard_quote_first_answer_target_samples':30,
        'lightweight_first_answer_target':.8,'lightweight_first_answer_target_samples':30}
   state=store.observe(bad,now=0);self.assertEqual(state['rules'][0]['status'],'PENDING')
   for stamp in (30,60,90,120):state=store.observe(bad,now=stamp)
   self.assertTrue(all(r['status']=='FIRING' for r in state['rules']))
   state=store.observe({},now=130);self.assertTrue(all(r['status']=='UNKNOWN' for r in state['rules']));self.assertFalse(any(e['status']=='RECOVERED' for e in state['events']))
   healthy={**bad,'failures':0,'p95':1,'workers':1,'waiting':0,'inbox_wait':0,'canary_auto_rollback':0,
            'standard_quote_first_answer':1,'lightweight_first_answer':1,
            'standard_quote_first_answer_target':1,'lightweight_first_answer_target':1}
   state=store.observe(healthy,now=140);self.assertEqual(state['rules'][0]['status'],'RECOVERING')
   for stamp in (170,200,230,260):state=store.observe(healthy,now=stamp)
   self.assertTrue(all(r['status']=='OK' for r in state['rules']));self.assertEqual(sum(e['status']=='RECOVERED' for e in state['events']),len(state['rules']))
   again=AlertStore(Path(directory)/'alerts.json');self.assertTrue(all(r['status']=='UNKNOWN' for r in again.snapshot()['rules']));self.assertGreater(len(again.snapshot()['events']),0)
 def test_low_samples_and_failure_do_not_claim_health(self):
  with tempfile.TemporaryDirectory() as directory:
   sampler=AlertSampler('http://fixed',Path(directory)/'a.json',fetcher=lambda:{'samples':1,'failures':1,'p95':100})
   state=sampler.sample();self.assertEqual(state['rules'][0]['status'],'UNKNOWN');self.assertFalse(state['notificationsEnabled'])
   sampler.fetcher=lambda:(_ for _ in ()).throw(ConnectionError());state=sampler.sample();self.assertTrue(all(r['status']=='UNKNOWN' for r in state['rules']))
 def test_health_requires_a_recent_successful_sample(self):
  with tempfile.TemporaryDirectory() as directory:
   clock=[0]
   sampler=AlertSampler('http://fixed',Path(directory)/'a.json',fetcher=lambda:(_ for _ in ()).throw(ConnectionError()),clock=lambda:clock[0])
   fresh,payload=sampler.health();self.assertFalse(fresh);self.assertEqual(payload['reason'],'not_sampled')
   sampler.fetcher=lambda:{}
   sampler.sample();fresh,payload=sampler.health(now=HEALTH_MAX_AGE_SECONDS);self.assertTrue(fresh);self.assertEqual(payload['ageSeconds'],90)
   fresh,payload=sampler.health(now=HEALTH_MAX_AGE_SECONDS+1);self.assertFalse(fresh);self.assertEqual(payload['reason'],'sample_overdue')
   sampler.fetcher=lambda:(_ for _ in ()).throw(ConnectionError());sampler.sample()
   fresh,payload=sampler.health(now=HEALTH_MAX_AGE_SECONDS+2);self.assertFalse(fresh)
 def test_webhook_queue_failure_does_not_interrupt_sampling(self):
  with tempfile.TemporaryDirectory() as directory:
   class BrokenDelivery:
    def deliver(self,events):raise RuntimeError('delivery unavailable')
   outbox=AlertOutbox(BrokenDelivery(),Path(directory)/'outbox.sqlite3',autostart=False)
   sampler=AlertSampler('http://fixed',Path(directory)/'a.json',fetcher=lambda:{'workers':0},delivery_queue=outbox)
   state=sampler.sample();fresh,_=sampler.health()
   self.assertTrue(fresh);self.assertTrue(state['notificationsEnabled'])
 def test_alert_state_persists_replay_marker_before_outbox(self):
  with tempfile.TemporaryDirectory() as directory:
   path=Path(directory)/'alerts.json'
   test=self
   class CheckingOutbox:
    def enqueue_transition(self,events):
     saved=json.loads(path.read_text(encoding='utf-8'))
     test.assertEqual(saved['pendingOutbox'],events)
     test.assertEqual(len(events),1)
   sampler=AlertSampler('http://fixed',path,fetcher=lambda:{'workers':0},delivery_queue=CheckingOutbox())
   sampler.sample()
   self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['pendingOutbox'],[])
 def test_outbox_persistence_failure_keeps_replay_marker(self):
  with tempfile.TemporaryDirectory() as directory:
   path=Path(directory)/'alerts.json'
   class BrokenOutbox:
    def enqueue_transition(self,events):raise RuntimeError('sqlite unavailable')
   store=AlertStore(path,outbox=BrokenOutbox())
   bad={'samples':30,'failures':0,'p95':1,'workers':0,'waiting':0}
   for stamp in (0,30,60):state=store.observe(bad,now=stamp)
   saved=json.loads(path.read_text(encoding='utf-8'))
   self.assertIn('FIRING',[event['status'] for event in saved['pendingOutbox']]);self.assertTrue(state['notificationPending'])
   class WorkingOutbox:
    def __init__(self):self.events=[]
    def enqueue_transition(self,events):self.events.extend(events)
   working=WorkingOutbox();recovered=AlertStore(path,outbox=working)
   recovered.flush_pending_outbox();self.assertEqual(len(working.events),1)
   self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['pendingOutbox'],[])
 def test_outbox_failure_does_not_make_sampling_stale(self):
  with tempfile.TemporaryDirectory() as directory:
   class BrokenOutbox:
    def enqueue_transition(self,events):raise RuntimeError('sqlite unavailable')
   sampler=AlertSampler('http://fixed',Path(directory)/'alerts.json',fetcher=lambda:{'workers':0},delivery_queue=BrokenOutbox())
   state=sampler.sample();fresh,_=sampler.health()
   self.assertTrue(fresh);self.assertTrue(state['notificationPending'])
 def test_corrupt_marker_is_ignored_and_new_transitions_accumulate(self):
  with tempfile.TemporaryDirectory() as directory:
   path=Path(directory)/'alerts.json'
   path.write_text(json.dumps({'states':{},'events':[],'pendingOutbox':None}),encoding='utf-8')
   class BrokenOutbox:
    def enqueue_transition(self,events):raise RuntimeError('sqlite unavailable')
   sampler=AlertSampler('http://fixed',path,fetcher=lambda:{'workers':0},delivery_queue=BrokenOutbox())
   sampler.sample()
   sampler.fetcher=lambda:{'samples':30,'failures':0,'p95':12,'workers':1,'waiting':0}
   sampler.sample()
   saved=json.loads(path.read_text(encoding='utf-8'))
   self.assertGreaterEqual(len(saved['pendingOutbox']),2)
 def test_pending_outbox_replay_markers_are_bounded_when_sqlite_stays_down(self):
  with tempfile.TemporaryDirectory() as directory:
   path=Path(directory)/'alerts.json'
   class BrokenOutbox:
    def enqueue_transition(self,events):raise RuntimeError('sqlite unavailable')
   rules={'worker_offline':{'label':'worker','threshold':1,'durationSeconds':0,
          'minSamples':None,'unit':'workers'}}
   store=AlertStore(path,rules=rules,outbox=BrokenOutbox())
   for stamp in range(MAX_PENDING_OUTBOX*2+20):
    store.observe({'workers':0 if stamp%2==0 else 1},now=stamp)
   saved=json.loads(path.read_text(encoding='utf-8'))
   self.assertEqual(len(saved['pendingOutbox']),MAX_PENDING_OUTBOX)
 def test_events_are_bounded_and_values_have_no_identity(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'a.json')
   for i in range(510):store.observe({'workers':1} if i%2 else {},now=i)
   self.assertLessEqual(len(store.events),500);self.assertNotIn('owner',json.dumps(store.snapshot()))
 def test_gaps_do_not_count_as_continuous_breach(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'a.json');bad={'samples':30,'failures':10,'p95':12,'workers':0,'waiting':400}
   initial=store.observe(bad,now=0)
   state=store.observe(bad,now=180)
   self.assertEqual({r['id']:r['status'] for r in state['rules']},
                    {r['id']:r['status'] for r in initial['rules']})
   self.assertEqual(next(r for r in state['rules'] if r['id']=='slow_requests')['status'],'PENDING')
 def test_request_alert_preserves_exact_prometheus_sample_window(self):
  with tempfile.TemporaryDirectory() as directory:
   path=Path(directory)/'alerts.json';store=AlertStore(path)
   bad={'samples':30,'failures':10,'p95':12,'workers':0}
   for stamp in (300,330,360,390,420):
    state=store.observe(bad,now=stamp+3,query_at=stamp)
   firing={event['rule']:event for event in state['events'] if event['status']=='FIRING'}
   self.assertEqual(firing['slow_requests']['investigation'],{
       'start':'1970-01-01T00:02:00+00:00','end':'1970-01-01T00:07:00+00:00',
       'kind':'slow','thresholdSeconds':10,
   })
   self.assertEqual(firing['failure_rate']['investigation']['kind'],'failure')
   self.assertNotIn('investigation',firing['worker_offline'])
   state=store.observe({},now=453,query_at=450)
   self.assertNotIn('investigation',state['rules'][1])
   events=AlertStore(path).snapshot()['events']
   original=next(event for event in events if event['rule']=='slow_requests' and event['status']=='FIRING')
   self.assertEqual(original,firing['slow_requests'])
 def test_first_answer_alerts_use_each_routes_samples_and_window(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'alerts.json')
   quote='standard_quote_first_answer'
   lightweight='lightweight_first_answer'
   values={'samples':100,'p95':2,quote:7,quote+'_samples':20,
           lightweight:11,lightweight+'_samples':19}
   def observe(stamp):
    result=store.observe(values,now=stamp+3,query_at=stamp)
    return {r['id']:r for r in result['rules']},result['events']
   for stamp in (300,330,360,390):
    rules,_=observe(stamp)
    self.assertEqual(rules[quote]['status'],'PENDING')
   rules,events=observe(420)
   self.assertEqual(rules['slow_requests']['status'],'OK')
   self.assertEqual(rules[lightweight]['status'],'UNKNOWN')
   self.assertEqual(rules[quote]['status'],'FIRING')
   fired=next(event for event in events if event['rule']==quote and event['status']=='FIRING')
   self.assertEqual(fired['investigation'],{
       'start':'1970-01-01T00:02:00+00:00','end':'1970-01-01T00:07:00+00:00',
       'kind':'first_answer','route':'standard_quote','thresholdSeconds':5,
   })
   values.pop(quote)
   values[lightweight+'_samples']=20
   for stamp in (450,480,510,540,570):
    rules,events=observe(stamp)
   self.assertEqual(rules[lightweight]['status'],'FIRING')
   self.assertEqual(rules[lightweight]['investigation']['route'],'lightweight')
   self.assertEqual(rules[quote]['status'],'UNKNOWN')
   self.assertTrue(rules[quote]['active'])
   self.assertFalse(any(event['rule']==quote and event['status']=='RECOVERED' for event in events))
 def test_first_answer_target_fires_for_no_answer_even_when_p95_is_fast(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'a.json')
   quote='standard_quote_first_answer'
   light='lightweight_first_answer'
   values={quote:4, quote+'_samples':20, quote+'_target':20/30, quote+'_target_samples':30,
           light+'_target':1, light+'_target_samples':20}
   for stamp in (300,330,360,390,420):
    result=store.observe(values,now=stamp)
   rules={rule['id']:rule for rule in result['rules']}
   self.assertEqual(rules[quote]['status'],'OK')
   self.assertEqual(rules[light+'_target']['status'],'OK')
   self.assertEqual(rules[quote+'_target']['status'],'FIRING')
   self.assertEqual(rules[quote+'_target']['investigation']['kind'],'first_answer_target')

 def test_reference_and_native_queries_share_completed_population_and_original_thresholds(self):
  import yaml
  rules=yaml.safe_load((Path(__file__).resolve().parents[1]/'ops/prometheus/quality-alerts.yml').read_text(encoding='utf-8'))['groups'][0]['rules']
  slow=next(rule for rule in rules if rule['alert']=='AgentSlowRequestsSustained')
  normalized=lambda text:''.join(text.split())
  self.assertIn(normalized(QUERIES['p95']),normalized(slow['expr']))
  self.assertIn(normalized(QUERIES['samples']),normalized(slow['expr']))
  self.assertIn('status=~"success|failure"',QUERIES['p95'])
  self.assertEqual(slow['for'],'2m');self.assertEqual(RULES['slow_requests']['minSamples'],20);self.assertEqual(RULES['slow_requests']['threshold'],10)
  rollout=next(rule for rule in rules if rule['alert']=='AgentPromptCanaryAutoRollback')
  self.assertIn(normalized(QUERIES['canary_auto_rollback']),normalized(rollout['expr']))
  self.assertEqual(rollout['for'],'0m');self.assertEqual(RULES['canary_auto_rollback']['threshold'],0)
 def test_missing_and_low_sample_data_cannot_recover_an_active_slow_alert(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'a.json');slow={'samples':30,'p95':12}
   for stamp in (0,30,60,90,120):store.observe(slow,now=stamp)
   for stamp,values in [(150,{'samples':30}),(180,{'samples':1,'p95':0}),(210,{})]:
    state=store.observe(values,now=stamp);rule=next(rule for rule in state['rules'] if rule['id']=='slow_requests')
    self.assertEqual(rule['status'],'UNKNOWN');self.assertTrue(rule['active']);self.assertFalse(any(event['status']=='RECOVERED' for event in state['events']))

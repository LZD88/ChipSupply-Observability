import json
from pathlib import Path
import sys,tempfile,unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from alerts import AlertStore,AlertSampler,QUERIES,RULES

class AlertTests(unittest.TestCase):
 def test_samples_duration_unknown_recovery_and_restart(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'alerts.json')
   bad={'samples':30,'failures':10,'p95':12,'workers':0,'waiting':400}
   state=store.observe(bad,now=0);self.assertEqual(state['rules'][0]['status'],'PENDING')
   for stamp in (30,60,90,120):state=store.observe(bad,now=stamp)
   self.assertTrue(all(r['status']=='FIRING' for r in state['rules']))
   state=store.observe({},now=130);self.assertTrue(all(r['status']=='UNKNOWN' for r in state['rules']));self.assertFalse(any(e['status']=='RECOVERED' for e in state['events']))
   healthy={'samples':30,'failures':0,'p95':1,'workers':1,'waiting':0}
   state=store.observe(healthy,now=140);self.assertEqual(state['rules'][0]['status'],'RECOVERING')
   for stamp in (170,200,230,260):state=store.observe(healthy,now=stamp)
   self.assertTrue(all(r['status']=='OK' for r in state['rules']));self.assertEqual(sum(e['status']=='RECOVERED' for e in state['events']),4)
   again=AlertStore(Path(directory)/'alerts.json');self.assertTrue(all(r['status']=='UNKNOWN' for r in again.snapshot()['rules']));self.assertGreater(len(again.snapshot()['events']),0)
 def test_low_samples_and_failure_do_not_claim_health(self):
  with tempfile.TemporaryDirectory() as directory:
   sampler=AlertSampler('http://fixed',Path(directory)/'a.json',fetcher=lambda:{'samples':1,'failures':1,'p95':100})
   state=sampler.sample();self.assertEqual(state['rules'][0]['status'],'UNKNOWN');self.assertFalse(state['notificationsEnabled'])
   sampler.fetcher=lambda:(_ for _ in ()).throw(ConnectionError());state=sampler.sample();self.assertTrue(all(r['status']=='UNKNOWN' for r in state['rules']))
 def test_events_are_bounded_and_values_have_no_identity(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'a.json')
   for i in range(510):store.observe({'workers':1} if i%2 else {},now=i)
   self.assertLessEqual(len(store.events),500);self.assertNotIn('owner',json.dumps(store.snapshot()))
 def test_gaps_do_not_count_as_continuous_breach(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'a.json');bad={'samples':30,'failures':10,'p95':12,'workers':0,'waiting':400}
   store.observe(bad,now=0);state=store.observe(bad,now=180)
   self.assertTrue(all(r['status']=='PENDING' for r in state['rules']))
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
 def test_reference_and_native_queries_share_completed_population_and_original_thresholds(self):
  import yaml
  rules=yaml.safe_load((Path(__file__).resolve().parents[1]/'ops/prometheus/quality-alerts.yml').read_text(encoding='utf-8'))['groups'][0]['rules']
  slow=next(rule for rule in rules if rule['alert']=='AgentSlowRequestsSustained')
  normalized=lambda text:''.join(text.split())
  self.assertIn(normalized(QUERIES['p95']),normalized(slow['expr']))
  self.assertIn(normalized(QUERIES['samples']),normalized(slow['expr']))
  self.assertIn('status=~"success|failure"',QUERIES['p95'])
  self.assertEqual(slow['for'],'2m');self.assertEqual(RULES['slow_requests']['minSamples'],20);self.assertEqual(RULES['slow_requests']['threshold'],10)
 def test_missing_and_low_sample_data_cannot_recover_an_active_slow_alert(self):
  with tempfile.TemporaryDirectory() as directory:
   store=AlertStore(Path(directory)/'a.json');slow={'samples':30,'p95':12}
   for stamp in (0,30,60,90,120):store.observe(slow,now=stamp)
   for stamp,values in [(150,{'samples':30}),(180,{'samples':1,'p95':0}),(210,{})]:
    state=store.observe(values,now=stamp);rule=next(rule for rule in state['rules'] if rule['id']=='slow_requests')
    self.assertEqual(rule['status'],'UNKNOWN');self.assertTrue(rule['active']);self.assertFalse(any(event['status']=='RECOVERED' for event in state['events']))

from functools import partial
import json
from pathlib import Path
import sys,unittest
from urllib.error import HTTPError
from urllib.request import Request,build_opener,ProxyHandler
sys.path.insert(0,str(Path(__file__).resolve().parent))
from test_serve import running,FakeAgent
from serve import DashboardHandler,feedback_evidence_path

class QualityLoopProxyTests(unittest.TestCase):
 def test_exact_review_import_governance_routes_require_header_and_limit(self):
  # Fake upstream has no writes; valid requests reach it (501), invalid ones stay at proxy (405).
  opener=build_opener(ProxyHandler({}));identity='12345678-1234-1234-1234-123456789abc'
  with running(FakeAgent) as agent:
   with running(partial(DashboardHandler,prometheus_url='http://127.0.0.1:1',agent_api_url=agent,evaluation_api_url=agent)) as dashboard:
    for method,path in [('PUT',f'feedback/{identity}/review'),('POST',f'feedback/{identity}/import'),('PUT','governance/agent-real/1')]:
     request=Request(dashboard+'/api/evaluations/'+path,data=b'{}',method=method,headers={'X-Requested-With':'DeepAgent'})
     with self.assertRaises(HTTPError) as error:opener.open(request)
     self.assertEqual(error.exception.code,501);error.exception.close()
    for method,path in [('POST',f'feedback/{identity}/review'),('PUT',f'feedback/{identity}/import'),('POST','governance/agent-real/1'),('PUT','governance/x/1'),('PUT','governance/agent-real/1/extra')]:
     with self.assertRaises(HTTPError) as error:opener.open(Request(dashboard+'/api/evaluations/'+path,data=b'{}',method=method,headers={'X-Requested-With':'DeepAgent'}))
     self.assertEqual(error.exception.code,405);error.exception.close()
    with self.assertRaises(HTTPError) as error:opener.open(Request(dashboard+f'/api/evaluations/feedback/{identity}/review',data=b'{}',method='PUT'))
    self.assertEqual(error.exception.code,403);error.exception.close()
 def test_evidence_is_exact_read_only_and_alert_deployment_unknown(self):
  self.assertTrue(feedback_evidence_path('/api/feedback/requests/12345678-1234-1234-1234-123456789abc/evidence'))
  self.assertFalse(feedback_evidence_path('/api/feedback/requests/12345678-1234-1234-1234-123456789abc/evidence/extra'))
  opener=build_opener(ProxyHandler({}))
  with running(partial(DashboardHandler,prometheus_url='http://127.0.0.1:1')) as dashboard:
   with opener.open(dashboard+'/telemetry/alerts') as response:
    data=json.load(response);self.assertTrue(data['unavailable']);self.assertIsNone(data['sampledAt']);self.assertIn('no-store',response.headers.get('Cache-Control'))

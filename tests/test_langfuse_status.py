import json,unittest
from functools import partial
from urllib.request import Request,build_opener,ProxyHandler
from test_serve import running,FakePrometheus
from serve import DashboardHandler

class LangfuseStatusTests(unittest.TestCase):
    def test_fixed_origin_health_has_no_browser_credentials_and_independent_outage(self):
        opener=build_opener(ProxyHandler({}))
        with running(FakePrometheus) as healthy:
            with running(partial(DashboardHandler,prometheus_url=healthy,langfuse_url=healthy,tempo_url='http://127.0.0.1:1')) as dashboard:
                with opener.open(Request(dashboard+'/telemetry/langfuse/status',headers={'Cookie':'deepagent_session=private'})) as response:
                    result=json.load(response)
                self.assertTrue(result['available']);self.assertEqual(result['baseUrl'],healthy)
                self.assertIsNone(FakePrometheus.last_cookie)
        with running(partial(DashboardHandler,prometheus_url='http://127.0.0.1:1',langfuse_url='http://127.0.0.1:1')) as dashboard:
            with opener.open(dashboard+'/telemetry/langfuse/status') as response:self.assertFalse(json.load(response)['available'])

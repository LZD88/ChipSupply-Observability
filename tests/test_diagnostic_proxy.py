from functools import partial
import json
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError
import unittest
from test_serve import running,FakeAgent
from serve import DashboardHandler, diagnostic_read_path

class DiagnosticProxyTests(unittest.TestCase):
    def test_cost_read_preserves_window_cookie_and_rejects_writes(self):
        opener = build_opener(ProxyHandler({}))
        path = '/api/diagnostics/costs?hours=6&all_users=false'
        with running(FakeAgent) as agent, running(partial(
                DashboardHandler, prometheus_url='http://127.0.0.1:1', agent_api_url=agent)) as dashboard:
            with opener.open(Request(dashboard+path, headers={'Cookie':'deepagent_session=opaque'})) as response:
                self.assertEqual(json.load(response)['path'], path)
                self.assertIn('no-store', response.headers['Cache-Control'])
            for method, target, status in [('POST',path,405), ('GET','/api/diagnostics/costs/raw',404)]:
                with self.assertRaises(HTTPError) as error:
                    opener.open(Request(dashboard+target, method=method))
                self.assertEqual(error.exception.code,status)
                error.exception.close()

    def test_diagnostics_are_exact_read_only_paths(self):
        self.assertTrue(diagnostic_read_path('/api/diagnostics/requests'))
        self.assertFalse(diagnostic_read_path('/api/diagnostics/requests/../auth'))
        opener=build_opener(ProxyHandler({}))
        with running(FakeAgent) as agent,running(partial(DashboardHandler,prometheus_url='http://127.0.0.1:1',agent_api_url=agent)) as dashboard:
            with opener.open(Request(dashboard+'/api/diagnostics/requests',headers={'Cookie':'deepagent_session=opaque'})) as response:
                self.assertEqual(response.status,200)
                self.assertIn('no-store',response.headers['Cache-Control'])
            with self.assertRaises(HTTPError) as error:
                opener.open(Request(dashboard+'/api/diagnostics/requests',method='POST',data=b'{}'))
            self.assertEqual(error.exception.code,405);error.exception.close()

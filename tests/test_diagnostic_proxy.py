from functools import partial
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError
import unittest
from test_serve import running,FakeAgent
from serve import DashboardHandler, diagnostic_read_path

class DiagnosticProxyTests(unittest.TestCase):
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

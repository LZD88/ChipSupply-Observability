from functools import partial
import json
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError
import unittest
from test_serve import running,FakeAgent
from serve import DashboardHandler, diagnostic_read_path

class DiagnosticProxyTests(unittest.TestCase):
    def test_budget_write_and_analysis_read_use_exact_routes(self):
        class BudgetAgent(FakeAgent):
            def do_PUT(self):
                self.rfile.read(int(self.headers["Content-Length"]))
                self.do_GET()

        opener = build_opener(ProxyHandler({}))
        with running(BudgetAgent) as agent, running(partial(
                DashboardHandler, prometheus_url="http://127.0.0.1:1",agent_api_url=agent)) as dashboard:
            headers = {"Cookie":"deepagent_session=opaque","X-Requested-With":"DeepAgent"}
            for path,verb in [("/api/diagnostics/budgets","PUT"),("/api/diagnostics/slowdown","GET")]:
                req = Request(dashboard+path,data=b"{}" if verb=="PUT" else None,method=verb,headers=headers)
                with opener.open(req) as response:
                    self.assertEqual(json.load(response)["path"],path)
            with self.assertRaises(HTTPError) as error:
                opener.open(Request(dashboard+"/api/diagnostics/budgets",method="PUT",data=b"{}"))
            self.assertEqual(error.exception.code,403)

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

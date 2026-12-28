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

            do_POST = do_PUT

        opener = build_opener(ProxyHandler({}))
        with running(BudgetAgent) as agent, running(partial(
                DashboardHandler, prometheus_url="http://127.0.0.1:1",agent_api_url=agent)) as dashboard:
            headers = {"Cookie":"deepagent_session=opaque","X-Requested-With":"DeepAgent"}
            for path,verb in [("/api/diagnostics/budgets","PUT"),("/api/diagnostics/slowdown","GET"),
                              ("/api/diagnostics/business-value/import","POST")]:
                req = Request(dashboard+path,data=b"{}" if verb!="GET" else None,method=verb,headers=headers)
                with opener.open(req) as response:
                    self.assertEqual(json.load(response)["path"],path)
            with self.assertRaises(HTTPError) as error:
                opener.open(Request(dashboard+"/api/diagnostics/budgets",method="PUT",data=b"{}"))
            self.assertEqual(error.exception.code,403)

    def test_cancelled_business_response_does_not_send_another_error(self):
        import http.client
        import io
        import threading

        finished = threading.Event()
        escaped = []
        writes = []

        class ClosedClient(io.BytesIO):
            def write(self, data):
                writes.append(data)
                raise ConnectionAbortedError("browser cancelled request")

        class CancelledResponse(DashboardHandler):
            def setup(self):
                super().setup()
                self.wfile = ClosedClient()

            def handle(self):
                try:
                    super().handle()
                except Exception as exc:
                    escaped.append(exc)
                finally:
                    finished.set()

        with running(FakeAgent) as agent, running(partial(
                CancelledResponse, prometheus_url="http://127.0.0.1:1", agent_api_url=agent)) as dashboard:
            req = Request(dashboard + '/api/diagnostics/business-value',
                          headers={'Cookie': 'deepagent_session=opaque'})
            with self.assertRaises(http.client.RemoteDisconnected):
                build_opener(ProxyHandler({})).open(req, timeout=4)
            self.assertTrue(finished.wait(2))
            self.assertEqual(escaped, [])
            self.assertEqual(len(writes), 1)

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

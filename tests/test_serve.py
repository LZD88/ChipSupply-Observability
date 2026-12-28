"""Verify local proxy routing and failure responses without external services."""

from contextlib import contextmanager
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from serve import DashboardHandler, SECURITY_HEADERS
from serve import DashboardServer
from alerts import AlertSampler
from alert_outbox import AlertOutbox


@contextmanager
def running(handler):
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def running_dashboard(handler):
    with DashboardServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", server
        finally:
            server.shutdown()
            thread.join()


class FakePrometheus(BaseHTTPRequestHandler):
    last_cookie = None

    def do_GET(self):
        type(self).last_cookie = self.headers.get("Cookie")
        body = json.dumps({"status": "success", "path": self.path}).encode()
        self.send_response(400 if "bad_query" in self.path else 200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


class FakeAgent(BaseHTTPRequestHandler):
    last_cookie = None

    def do_GET(self):
        type(self).last_cookie = self.headers.get("Cookie")
        if type(self).last_cookie != "deepagent_session=opaque":
            body = json.dumps({"detail": "无评测权限"}, ensure_ascii=False).encode()
            self.send_response(403)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
            return
        body = json.dumps({"runId": "run-1", "path": self.path}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "public, max-age=3600")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


class ProxyTests(unittest.TestCase):
    def setUp(self):
        self.opener = build_opener(ProxyHandler({}))

    def test_public_service_links_only_expose_valid_browser_origins(self):
        from unittest.mock import patch
        config = {"GRAFANA_PUBLIC_URL": "https://graph.example.test/", "FRONTEND_PORT": "3005",
                  "PROMETHEUS_PUBLIC_URL": "http://vm.example.test:9090",
                  "RABBITMQ_PUBLIC_URL": "http://user@host", "ERP_PUBLIC_URL": "https://host:99999"}
        with patch.dict("os.environ", config, clear=True), running(
                partial(DashboardHandler, prometheus_url="http://internal:9090")) as dashboard:
            with self.opener.open(dashboard + "/telemetry/links") as response:
                self.assertEqual(json.load(response), {"grafanaUrl": "https://graph.example.test",
                    "assistantPort": 3005, "prometheusUrl": "http://vm.example.test:9090"})

    def test_static_and_error_responses_carry_security_headers(self):
        with running(partial(DashboardHandler, prometheus_url="http://127.0.0.1:1")) as dashboard:
            for path in ("/", "/healthz", "/api/decisions/DEC-SECRET"):
                try:
                    with self.opener.open(dashboard + path) as response:
                        headers = response.headers
                except HTTPError as error:
                    headers = error.headers
                    error.close()
                self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
                self.assertEqual(headers["X-Frame-Options"], "DENY")
                self.assertEqual(headers["Referrer-Policy"], "no-referrer")
                self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])

    def test_queries_and_upstream_errors_preserve_path_and_status(self):
        with running(FakePrometheus) as upstream:
            with running(partial(DashboardHandler, prometheus_url=upstream)) as dashboard:
                path = "/api/v1/query?query=sum%28agent_requests_total%29"
                with self.opener.open(dashboard + "/prometheus" + path) as response:
                    self.assertEqual(json.load(response)["path"], path)
                with self.assertRaises(HTTPError) as raised:
                    self.opener.open(dashboard + "/prometheus/api/v1/query?bad_query")
                self.assertEqual(raised.exception.code, 400)
                raised.exception.close()

    def test_health_and_static_page_work_without_prometheus(self):
        with running(partial(DashboardHandler, prometheus_url="http://127.0.0.1:1")) as dashboard:
            with self.assertRaises(HTTPError) as raised:
                self.opener.open(dashboard + "/healthz")
            self.assertEqual(raised.exception.code, 503)
            self.assertEqual(json.load(raised.exception)['reason'], 'not_sampled')
            raised.exception.close()
            with self.opener.open(dashboard + "/") as response:
                self.assertIn("评测与观测中心", response.read().decode())
            with self.assertRaises(HTTPError) as raised:
                self.opener.open(dashboard + "/prometheus/api/v1/query?query=up")
            self.assertEqual(raised.exception.code, 502)
            self.assertEqual(json.load(raised.exception)["errorType"], "unavailable")
            raised.exception.close()

    def test_health_returns_service_unavailable_until_sampler_is_fresh(self):
        clock = [0]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'alerts.json'
            sampler = AlertSampler('http://127.0.0.1:1', path, fetcher=lambda: (_ for _ in ()).throw(ConnectionError()),
                                   clock=lambda: clock[0])
            handler = partial(DashboardHandler, prometheus_url='http://127.0.0.1:1')
            with running_dashboard(handler) as (dashboard, server):
                server.alert_sampler = sampler
                with self.assertRaises(HTTPError) as raised:
                    self.opener.open(dashboard + '/healthz')
                self.assertEqual(raised.exception.code, 503)
                self.assertEqual(json.load(raised.exception)['reason'], 'not_sampled')
                raised.exception.close()

                sampler.fetcher = lambda: {}
                sampler.sample()
                clock[0] = 90
                with self.opener.open(dashboard + '/healthz') as response:
                    self.assertEqual(response.status, 200)
                    payload = json.load(response)
                    self.assertEqual(payload['ageSeconds'], 90)
                    self.assertEqual(payload['outbox']['status'], 'disabled')
                clock[0] = 91
                with self.assertRaises(HTTPError) as raised:
                    self.opener.open(dashboard + '/healthz')
                self.assertEqual(raised.exception.code, 503)
                self.assertEqual(json.load(raised.exception)['reason'], 'sample_overdue')
                raised.exception.close()

    def test_alert_snapshot_survives_outbox_history_failure(self):
        handler = partial(DashboardHandler, prometheus_url='http://127.0.0.1:1')
        sampler = SimpleNamespace(
            store=SimpleNamespace(snapshot=lambda: {'rules': [], 'events': [], 'notificationsEnabled': True}),
            delivery_queue=SimpleNamespace(stats=lambda: {}, snapshot=lambda: (_ for _ in ()).throw(sqlite3.OperationalError('locked'))),
        )
        with running_dashboard(handler) as (dashboard, server):
            server.alert_sampler = sampler
            with self.opener.open(dashboard + '/telemetry/alerts') as response:
                payload = json.load(response)
        self.assertEqual(response.status, 200)
        self.assertEqual(payload['deliveries'], [])
        self.assertTrue(payload['deliveriesUnavailable'])

    def test_outbox_status_is_independent_of_sampling_and_history(self):
        with tempfile.TemporaryDirectory() as directory:
            outbox = AlertOutbox(None, Path(directory) / 'queue.sqlite3', autostart=False)
            outbox.enqueue([{'eventKey': 'event-one-1234', 'rule': 'failure_rate', 'status': 'FIRING',
                             'label': '失败率', 'at': '2026-12-12T00:00:00+00:00', 'value': .2, 'samples': 30}])
            sampler = AlertSampler('http://127.0.0.1:1', Path(directory) / 'alerts.json',
                                   fetcher=lambda: {}, delivery_queue=outbox)
            sampler.sample()
            handler = partial(DashboardHandler, prometheus_url='http://127.0.0.1:1')
            with running_dashboard(handler) as (dashboard, server):
                server.alert_sampler = sampler
                with self.opener.open(dashboard + '/telemetry/alerts') as response:
                    payload = json.load(response)
                with self.opener.open(dashboard + '/healthz') as response:
                    self.assertEqual(json.load(response)['outbox']['backlog'], 1)
                def busy_reader():
                    raise sqlite3.OperationalError('locked')
                sampler.delivery_queue = SimpleNamespace(stats=busy_reader, snapshot=outbox.snapshot)
                with self.opener.open(dashboard + '/telemetry/alerts') as response:
                    partial_result = json.load(response)
                    self.assertEqual(partial_result['outbox']['status'], 'unavailable')
                    self.assertEqual(partial_result['deliveries'][0]['status'], 'PENDING')
                sampler.delivery_queue = outbox
                outbox.path = Path(directory) / 'missing.sqlite3'
                with self.opener.open(dashboard + '/healthz') as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(json.load(response)['outbox'], {'status': 'unavailable'})
        self.assertTrue(payload['notificationsEnabled'])
        self.assertEqual(payload['outbox']['pending'], 1)
        self.assertEqual(payload['deliveries'][0]['status'], 'PENDING')

    def test_alert_api_distinguishes_outbox_initialization_failure(self):
        handler = partial(DashboardHandler, prometheus_url='http://127.0.0.1:1')
        sampler = SimpleNamespace(
            store=SimpleNamespace(snapshot=lambda: {'rules': [], 'events': [], 'notificationsEnabled': True}),
            delivery_queue=None,
        )
        with running_dashboard(handler) as (dashboard, server):
            server.alert_sampler = sampler
            server.delivery_initialization_failed = True
            with self.opener.open(dashboard + '/telemetry/alerts') as response:
                payload = json.load(response)
        self.assertEqual(payload['deliveries'], [])
        self.assertTrue(payload['deliveriesUnavailable'])
        self.assertEqual(payload['outbox']['status'], 'unavailable')

    def test_quality_proxy_forwards_cookie_is_no_store_and_is_read_only(self):
        FakeAgent.last_cookie = None
        with running(FakeAgent) as agent:
            handler = partial(DashboardHandler, prometheus_url="http://127.0.0.1:1",
                              evaluation_api_url=agent)
            with running(handler) as dashboard:
                request = Request(
                    dashboard + "/api/evaluations/runs?size=10",
                    headers={"Cookie": "deepagent_session=opaque"},
                )
                with self.opener.open(request) as response:
                    self.assertEqual(json.load(response)["runId"], "run-1")
                    self.assertIn("no-store", response.headers.get("Cache-Control"))
                self.assertEqual(FakeAgent.last_cookie, "deepagent_session=opaque")

                with self.assertRaises(HTTPError) as denied:
                    self.opener.open(dashboard + "/api/evaluations/runs/run-secret")
                self.assertEqual(denied.exception.code, 403)
                self.assertEqual(json.load(denied.exception), {"detail": "无评测权限"})
                self.assertIn("no-store", denied.exception.headers.get("Cache-Control"))
                denied.exception.close()

                post = Request(
                    dashboard + "/api/evaluations/runs", data=b"{}", method="POST",
                )
                with self.assertRaises(HTTPError) as raised:
                    self.opener.open(post)
                self.assertEqual(raised.exception.code, 405)
                raised.exception.close()

                with self.assertRaises(HTTPError) as raised:
                    self.opener.open(dashboard + "/api/decisions/DEC-SECRET")
                self.assertEqual(raised.exception.code, 404)
                self.assertIn("no-store", raised.exception.headers.get("Cache-Control"))
                raised.exception.close()

    def test_prometheus_never_receives_browser_cookie_and_nginx_whitelists_quality_only(self):
        FakePrometheus.last_cookie = None
        with running(FakePrometheus) as upstream:
            with running(partial(DashboardHandler, prometheus_url=upstream)) as dashboard:
                request = Request(
                    dashboard + "/prometheus/api/v1/query?query=up",
                    headers={"Cookie": "deepagent_session=must-not-reach-prometheus"},
                )
                with self.opener.open(request):
                    pass
        self.assertIsNone(FakePrometheus.last_cookie)

        root = Path(__file__).resolve().parents[1]
        nginx = (root / "nginx.conf").read_text(encoding="utf-8")
        dockerfile = (root / "Dockerfile").read_text(encoding="utf-8")
        security = (root / "security-headers.conf").read_text(encoding="utf-8")
        self.assertIn("server_tokens off;", nginx)
        self.assertIn("include /etc/nginx/security-headers.conf;", nginx)
        self.assertIn("Content-Security-Policy", security)
        self.assertIn("X-Frame-Options", security)
        self.assertIn("location /api/evaluations/", nginx)
        self.assertIn("limit_except GET", nginx)
        self.assertIn('add_header Cache-Control "no-store" always', nginx)
        self.assertIn("location /api/", nginx)
        prometheus_location = nginx.split("location /prometheus/", 1)[1].split("}", 1)[0]
        self.assertIn('proxy_set_header Cookie ""', prometheus_location)
        self.assertIn("location = /telemetry/prometheus/ready", nginx)
        self.assertIn("location = /telemetry/tempo/ready", nginx)
        self.assertGreaterEqual(nginx.count('proxy_set_header Cookie ""'), 3)
        self.assertNotIn("/api/decisions", nginx)
        self.assertIn("COPY security-headers.conf /etc/nginx/security-headers.conf", dockerfile)
        self.assertNotIn("COPY reports", dockerfile)
        self.assertNotIn("COPY evidence", dockerfile)

    def test_native_and_nginx_security_headers_match(self):
        root = Path(__file__).resolve().parents[1]
        security = (root / "security-headers.conf").read_text(encoding="utf-8")
        nginx_headers = dict(re.findall(
            r'add_header\s+(\S+)\s+"([^"]*)"\s+always;', security
        ))
        self.assertEqual(SECURITY_HEADERS, nginx_headers)

    def test_persisted_quality_remains_available_while_live_telemetry_is_stopped(self):
        with running(FakeAgent) as agent:
            handler = partial(
                DashboardHandler, prometheus_url="http://127.0.0.1:1",
                tempo_url="http://127.0.0.1:2", evaluation_api_url=agent,
            )
            with running(handler) as dashboard:
                for path in ("/telemetry/prometheus/ready", "/telemetry/tempo/ready"):
                    with self.assertRaises(HTTPError) as raised:
                        self.opener.open(dashboard + path)
                    self.assertEqual(raised.exception.code, 502)
                    self.assertIn("no-store", raised.exception.headers.get("Cache-Control"))
                    raised.exception.close()
                request = Request(
                    dashboard + "/api/evaluations/runs/run-1",
                    headers={"Cookie": "deepagent_session=opaque"},
                )
                with self.opener.open(request) as response:
                    self.assertEqual(json.load(response)["runId"], "run-1")

    def test_prometheus_and_tempo_readiness_are_independent(self):
        FakePrometheus.last_cookie = None
        with running(FakePrometheus) as prometheus:
            handler = partial(
                DashboardHandler, prometheus_url=prometheus,
                tempo_url="http://127.0.0.1:2",
            )
            with running(handler) as dashboard:
                request = Request(
                    dashboard + "/telemetry/prometheus/ready",
                    headers={"Cookie": "must-not-forward"},
                )
                with self.opener.open(request) as response:
                    self.assertEqual(response.status, 200)
                self.assertIsNone(FakePrometheus.last_cookie)
                with self.assertRaises(HTTPError) as raised:
                    self.opener.open(dashboard + "/telemetry/tempo/ready")
                self.assertEqual(raised.exception.code, 502)
                raised.exception.close()


if __name__ == "__main__":
    unittest.main()

"""Serve the local dashboard and same-origin Prometheus/quality proxies."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import sqlite3
import stat
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from alerts import AlertSampler, default_path
from alert_outbox import delivery_from_env


ROOT = Path(__file__).resolve().parent
PUBLIC_ASSETS = frozenset(json.loads((ROOT / 'public-assets.json').read_text(encoding='utf-8')))
SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; "
        "base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    ),
}


def public_asset(path, root=ROOT):
    """Approve canonical URL spelling and the actual regular file, including on Windows."""
    # Do not allow a decoder or OS path parser to invent a second resource name.
    if (not path.startswith('/') or '%' in path or '\\' in path or '//' in path
            or any(ord(char) < 32 or ord(char) == 127 for char in path)):
        return None
    name = 'index.html' if path == '/' else path[1:]
    if name not in PUBLIC_ASSETS or any(part.startswith('.') for part in name.split('/')):
        return None
    root = Path(root).resolve()
    target = root / name
    try:
        current = root
        for part in Path(name).parts:
            current /= part
            info = current.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                return None  # FILE_ATTRIBUTE_REPARSE_POINT includes junctions and links.
        if target.resolve() != target or not stat.S_ISREG(info.st_mode):
            return None
        target.resolve().relative_to(root)
    except (OSError, ValueError):
        return None
    return target

def public_links():
    """Only explicit, browser-facing origins. Unset services use the dashboard host."""
    result = {}
    for name in ("assistant", "erp", "grafana", "prometheus", "rabbitmq", "higress", "nacos", "langfuse"):
        value = os.getenv(name.upper() + "_PUBLIC_URL")
        if name == "langfuse" and not value:
            value = os.getenv("LANGFUSE_BASE_URL")
        if name == "assistant" and not value:
            value = os.getenv("ASSISTANT_URL")
            if not value and os.getenv("FRONTEND_PORT"):
                port = os.environ["FRONTEND_PORT"]
                if port.isascii() and port.isdigit() and len(port) <= 5 and 0 < int(port) <= 65535:
                    result["assistantPort"] = int(port)
        if not value or not re.fullmatch(r"https?://[^\s\\/?#@]+/?", value, re.I):
            continue
        try:
            parsed = urlsplit(value)
            if (name == "langfuse" and not os.getenv("LANGFUSE_PUBLIC_URL")
                    and parsed.hostname in {"localhost", "127.0.0.1", "::1"}):
                continue
            if parsed.hostname and parsed.port != 0:
                result[name + "Url"] = value.rstrip("/")
        except ValueError:
            continue
    return result


class DashboardServer(ThreadingHTTPServer):
    # A page starts several independent metric/report requests together.
    request_queue_size = 64
    daemon_threads = True


def release_read_path(path):
    return bool(re.fullmatch(r"/api/prompt-releases/(?:state|versions|observations|history|capabilities|report|versions/[A-Za-z0-9_-]{1,64})", path))

def diagnostic_read_path(path):
    return path in {"/api/diagnostics/business-value", "/api/diagnostics/costs", "/api/diagnostics/slowdown", "/api/diagnostics/budgets"} or bool(re.fullmatch(r"/api/diagnostics/requests(?:/[a-f0-9-]{36})?",path))

def feedback_evidence_path(path):
    return bool(re.fullmatch(r'/api/feedback/requests/[a-f0-9-]{36}/evidence',path))


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, prometheus_url, agent_api_url="http://127.0.0.1:8090",
                 evaluation_api_url="http://127.0.0.1:8091", release_api_url="http://127.0.0.1:8092",
                 tempo_url="http://127.0.0.1:3200", langfuse_url=None, static_root=None, **kwargs):
        self.static_root = Path(static_root) if static_root is not None else ROOT
        self.prometheus_url = prometheus_url.rstrip("/")
        self.agent_api_url = agent_api_url.rstrip("/")
        self.release_api_url = release_api_url.rstrip("/")
        self.evaluation_api_url = evaluation_api_url.rstrip("/")
        self.tempo_url = tempo_url.rstrip("/")
        self.langfuse_url = (langfuse_url or os.getenv("LANGFUSE_BASE_URL", "http://127.0.0.1:13000")).rstrip("/")
        # Requests to the local data source should bypass system HTTP proxies.
        self.opener = build_opener(ProxyHandler({}))
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        for name, value in SECURITY_HEADERS.items():
            self.send_header(name, value)
        super().end_headers()

    def _reply(self, status, body, content_type, *, head_only=False, no_store=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if no_store:
            self.send_header("Cache-Control", "no-store")
            self.send_header("Pragma", "no-cache")
        try:
            self.end_headers()
            if not head_only:
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            # A browser switching filters may have cancelled this response.
            # Never translate a client disconnect into a second upstream error.
            self.close_connection = True

    def _delivery_stats(self, sampler):
        queue = getattr(sampler, 'delivery_queue', None)
        if queue is None:
            failed = getattr(self.server, 'delivery_initialization_failed', False)
            return {'status': 'unavailable' if failed else 'disabled'}
        try:
            return {'status': 'available', **queue.stats()}
        except (OSError, sqlite3.Error, ValueError):
            return {'status': 'unavailable'}

    def _dispatch(self, *, head_only=False):
        path = urlsplit(self.path).path
        if path == "/healthz":
            sampler = getattr(self.server, 'alert_sampler', None)
            if sampler is None:
                self._reply(503, b'{"status":"stale","reason":"not_sampled"}',
                            "application/json; charset=utf-8", head_only=head_only, no_store=True)
                return
            healthy, payload = sampler.health()
            payload['outbox'] = self._delivery_stats(sampler)
            self._reply(200 if healthy else 503, json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                        "application/json; charset=utf-8", head_only=head_only, no_store=True)
            return
        if path == '/telemetry/links':
            self._reply(200,json.dumps(public_links()).encode(),'application/json',head_only=head_only,no_store=True)
            return
        if path == '/telemetry/alerts':
            sampler=getattr(self.server,'alert_sampler',None)
            payload=sampler.store.snapshot() if sampler else {'sampledAt':None,'rules':[],'events':[],'notificationsEnabled':False,'unavailable':True}
            payload['outbox'] = self._delivery_stats(sampler)
            if getattr(sampler, 'delivery_queue', None) is not None:
                try:payload['deliveries']=sampler.delivery_queue.snapshot()
                except (OSError,sqlite3.Error,ValueError):
                    payload['deliveries']=[]
                    payload['deliveriesUnavailable']=True
            elif payload['outbox']['status'] == 'unavailable':
                payload['deliveries']=[]
                payload['deliveriesUnavailable']=True
            self._reply(200,json.dumps(payload,ensure_ascii=False).encode('utf-8'),'application/json; charset=utf-8',head_only=head_only,no_store=True)
            return
        if path == "/telemetry/langfuse/status":
            origin = urlsplit(self.langfuse_url)
            available = False
            safe = origin.scheme in {"http", "https"} and origin.hostname and not origin.username and not origin.password
            if safe:
                try:
                    with self.opener.open(Request(self.langfuse_url + "/api/public/health", headers={"Accept":"application/json"}), timeout=3) as response:
                        available = response.status == 200
                except (HTTPError, URLError, TimeoutError, OSError):
                    pass
            payload = {"available": available, "baseUrl": self.langfuse_url if safe else None,
                       "projectId": os.getenv("LANGFUSE_INIT_PROJECT_ID", "chipchain-agent")}
            self._reply(200, json.dumps(payload).encode(), "application/json", head_only=head_only, no_store=True)
            return
        if path in {"/telemetry/prometheus/ready", "/telemetry/tempo/ready"}:
            upstream = (self.prometheus_url + "/-/ready" if "prometheus" in path
                        else self.tempo_url + "/ready")
            self._proxy_health(upstream, head_only=head_only)
            return
        if path == "/api/evaluations" or path.startswith("/api/evaluations/"):
            self._proxy_quality(head_only=head_only)
            return
        if release_read_path(path) or diagnostic_read_path(path) or feedback_evidence_path(path):
            self._proxy_quality(head_only=head_only)
            return
        if path.startswith("/api/"):
            body = json.dumps({"detail": "not found"}).encode()
            self._reply(404, body, "application/json; charset=utf-8",
                        head_only=head_only, no_store=True)
            return
        if not path.startswith("/prometheus/"):
            # BaseHTTPRequestHandler collapses a leading // during parsing;
            # retain the original request target for the static allowlist.
            raw_target = self.requestline.split()[1]
            target = public_asset(raw_target.split('?', 1)[0], self.static_root)
            if target is None:
                self._reply(404, b'not found\n', 'text/plain; charset=utf-8', head_only=head_only)
                return
            try:
                body = target.read_bytes()
            except OSError:
                self._reply(404, b'not found\n', 'text/plain; charset=utf-8', head_only=head_only)
                return
            content_type = 'text/javascript' if target.suffix in {'.js', '.mjs'} else self.guess_type(str(target))
            self._reply(200, body, content_type, head_only=head_only)
            return

        # Append to a fixed upstream. Never interpret browser input as a host.
        target = self.prometheus_url + "/" + self.path[len("/prometheus/"):]
        request = Request(target, headers={"Accept": "application/json"})
        try:
            with self.opener.open(request, timeout=8) as response:
                self._reply(response.status, response.read(),
                            response.headers.get("Content-Type", "application/json"),
                            head_only=head_only)
        except HTTPError as error:
            self._reply(error.code, error.read(),
                        error.headers.get("Content-Type", "application/json"),
                        head_only=head_only)
        except (URLError, TimeoutError, OSError):
            body = json.dumps({"status": "error", "errorType": "unavailable",
                               "error": "Prometheus unavailable; check the local service on port 9090."}).encode()
            self._reply(502, body, "application/json; charset=utf-8", head_only=head_only)

    def _proxy_quality(self, *, head_only=False):
        path = urlsplit(self.path).path
        evaluation = path == "/api/evaluations" or path.startswith("/api/evaluations/")
        release = release_read_path(path)
        origin = self.evaluation_api_url if evaluation else self.release_api_url if release else self.agent_api_url
        headers = {"Accept": "application/json"}
        cookie = self.headers.get("Cookie")
        if cookie:
            headers["Cookie"] = cookie
        body = None
        if self.command in {"POST", "PUT"}:
            headers.update({"Content-Type": "application/json", "X-Requested-With": self.headers.get("X-Requested-With", "")})
            if self.headers.get("Idempotency-Key"):
                headers["Idempotency-Key"] = self.headers["Idempotency-Key"]
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        request = Request(origin + self.path, headers=headers,
                          data=body, method="HEAD" if head_only else self.command)
        try:
            with self.opener.open(request, timeout=15) as response:
                self._reply(response.status, response.read(),
                            response.headers.get("Content-Type", "application/json"),
                            head_only=head_only, no_store=True)
        except HTTPError as error:
            self._reply(error.code, error.read(),
                        error.headers.get("Content-Type", "application/json"),
                        head_only=head_only, no_store=True)
        except (URLError, TimeoutError, OSError):
            body = json.dumps({"detail": "评测服务暂不可用" if evaluation else "发布服务暂不可用" if release else "助手服务暂不可用"}).encode()
            self._reply(502, body, "application/json; charset=utf-8",
                        head_only=head_only, no_store=True)

    def _proxy_health(self, target, *, head_only=False):
        request = Request(target, headers={"Accept": "text/plain"},
                          method="HEAD" if head_only else "GET")
        try:
            with self.opener.open(request, timeout=3) as response:
                self._reply(response.status, response.read(),
                            response.headers.get("Content-Type", "text/plain"),
                            head_only=head_only, no_store=True)
        except HTTPError as error:
            self._reply(error.code, error.read(),
                        error.headers.get("Content-Type", "text/plain"),
                        head_only=head_only, no_store=True)
        except (URLError, TimeoutError, OSError):
            self._reply(502, b"unavailable\n", "text/plain; charset=utf-8",
                        head_only=head_only, no_store=True)

    def do_GET(self):
        self._dispatch()

    def do_HEAD(self):
        self._dispatch(head_only=True)

    def do_POST(self):
        path = urlsplit(self.path).path
        allowed = ((self.command == "POST" and path == "/api/diagnostics/business-value/import")
                   or (self.command == "POST" and re.fullmatch(r"/api/evaluations/(?:tasks|experiments|failures|online-failures/capture|runs/[A-Za-z0-9-]{1,36}/(?:cancel|rerun|retry-failed)|failures/[A-Za-z0-9-]{1,36}/replay|feedback/[a-f0-9-]{36}/import)", path))
                   or (self.command == "PUT" and (path in {"/api/evaluations/baselines", "/api/diagnostics/budgets"} or re.fullmatch(r"/api/evaluations/(?:failures/[A-Za-z0-9-]{1,36}/triage|runs/[A-Za-z0-9-]{1,36}/cases/[A-Za-z0-9_-]{1,64}/[0-9]{1,2}/review|feedback/[a-f0-9-]{36}/review|governance/[a-z0-9][a-z0-9_-]{1,63}/[0-9]{1,6})",path))))
        if allowed:
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = -1
            if length < 0 or length > 65536 or self.headers.get("Transfer-Encoding"):
                self._reply(413, b'{"detail":"invalid request size"}', "application/json", no_store=True)
                return
            if self.headers.get("X-Requested-With") != "DeepAgent":
                self._reply(403, b'{"detail":"invalid request header"}', "application/json", no_store=True)
                return
            self._proxy_quality()
            return
        if path == "/api/evaluations" or path.startswith(("/api/evaluations/", "/api/prompt-releases/", "/api/diagnostics/")):
            body = json.dumps({"detail": "read-only quality proxy"}).encode()
            self._reply(405, body, "application/json; charset=utf-8", no_store=True)
            return
        self.send_error(404)

    do_PUT = do_POST
    do_PATCH = do_POST
    do_DELETE = do_POST

    def log_request(self, code="-", size="-"):
        if str(code).startswith(("4", "5")):
            super().log_request(code, size)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3002)
    parser.add_argument("--prometheus-url", default="http://127.0.0.1:9090")
    parser.add_argument("--agent-api-url", default="http://127.0.0.1:8090")
    parser.add_argument("--release-api-url", default=os.getenv("RELEASE_API_URL", "http://127.0.0.1:8092"))
    parser.add_argument("--evaluation-api-url", default=os.getenv("EVALUATION_API_URL", "http://127.0.0.1:8091"))
    parser.add_argument("--tempo-url", default="http://127.0.0.1:3200")
    args = parser.parse_args()
    handler = partial(DashboardHandler, prometheus_url=args.prometheus_url,
                      agent_api_url=args.agent_api_url, evaluation_api_url=args.evaluation_api_url, release_api_url=args.release_api_url,
                      tempo_url=args.tempo_url)
    with DashboardServer((args.host, args.port), handler) as server:
        delivery_initialization_failed=False
        try:outbox=delivery_from_env()
        except (OSError,TypeError,ValueError,sqlite3.Error):
            outbox=None
            delivery_initialization_failed=True
            print('告警 Webhook/Outbox 配置无效，已禁用外部通知；监控采样继续运行。',file=sys.stderr,flush=True)
        server.delivery_initialization_failed=delivery_initialization_failed
        server.alert_sampler=AlertSampler(args.prometheus_url,default_path(),delivery_queue=outbox)
        server.alert_sampler.start()
        print(f"Dashboard: http://{args.host}:{args.port}; Prometheus: {args.prometheus_url}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.alert_sampler.close()


if __name__ == "__main__":
    main()

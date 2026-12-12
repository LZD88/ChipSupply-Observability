"""Allowlisted webhook delivery for aggregate alert transitions."""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import os
from queue import Empty, Full, Queue
import threading
import time
from urllib.parse import urlsplit
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


logger = logging.getLogger(__name__)
WECOM_HOST = 'qyapi.weixin.qq.com'
SAFE_EVENT_FIELDS = ('rule', 'label', 'status', 'at', 'value', 'samples', 'investigation')
DELIVERED_STATUSES = frozenset({'FIRING', 'RECOVERED'})


class AlertDeliveryError(RuntimeError):
    pass


class RetryableAlertDeliveryError(AlertDeliveryError):
    pass


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise AlertDeliveryError('webhook redirects are not allowed')


def safe_events(events):
    """Keep only aggregate fields; never forward request/user context."""
    result = []
    for event in events:
        if not isinstance(event, dict) or event.get('status') not in DELIVERED_STATUSES:
            continue
        safe = {key: event[key] for key in SAFE_EVENT_FIELDS if key in event}
        if safe.get('rule') and safe.get('status'):
            result.append(safe)
    return result


@dataclass(frozen=True)
class WebhookConfig:
    url: str
    kind: str = 'wecom'
    allowed_hosts: tuple[str, ...] = ()
    retries: int = 3
    timeout_seconds: float = 5
    backoff_seconds: float = .5

    def validate(self):
        parsed = urlsplit(self.url)
        host = (parsed.hostname or '').lower()
        if parsed.scheme != 'https' or not host or parsed.username or parsed.password:
            raise ValueError('告警 Webhook 必须是 HTTPS 地址，且不能包含账号密码')
        if self.kind not in {'wecom', 'generic'}:
            raise ValueError('ALERT_WEBHOOK_KIND 仅支持 wecom 或 generic')
        if self.kind == 'wecom' and host != WECOM_HOST:
            raise ValueError('企业微信 Webhook 必须使用 qyapi.weixin.qq.com')
        if self.kind == 'generic' and host not in {value.lower() for value in self.allowed_hosts}:
            raise ValueError('通用 Webhook 主机未在 ALERT_WEBHOOK_ALLOWED_HOSTS 中放行')
        if not 1 <= self.retries <= 5 or not .1 <= self.timeout_seconds <= 30 or not 0 <= self.backoff_seconds <= 5:
            raise ValueError('告警 Webhook 重试、超时或退避参数无效')
        return self


def config_from_env(env=None):
    env = os.environ if env is None else env
    url = env.get('ALERT_WEBHOOK_URL', '').strip()
    if not url:
        return None
    kind = env.get('ALERT_WEBHOOK_KIND', 'wecom').strip().lower()
    hosts = tuple(value.strip().lower() for value in env.get('ALERT_WEBHOOK_ALLOWED_HOSTS', '').split(',')
                  if value.strip())
    return WebhookConfig(
        url=url,
        kind=kind,
        allowed_hosts=hosts,
        retries=int(env.get('ALERT_WEBHOOK_RETRIES', '3')),
        timeout_seconds=float(env.get('ALERT_WEBHOOK_TIMEOUT_SECONDS', '5')),
        backoff_seconds=float(env.get('ALERT_WEBHOOK_BACKOFF_SECONDS', '.5')),
    ).validate()


class AlertWebhookDelivery:
    def __init__(self, config, *, sender=None, sleep=time.sleep):
        self.config = config
        self.sender = sender or self._post
        self.sleep = sleep
        self.opener = build_opener(ProxyHandler({}), _NoRedirect())

    @staticmethod
    def _content(events):
        lines = ['### 芯链 Agent 观测告警']
        for event in events:
            state = '触发' if event['status'] == 'FIRING' else '恢复'
            value = event.get('value')
            suffix = f'，当前值 {value}' if value is not None else ''
            lines.append(f"> {state}：{event.get('label') or event['rule']}{suffix}")
        return '\n'.join(lines)

    def payload(self, events):
        events = safe_events(events)
        if self.config.kind == 'wecom':
            return {'msgtype': 'markdown', 'markdown': {'content': self._content(events)}}
        return {'source': 'chipsupply-observability', 'version': 1, 'events': events}

    def deliver(self, events):
        events = safe_events(events)
        if not events:
            return True
        payload = self.payload(events)
        for attempt in range(1, self.config.retries + 1):
            try:
                self.sender(self.config.url, payload, self.config.timeout_seconds)
                return True
            except (OSError, RetryableAlertDeliveryError) as error:
                if attempt == self.config.retries:
                    raise AlertDeliveryError('告警 Webhook 多次重试后仍未送达') from error
                self.sleep(self.config.backoff_seconds * attempt)
        return False

    def _post(self, url, payload, timeout):
        body = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        request = Request(url, data=body, method='POST', headers={
            'Content-Type': 'application/json; charset=utf-8', 'Accept': 'application/json'
        })
        try:
            with self.opener.open(request, timeout=timeout) as response:
                raw = response.read(65536)
                content_type = response.headers.get('Content-Type', '')
        except HTTPError as error:
            if error.code == 429 or error.code >= 500:
                raise RetryableAlertDeliveryError('Webhook 暂时不可用') from error
            raise AlertDeliveryError('Webhook 拒绝了请求') from error
        if self.config.kind == 'wecom':
            if 'json' not in content_type.lower():
                raise AlertDeliveryError('企业微信返回了非 JSON 响应')
            try: result = json.loads(raw or b'{}')
            except (UnicodeError, json.JSONDecodeError) as error:
                raise AlertDeliveryError('企业微信返回了无效 JSON') from error
            if not isinstance(result, dict):
                raise AlertDeliveryError('企业微信返回了无效 JSON')
            errcode = result.get('errcode')
            if not isinstance(errcode, int) or isinstance(errcode, bool) or errcode != 0:
                raise AlertDeliveryError('企业微信拒绝了告警消息')


class AlertDeliveryQueue:
    """Bounded asynchronous queue; delivery failures never touch sampling."""

    def __init__(self, delivery, *, capacity=100):
        if not isinstance(capacity, int) or isinstance(capacity, bool) or capacity < 1:
            raise ValueError('capacity must be a positive integer')
        self.delivery = delivery
        self.queue = Queue(maxsize=capacity)
        self.stop_event = threading.Event()
        self.state_lock = threading.Lock()
        self.closed = False
        self.thread = threading.Thread(target=self._run, name='alert-webhook-delivery', daemon=True)
        self.thread.start()

    def enqueue(self, events):
        events = safe_events(events)
        if not events:
            return False
        with self.state_lock:
            if self.closed:
                return False
            try:
                self.queue.put_nowait(events)
                return True
            except Full:
                logger.warning('告警 Webhook 队列已满，本次通知丢弃')
                return False

    def _run(self):
        while True:
            try:
                events = self.queue.get(timeout=.5)
            except Empty:
                if self.stop_event.is_set():
                    break
                continue
            try:
                self.delivery.deliver(events)
            except Exception:
                # HTTP exception text can contain the secret-bearing webhook URL.
                logger.warning('告警 Webhook 最终送达失败')
            finally:
                self.queue.task_done()

    def close(self):
        with self.state_lock:
            if self.closed:
                return
            self.closed = True
            self.stop_event.set()
        self.queue.join()
        self.thread.join(timeout=10)


def delivery_from_env(env=None):
    config = config_from_env(env)
    return AlertDeliveryQueue(AlertWebhookDelivery(config)) if config else None

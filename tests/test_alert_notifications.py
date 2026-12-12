import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from alert_notifications import AlertDeliveryError, AlertDeliveryQueue, AlertWebhookDelivery, WebhookConfig, config_from_env, safe_events


EVENTS = [{
    'rule': 'failure_rate', 'label': '失败率持续升高', 'status': 'FIRING', 'at': '2026-12-12T00:00:00+00:00',
    'value': 0.2, 'samples': 30, 'userId': 'alice', 'requestId': 'secret-request', 'content': 'private chat',
}]


class AlertNotificationTests(unittest.TestCase):
    def test_generic_webhook_retries_and_sends_only_aggregate_fields(self):
        calls = []
        waits = []

        def sender(url, payload, timeout):
            calls.append((url, payload, timeout))
            if len(calls) < 3:
                raise ConnectionError('temporary')

        delivery = AlertWebhookDelivery(WebhookConfig(
            'https://hooks.example.test/alerts', kind='generic', allowed_hosts=('hooks.example.test',),
            retries=3, timeout_seconds=4, backoff_seconds=.25), sender=sender, sleep=waits.append)
        self.assertTrue(delivery.deliver(EVENTS))
        self.assertEqual(len(calls), 3)
        self.assertEqual(waits, [.25, .5])
        encoded = json.dumps(calls[-1][1], ensure_ascii=False)
        self.assertIn('failure_rate', encoded)
        self.assertNotIn('alice', encoded)
        self.assertNotIn('secret-request', encoded)
        self.assertNotIn('private chat', encoded)

    def test_wecom_payload_and_retry_limit(self):
        payloads = []

        def sender(url, payload, timeout):
            payloads.append(payload)
            raise TimeoutError('offline')

        delivery = AlertWebhookDelivery(WebhookConfig(
            'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fake', kind='wecom', retries=2,
            timeout_seconds=2, backoff_seconds=0), sender=sender, sleep=lambda _: None)
        with self.assertRaises(AlertDeliveryError):
            delivery.deliver(EVENTS)
        self.assertEqual(len(payloads), 2)
        self.assertEqual(payloads[0]['msgtype'], 'markdown')
        self.assertNotIn('alice', payloads[0]['markdown']['content'])

    def test_webhook_configuration_rejects_unknown_hosts_and_http(self):
        with self.assertRaises(ValueError):
            config_from_env({'ALERT_WEBHOOK_URL': 'http://qyapi.weixin.qq.com/cgi-bin/webhook/send'})
        with self.assertRaises(ValueError):
            config_from_env({'ALERT_WEBHOOK_URL': 'https://127.0.0.1/hook', 'ALERT_WEBHOOK_KIND': 'generic',
                             'ALERT_WEBHOOK_ALLOWED_HOSTS': 'hooks.example.test'})
        with self.assertRaises(ValueError):
            config_from_env({'ALERT_WEBHOOK_URL': 'https://evil.example/hook', 'ALERT_WEBHOOK_KIND': 'wecom'})

    def test_safe_events_ignores_non_transition_and_identity_fields(self):
        events = safe_events([*EVENTS, {'rule': 'slow_requests', 'status': 'PENDING'}, {'status': 'FIRING'}])
        self.assertEqual(len(events), 1)
        self.assertNotIn('userId', events[0])

    def test_shutdown_drains_already_queued_notification(self):
        delivered = []

        class Delivery:
            def deliver(self, events): delivered.extend(events)

        queue = AlertDeliveryQueue(Delivery())
        self.assertTrue(queue.enqueue(EVENTS))
        queue.close()
        self.assertEqual(len(delivered), 1)
        self.assertFalse(queue.enqueue(EVENTS))

    def test_permanent_delivery_error_is_not_retried(self):
        calls = []

        def sender(url, payload, timeout):
            calls.append(payload)
            raise AlertDeliveryError('permanent rejection')

        delivery = AlertWebhookDelivery(WebhookConfig(
            'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fake', kind='wecom',
            retries=3, timeout_seconds=2, backoff_seconds=0), sender=sender, sleep=lambda _: None)
        with self.assertRaises(AlertDeliveryError):
            delivery.deliver(EVENTS)
        self.assertEqual(len(calls), 1)

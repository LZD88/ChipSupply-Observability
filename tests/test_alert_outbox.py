from copy import deepcopy
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from alert_outbox import AlertOutbox


BASE = {
    'eventKey': 'event-one-1234', 'rule': 'failure_rate', 'label': '失败率持续升高',
    'status': 'FIRING', 'at': '2026-12-12T00:00:00+00:00', 'value': .2, 'samples': 30,
}


class Delivery:
    def __init__(self, error=None):
        self.error = error
        self.events = []

    def deliver(self, events):
        self.events.extend(events)
        if self.error:
            raise self.error


class AlertOutboxTests(unittest.TestCase):
    def test_stats_include_older_pending_and_inflight_but_exclude_finished_waits(self):
        with tempfile.TemporaryDirectory() as directory:
            delivery = Delivery(ConnectionError())
            outbox = AlertOutbox(delivery, Path(directory) / 'outbox.sqlite3', max_attempts=1,
                                 cooldown_seconds=0, autostart=False)
            self.assertEqual(outbox.stats()['oldestWaitSeconds'], 0)
            with patch('alert_outbox.time.time', return_value=1000):
                outbox.enqueue([BASE])
                outbox.deliver_due_once()
                delivery.error = None
                outbox.enqueue([{**BASE, 'eventKey': 'sent-event'}])
                outbox.deliver_due_once()
            with patch('alert_outbox.time.time', return_value=1010):
                outbox.enqueue([{**BASE, 'eventKey': 'sending-event'}])
            with closing(sqlite3.connect(outbox.path)) as connection:
                connection.execute("UPDATE alert_outbox SET status='SENDING' WHERE status='PENDING'")
                connection.commit()
            with patch('alert_outbox.time.time', return_value=1050):
                for i in range(51):
                    outbox.enqueue([{**BASE, 'eventKey': f'queued-event-{i}'}])
                stats = outbox.stats()
            self.assertEqual(stats['backlog'], 52)
            self.assertEqual((stats['pending'], stats['sending'], stats['dead']), (51, 1, 1))
            self.assertEqual(stats['oldestWaitSeconds'], 40)

    def test_success_is_persisted_and_history_excludes_payload(self):
        with tempfile.TemporaryDirectory() as directory:
            delivery = Delivery()
            outbox = AlertOutbox(delivery, Path(directory) / 'outbox.sqlite3', autostart=False)
            self.assertTrue(outbox.enqueue([BASE]))
            self.assertTrue(outbox.deliver_due_once())
            history = outbox.snapshot()
        self.assertEqual(history[0]['status'], 'SENT')
        self.assertEqual(history[0]['attempts'], 1)
        self.assertNotIn('payload_json', history[0])
        self.assertEqual(delivery.events[0]['eventKey'], 'event-one-1234')

    def test_pending_survives_restart_and_sending_is_recovered(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'outbox.sqlite3'
            first = AlertOutbox(Delivery(ConnectionError('offline')), path,
                                max_attempts=5, base_backoff_seconds=300, autostart=False)
            first.enqueue([BASE])
            first.deliver_due_once()
            with closing(sqlite3.connect(path)) as connection:
                connection.execute("UPDATE alert_outbox SET status='SENDING'")
                connection.commit()
            first.close()

            recovered = AlertOutbox(Delivery(), path, autostart=False)
            self.assertEqual(recovered.snapshot()[0]['status'], 'PENDING')
            self.assertTrue(recovered.deliver_due_once())
            self.assertEqual(recovered.snapshot()[0]['status'], 'SENT')

    def test_retry_backoff_and_dead_letter(self):
        with tempfile.TemporaryDirectory() as directory:
            outbox = AlertOutbox(Delivery(RuntimeError('private detail')), Path(directory) / 'outbox.sqlite3',
                                 max_attempts=2, base_backoff_seconds=0, autostart=False)
            outbox.enqueue([BASE])
            outbox.deliver_due_once()
            self.assertEqual(outbox.snapshot()[0]['status'], 'PENDING')
            self.assertEqual(outbox.snapshot()[0]['last_error_code'], 'RuntimeError')
            outbox.deliver_due_once()
            row = outbox.snapshot()[0]
            self.assertEqual(row['status'], 'DEAD')
            self.assertEqual(row['attempts'], 2)
            self.assertNotIn('private detail', json.dumps(row, ensure_ascii=False))

    def test_stale_sending_row_is_recovered_in_the_same_process(self):
        with tempfile.TemporaryDirectory() as directory:
            delivery = Delivery()
            outbox = AlertOutbox(delivery, Path(directory) / 'outbox.sqlite3',
                                 sending_timeout_seconds=1, autostart=False)
            outbox.enqueue([BASE])
            with closing(sqlite3.connect(outbox.path)) as connection:
                connection.execute("UPDATE alert_outbox SET status='SENDING',updated_at=?",
                                   (__import__('time').time() - 5,))
                connection.commit()
            self.assertTrue(outbox.deliver_due_once())
            self.assertEqual(outbox.snapshot()[0]['status'], 'SENT')

    def test_strict_transition_batch_rolls_back_when_capacity_is_exhausted(self):
        with tempfile.TemporaryDirectory() as directory:
            outbox = AlertOutbox(Delivery(), Path(directory) / 'outbox.sqlite3', capacity=1, autostart=False)
            second = deepcopy(BASE)
            second.update(eventKey='event-two-5678', rule='slow_requests')
            with self.assertRaises(RuntimeError):
                outbox.enqueue_transition([BASE, second])
            self.assertEqual(outbox.snapshot(), [])

    def test_dedup_and_cooldown_suppress_duplicate_notifications(self):
        with tempfile.TemporaryDirectory() as directory:
            outbox = AlertOutbox(Delivery(), Path(directory) / 'outbox.sqlite3', cooldown_seconds=300, autostart=False)
            second = deepcopy(BASE)
            second['eventKey'] = 'event-two-5678'
            second['at'] = '2026-12-12T00:01:00+00:00'
            self.assertTrue(outbox.enqueue([BASE]))
            self.assertFalse(outbox.enqueue([BASE]))
            self.assertFalse(outbox.enqueue([second]))
            self.assertEqual(len(outbox.snapshot()), 1)

    def test_capacity_and_closed_state_reject_new_work(self):
        with tempfile.TemporaryDirectory() as directory:
            outbox = AlertOutbox(Delivery(), Path(directory) / 'outbox.sqlite3', capacity=1, autostart=False)
            self.assertTrue(outbox.enqueue([BASE]))
            second = deepcopy(BASE)
            second['eventKey'] = 'event-two-5678'
            second['at'] = '2026-12-12T00:01:00+00:00'
            self.assertFalse(outbox.enqueue([second]))
            outbox.close()
            self.assertFalse(outbox.enqueue([BASE]))


if __name__ == '__main__':
    unittest.main()

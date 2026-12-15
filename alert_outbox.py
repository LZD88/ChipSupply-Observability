"""Durable SQLite outbox for aggregate alert delivery."""

from __future__ import annotations

from contextlib import closing, contextmanager
import hashlib
import json
import logging
import math
import os
from pathlib import Path
import sqlite3
import threading
import time

from alert_notifications import AlertDeliveryError, AlertWebhookDelivery, config_from_env, safe_events


logger = logging.getLogger(__name__)


class OutboxUnavailable(RuntimeError):
    pass


def default_outbox_path(env=None):
    env = os.environ if env is None else env
    configured = env.get('ALERT_OUTBOX_PATH', '').strip()
    if configured:
        return Path(configured)
    base = Path(env.get('LOCALAPPDATA') or Path.home() / '.local' / 'share')
    return base / 'ChipSupply' / 'observability' / 'alert-outbox.sqlite3'


def _event_key(event):
    supplied = event.get('eventKey')
    if isinstance(supplied, str) and 8 <= len(supplied) <= 128:
        return supplied
    value = json.dumps(event, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


class AlertOutbox:
    """Bounded, deduplicated durable queue with at-least-once delivery."""

    def __init__(self, delivery, path, *, cooldown_seconds=300, capacity=1000,
                 max_attempts=5, base_backoff_seconds=2, poll_seconds=.25,
                 sending_timeout_seconds=60, retention_days=30, history_limit=5000,
                 autostart=True):
        if not isinstance(capacity, int) or isinstance(capacity, bool) or capacity < 1:
            raise ValueError('capacity must be a positive integer')
        if not isinstance(max_attempts, int) or isinstance(max_attempts, bool) or not 1 <= max_attempts <= 20:
            raise ValueError('max_attempts must be between 1 and 20')
        if (not 0 <= cooldown_seconds <= 86400 or not 0 <= base_backoff_seconds <= 300
                or not isinstance(poll_seconds, (int, float)) or isinstance(poll_seconds, bool)
                or not math.isfinite(poll_seconds) or not 0 <= poll_seconds <= 60
                or not isinstance(sending_timeout_seconds, (int, float)) or isinstance(sending_timeout_seconds, bool)
                or not math.isfinite(sending_timeout_seconds) or not 1 <= sending_timeout_seconds <= 3600
                or not isinstance(retention_days, int) or isinstance(retention_days, bool)
                or not 1 <= retention_days <= 3650 or not isinstance(history_limit, int)
                or isinstance(history_limit, bool) or not 100 <= history_limit <= 100000):
            raise ValueError('outbox cooldown or backoff is invalid')
        self.delivery = delivery
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.cooldown_seconds = cooldown_seconds
        self.capacity = capacity
        self.max_attempts = max_attempts
        self.base_backoff_seconds = base_backoff_seconds
        self.poll_seconds = poll_seconds
        self.sending_timeout_seconds = sending_timeout_seconds
        self.retention_seconds = retention_days * 86400
        self.history_limit = history_limit
        self.stop_event = threading.Event()
        self.state_lock = threading.Lock()
        self.closed = False
        self._initialize()
        self.thread = None
        if autostart:
            self.thread = threading.Thread(target=self._run, name='alert-outbox-delivery', daemon=True)
            self.thread.start()

    def _connect(self):
        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA journal_mode=WAL')
        connection.execute('PRAGMA synchronous=FULL')
        return connection

    @contextmanager
    def _db(self):
        connection = self._connect()
        try:
            yield connection
        finally:
            connection.close()

    def _initialize(self):
        with self._db() as connection:
            connection.execute("""
                CREATE TABLE IF NOT EXISTS alert_outbox (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_key VARCHAR(128) NOT NULL UNIQUE,
                    rule VARCHAR(64) NOT NULL,
                    state VARCHAR(16) NOT NULL,
                    payload_json TEXT NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
                    attempts INTEGER NOT NULL DEFAULT 0,
                    next_attempt_at REAL NOT NULL,
                    last_error_code VARCHAR(64) NULL,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    sent_at REAL NULL
                )
            """)
            connection.execute('CREATE INDEX IF NOT EXISTS ix_alert_outbox_due ON alert_outbox(status,next_attempt_at,id)')
            connection.execute('CREATE INDEX IF NOT EXISTS ix_alert_outbox_rule_state ON alert_outbox(rule,state,created_at)')
            # A process can stop after claiming a row but before marking it sent.
            connection.execute("UPDATE alert_outbox SET status='PENDING',next_attempt_at=MIN(next_attempt_at,?),updated_at=? WHERE status='SENDING'",
                               (time.time(), time.time()))
            self._prune(connection)
            connection.commit()

    def _prune(self, connection):
        connection.execute("DELETE FROM alert_outbox WHERE status IN ('SENT','DEAD') AND created_at<?",
                           (time.time() - self.retention_seconds,))
        connection.execute("""
            DELETE FROM alert_outbox WHERE status IN ('SENT','DEAD') AND id NOT IN (
                SELECT id FROM alert_outbox WHERE status IN ('SENT','DEAD') ORDER BY id DESC LIMIT ?
            )
        """, (self.history_limit,))

    def enqueue(self, events):
        try:
            return self._enqueue(events, strict=False)
        except OutboxUnavailable:
            return False

    def enqueue_transition(self, events):
        """Persist a whole transition batch or raise; dedup/cooldown are safe suppressions."""
        self._enqueue(events, strict=True)
        return True

    def _enqueue(self, events, *, strict):
        events = safe_events(events)
        if not events:
            return True
        inserted = 0
        now = time.time()
        with self.state_lock:
            if self.closed:
                if strict:
                    raise OutboxUnavailable('alert outbox is closed')
                return False
            with self._db() as connection:
                connection.execute('BEGIN IMMEDIATE')
                for event in events:
                    event_key = _event_key(event)
                    if connection.execute('SELECT 1 FROM alert_outbox WHERE event_key=?', (event_key,)).fetchone():
                        continue
                    if self.cooldown_seconds and connection.execute(
                            'SELECT 1 FROM alert_outbox WHERE rule=? AND state=? AND created_at>=? LIMIT 1',
                            (event['rule'], event['status'], now - self.cooldown_seconds)).fetchone():
                        continue
                    pending = connection.execute(
                        "SELECT COUNT(*) FROM alert_outbox WHERE status IN ('PENDING','SENDING')").fetchone()[0]
                    if pending >= self.capacity:
                        if strict:
                            raise OutboxUnavailable('alert outbox is full')
                        logger.warning('告警 Outbox 已满，本次通知丢弃')
                        break
                    payload = {**event, 'eventKey': event_key}
                    connection.execute("""
                        INSERT INTO alert_outbox(event_key,rule,state,payload_json,status,attempts,
                                                 next_attempt_at,created_at,updated_at)
                        VALUES(?,?,?,?, 'PENDING',0,?,?,?)
                    """, (event_key, event['rule'], event['status'],
                          json.dumps(payload, ensure_ascii=False, separators=(',', ':')), now, now, now))
                    inserted += 1
                connection.commit()
        return inserted > 0

    def _claim(self):
        now = time.time()
        with self._db() as connection:
            connection.execute('BEGIN IMMEDIATE')
            connection.execute("""
                UPDATE alert_outbox SET status='PENDING',next_attempt_at=?,updated_at=?
                WHERE status='SENDING' AND updated_at<?
            """, (now, now, now - self.sending_timeout_seconds))
            row = connection.execute("""
                SELECT id,payload_json,attempts FROM alert_outbox
                WHERE status='PENDING' AND next_attempt_at<=?
                ORDER BY next_attempt_at,id LIMIT 1
            """, (now,)).fetchone()
            if not row:
                connection.commit()
                return None
            connection.execute("UPDATE alert_outbox SET status='SENDING',updated_at=? WHERE id=? AND status='PENDING'",
                               (now, row['id']))
            connection.commit()
            return row

    def deliver_due_once(self):
        row = self._claim()
        if row is None:
            return False
        now = time.time()
        error_code = None
        try:
            self.delivery.deliver([json.loads(row['payload_json'])])
            status, attempts, next_attempt = 'SENT', row['attempts'] + 1, now
        except Exception as error:
            attempts = row['attempts'] + 1
            error_code = type(error).__name__[:64]
            status = 'DEAD' if attempts >= self.max_attempts else 'PENDING'
            next_attempt = now + self.base_backoff_seconds * (2 ** max(0, attempts - 1))
            if not isinstance(error, AlertDeliveryError):
                logger.warning('告警 Outbox 送达异常：%s', error_code)
        with self._db() as connection:
            connection.execute("""
                UPDATE alert_outbox SET status=?,attempts=?,next_attempt_at=?,last_error_code=?,updated_at=?,
                    sent_at=CASE WHEN ?='SENT' THEN ? ELSE sent_at END
                WHERE id=? AND status='SENDING'
            """, (status, attempts, next_attempt, error_code, now, status, now, row['id']))
            self._prune(connection)
            connection.commit()
        return True

    def _run(self):
        while True:
            try:
                worked = self.deliver_due_once()
            except Exception:
                logger.warning('告警 Outbox 工作线程异常，等待后重试')
                if self.stop_event.is_set():
                    break
                self.stop_event.wait(self.poll_seconds)
                continue
            if self.stop_event.is_set() and not worked:
                break
            self.stop_event.wait(0 if worked else self.poll_seconds)

    def stats(self):
        """Read the complete queue, independent of the paged delivery history."""
        uri = self.path.resolve().as_uri() + '?mode=ro'
        with closing(sqlite3.connect(uri, uri=True, timeout=.25)) as connection:
            pending, sending, dead, oldest = connection.execute("""
                SELECT COUNT(CASE WHEN status='PENDING' THEN 1 END),
                       COUNT(CASE WHEN status='SENDING' THEN 1 END),
                       COUNT(CASE WHEN status='DEAD' THEN 1 END),
                       MIN(CASE WHEN status IN ('PENDING','SENDING') THEN created_at END)
                FROM alert_outbox WHERE status IN ('PENDING','SENDING','DEAD')
            """).fetchone()
        return {'pending': pending, 'sending': sending, 'backlog': pending + sending,
                'dead': dead, 'oldestWaitSeconds': max(0, int(time.time() - oldest)) if oldest is not None else 0}

    def snapshot(self, limit=50):
        limit = max(1, min(int(limit), 200))
        with self._db() as connection:
            rows = connection.execute("""
                SELECT event_key,rule,state,status,attempts,next_attempt_at,last_error_code,
                       created_at,updated_at,sent_at
                FROM alert_outbox ORDER BY id DESC LIMIT ?
            """, (limit,)).fetchall()
        return [{**dict(row), 'eventKey': row['event_key']} for row in rows]

    def close(self):
        with self.state_lock:
            if self.closed:
                return
            self.closed = True
            self.stop_event.set()
        if self.thread is not None:
            self.thread.join(timeout=10)


def delivery_from_env(env=None, path=None):
    env = os.environ if env is None else env
    config = config_from_env(env)
    if config is None:
        return None
    return AlertOutbox(
        AlertWebhookDelivery(config),
        path or env.get('ALERT_OUTBOX_PATH') or default_outbox_path(env),
        cooldown_seconds=int(env.get('ALERT_OUTBOX_COOLDOWN_SECONDS', '300')),
        capacity=int(env.get('ALERT_OUTBOX_CAPACITY', '1000')),
        max_attempts=int(env.get('ALERT_OUTBOX_MAX_ATTEMPTS', '5')),
        base_backoff_seconds=float(env.get('ALERT_OUTBOX_BACKOFF_SECONDS', '2')),
        poll_seconds=float(env.get('ALERT_OUTBOX_POLL_SECONDS', '.25')),
        sending_timeout_seconds=float(env.get('ALERT_OUTBOX_SENDING_TIMEOUT_SECONDS', '60')),
        retention_days=int(env.get('ALERT_OUTBOX_RETENTION_DAYS', '30')),
        history_limit=int(env.get('ALERT_OUTBOX_HISTORY_LIMIT', '5000')),
    )

"""Fixed aggregate monitoring. No user credentials, arbitrary URLs or notifications."""
from datetime import datetime, timezone
from copy import deepcopy
import hashlib
import json
import logging
import math
import os
from pathlib import Path
import threading
import time
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener
from alert_notifications import safe_events

logger = logging.getLogger(__name__)
HEALTH_MAX_AGE_SECONDS = 90

QUERIES = {
    'samples':'sum(increase(agent_application_duration_v2_seconds_count{status=~"success|failure"}[5m]))',
    'failures':'sum(increase(agent_application_duration_v2_seconds_count{status="failure"}[5m]))',
    'p95':'histogram_quantile(0.95,sum by(le)(rate(agent_application_duration_v2_seconds_bucket{status=~"success|failure"}[5m])))',
    'workers':'sum(agent_evaluation_workers_online)',
    'waiting':'max(agent_evaluation_queue_oldest_seconds)',
    'inbox_wait':'max(agent_failure_inbox_oldest_seconds)',
    'canary_auto_rollback':'sum(increase(agent_prompt_canary_auto_rollback_total[5m]))',
}
RULES = {
    'failure_rate':{'label':'失败率持续升高','threshold':0.1,'durationSeconds':120,'minSamples':20,'unit':'ratio'},
    'slow_requests':{'label':'请求持续偏慢','threshold':10,'durationSeconds':120,'minSamples':20,'unit':'seconds'},
    'worker_offline':{'label':'评测执行进程离线','threshold':1,'durationSeconds':60,'minSamples':None,'unit':'workers'},
    'queue_wait':{'label':'评测排队等待过长','threshold':300,'durationSeconds':120,'minSamples':None,'unit':'seconds'},
    'inbox_wait':{'label':'线上失败案例同步积压','threshold':300,'durationSeconds':120,'minSamples':None,'unit':'seconds'},
    'canary_auto_rollback':{'label':'提示词试用触发自动止损','threshold':0,'durationSeconds':0,'minSamples':None,'unit':'events'},
}
FIRST_ANSWER_RULES = {
    'standard_quote_first_answer': {
        'route': 'standard_quote', 'label': '标准采购比价首答偏慢', 'threshold': 5,
        'durationSeconds': 120, 'minSamples': 20, 'unit': 'seconds',
    },
    'lightweight_first_answer': {
        'route': 'lightweight', 'label': '轻量查询首答偏慢', 'threshold': 10,
        'durationSeconds': 120, 'minSamples': 20, 'unit': 'seconds',
    },
}
RULES.update(FIRST_ANSWER_RULES)
for key, rule in FIRST_ANSWER_RULES.items():
    selector = '{route="' + rule['route'] + '"}[5m]'
    QUERIES[f'{key}_samples'] = f'sum(increase(agent_answer_first_v2_seconds_count{selector}))'
    QUERIES[key] = f'histogram_quantile(0.95,sum by(le)(rate(agent_answer_first_v2_seconds_bucket{selector})))'

FIRST_ANSWER_TARGET_RULES = {}
for key, rule in FIRST_ANSWER_RULES.items():
    target_key = key + '_target'
    route = rule['route']
    target_rule = {**rule, 'label': rule['label'].replace('首答偏慢', '首答达标率偏低'),
                   'threshold': .95, 'targetSeconds': rule['threshold'], 'unit': 'ratio'}
    FIRST_ANSWER_TARGET_RULES[target_key] = target_rule
    samples = 'sum(increase(agent_first_answer_target_total{route="' + route + '"}[5m]))'
    met = 'sum(increase(agent_first_answer_target_total{route="' + route + '",result="met"}[5m]))'
    QUERIES[f'{target_key}_samples'] = samples
    QUERIES[target_key] = f'({met} or 0 * {samples}) / {samples}'
RULES.update(FIRST_ANSWER_TARGET_RULES)

REQUEST_RULES = {"failure_rate", "slow_requests", *FIRST_ANSWER_RULES, *FIRST_ANSWER_TARGET_RULES}
REQUEST_WINDOW_SECONDS = 300
MAX_PENDING_OUTBOX = 100

def utc(stamp): return datetime.fromtimestamp(stamp,timezone.utc).isoformat()
def finite(value):return isinstance(value,(int,float)) and not isinstance(value,bool) and math.isfinite(value)
def safe_pending(value):
    if not isinstance(value,list):
        if value:logger.warning('告警状态中的 Outbox 重放标记格式无效，已忽略')
        return []
    return safe_events(value)

class AlertStore:
    def __init__(self,path,*,rules=None,outbox=None):
        self.path=Path(path);self.rules=rules or RULES;self.lock=threading.RLock()
        self.outbox=outbox
        self.states={};self.events=[];self.sampled_at=None;self.last_observed=None
        self.notifications_enabled=False
        self.pending_outbox=[]
        try:
            saved=json.loads(self.path.read_text(encoding='utf-8'))
            self.events=saved.get('events',[])[-500:]
            pending=saved.get('pendingOutbox',[])
            self.pending_outbox=safe_pending(pending)
            # Downtime never counts as a healthy/breaching observation.
            self.states={key:{'status':'UNKNOWN','pendingSince':None,'active':bool(value.get('active')),
                              'lastKnownStatus':value.get('status')} for key,value in saved.get('states',{}).items() if key in self.rules}
        except (OSError,ValueError,TypeError):pass

    def observe(self,values,*,now=None,query_at=None):
        now=time.time() if now is None else now
        query_at=now if query_at is None else query_at
        with self.lock:
            self._try_flush_outbox()
            previous_states=deepcopy(self.states);previous_events=list(self.events)
            previous_sampled_at=self.sampled_at;previous_last_observed=self.last_observed
            transitions=[]
            total_samples=values.get('samples');self.sampled_at=utc(now)
            failures=values.get('failures')
            failure_rate=failures/total_samples if finite(total_samples) and total_samples>0 and finite(failures) else None
            overall_values={
                'failure_rate':failure_rate,'slow_requests':values.get('p95'),
                'worker_offline':values.get('workers'),'queue_wait':values.get('waiting'),
                'inbox_wait':values.get('inbox_wait'),
                'canary_auto_rollback':values.get('canary_auto_rollback'),
            }
            gap=self.last_observed is not None and (now-self.last_observed>65 or now<self.last_observed)
            self.last_observed=now
            for key,rule in self.rules.items():
                route=rule.get('route')
                samples=values.get(f'{key}_samples') if route else total_samples
                if key == 'inbox_wait':
                    samples = None
                value=values.get(key) if route else overall_values[key]
                sufficient=finite(value) and (rule['minSamples'] is None or finite(samples) and samples>=rule['minSamples'])
                previous=self.states.get(key,{'status':'UNKNOWN','pendingSince':None,'active':False})
                state={**previous,'value':value if finite(value) else None,'samples':samples if finite(samples) else None,'sampledAt':utc(now)}
                if not sufficient:
                    state.update(status='UNKNOWN',pendingSince=None,condition=None)
                    state.pop('investigation',None)
                else:
                    below_target = key == 'worker_offline' or key in FIRST_ANSWER_TARGET_RULES
                    breach = value < rule['threshold'] if below_target else value > rule['threshold']
                    condition='breach' if breach else 'healthy'
                    since=previous.get('pendingSince') if previous.get('condition')==condition and not gap else now
                    if since is None:since=now
                    elapsed=max(0,now-since)
                    state.update(condition=condition,pendingSince=since)
                    if breach:
                        state['status']='FIRING' if previous.get('active') or elapsed>=rule['durationSeconds'] else 'PENDING'
                        if state['status']=='FIRING':state['active']=True
                    elif previous.get('active'):
                        state['status']='RECOVERING'
                        if elapsed>=rule['durationSeconds']:state.update(status='OK',active=False)
                    else:state['status']='OK'
                    if key in REQUEST_RULES:
                        state['investigation'] = {
                            'start': utc(query_at-REQUEST_WINDOW_SECONDS),
                            'end': utc(query_at),
                            'kind': ('first_answer_target' if key in FIRST_ANSWER_TARGET_RULES else
                                     'first_answer' if route else 'failure' if key == 'failure_rate' else 'slow'),
                            'thresholdSeconds': rule.get('targetSeconds', rule['threshold'] if rule['unit'] == 'seconds' else None),
                        }
                        if route:
                            state['investigation']['route'] = route
                if state['status']!=previous['status']:
                    transition='RECOVERED' if previous.get('active') and not state.get('active') and state['status']=='OK' else state['status']
                    at=utc(now)
                    event={'eventKey':hashlib.sha256(f'{key}|{transition}|{at}'.encode('utf-8')).hexdigest(),
                           'rule':key,'label':rule['label'],'status':transition,'at':at,
                           'value':state['value'],'samples':state['samples']}
                    if state.get('investigation'):
                        event['investigation']=state['investigation']
                    self.events.append(event)
                    transitions.append(event)
                self.states[key]=state
            self.events=self.events[-500:]
            previous_pending=list(self.pending_outbox)
            try:
                # Persist a replay marker before touching the independent SQLite outbox.
                if self.outbox is not None and transitions:
                    pending={event['eventKey']:event for event in self.pending_outbox+transitions}
                    values=list(pending.values())
                    if len(values)>MAX_PENDING_OUTBOX:
                        logger.warning('Outbox 重放标记超过上限，仅保留最近 %s 条',MAX_PENDING_OUTBOX)
                        values=values[-MAX_PENDING_OUTBOX:]
                    self.pending_outbox=values
                self._save()
            except Exception:
                self.states=previous_states;self.events=previous_events
                self.sampled_at=previous_sampled_at;self.last_observed=previous_last_observed
                self.pending_outbox=previous_pending
                raise
            if self.outbox is not None and transitions:
                self._try_flush_outbox()
        return {**self.snapshot(),'newEvents':transitions}

    def _save(self):
        self.path.parent.mkdir(parents=True,exist_ok=True)
        temporary=self.path.with_suffix('.tmp')
        temporary.write_text(json.dumps({'states':self.states,'events':self.events,
                                         'pendingOutbox':self.pending_outbox},ensure_ascii=False),encoding='utf-8')
        temporary.replace(self.path)

    def flush_pending_outbox(self):
        with self.lock:self._flush_outbox()

    def _try_flush_outbox(self):
        try:self._flush_outbox()
        except Exception as error:
            logger.warning('告警 Outbox 重放失败：%s',type(error).__name__)

    def _flush_outbox(self):
        if self.outbox is None or not self.pending_outbox:
            return
        pending=self.pending_outbox
        self.outbox.enqueue_transition(pending)
        self.pending_outbox=[]
        try:self._save()
        except Exception:
            self.pending_outbox=pending
            raise

    def snapshot(self):
        with self.lock:
            return {'source':'fixed-prometheus-queries','sampledAt':self.sampled_at,'intervalSeconds':30,
                    'rules':[{**rule,'id':key,**self.states.get(key,{'status':'UNKNOWN'})} for key,rule in self.rules.items()],
                    'events':list(reversed(self.events[-100:])),'notificationsEnabled':self.notifications_enabled,
                    'notificationPending':bool(self.pending_outbox),
                    'limitation':'五分钟聚合样本；触发和恢复均需连续有效采样。数据缺失不代表正常。'}

class AlertSampler:
    def __init__(self,prometheus_url,path,*,fetcher=None,interval=30,delivery_queue=None,clock=None):
        self.origin=prometheus_url.rstrip('/');self.store=AlertStore(path,outbox=delivery_queue);self.stop_event=threading.Event();self.interval=interval
        self.fetcher=fetcher;self.thread=None;self.delivery_queue=delivery_queue;self.clock=clock or time.monotonic
        self.health_lock=threading.Lock();self.last_success_monotonic=None
        self.store.notifications_enabled=delivery_queue is not None

    def _fetch(self,query_at):
        expression=' or '.join(f'label_replace(({query}),"dashboard_key","{key}","","")' for key,query in QUERIES.items())
        target=self.origin+'/api/v1/query?'+urlencode({'query':expression,'time':str(query_at)})
        opener=build_opener(ProxyHandler({}))
        with opener.open(Request(target,headers={'Accept':'application/json'}),timeout=8) as response:
            data=json.load(response)
        if data.get('status')!='success':raise ValueError('metrics unavailable')
        values={}
        for row in data.get('data',{}).get('result',[]):
            key=row.get('metric',{}).get('dashboard_key')
            if key in QUERIES:
                try:values[key]=float(row['value'][1])
                except (ValueError,TypeError,KeyError):pass
        return values

    def sample(self):
        query_at=int(time.time())
        try:
            values=self.fetcher() if self.fetcher else self._fetch(query_at)
        except Exception as error:
            logger.warning('告警采样请求失败：%s',type(error).__name__)
            return self.store.snapshot()
        try:result=self.store.observe(values,query_at=query_at)
        except Exception as error:
            logger.warning('告警状态持久化失败：%s',type(error).__name__)
            return self.store.snapshot()
        with self.health_lock:self.last_success_monotonic=self.clock()
        return result

    def health(self,*,now=None):
        now=self.clock() if now is None else now
        with self.health_lock:last=self.last_success_monotonic
        age=None if last is None else max(0,now-last)
        fresh=age is not None and age<=HEALTH_MAX_AGE_SECONDS
        return fresh,{
            'status':'ok' if fresh else 'stale',
            'reason':'sampling_healthy' if fresh else ('not_sampled' if last is None else 'sample_overdue'),
            'ageSeconds':None if age is None else round(age,3),
            'maxAgeSeconds':HEALTH_MAX_AGE_SECONDS,
            'sampledAt':self.store.sampled_at,
        }

    def start(self):
        def loop():
            while not self.stop_event.is_set():
                try:self.sample()
                except Exception:logger.warning('告警采样失败，健康状态保持过期',exc_info=True)
                self.stop_event.wait(self.interval)
        self.thread=threading.Thread(target=loop,name='fixed-alert-sampler',daemon=True);self.thread.start()

    def close(self):
        self.stop_event.set()
        if self.thread:self.thread.join(timeout=10)
        if self.delivery_queue is not None:self.delivery_queue.close()

def default_path():
    base=Path(os.getenv('LOCALAPPDATA') or Path.home()/'.local'/'share')
    return base/'ChipSupply'/'observability'/'alerts.json'

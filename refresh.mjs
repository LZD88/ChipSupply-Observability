// One timer for all visible observation sections. Work is fenced on every restart.
export function latestRefresh(work) {
  let controller, generation = 0;
  return {
    cancel() { ++generation; controller?.abort(); },
    async run(...args) {
      controller?.abort(); controller = new AbortController();
      const ticket = ++generation, signal = controller.signal;
      try { return await work({signal, current: () => ticket === generation && !signal.aborted}, ...args); }
      catch (error) { if (!signal.aborted) throw error; }
    },
  };
}

// At most one transport runs per domain, even if it ignores abort. A busy
// selection retains only its latest pending intent; mutations never use this.
export function latestPendingRead(work) {
  let controller,generation=0,pending,running=false;
  async function drain() {
    if(running)return;
    running=true;
    while(pending) {
      const job=pending;pending=undefined;controller=new AbortController();
      const signal=controller.signal,current=()=>job.ticket===generation&&!signal.aborted;
      try {job.resolve(await work({signal,current},...job.args));}
      catch(error){if(current())job.reject(error);else job.resolve();}
    }
    running=false;
  }
  return {
    cancel(){++generation;controller?.abort();pending?.resolve();pending=undefined;},
    run(...args){
      const ticket=++generation;controller?.abort();pending?.resolve();
      const result=new Promise((resolve,reject)=>{pending={args,ticket,resolve,reject};});
      drain();return result;
    },
  };
}

export function createRefreshCoordinator({visible = () => true, clock = () => Date.now()} = {}) {
  const jobs = new Map();
  return {
    add(key, work, enabled = () => true, interval = 10000) {
      jobs.get(key)?.cancel();
      const task = latestRefresh(work); jobs.set(key, {...task, enabled, interval, next:0});
      return () => { jobs.get(key)?.cancel(); jobs.delete(key); };
    },
    tick(force = false) {
      const tasks=[];
      for (const job of jobs.values()) {
        if (!visible() || !job.enabled()) { job.cancel(); job.next=0; continue; }
        if (force || clock() >= job.next) { job.next=clock()+job.interval; tasks.push(job.run().catch(error => { if(error.name!=='AbortError') console.warn('刷新暂不可用',error.name); })); }
      }
      return Promise.all(tasks);
    },
    stop() { for(const job of jobs.values()) job.cancel(); },
  };
}

export const refreshCoordinator = typeof document === 'undefined' ? null : createRefreshCoordinator({visible:()=>!document.hidden});
if(refreshCoordinator) {
  setInterval(()=>refreshCoordinator.tick(),1000);
  document.addEventListener('visibilitychange',()=>refreshCoordinator.tick(true));
  window.addEventListener('hashchange',()=>queueMicrotask(()=>refreshCoordinator.tick(true)));
  window.addEventListener('dashboard-refresh',()=>refreshCoordinator.tick(true));
}

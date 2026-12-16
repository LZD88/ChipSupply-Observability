/* Run on the failures tab in a dedicated QA session with one saved case.
 * Delay real reads at the browser boundary. Never submit a triage update. */
(async () => {
  const form = () => document.querySelector('#wb-failure-list .triage-form');
  const note = () => form().querySelector('textarea');
  const blur = () => document.querySelector('#wb-failure-list .wb-footer button').focus();
  const saved = note().value;
  const write = value => {
    note().focus();
    note().value = value;
    note().dispatchEvent(new Event('input', {bubbles:true}));
  };
  const wait = async predicate => {
    for(let n=0;n<120;n++){
      if(predicate())return;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw new Error('Expected a workbench refresh');
  };
  const original = window.fetch;
  let inboxReads=0, delayNext=false, delayed=false, returned=false, release;
  const pause=new Promise(resolve=>{ release=resolve; });
  try {
    window.fetch=async (...args)=>{
      const response=await original(...args);
      const path=new URL(response.url).pathname;
      if(path==='/api/evaluations/online-failures')inboxReads++;
      if(path==='/api/evaluations/failures' && delayNext){
        delayNext=false;
        delayed=true;
        await pause;
        returned=true;
      }
      return response;
    };
    write('edited before moving focus');
    blur();
    await wait(()=>inboxReads>=2);
    if(note().value!=='edited before moving focus')throw new Error('Unsaved edit was not protected');
    write(saved);
    blur();
    delayNext=true;
    await wait(()=>delayed);
    write('edited during a pending read');
    release();
    await wait(()=>returned);
    await new Promise(resolve=>setTimeout(resolve,250));
    if(note().value!=='edited during a pending read' || document.activeElement!==note()){
      throw new Error('Late refresh replaced the active edit');
    }
    return {passed:2};
  } finally {
    release();
    window.fetch=original;
    write(saved);
    blur();
  }
})();

// Retry only a read that failed at transport level; never resubmit writes.
export async function readFetch(url,options={}) {
  if(options.method&&options.method!=='GET'&&options.method!=='HEAD')return fetch(url,options);
  try{return await fetch(url,options);}catch(error){
    if(!(error instanceof TypeError)||options.signal?.aborted)throw error;
    return fetch(url,options);
  }
}

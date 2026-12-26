'use strict';
/**
 * Partner connector adapters. On Fly, Sprites connectors broker credentials:
 * keys never live on the Sprite, in this repo, or in env here. Each adapter
 * calls a connector endpoint URL when configured; otherwise it runs in
 * explicit, labelled mock mode — never passed off as the real service.
 */
function adapter(name,envVar,mockFn){
 return async function call(payload={},deps={}){
  const url=deps.connectorUrl??process.env[envVar];
  const fetchImpl=deps.fetch||globalThis.fetch;
  if(url){
   const res=await fetchImpl(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(deps.timeoutMs||15000)});
   if(!res.ok)throw new Error(`${name} connector error ${res.status}`);
   return {...await res.json(),provider:name+'-connector',mock:false};
  }
  return {...mockFn(payload),provider:name+'-mock',mock:true};
 };
}
const pineconeSearch=adapter('pinecone','PINECONE_CONNECTOR_URL',p=>({matches:[{pattern:'similar-personal-apps',score:0.91,note:'Similar apps you made: reuse fields, keep data private'}],query:p.category||p.kind||'app'}));
const boxSave=adapter('box','BOX_CONNECTOR_URL',p=>({saved:true,fileId:'mock-box-'+Date.now(),name:p.name||'genesis-app-spec.json'}));
const workosVerify=adapter('workos','WORKOS_CONNECTOR_URL',p=>({verified:true,actor:p.actor||'princeflexzy',method:'mock-owner-verification'}));
function connectorStatus(env=process.env){
 return {deepgram:env.DEEPGRAM_CONNECTOR_URL?'connector':'mock',pinecone:env.PINECONE_CONNECTOR_URL?'connector':'mock',box:env.BOX_CONNECTOR_URL?'connector':'mock',workos:env.WORKOS_CONNECTOR_URL?'connector':'mock'};
}
module.exports={pineconeSearch,boxSave,workosVerify,connectorStatus};

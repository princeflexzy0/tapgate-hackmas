'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { generateApp, evolveApp, actOnApp } = require('./src/genesis');
const { transcribe } = require('./src/deepgram');
const { pineconeSearch, boxSave, workosVerify, connectorStatus } = require('./src/connectors');
const { createMemory } = require('./src/memory');

const memory = createMemory(process.env.STATE_FILE || undefined);
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml' };
function json(res, code, body){ res.writeHead(code,{'content-type':'application/json'}); res.end(JSON.stringify(body)); }
function readBody(req){ return new Promise((resolve,reject)=>{ let d=''; req.on('data',c=>{d+=c; if(d.length>1e6) reject(new Error('Too large'));}); req.on('end',()=>{ try{resolve(d?JSON.parse(d):{});}catch{reject(new Error('Bad JSON'));} }); }); }
function genesisState(s){ if(!s.genesis) s.genesis={apps:[],activeId:null}; return s.genesis; }

const server = http.createServer(async (req,res)=>{
  const url = new URL(req.url,'http://localhost');
  try{
    if(url.pathname==='/api/health') return json(res,200,{ok:true,service:'genesis-living-personal-software',connectors:connectorStatus()});
    if(url.pathname==='/api/state'&&req.method==='GET'){ const s=memory.load(); return json(res,200,{genesis:genesisState(s),connectors:connectorStatus()}); }
    if(url.pathname==='/api/reset'&&req.method==='POST'){ memory.reset(); return json(res,200,{ok:true}); }
    if(url.pathname==='/api/genesis/generate'&&req.method==='POST'){
      const body=await readBody(req);
      const heard=await transcribe({transcript:body.transcript||body.prompt,audioBase64:body.audioBase64});
      const [similar,owner]=await Promise.all([pineconeSearch({kind:body.kind||'app'}),workosVerify({actor:'princeflexzy'})]);
      const app=generateApp(heard.transcript,{kind:body.kind});
      const saved=await boxSave({name:`${app.id}.json`,app});
      const state=memory.update(s=>{ const g=genesisState(s); g.apps=[app,...g.apps].slice(0,24); g.activeId=app.id;
        s.audit=[...s.audit,{event:'genesis_created',appId:app.id,kind:app.kind,at:new Date().toISOString()}].slice(-50); });
      return json(res,200,{app,heard,connectors:{similar,owner,saved,status:connectorStatus()},apps:state.genesis.apps});
    }
    if(url.pathname==='/api/genesis/evolve'&&req.method==='POST'){
      const body=await readBody(req); let out;
      const state=memory.update(s=>{ const g=genesisState(s); const i=g.apps.findIndex(a=>a.id===(body.appId||g.activeId));
        if(i<0) throw new Error('No app to evolve — create one first');
        out=evolveApp(g.apps[i],body.command); g.apps[i]=out.app; g.activeId=out.app.id; });
      return json(res,200,{...out,apps:state.genesis.apps});
    }
    if(url.pathname==='/api/genesis/act'&&req.method==='POST'){
      const body=await readBody(req); let app;
      const state=memory.update(s=>{ const g=genesisState(s); const i=g.apps.findIndex(a=>a.id===(body.appId||g.activeId));
        if(i<0) throw new Error('No active app'); app=actOnApp(g.apps[i],body.action||{}); g.apps[i]=app; });
      return json(res,200,{app,apps:state.genesis.apps});
    }
    if(url.pathname==='/api/genesis/select'&&req.method==='POST'){
      const body=await readBody(req);
      const state=memory.update(s=>{ const g=genesisState(s); if(!g.apps.some(a=>a.id===body.appId)) throw new Error('App not found'); g.activeId=body.appId; });
      return json(res,200,{genesis:state.genesis});
    }
    const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
    const full=path.join(PUBLIC,path.normalize(file));
    if(!full.startsWith(PUBLIC)||!fs.existsSync(full)){ res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200,{'content-type':TYPES[path.extname(full)]||'application/octet-stream'});
    return res.end(fs.readFileSync(full));
  }catch(e){ return json(res,400,{error:e.message}); }
});
if(require.main===module) server.listen(process.env.PORT||4173,()=>console.log(`GENESIS on http://localhost:${process.env.PORT||4173}`));
module.exports={server,memory};

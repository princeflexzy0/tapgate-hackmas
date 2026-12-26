'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { generateApp, evolveApp, undoApp, actOnApp, extractMemory, searchRecords, PRICING } = require('./src/genesis');
const { transcribe } = require('./src/deepgram');
const { pineconeSearch, boxSave, workosVerify, connectorStatus } = require('./src/connectors');
const { createMemory } = require('./src/memory');

const memory = createMemory(process.env.STATE_FILE || undefined);
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml',
  '.webp':'image/webp', '.png':'image/png', '.jpg':'image/jpeg', '.ico':'image/x-icon' };
function json(res, code, body){ res.writeHead(code,{'content-type':'application/json'}); res.end(JSON.stringify(body)); }
function readBody(req){ return new Promise((resolve,reject)=>{ let d=''; req.on('data',c=>{d+=c; if(d.length>1e6) reject(new Error('Too large'));}); req.on('end',()=>{ try{resolve(d?JSON.parse(d):{});}catch{reject(new Error('Bad JSON'));} }); }); }
/**
 * Auth: WorkOS is the production identity layer (SSO / magic link via the
 * Sprites connector, keys never on the Sprite). In this demo WorkOS is a
 * labelled mock: sign-in takes name+email only — NEVER a password — and
 * each user gets a private library keyed by a hash of their email.
 * Guest library is separate and shared only on this demo server.
 */
function genesisState(s){
  if(!s.genesis) s.genesis={apps:[],activeId:null,waitlist:[],users:{}};
  if(!s.genesis.waitlist) s.genesis.waitlist=[];
  if(!s.genesis.users) s.genesis.users={};
  return s.genesis;
}
function userKey(req, body){
  const raw = String(req.headers['x-genesis-user'] || body?.userKey || 'guest');
  return /^[a-z0-9_]{3,64}$/i.test(raw) ? raw : 'guest';
}
function library(s, key){
  const g=genesisState(s);
  if(key==='guest') return g; // guest apps/activeId live at top level (back-compat)
  if(!g.users[key]) g.users[key]={apps:[],activeId:null,name:'',email:''};
  return g.users[key];
}
function publicState(s, key){
  const lib=library(s,key);
  return { genesis:{apps:lib.apps,activeId:lib.activeId},
           user: key==='guest' ? {key,name:'Guest',email:'',signedIn:false}
                               : {key,name:lib.name||'Member',email:lib.email||'',signedIn:true},
           memory:extractMemory(lib.apps), pricing:PRICING, connectors:connectorStatus(),
           auth:{provider:'WorkOS',mode:connectorStatus().workos,
                 note:'WorkOS SSO/magic-link in production via connector. Demo sign-in is labelled mock — no password is ever asked or stored.'} };
}

const server = http.createServer(async (req,res)=>{
  const url = new URL(req.url,'http://localhost');
  try{
    if(url.pathname==='/api/health') return json(res,200,{ok:true,service:'genesis',mode:'demo',connectors:connectorStatus()});
    if(url.pathname==='/api/state'&&req.method==='GET'){
      const s=memory.load(); return json(res,200,publicState(s,userKey(req)));
    }
    if(url.pathname==='/api/auth/signin'&&req.method==='POST'){
      const body=await readBody(req);
      const email=String(body.email||'').trim().toLowerCase();
      const name=String(body.name||'').trim().slice(0,60) || email.split('@')[0];
      if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email to sign in');
      if(body.password) throw new Error('GENESIS never asks for a password — WorkOS magic link / SSO handles sign-in');
      const key='u_'+crypto.createHash('sha256').update(email).digest('hex').slice(0,24);
      const verified=await workosVerify({actor:email});
      const state=memory.update(s=>{ const lib=library(s,key); lib.name=name; lib.email=email; });
      return json(res,200,{...publicState(state,key),verified,
        note:'Signed in (WorkOS labelled mock in demo). Your library is private to this account.'});
    }
    if(url.pathname==='/api/reset'&&req.method==='POST'){ memory.reset(); return json(res,200,{ok:true}); }
    if(url.pathname==='/api/genesis/generate'&&req.method==='POST'){
      const body=await readBody(req); const key=userKey(req,body);
      const heard=await transcribe({transcript:body.transcript||body.prompt,audioBase64:body.audioBase64});
      const [similar,owner]=await Promise.all([pineconeSearch({kind:body.kind||'app'}),workosVerify({actor:key})]);
      const prior=memory.load(); const app=generateApp(heard.transcript,{kind:body.kind,memory:library(prior,key).apps});
      const saved=await boxSave({name:`${app.id}.json`,app});
      const state=memory.update(s=>{ const lib=library(s,key); lib.apps=[app,...lib.apps].slice(0,24); lib.activeId=app.id;
        s.audit=[...(s.audit||[]),{event:'genesis_created',appId:app.id,kind:app.kind,user:key,at:new Date().toISOString()}].slice(-50); });
      const lib=library(state,key);
      return json(res,200,{app,heard,connectors:{similar,owner,saved,status:connectorStatus()},apps:lib.apps,memory:extractMemory(lib.apps)});
    }
    if(url.pathname==='/api/genesis/evolve'&&req.method==='POST'){
      const body=await readBody(req); const key=userKey(req,body); let out;
      const state=memory.update(s=>{ const lib=library(s,key); const i=lib.apps.findIndex(a=>a.id===(body.appId||lib.activeId));
        if(i<0) throw new Error('No app to evolve — create one first');
        out=evolveApp(lib.apps[i],body.command); lib.apps[i]=out.app; lib.activeId=out.app.id; });
      const lib=library(state,key);
      return json(res,200,{...out,apps:lib.apps,memory:extractMemory(lib.apps)});
    }
    if(url.pathname==='/api/genesis/act'&&req.method==='POST'){
      const body=await readBody(req); const key=userKey(req,body); let app;
      const state=memory.update(s=>{ const lib=library(s,key); const i=lib.apps.findIndex(a=>a.id===(body.appId||lib.activeId));
        if(i<0) throw new Error('No active app'); app=actOnApp(lib.apps[i],body.action||{}); lib.apps[i]=app; });
      const lib=library(state,key);
      return json(res,200,{app,apps:lib.apps,memory:extractMemory(lib.apps)});
    }
    if(url.pathname==='/api/genesis/undo'&&req.method==='POST'){
      const body=await readBody(req); const key=userKey(req,body); let app;
      const state=memory.update(s=>{ const lib=library(s,key); const i=lib.apps.findIndex(a=>a.id===(body.appId||lib.activeId));
        if(i<0) throw new Error('No app to undo'); app=undoApp(lib.apps[i]); lib.apps[i]=app; });
      const lib=library(state,key);
      return json(res,200,{app,apps:lib.apps,memory:extractMemory(lib.apps)});
    }
    if(url.pathname==='/api/genesis/search'&&req.method==='POST'){
      const body=await readBody(req); const key=userKey(req,body);
      const s=memory.load(); const lib=library(s,key);
      const app=lib.apps.find(a=>a.id===(body.appId||lib.activeId)); if(!app) throw new Error('No active app');
      return json(res,200,{records:searchRecords(app,body.query),query:body.query||''});
    }
    if(url.pathname==='/api/waitlist'&&req.method==='POST'){
      const body=await readBody(req); const email=String(body.email||'').trim().toLowerCase();
      if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email');
      let count=0, joined=false;
      memory.update(s=>{ const g=genesisState(s);
        if(!g.waitlist.some(w=>w.email===email)){ g.waitlist.push({email,plan:body.plan||'Personal',at:new Date().toISOString()}); joined=true; }
        count=g.waitlist.length; });
      return json(res,200,{ok:true,joined,count,note:'Waitlist saved on this demo server only. No email sent.'});
    }
    if(url.pathname==='/api/genesis/select'&&req.method==='POST'){
      const body=await readBody(req); const key=userKey(req,body);
      const state=memory.update(s=>{ const lib=library(s,key); if(!lib.apps.some(a=>a.id===body.appId)) throw new Error('App not found'); lib.activeId=body.appId; });
      return json(res,200,publicState(state,key));
    }
    const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
    const full=path.join(PUBLIC,path.normalize(file));
    if(!full.startsWith(PUBLIC)||!fs.existsSync(full)){ res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200,{'content-type':TYPES[path.extname(full)]||'application/octet-stream',
      'cache-control':path.extname(full)==='.html'?'no-cache':'public, max-age=3600'});
    return res.end(fs.readFileSync(full));
  }catch(e){ return json(res,400,{error:e.message}); }
});
if(require.main===module) server.listen(process.env.PORT||4173,()=>console.log(`GENESIS on http://localhost:${process.env.PORT||4173}`));
module.exports={server,memory};

'use strict';
/**
 * GENESIS server — landing + private workspace + public app URLs.
 * Provider env names (values in deployment secret store / Sprites connectors):
 *   OPENAI_API_KEY | GEMINI_API_KEY/GOOGLE_API_KEY | ANTHROPIC_API_KEY
 *   GENESIS_LLM_PROVIDER/MODEL, DEEPGRAM_API_KEY, PINECONE_API_KEY+HOST/INDEX,
 *   BOX_CLIENT_ID+BOX_CLIENT_SECRET+BOX_ENTERPRISE_ID (or BOX_ACCESS_TOKEN), WORKOS_API_KEY+WORKOS_CLIENT_ID,
 *   *_CONNECTOR_URL overrides, GENESIS_PUBLIC_BASE_URL, GENESIS_CUSTOM_DOMAIN_TARGET.
 * Unconfigured providers fall back to labelled deterministic mode.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { generateApp, evolveApp, undoApp, actOnApp, extractMemory, searchRecords, metrics, PRICING } = require('./src/genesis');
const providers = require('./src/providers');
const { configStatus, providerSetup, readinessSummary } = require('./src/config');
const publish = require('./src/publish');
const site = require('./src/site');
const payments = require('./src/payments');
const paystackBilling = require('./src/paystackBilling');
const geoPricing = require('./src/geoPricing');
const voice = require('./src/voice');
const scale = require('./src/scale');
const whatsapp = require('./src/whatsapp');
const runware = require('./src/runware');
const { createMemory } = require('./src/memory');
const memory = createMemory(process.env.STATE_FILE || undefined);
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml', '.webp':'image/webp', '.png':'image/png', '.jpg':'image/jpeg', '.ico':'image/x-icon', '.mp4':'video/mp4' };
function json(res, code, body){ res.writeHead(code,{'content-type':'application/json'}); res.end(JSON.stringify(body)); }
function html(res, code, body){ res.writeHead(code,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache'}); res.end(body); }
function readBody(req){ return new Promise((resolve,reject)=>{ let d=''; req.on('data',c=>{d+=c; if(d.length>4e6) reject(new Error('Too large'));}); req.on('end',()=>{ try{resolve(d?JSON.parse(d):{});}catch{reject(new Error('Bad JSON'));} }); }); }
function readRawBody(req){ return new Promise((resolve,reject)=>{ const chunks=[]; let n=0; req.on('data',c=>{n+=c.length; if(n>4e6) reject(new Error('Too large')); else chunks.push(c);}); req.on('end',()=>resolve(Buffer.concat(chunks))); }); }
function baseUrl(req){
  const env = String(process.env.GENESIS_PUBLIC_BASE_URL||'').trim().replace(/\/+$/,'');
  if(/^https?:\/\//.test(env)) return env;
  const proto = String(req.headers['x-forwarded-proto']||'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  return `${proto}://${host}`;
}
function domainTarget(req){
  const env = String(process.env.GENESIS_CUSTOM_DOMAIN_TARGET||'').trim();
  if(env) return env;
  try{ const h=new URL(baseUrl(req)).hostname;
    return (h==='localhost'||h==='127.0.0.1') ? 'tapgate-hackmas-production.up.railway.app' : h;
  }catch{ return 'tapgate-hackmas-production.up.railway.app'; }
}
function genesisState(s){
  if(!s.genesis) s.genesis={apps:[],activeId:null,waitlist:[],users:{},sessions:{}};
  if(!s.genesis.waitlist) s.genesis.waitlist=[];
  if(!s.genesis.users) s.genesis.users={};
  if(!s.genesis.sessions) s.genesis.sessions={};
  if(!s.genesis.billingTransactions) s.genesis.billingTransactions={};
  if(!s.genesis.paystackPlans) s.genesis.paystackPlans={};
  if(!s.genesis.paystackSubscriptions) s.genesis.paystackSubscriptions={};
  return s.genesis;
}
/* ---- Auth: private workspace = server session only ----
   Identity NEVER comes from a client header/body/localStorage key.
   Signed-in: HttpOnly genesis_session cookie -> hashed token in state.
   Guest: separate HttpOnly genesis_guest cookie -> isolated demo library.
   Guest demo can create/try apps; it cannot publish, export, bill,
   use paid tools, or read WhatsApp CRM/queue/private memory. */
function parseCookies(req){
  const out={};
  for(const part of String(req.headers.cookie||'').split(';')){
    const i=part.indexOf('='); if(i<1) continue;
    try{ out[part.slice(0,i).trim()]=decodeURIComponent(part.slice(i+1).trim()); }catch{}
  }
  return out;
}
function isHttps(req){ return String(req.headers['x-forwarded-proto']||'').split(',')[0].trim()==='https'; }
function setCookie(req,res,name,value,maxAge){
  const c=`${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req)?'; Secure':''}`;
  const prev=res.getHeader('set-cookie');
  res.setHeader('set-cookie', prev ? [].concat(prev,c) : [c]);
}
function hashToken(t){ return crypto.createHash('sha256').update(String(t)).digest('hex'); }
function authContext(req,res,s){
  const cookies=parseCookies(req); const g=genesisState(s);
  const sess=cookies.genesis_session && g.sessions[hashToken(cookies.genesis_session)];
  if(sess && sess.expiresAt>Date.now() && /^u_[a-z0-9_]+$/i.test(sess.key))
    return {key:sess.key,signedIn:true,guest:false,email:sess.email||'',name:sess.name||''};
  let guestId=/^[a-f0-9]{32,64}$/.test(cookies.genesis_guest||'') ? cookies.genesis_guest : null;
  if(!guestId){ guestId=crypto.randomBytes(24).toString('hex');
    if(res) setCookie(req,res,'genesis_guest',guestId,60*60*24*30); }
  return {key:'guest_'+hashToken(guestId).slice(0,24),signedIn:false,guest:true,email:'',name:'Guest'};
}
function requireSignedIn(auth){
  if(!auth.signedIn){ const e=new Error('Sign in to access your private workspace. Guest demo work stays separate and limited.');
    e.statusCode=401; throw e; }
}
/* Provider/env internals are platform-owner only (2026-12-29 video feedback:
   normal users must never see providers or environment variable names).
   Owner = email listed in GENESIS_ADMIN_EMAILS (comma-separated, server-side). */
function isPlatformAdmin(auth){
  const list=String(process.env.GENESIS_ADMIN_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
  return Boolean(auth&&auth.signedIn&&auth.email&&list.includes(String(auth.email).toLowerCase()));
}
function requirePlatformAdmin(auth){ requireSignedIn(auth);
  if(!isPlatformAdmin(auth)){ const e=new Error('This area is for the GENESIS team only.'); e.statusCode=403; throw e; } }
function createSession(req,res,key,email,name){
  const token=crypto.randomBytes(32).toString('hex');
  memory.update(s=>{ const g=genesisState(s);
    for(const [h,v] of Object.entries(g.sessions)) if(!v||v.expiresAt<=Date.now()) delete g.sessions[h];
    g.sessions[hashToken(token)]={key,email,name,createdAt:Date.now(),expiresAt:Date.now()+1000*60*60*24*30}; });
  setCookie(req,res,'genesis_session',token,60*60*24*30);
  return token;
}
function userKeyForEmail(email){ return 'u_'+crypto.createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0,24); }
/* ---- Password accounts (primary sign-in) ----
   WorkOS redirect was never allowlisted in production, so account
   creation dead-ended on "Invalid Redirect URI" with no password
   field at all. Email+password accounts now work standalone:
   scrypt-hashed (never plaintext, never returned by any API),
   generic sign-in errors, per email+IP failure lockout.
   WorkOS remains an optional extra route when configured. */
const authFailures=new Map();
function authError(message,statusCode){ const e=new Error(message); e.statusCode=statusCode; return e; }
function hashPassword(password){
  const salt=crypto.randomBytes(16);
  const hash=crypto.scryptSync(String(password),salt,64,{N:16384,r:8,p:1});
  return {algo:'scrypt',salt:salt.toString('hex'),hash:hash.toString('hex'),createdAt:Date.now()};
}
function verifyPassword(password,stored){
  if(!stored||stored.algo!=='scrypt'||!stored.salt||!stored.hash) return false;
  try{
    const expected=Buffer.from(stored.hash,'hex');
    const actual=crypto.scryptSync(String(password),Buffer.from(stored.salt,'hex'),expected.length,{N:16384,r:8,p:1});
    return actual.length===expected.length && crypto.timingSafeEqual(actual,expected);
  }catch{ return false; }
}
function authRateKey(req,email){
  const ip=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'').split(',')[0].trim();
  return email+'|'+ip;
}
function checkAuthRate(req,email){
  const rec=authFailures.get(authRateKey(req,email));
  if(rec&&rec.count>=10&&Date.now()-rec.firstAt<15*60*1000)
    throw authError('Too many failed sign-in attempts — wait 15 minutes and try again.',429);
}
function noteAuthFailure(req,email){
  const k=authRateKey(req,email); const now=Date.now();
  const rec=authFailures.get(k);
  if(!rec||now-rec.firstAt>=15*60*1000) authFailures.set(k,{count:1,firstAt:now});
  else rec.count+=1;
  if(authFailures.size>5000) for(const [key,v] of authFailures) if(now-v.firstAt>=15*60*1000) authFailures.delete(key);
}
function library(s, key){
  const g=genesisState(s);
  if(key==='guest') return g;
  if(!g.users[key]) g.users[key]={apps:[],activeId:null,name:'',email:''};
  return g.users[key];
}
function allApps(s){
  const g=genesisState(s);
  const out=(g.apps||[]).map(app=>({app,owner:'guest'}));
  for(const [key,lib] of Object.entries(g.users||{}))
    for(const app of lib.apps||[]) out.push({app,owner:key});
  return out;
}
function decorate(req, app){
  if(!app) return app;
  const slug = app.slug || publish.slugify(app.title);
  const { preview, ...safe } = app;
  const previewActive = Boolean(preview && preview.tokenHash && !preview.revokedAt && preview.expiresAt > Date.now());
  return { ...safe, slug, publicUrl:`${baseUrl(req)}/a/${slug}`, visibility: app.shared ? 'public' : 'private',
    previewActive, previewExpiresAt: previewActive ? new Date(preview.expiresAt).toISOString() : null };
}
function decorateAll(req, apps){ return (apps||[]).map(a=>decorate(req,a)); }
function providerReadiness(){
  const status=configStatus(); const pay=payments.paymentStatus();
  return { providers:status, payments:pay, paymentModes:payments.paymentMode(),
    whatsapp:whatsapp.whatsappStatus(), runware:runware.runwareStatus(),
    providerSetup:providerSetup(), readiness:readinessSummary(status,pay) };
}
function publicState(req, s, key, auth){ auth=auth||{signedIn:key.startsWith('u_'),guest:!key.startsWith('u_')};
  const lib=library(s,key);
  const base={ genesis:{apps:decorateAll(req,lib.apps),activeId:lib.activeId},
    user: auth.signedIn ? {name:lib.name||auth.name||'Member',email:lib.email||auth.email||'',signedIn:true,guest:false}
      : {name:'Guest',email:'',signedIn:false,guest:true,demo:true},
    memory:auth.signedIn?extractMemory(lib.apps):{people:[],organisations:[],categories:[],places:[],appCount:0,recordCount:0}, pricing:scale.PLANS, geo:geoPricing.geoFromHeaders(req), billing:scale.billingState(lib,geoPricing.geoFromHeaders(req)), templates:scale.TEMPLATES,businessBox:scale.BUSINESS_BOX, help:scale.HELP,
    auth:{provider:'password',mode:'email-password',
      note:'Create an account with email + password (stored only as a scrypt hash). Guest demo is isolated and limited.'} };
  // Provider internals (stack, env names, readiness) are platform-owner
  // only. Normal signed-in users get plain product state, nothing internal.
  const wa=whatsapp.whatsappStatus();
  const plain={...base,
    whatsapp:{concept:scale.whatsappState().concept,approvalGate:true,configured:wa.configured,
      mode:wa.configured?'configured':'setup_required',demo:!auth.signedIn},
    paymentsConfigured:Boolean(process.env.PAYSTACK_SECRET_KEY),
    planLimits:scale.planLimits(lib)};
  if(!auth.signedIn||!isPlatformAdmin(auth)) return plain;
  const status=configStatus(); const ready=providerReadiness();
  return {...plain, whatsapp:{...scale.whatsappState(),...wa}, runware:runware.runwareStatus(),
    agensi:scale.agensiPackage(baseUrl(req)), billingRails:scale.billingRails(),
    paystack:paystackBilling.billingStatus(), domainCandidates:scale.DOMAIN_CANDIDATES,
    connectors:status, providers:status, payments:ready.payments,
    paymentModes:ready.paymentModes, providerSetup:ready.providerSetup,
    readiness:ready.readiness,
    auth:{...base.auth,workosConfigured:Boolean(status.workos?.configured)}};}
function findOwned(lib, appId){
  const i=lib.apps.findIndex(a=>a.id===(appId||lib.activeId));
  if(i<0) throw new Error('App not found — create one first');
  return i;
}
function appResponse(req, state, key, app, extra={}){
  const lib=library(state,key);
  return { app:decorate(req,app), apps:decorateAll(req,lib.apps), memory:extractMemory(lib.apps), ...extra };
}
const webpCache=new Map();
/* Asset version = content hash, injected into every HTML page as ?v=...
   Root cause of "colour still white": styles.css/app.js were served
   `public, max-age=86400` under a fixed URL, so phones kept the old
   white stylesheet for up to 24h after each deploy. Versioned URLs +
   no-cache on css/js/html make every deploy visible immediately. */
const ASSET_VERSION=(()=>{ try{ const h=crypto.createHash('sha256');
  for(const f of ['styles.css','app.js','site.js']) h.update(fs.readFileSync(path.join(PUBLIC,f)));
  return h.digest('hex').slice(0,12); }catch{ return 'dev'; } })();
function injectAssetVersion(body){
  return String(body)
    .replace(/(href=")styles\.css(")/g,`$1styles.css?v=${ASSET_VERSION}$2`)
    .replace(/(src=")(app|site)\.js(")/g,`$1$2.js?v=${ASSET_VERSION}$3`);
}
const server = http.createServer(async (req,res)=>{
  const url = new URL(req.url,'http://localhost');
  try{
    if(url.pathname==='/api/health'){
      // Public health is minimal — no provider/payment internals.
      return json(res,200,{ok:true,service:'genesis',mode:'live',assetVersion:ASSET_VERSION,
        uptimeSeconds:Math.round(process.uptime())}); }
    const s0=memory.load();
    const auth=authContext(req,res,s0); const key=auth.key;
    const host=String(req.headers.host||'').split(':')[0].toLowerCase();
    if(host && !url.pathname.startsWith('/api/')){
      const hit=allApps(s0).find(({app})=>app.shared && app.customDomain?.domain===host && app.customDomain?.status==='verified');
      if(hit && /^\/(?:[a-z0-9-]+)?\/?$/i.test(url.pathname))
        return html(res,200,hit.app.site?site.renderSiteHtml(hit.app,url.pathname.replace(/\//g,'')||'home',baseUrl(req)):publish.renderPublicHtml(hit.app, baseUrl(req)));
    }
    if(url.pathname==='/api/config/status'&&req.method==='GET'){ requirePlatformAdmin(auth); const ready=providerReadiness();
      return json(res,200,{...ready,publicBaseUrl:baseUrl(req),customDomainTarget:domainTarget(req),
        envNames:['OPENAI_API_KEY','GEMINI_API_KEY','GOOGLE_API_KEY','ANTHROPIC_API_KEY','GENESIS_LLM_PROVIDER','GENESIS_LLM_MODEL','DEEPGRAM_API_KEY','PINECONE_API_KEY','PINECONE_HOST','PINECONE_INDEX','BOX_CLIENT_ID','BOX_CLIENT_SECRET','BOX_ENTERPRISE_ID','BOX_ACCESS_TOKEN','BOX_FOLDER_ID','WORKOS_API_KEY','WORKOS_CLIENT_ID','PAYSTACK_SECRET_KEY','PAYSTACK_PLAN_PERSONAL','PAYSTACK_PLAN_PRO','PAYSTACK_PLAN_TEAM','GENESIS_COMMISSION_BPS','GENESIS_PUBLIC_BASE_URL','GENESIS_CUSTOM_DOMAIN_TARGET','WHATSAPP_ACCESS_TOKEN','WHATSAPP_PHONE_NUMBER_ID','WHATSAPP_VERIFY_TOKEN','WHATSAPP_APP_SECRET','WHATSAPP_API_VERSION','WHATSAPP_OWNER_EMAIL','RUNWARE_API_KEY','RUNWARE_IMAGE_MODEL','RUNWARE_VIDEO_MODEL']}); }
    if(url.pathname==='/api/providers/test'&&req.method==='POST'){ requirePlatformAdmin(auth);
      // Safe configuration test: reads env presence only. It never calls a
      // provider, never creates a checkout, and returns booleans, mode
      // labels and missing env-var names — no secret values, ever.
      const body=await readBody(req).catch(()=>({}));
      const ready=providerReadiness();
      const amountMinor=Number.isSafeInteger(body.amountMinor)&&body.amountMinor>0
        ? Math.min(body.amountMinor,100000000) : 10000;
      const checks=ready.providerSetup.map(g=>{
        const shape=g.id==='paystack' ? ready.payments[g.id] : ready.providers[g.id];
        const configured=Boolean(shape&&shape.configured);
        return { id:g.id,label:g.label,configured,ok:configured,
          mode:g.id==='paystack' ? ready.paymentModes[g.id].mode
            : (shape&&shape.mode)||'fallback',
          modeLabel:g.id==='paystack' ? ready.paymentModes[g.id].label : null,
          testMode:g.id==='paystack' ? ready.paymentModes[g.id].testMode : false,
          requiredEnv:g.requiredEnv,
          note:configured?'Configured (presence checked only — provider not contacted)'
            :'Not configured — '+g.fallback };
      });
      const checkoutDryRun={
        paystack:payments.previewCheckout({provider:'paystack',amountMinor,currency:'NGN',
          email:'test@example.com',productName:'GENESIS configuration test',
          paystackSubaccount:'dry-run',successUrl:baseUrl(req)+'/app',cancelUrl:baseUrl(req)+'/app'}),
      };
      return json(res,200,{ok:true,dryRun:true,externalCalls:false,
        note:'Configuration test only: no provider was contacted and no checkout or charge was created. Checkout dry-runs check platform keys/commission only — each seller destination account is set per app.',
        readiness:ready.readiness,checks,checkoutDryRun,
        payments:ready.payments,paymentModes:ready.paymentModes,paystackBilling:paystackBilling.billingStatus()});
    }
    if(url.pathname==='/api/providers/verify'&&req.method==='POST'){ requirePlatformAdmin(auth);
      const checks=await providers.verifyProviders();
      return json(res,200,{ok:Object.values(checks).every(c=>!c.configured||c.ok),checks,
        note:'Identity/list reads, Deepgram project/balance, and a one-token ping per configured LLM (proves key + credit, fraction of a cent). No secret values returned.'}); }
    if(url.pathname==='/api/state'&&req.method==='GET') return json(res,200,publicState(req,s0,key,auth));
    if(url.pathname==='/api/auth/signin'&&req.method==='POST'){
      const body=await readBody(req);
      const email=String(body.email||'').trim().toLowerCase();
      const name=String(body.name||'').trim().slice(0,60) || email.split('@')[0];
      const mode=body.mode==='sign-up'?'sign-up':'sign-in';
      if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email');
      /* Optional WorkOS route (only when explicitly chosen). */
      if(body.method==='workos'){
        if(!configStatus().workos.configured) throw authError('WorkOS sign-in is not configured — use email + password.',400);
        const oauthState=crypto.randomBytes(24).toString('hex');
        setCookie(req,res,'genesis_oauth_state',oauthState,600);
        const wa=await providers.workosAuthUrl({loginHint:email,redirectUri:baseUrl(req)+'/auth/callback',state:oauthState,screenHint:mode==='sign-up'?'sign-up':'sign-in'});
        if(!wa.url||wa.mock) throw new Error('WorkOS sign-in is configured but no authorization URL was returned');
        return json(res,200,{requiresAuth:true,authUrl:wa.url,user:{name:'Guest',email:'',signedIn:false,guest:true},
          note:'Continue with WorkOS to verify your account.'});
      }
      const password=String(body.password||'');
      if(password.length<8) throw authError('Enter a password of at least 8 characters.',400);
      if(password.length>200) throw authError('Password is too long (max 200 characters).',400);
      checkAuthRate(req,email);
      const userKey=userKeyForEmail(email);
      let outcome=null;
      const state=memory.update(s=>{
        const g=genesisState(s); const existing=g.users[userKey];
        if(mode==='sign-up'){
          if(existing&&existing.password){ outcome='exists'; return; }
          if(existing&&(existing.apps?.length||existing.billing?.plan&&existing.billing.plan!=='free')){
            /* Pre-password workspace with real data: never let a stranger
               claim it by setting a password. Owner uses WorkOS/support. */
            outcome='claim-blocked'; return;
          }
          const lib=library(s,userKey);
          lib.name=name; lib.email=email; lib.password=hashPassword(password);
          outcome='created';
        }else{
          if(!existing||!existing.password||!verifyPassword(password,existing.password)){ outcome='bad-credentials'; return; }
          if(name&&name!==email.split('@')[0]&&!existing.name) existing.name=name;
          existing.email=email;
          outcome='signed-in';
        }
      });
      if(outcome==='exists') throw authError('An account with this email already exists — sign in instead.',409);
      if(outcome==='claim-blocked') throw authError('This email already has a GENESIS workspace from before password accounts. Sign in with WorkOS or contact support to add a password.',409);
      if(outcome==='bad-credentials'){ noteAuthFailure(req,email);
        throw authError('Email or password is incorrect. New here? Create an account first.',401); }
      authFailures.delete(authRateKey(req,email));
      const lib=library(state,userKey);
      createSession(req,res,userKey,email,lib.name||name);
      const signedAuth={key:userKey,signedIn:true,guest:false,email,name:lib.name||name};
      return json(res,200,{...publicState(req,state,userKey,signedAuth),
        verified:{verified:true,mode:'email-password'},
        note:outcome==='created'?'Account created. Your private workspace is ready.':'Signed in. Your private workspace is ready.'});
    }
    if(url.pathname==='/auth/callback'&&req.method==='GET'){
      const cookies=parseCookies(req);
      const fail=(code)=>html(res,code,'<!doctype html><title>Sign-in failed — GENESIS</title><body style="font-family:system-ui;padding:48px;text-align:center"><h1>Sign-in could not be verified</h1><p>Please return to GENESIS and try again.</p><p><a href="/app">Back to GENESIS</a></p></body>');
      if(!url.searchParams.get('code')||!cookies.genesis_oauth_state||url.searchParams.get('state')!==cookies.genesis_oauth_state) return fail(400);
      const verified=await providers.workosVerify({code:url.searchParams.get('code')});
      const email=String(verified.user?.email||verified.actor||'').trim().toLowerCase();
      if(!verified.verified||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(401);
      const name=String([verified.user?.first_name,verified.user?.last_name].filter(Boolean).join(' ')||verified.user?.name||email.split('@')[0]).slice(0,60);
      const userKey=userKeyForEmail(email);
      memory.update(s=>{ const lib=library(s,userKey); lib.name=name; lib.email=email; });
      createSession(req,res,userKey,email,name);
      setCookie(req,res,'genesis_oauth_state','',0);
      res.writeHead(302,{location:'/app'}); return res.end();
    }
    if(url.pathname==='/api/auth/signout'&&req.method==='POST'){
      const cookies=parseCookies(req);
      if(cookies.genesis_session) memory.update(s=>{ delete genesisState(s).sessions[hashToken(cookies.genesis_session)]; });
      setCookie(req,res,'genesis_session','',0);
      return json(res,200,{ok:true,user:{name:'Guest',email:'',signedIn:false,guest:true},note:'Signed out. Private workspace locked; guest demo is separate.'});
    }
    if(url.pathname==='/api/reset'&&req.method==='POST'){ const e=new Error('Reset is disabled — private workspaces cannot be wiped from the API.'); e.statusCode=403; throw e; }
    if(url.pathname==='/api/genesis/generate'&&req.method==='POST'){
      const body=await readBody(req); 
      const heard=await providers.transcribeAudio({transcript:body.transcript||body.prompt,audioBase64:body.audioBase64});
      const prompt=heard.transcript||body.prompt;
      const isBusinessBox=/business-in-a-box|complete business|whole business/i.test(prompt||'');
      const lib0=library(memory.load(),key); if(scale.planById(scale.ensureBilling(lib0).plan).appLimit && lib0.apps.length>=scale.planById(scale.ensureBilling(lib0).plan).appLimit) throw new Error(scale.planById(scale.ensureBilling(lib0).plan).name+' plan includes '+scale.planById(scale.ensureBilling(lib0).plan).appLimit+' draft app(s) — upgrade in Credits & plans to create more.');
      const [spec,similar,owner]=await Promise.all([
        providers.llmGenerateSpec(prompt).catch((e)=>({provider:'deterministic-fallback',model:null,mode:'deterministic',fallback:true,fallbackReason:'provider_error',attempts:[],error:{code:e?.code||'provider_error',message:'AI model request failed',...(e?.status?{status:e.status}:{})}})),
        providers.pineconeSearch({kind:body.kind||'app',text:prompt}).catch(()=>null),
        providers.workosVerify({actor:key}).catch(()=>null)]);
      const specData=spec?.spec||spec||{};
      const prior=memory.load();
      const app=generateApp(prompt,{kind:body.kind||specData.kind,memory:library(prior,key).apps});
      if(specData.title) app.title=String(specData.title).slice(0,80);
      if(Array.isArray(specData.fields)&&specData.fields.length){
        app.fields=specData.fields.slice(0,12);
        app.records.forEach(r=>app.fields.forEach(f=>{ if(!(f in r)) r[f]=''; }));
      }
      if(Array.isArray(specData.stages)&&specData.stages.length) app.stages=specData.stages.slice(0,8);
      if(/^#[0-9a-f]{6}$/i.test(specData.accent||'')) app.accent=specData.accent;
      if(specData.summary) app.description=String(specData.summary).slice(0,280);
      app.metrics=metrics(app);
      app.site=site.generateSite(prompt,{accent:app.accent});
      if(app.site.brand && !/^(an?|the)\s/i.test(app.site.brand)) app.title=app.site.brand;
      app.slug=''; publish.ensureSlug(app, allApps(prior).map(x=>x.app));
      app.payments={provider:'paystack',connectedAccountId:'',paystackSubaccount:'',currency:'NGN'};
      const [saved,indexed]=await Promise.all([
        providers.boxSave({name:`${app.id}.json`,app:publish.publicApp(app)}).catch(()=>null),
        providers.pineconeUpsert({id:app.id,text:`${app.title} ${app.kindLabel} ${prompt}`,metadata:{kind:app.kind,slug:app.slug}}).catch(()=>null)]);
      const state=memory.update(s=>{ const lib=library(s,key); scale.charge(lib,isBusinessBox?'businessBox':'generate'); lib.apps=[app,...lib.apps].slice(0,100); lib.activeId=app.id;
        s.audit=[...(s.audit||[]),{event:'genesis_created',appId:app.id,kind:app.kind,user:key,at:new Date().toISOString()}].slice(-50); });
      const llm={provider:spec?.provider||'deterministic-fallback',model:spec?.model||null,mode:spec?.mode||'deterministic',
        fallback:spec?.fallback!==false,fallbackReason:spec?.fallbackReason||null,attempts:spec?.attempts||[],
        ...(spec?.note?{note:spec.note}:{}),...(spec?.error?{error:spec.error}:{})};
      return json(res,200,appResponse(req,state,key,app,{heard,spec:specData,llm,connectors:{similar,owner,saved,indexed,status:configStatus()}}));
    }
    if(url.pathname==='/api/genesis/evolve'&&req.method==='POST'){
      const body=await readBody(req); let out;
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId);
        scale.charge(lib,'evolve'); out=evolveApp(lib.apps[i],body.command); lib.apps[i]=out.app; lib.activeId=out.app.id; });
      return json(res,200,appResponse(req,state,key,out.app,{change:out.change}));
    }
    if(url.pathname==='/api/genesis/act'&&req.method==='POST'){
      const body=await readBody(req); let app;
      { const lib0=library(s0,key); const app0=lib0.apps[findOwned(lib0,body.appId)];
        const approvingShare=(body.action||{}).type==='approve'&&(app0.pendingActions||[]).some(a=>a.type==='share'&&a.status==='awaiting_approval');
        if(approvingShare&&!app0.shared) scale.requirePublish(lib0,lib0.apps,app0.id); }
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId);
        app=actOnApp(lib.apps[i],body.action||{}); lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app));
    }
    if(url.pathname==='/api/genesis/undo'&&req.method==='POST'){
      const body=await readBody(req); let app;
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId);
        app=undoApp(lib.apps[i]); lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app));
    }
    if(url.pathname==='/api/genesis/search'&&req.method==='POST'){
      const body=await readBody(req); 
      const lib=library(s0,key); const app=lib.apps[findOwned(lib,body.appId)];
      return json(res,200,{records:searchRecords(app,body.query),query:body.query||''});
    }
    if(url.pathname==='/api/voice/transcribe'&&req.method==='POST'){
      const body=await readBody(req);
      const out=await voice.transcribeAudio({audioBase64:body.audioBase64,mimeType:body.mimeType,transcript:body.transcript});
      return json(res,200,out);
    }
    if(url.pathname==='/api/genesis/site'&&req.method==='POST'){
      const body=await readBody(req); let app;
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId); app=lib.apps[i];
        if(body.site&&typeof body.site==='object') app.site=body.site;
        if(body.payments&&typeof body.payments==='object'&&scale.planById(scale.ensureBilling(lib).plan).bank) app.payments={...(app.payments||{}),...body.payments};
        if(body.title) app.title=String(body.title).slice(0,80);
        app.version=(app.version||1)+1;
        app.history=[...(app.history||[]),{v:app.version,change:body.change||'Edited site visually',at:new Date().toISOString()}];
        lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app));
    }
    if(url.pathname==='/api/checkout'&&req.method==='POST'){
      const body=await readBody(req);
      const hit=allApps(s0).find(({app})=>app.shared&&app.slug===String(body.slug||'').toLowerCase());
      if(body.preview||!hit){ const e=new Error('Preview only — publish with Starter to take payments. Checkout is switched off in preview.'); e.statusCode=402; throw e; }
      const pay=(hit&&hit.app.payments)||{};
      scale.requirePlan(library(s0,hit.owner),'bank','Seller checkout');
      const out=await payments.createCheckout({
        provider:'paystack',
        amountMinor:Math.round(Number(body.amountMinor||0)),
        currency:body.currency||pay.currency||'NGN',
        email:body.email||'customer@example.com',
        productName:body.productName||'Order',
        paystackSubaccount:pay.paystackSubaccount||body.paystackSubaccount,
        sellerPlanId:hit?scale.ensureBilling(library(s0,hit.owner)).plan:'free',
        successUrl:`${baseUrl(req)}/a/${body.slug||''}?paid=1`,
        cancelUrl:`${baseUrl(req)}/a/${body.slug||''}?cancelled=1`});
      return json(res,200,out);
    }

    /* Seller bank auto-link (2026-12-29): seller picks bank + types account
       number only. Server resolves account name via Paystack, seller confirms,
       server creates the subaccount (percentage_charge = GENESIS commission,
       per Paystack docs: the % the main account keeps). Account number is
       never stored — only bank name, last 4 digits and subaccount code. */
    if(url.pathname==='/api/genesis/banks'&&req.method==='GET'){ requireSignedIn(auth);
      const secret=String(process.env.PAYSTACK_SECRET_KEY||'').trim();
      const fallback=[['Access Bank','044'],['First Bank of Nigeria','011'],['Guaranty Trust Bank','058'],['Kuda Bank','50211'],['Moniepoint MFB','50515'],['OPay','999992'],['PalmPay','999991'],['Stanbic IBTC Bank','221'],['Sterling Bank','232'],['UBA','033'],['Union Bank','032'],['Wema Bank','035'],['Zenith Bank','057']]
        .map(([name,code])=>({name,code}));
      if(!secret) return json(res,200,{banks:fallback,source:'fallback'});
      try{ const r=await fetch('https://api.paystack.co/bank?country=nigeria&use_cursor=false&perPage=100',
          {headers:{Authorization:'Bearer '+secret}});
        const d=await r.json().catch(()=>({}));
        const banks=(d.data||[]).filter(b=>b.active!==false&&b.code&&b.name)
          .map(b=>({name:b.name,code:String(b.code)}))
          .sort((a,b)=>a.name.localeCompare(b.name));
        return json(res,200,{banks:banks.length?banks:fallback,source:banks.length?'paystack':'fallback'});
      }catch{ return json(res,200,{banks:fallback,source:'fallback'}); } }
    if((url.pathname==='/api/genesis/bank/resolve'||url.pathname==='/api/genesis/bank/connect')&&req.method==='POST'){
      requireSignedIn(auth); scale.requirePlan(library(s0,key),'bank','Connecting your bank'); const body=await readBody(req);
      const secret=String(process.env.PAYSTACK_SECRET_KEY||'').trim();
      if(!secret) throw new Error('Payments are not switched on yet — GENESIS support is finishing setup. Your site can still publish; connect your bank once payments open.');
      const bankCode=String(body.bankCode||'').trim();
      const accountNumber=String(body.accountNumber||'').replace(/\D/g,'');
      if(!/^\d{3,6}$/.test(bankCode)) throw new Error('Choose your bank from the list.');
      if(!/^\d{10}$/.test(accountNumber)) throw new Error('Enter your 10-digit account number.');
      const rr=await fetch('https://api.paystack.co/bank/resolve?account_number='+accountNumber+'&bank_code='+bankCode,
        {headers:{Authorization:'Bearer '+secret}});
      const rd=await rr.json().catch(()=>({}));
      if(!rr.ok||!rd.status||!rd.data?.account_name)
        throw new Error('We could not find that account at the bank you picked. Check the bank and account number, then try again.');
      const accountName=String(rd.data.account_name);
      if(url.pathname.endsWith('/resolve'))
        return json(res,200,{ok:true,accountName,bankCode,accountLast4:accountNumber.slice(-4)});
      // connect: seller confirmed the resolved name in the UI
      const lib0=library(s0,key); const i0=findOwned(lib0,body.appId);
      const plan=scale.planById(scale.ensureBilling(lib0).plan);
      const businessName=String(body.businessName||lib0.apps[i0].site?.brand||lib0.apps[i0].title||accountName).trim().slice(0,80);
      const cr=await fetch('https://api.paystack.co/subaccount',{method:'POST',
        headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
        body:JSON.stringify({business_name:businessName,settlement_bank:bankCode,
          account_number:accountNumber,percentage_charge:plan.commissionPercent,
          description:'Seller on GENESIS — '+businessName,
          primary_contact_email:auth.email||undefined})});
      const cd=await cr.json().catch(()=>({}));
      if(!cr.ok||!cd.status||!cd.data?.subaccount_code)
        throw new Error('Your bank could not be connected just now. Check the details and try again — nothing was charged.');
      let app; const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId);
        app=lib.apps[i];
        app.payments={...(app.payments||{}),provider:'paystack',currency:'NGN',
          paystackSubaccount:String(cd.data.subaccount_code),
          bankName:String(cd.data.settlement_bank||body.bankName||''),bankCode,
          accountName,accountLast4:accountNumber.slice(-4),businessName,
          commissionPercent:plan.commissionPercent,connectedAt:new Date().toISOString()};
        lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app,{connected:true,accountName,
        bankName:app.payments.bankName,accountLast4:app.payments.accountLast4,
        commissionPercent:plan.commissionPercent,
        note:'Bank connected. Customer money lands in your account; GENESIS keeps '+plan.commissionPercent+'% per sale on your '+plan.name+' plan, you keep the rest.'})); }
    /* Free preview (2026-12-29): owner creates a shareable read-only
       preview link (7 days, revocable, token hashed at rest). Preview
       shows the full site with a watermark banner; checkout/forms are
       off in the render AND /api/checkout refuses unpublished slugs. */
    if(url.pathname==='/api/genesis/preview'&&req.method==='POST'){ requireSignedIn(auth);
      const body=await readBody(req); const action=body.action==='revoke'?'revoke':'create';
      let app, previewUrl=null, expiresAt=null;
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId); app=lib.apps[i];
        if(action==='revoke'){ if(app.preview) app.preview={...app.preview,revokedAt:Date.now()}; }
        else { const token=crypto.randomBytes(24).toString('hex');
          expiresAt=Date.now()+7*24*60*60*1000;
          app.preview={tokenHash:hashToken(token),createdAt:Date.now(),expiresAt,revokedAt:null};
          previewUrl=`${baseUrl(req)}/preview/${token}`; }
        app.history=[...(app.history||[]),{v:app.version,change:action==='revoke'?'Preview link revoked':'Preview link created (7 days, read-only)',at:new Date().toISOString()}];
        lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app,{previewUrl,
        previewExpiresAt:expiresAt?new Date(expiresAt).toISOString():null,
        note:action==='revoke'?'Preview link revoked — anyone with the old link can no longer open it.'
          :'Preview link ready. Anyone with it can look, but cannot buy or send messages. It expires in 7 days and you can revoke it any time. Publish with Starter to go live.'}));
    }
    if(url.pathname==='/api/genesis/publish'&&req.method==='POST'){ requireSignedIn(auth);
      const body=await readBody(req); let app;
      const want=body.publish!==false;
      if(want){ const lib0=library(s0,key); const app0=lib0.apps[findOwned(lib0,body.appId)];
        if(!app0.shared) scale.requirePublish(lib0,lib0.apps,app0.id); }
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId);
        app=lib.apps[i]; publish.ensureSlug(app, allApps(s).filter(x=>x.app.id!==app.id).map(x=>x.app));
        app.shared=want; app.deployed=want; app.visibility=want?'public':'private';
        app.publishedAt=want?new Date().toISOString():null;
        app.history=[...(app.history||[]),{v:app.version,change:want?`Published /a/${app.slug}`:'Unpublished — back to private',at:new Date().toISOString()}];
        lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app,{publicUrl:`${baseUrl(req)}/a/${app.slug}`,published:want}));
    }
    if(url.pathname==='/api/genesis/domain'&&req.method==='POST'){ requireSignedIn(auth);
      const body=await readBody(req);
      const planD=scale.planById(scale.ensureBilling(library(s0,key)).plan);
      if(!planD.customDomain) throw new Error(`Custom domain / DNS needs Personal ($15/mo) — your ${planD.name} plan cannot connect a domain. Upgrade in Credits & plans.`);
      const v=publish.validateDomain(body.domain||'');
      if(!v.valid) throw new Error(v.errors?.[0]||'Enter a valid domain, e.g. app.yourbusiness.com');
      const target=domainTarget(req);
      const instructions=publish.dnsInstructions(v.domain,target);
      let app;
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId);
        app=lib.apps[i];
        app.customDomain={domain:v.domain,status:'pending',targetHost:target,records:instructions.records,
          verifyToken:instructions.verifyToken,notes:instructions.notes,connectedAt:new Date().toISOString(),checkedAt:null};
        lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app,{domain:v.domain,status:'pending',records:instructions.records,notes:instructions.notes,targetHost:target}));
    }
    if(url.pathname==='/api/genesis/domain/verify'&&req.method==='POST'){ requireSignedIn(auth);
      const body=await readBody(req); 
      scale.requirePlan(library(s0,key),'customDomain','Custom domain / DNS');
      const lib0=library(s0,key); const app0=lib0.apps[findOwned(lib0,body.appId)];
      if(!app0.customDomain?.domain) throw new Error('Connect a custom domain first');
      const check=await publish.checkDomain(app0.customDomain.domain,
        {targetHost:app0.customDomain.targetHost||domainTarget(req),verifyToken:app0.customDomain.verifyToken});
      let app;
      const state=memory.update(s=>{ const lib=library(s,key); const i=findOwned(lib,body.appId);
        app=lib.apps[i]; app.customDomain={...app.customDomain,status:check.status,verified:check.verified,
          checks:check.checks,errors:check.errors,checkedAt:check.checkedAt};
        lib.apps[i]=app; });
      return json(res,200,appResponse(req,state,key,app,{domain:app.customDomain.domain,status:check.status,verified:check.verified,check}));
    }
    if(url.pathname==='/api/genesis/export'&&req.method==='GET'){ requireSignedIn(auth); scale.requirePlan(library(s0,key),'export','Exporting your app');
      const lib=library(s0,key);
      const app=lib.apps[findOwned(lib,url.searchParams.get('appId'))];
      publish.ensureSlug(app,[]);
      const format=String(url.searchParams.get('format')||'json').toLowerCase();
      if(format==='json'){
        res.writeHead(200,{'content-type':'application/json','content-disposition':`attachment; filename="${app.slug}.json"`});
        return res.end(publish.exportJson(app));
      }
      if(format==='html'){
        res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-disposition':`attachment; filename="${app.slug}.html"`});
        return res.end(publish.exportStandaloneHtml(app));
      }
      if(format==='zip'){
        const zip=publish.exportZip(app);
        res.writeHead(200,{'content-type':'application/zip','content-length':zip.length,'content-disposition':`attachment; filename="${app.slug}.zip"`});
        return res.end(zip);
      }
      throw new Error('Export format must be json, html or zip');
    }

    if(url.pathname==='/api/geo'&&req.method==='GET'){ const geo=await geoPricing.resolveGeo(req); return json(res,200,{ok:true,geo}); }
    if(url.pathname==='/api/billing'&&req.method==='GET'){ const geo=await geoPricing.resolveGeo(req); return json(res,200,{geo,billing:scale.billingState(library(s0,key),geo),rails:scale.billingRails(),paystack:paystackBilling.billingStatus()}); }
    if(url.pathname==='/api/billing/checkout'&&req.method==='POST'){ requireSignedIn(auth);
      const body=await readBody(req);
      if(body.provider&&String(body.provider).toLowerCase()!=='paystack')
        throw new Error('GENESIS payments are Paystack only');
      if(body.planId==='free'&&!body.packId)
        return json(res,200,{ok:true,status:'free_plan',provider:'paystack',note:'Free needs no checkout. Cancel auto-renewal to return to Free at the end of the paid period.'});
      const state=memory.load(); const lib=library(state,key);
      const email=String(lib.email||auth.email||'').trim().toLowerCase();
      try{
        const geo=await geoPricing.resolveGeo(req);
        const out=await paystackBilling.initializeBillingCheckout({
          state,userKey:key,email,planId:body.planId,packId:body.packId,geo,
          callbackUrl:`${baseUrl(req)}/app?billing=paystack`});
        memory.save(state);
        return json(res,200,{ok:true,...out,geo,billing:scale.billingState(library(state,key),geo)});
      }catch(e){ memory.save(state); throw e; }
    }
    if(url.pathname==='/api/billing/verify'&&req.method==='POST'){ requireSignedIn(auth);
      const body=await readBody(req);
      const reference=String(body.reference||body.trxref||'').trim();
      const state=memory.load(); const g=genesisState(state);
      const intent=g.billingTransactions[reference];
      if(intent&&intent.userKey!==key){ const e=new Error('This payment belongs to another GENESIS account'); e.statusCode=403; throw e; }
      const tx=await paystackBilling.verifyTransaction(reference);
      if(!intent){
        const txEmail=String(tx?.customer?.email||'').trim().toLowerCase();
        const lib0=library(state,key);
        if(!txEmail||txEmail!==String(lib0.email||auth.email||'').trim().toLowerCase()){
          const e=new Error('Paystack could not match this payment to your account email'); e.statusCode=403; throw e; }
      }
      const outcome=paystackBilling.applySuccessfulTransaction(state,tx,{source:'verify'});
      memory.save(state);
      const lib=library(state,key);
      return json(res,outcome.ok?200:409,{ok:outcome.ok,...outcome,
        billing:scale.billingState(lib),paystack:paystackBilling.billingStatus(),
        note:outcome.ok?(outcome.duplicate?'Already confirmed — credits were granted once.':'Payment confirmed by Paystack — plan/credits applied.')
          :'Paystack has not confirmed a matching successful payment yet. Nothing was granted.'});
    }
    if((url.pathname==='/webhooks/paystack'||url.pathname==='/api/billing/webhook')&&req.method==='POST'){
      const raw=await readRawBody(req);
      if(!paystackBilling.billingStatus().configured)
        return json(res,503,{ok:false,error:'Paystack webhook is not configured — set PAYSTACK_SECRET_KEY'});
      if(!paystackBilling.verifyWebhookSignature(raw,req.headers['x-paystack-signature']))
        return json(res,401,{ok:false,error:'Paystack webhook signature mismatch'});
      let payload={}; try{ payload=raw.length?JSON.parse(raw.toString('utf8')):{}; }catch{ return json(res,400,{ok:false,error:'Bad JSON'}); }
      const state=memory.load();
      const outcome=paystackBilling.applyWebhookEvent(state,payload);
      memory.save(state);
      // Always acknowledge a verified event, including duplicates/ignored
      // lifecycle events, so Paystack does not retry a handled delivery.
      return json(res,200,{ok:true,received:true,event:outcome.event||payload.event||null,
        duplicate:Boolean(outcome.duplicate),ignored:Boolean(outcome.ignored),
        applied:Boolean(outcome.ok&&!outcome.ignored)});
    }
    if(url.pathname==='/api/billing/cancel'&&req.method==='POST'){ requireSignedIn(auth);
      await readBody(req).catch(()=>({}));
      const state=memory.load();
      const out=await paystackBilling.cancelSubscription({state,userKey:key});
      memory.save(state);
      return json(res,200,{ok:out.status==='non_renewing',...out,
        billing:scale.billingState(library(state,key)),paystack:paystackBilling.billingStatus()});
    }
    if(url.pathname==='/api/tools/image'&&req.method==='POST'){ requireSignedIn(auth); const body=await readBody(req); 
      const lib0=library(memory.load(),key); const plan0=scale.planById(scale.ensureBilling(lib0).plan);
      if(!plan0.image) throw new Error(`image needs a higher plan — ${plan0.name} does not include it. Upgrade or choose another tool.`);
      if(scale.ensureBilling(lib0).balance<scale.CREDIT_COSTS.image) throw new Error(`Not enough credits: image costs ${scale.CREDIT_COSTS.image}, you have ${scale.ensureBilling(lib0).balance}. Buy a credit pack or upgrade.`);
      const out=await runware.generateImage({prompt:body.prompt||'GENESIS creation',width:body.width,height:body.height});
      let entry; const state=memory.update(s=>{entry=scale.charge(library(s,key),'image');});
      return json(res,200,{...out,note:out.label,charge:entry,billing:scale.billingState(library(state,key))}); }
    if(url.pathname==='/api/tools/video'&&req.method==='POST'){ requireSignedIn(auth); const body=await readBody(req); 
      const lib0=library(memory.load(),key); const plan0=scale.planById(scale.ensureBilling(lib0).plan);
      if(!plan0.image) throw new Error(`video needs a higher plan — ${plan0.name} does not include it. Upgrade or choose another tool.`);
      if(scale.ensureBilling(lib0).balance<scale.CREDIT_COSTS.image) throw new Error(`Not enough credits: video costs ${scale.CREDIT_COSTS.image}, you have ${scale.ensureBilling(lib0).balance}. Buy a credit pack or upgrade.`);
      const out=await runware.generateVideo({prompt:body.prompt,width:body.width,height:body.height,duration:body.duration,frameImage:body.frameImage||body.imageUrl});
      let entry; const state=memory.update(s=>{entry=scale.charge(library(s,key),'image');});
      return json(res,200,{...out,note:out.label,creditAction:'image',charge:entry,billing:scale.billingState(library(state,key))}); }
    if(url.pathname==='/api/runware'&&req.method==='GET'){ requirePlatformAdmin(auth); return json(res,200,runware.runwareStatus()); }
    if(url.pathname==='/api/tools/logo'&&req.method==='POST'){ requireSignedIn(auth); const body=await readBody(req); let out,entry;
      const state=memory.update(s=>{const lib=library(s,key); entry=scale.charge(lib,'logo'); out=scale.generateLogo(body.brand,body.style);});
      return json(res,200,{...out,charge:entry,billing:scale.billingState(library(state,key))}); }
    if(url.pathname==='/api/tools/recreate'&&req.method==='POST'){ requireSignedIn(auth); const body=await readBody(req); let out,entry;
      const action=body.screenshotName?'screenshot':'memo';
      const state=memory.update(s=>{const lib=library(s,key); entry=scale.charge(lib,action); out=scale.recreateFromReference(body);});
      return json(res,200,{...out,charge:entry,billing:scale.billingState(library(state,key))}); }
    if(url.pathname==='/api/templates'&&req.method==='GET') return json(res,200,{templates:scale.TEMPLATES,businessBox:scale.BUSINESS_BOX});
    if(url.pathname==='/api/help'&&req.method==='GET') return json(res,200,{help:scale.HELP});
    if(url.pathname==='/api/whatsapp'&&req.method==='GET'){
      const waSt=whatsapp.whatsappStatus();
      const waPlain={concept:scale.whatsappState().concept,approvalGate:true,configured:waSt.configured,mode:waSt.configured?'configured':'setup_required'};
      if(!auth.signedIn) return json(res,200,{...waPlain,demo:true,queueCounts:{awaitingApproval:0,approved:0,sent:0},crmCount:0});
      const store=whatsapp.ensureStore(library(s0,key));
      return json(res,200,{...(isPlatformAdmin(auth)?{...scale.whatsappState(),...waSt}:waPlain),
        queueCounts:{awaitingApproval:store.queue.filter(d=>d.status==='awaiting_approval').length,approved:store.queue.filter(d=>d.status==='approved').length,sent:store.queue.filter(d=>d.status==='sent').length},
        crmCount:store.crm.length}); }
    if(url.pathname==='/api/whatsapp/queue'&&req.method==='GET'){ requireSignedIn(auth); const store=whatsapp.ensureStore(library(s0,key));
      return json(res,200,{status:whatsapp.whatsappStatus(),queue:store.queue,crm:store.crm}); }
    if((url.pathname==='/api/whatsapp/webhook'||url.pathname==='/webhooks/whatsapp')&&req.method==='GET'){
      const verdict=whatsapp.verifyWebhook(url.searchParams);
      if(!verdict.ok) return json(res,403,{error:'Webhook verification failed',reason:verdict.reason,missing:verdict.missing||[]});
      res.writeHead(200,{'content-type':'text/plain'}); return res.end(verdict.challenge); }
    if((url.pathname==='/api/whatsapp/webhook'||url.pathname==='/webhooks/whatsapp')&&req.method==='POST'){
      const raw=await readRawBody(req);
      const sig=whatsapp.verifyWebhookSignature(raw,req.headers['x-hub-signature-256']);
      if(!sig.ok) return json(res,401,{error:'Webhook signature mismatch'});
      let payload={}; try{ payload=raw.length?JSON.parse(raw.toString('utf8')):{}; }catch{ throw new Error('Bad JSON'); }
      const base=baseUrl(req);
      const ownerEmail=String(process.env.WHATSAPP_OWNER_EMAIL||'').trim().toLowerCase(); const ownerKey=/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(ownerEmail)?userKeyForEmail(ownerEmail):'__system'; const store=whatsapp.ensureStore(library(s0,ownerKey));
      const {parsed,processed}=await whatsapp.processWebhook(store,payload,{
        successUrl:base+'/app',cancelUrl:base+'/app'});
      // Persist to mapped owner (WHATSAPP_OWNER_EMAIL) or system inbox no guest can read.
      memory.update(s=>{ whatsapp.ensureStore(library(s,ownerKey)); library(s,ownerKey).whatsapp=store; });
      return json(res,200,{ok:true,received:parsed.messages.length,statuses:parsed.statuses.length,
        processed:processed.map(p=>({intent:p.classified.intent,confidence:p.classified.confidence,crmId:p.crm.id,draftId:p.draft.id,
          draftStatus:p.draft.status,paymentLink:p.paymentLink?{status:p.paymentLink.status,checkoutUrl:p.paymentLink.checkoutUrl,missing:p.paymentLink.missing||[]}:null})),
        note:'Classified, recorded in CRM and queued for approval — nothing was sent.'}); }
    if((url.pathname==='/api/whatsapp/draft'||url.pathname==='/api/whatsapp/inbound')&&req.method==='POST'){ const body=await readBody(req); 
      const lib0=library(memory.load(),key); const plan0=scale.planById(scale.ensureBilling(lib0).plan);
      const isDemo=!auth.signedIn;
      if(isDemo&&body.demo!==true) requireSignedIn(auth);
      if(!isDemo&&!plan0.whatsapp) throw new Error(`whatsappDraft needs a higher plan — ${plan0.name} does not include it. Upgrade or choose another tool.`);
      if(!isDemo&&scale.ensureBilling(lib0).balance<scale.CREDIT_COSTS.whatsappDraft) throw new Error(`Not enough credits: whatsappDraft costs ${scale.CREDIT_COSTS.whatsappDraft}, you have ${scale.ensureBilling(lib0).balance}. Buy a credit pack or upgrade.`);
      const base=baseUrl(req); const store=isDemo?whatsapp.ensureStore({apps:[],activeId:null}):whatsapp.ensureStore(lib0);
      const result=await whatsapp.processInbound(store,{
        text:body.message||body.text||'How can we help?',from:body.from||body.phone,name:body.name,
        provider:'paystack',amountMinor:body.amountMinor?Math.round(Number(body.amountMinor)):undefined,
        currency:body.currency,email:body.email,productName:body.productName,
        paystackSubaccount:body.paystackSubaccount,
        sellerPlanId:scale.ensureBilling(lib0).plan,
        createPaymentLink:Boolean(body.createPaymentLink),
        successUrl:base+'/app',cancelUrl:base+'/app'});
      let entry; const state=isDemo?memory.load():memory.update(s=>{ const lib=library(s,key); entry=scale.charge(lib,'whatsappDraft'); lib.whatsapp=store; }); if(isDemo)entry={action:'whatsappDraft',cost:0,demo:true};
      return json(res,200,{status:result.draft.status,draft:result.draft.body,draftId:result.draft.id,
        intent:result.classified.intent,confidence:result.classified.confidence,signals:result.classified.signals,
        entities:result.classified.entities,crm:isDemo?{demo:true}:result.crm,paymentLink:isDemo?null:result.paymentLink,
        note:result.draft.status==='quarantined'?'Quarantined: injected send instruction detected — nothing sent.'
          :'Draft only — nothing sent. Approve it and GENESIS sends it on WhatsApp for you.',
        charge:entry,billing:scale.billingState(library(state,key))}); }
    if(url.pathname==='/api/whatsapp/approve'&&req.method==='POST'){ requireSignedIn(auth); scale.requirePlan(library(s0,key),'whatsapp','WhatsApp customer agent'); const body=await readBody(req); 
      const store=whatsapp.ensureStore(library(memory.load(),key));
      whatsapp.approveDraft(store,body.draftId||body.id,body.actor||'owner');
      const {draft,send}=await whatsapp.sendApprovedDraft(store,body.draftId||body.id);
      memory.update(s=>{ library(s,key).whatsapp=store; });
      return json(res,200,{draft,send,note:send.status==='sent'?'Approved and sent via Meta Graph API.'
        :send.status==='setup_required'?'Approved — WhatsApp sending is not switched on for this workspace yet, so nothing was sent. Your approved draft is saved.'
        :'Approved — nothing was sent.'}); }
    if(url.pathname==='/api/whatsapp/send'&&req.method==='POST'){ requireSignedIn(auth); scale.requirePlan(library(s0,key),'whatsapp','WhatsApp customer agent'); const body=await readBody(req); 
      const store=whatsapp.ensureStore(library(memory.load(),key));
      const {draft,send}=await whatsapp.sendApprovedDraft(store,body.draftId||body.id);
      memory.update(s=>{ library(s,key).whatsapp=store; });
      return json(res,200,{draft,send}); }
    if(url.pathname==='/api/whatsapp/reject'&&req.method==='POST'){ requireSignedIn(auth); const body=await readBody(req); 
      const store=whatsapp.ensureStore(library(memory.load(),key));
      const draft=whatsapp.rejectDraft(store,body.draftId||body.id,body.actor||'owner');
      memory.update(s=>{ library(s,key).whatsapp=store; });
      return json(res,200,{draft}); }
    if(url.pathname==='/api/agensi'&&req.method==='GET'){ requirePlatformAdmin(auth); return json(res,200,scale.agensiPackage(baseUrl(req))); }
    if(url.pathname==='/api/domains/check'&&req.method==='GET') return json(res,200,{domains:await scale.checkDomains()});
    if(url.pathname==='/api/waitlist'&&req.method==='POST'){
      const body=await readBody(req); const email=String(body.email||'').trim().toLowerCase();
      if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email');
      let count=0, joined=false;
      memory.update(s=>{ const g=genesisState(s);
        if(!g.waitlist.some(w=>w.email===email)){ g.waitlist.push({email,plan:body.plan||'Personal',at:new Date().toISOString()}); joined=true; }
        count=g.waitlist.length; });
      return json(res,200,{ok:true,joined,count,note:'You are on the list. We will email you when your plan opens.'});
    }
    if(url.pathname==='/api/genesis/select'&&req.method==='POST'){
      const body=await readBody(req); 
      const state=memory.update(s=>{ const lib=library(s,key); findOwned(lib,body.appId); lib.activeId=body.appId; });
      return json(res,200,publicState(req,state,key,auth));
    }
    const previewMatch=url.pathname.match(/^\/preview\/([a-f0-9]{48})(?:\/([a-z0-9-]+))?\/?$/i);
    if(previewMatch&&req.method==='GET'){
      const tokenHash=hashToken(previewMatch[1]);
      const hit=allApps(s0).find(({app})=>app.preview&&app.preview.tokenHash===tokenHash&&!app.preview.revokedAt&&app.preview.expiresAt>Date.now());
      if(!hit)
        return html(res,404,'<!doctype html><title>Preview expired — GENESIS</title><body style="font-family:system-ui;padding:48px;text-align:center"><h1>This preview link has expired</h1><p>Ask the owner for a fresh preview link, or publish with Starter to go live.</p><p><a href="/">GENESIS</a></p></body>');
      const root=`${baseUrl(req)}/preview/${previewMatch[1]}`;
      return html(res,200,hit.app.site
        ? site.renderSiteHtml(hit.app,previewMatch[2]||'home',baseUrl(req),{preview:true,root})
        : publish.renderPublicHtml(hit.app,baseUrl(req),{preview:true}));
    }
    const pubMatch=url.pathname.match(/^\/a\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?\/?$/i);
    if(pubMatch&&req.method==='GET'){
      const hit=allApps(s0).find(({app})=>app.slug===pubMatch[1].toLowerCase());
      if(!hit||!hit.app.shared)
        return html(res,404,`<!doctype html><title>Not published — GENESIS</title><body style="font-family:system-ui;padding:48px;text-align:center"><h1>This app is private</h1><p>The owner has not published <b>/a/${pubMatch[1]}</b>, or it does not exist.</p><p><a href="/">GENESIS</a></p></body>`);
      return html(res,200,hit.app.site?site.renderSiteHtml(hit.app,pubMatch[2]||'home',baseUrl(req)):publish.renderPublicHtml(hit.app, baseUrl(req)));
    }
    if(url.pathname==='/'||url.pathname==='/landing.html')
      return html(res,200,injectAssetVersion(fs.readFileSync(path.join(PUBLIC,'landing.html'),'utf8')));
    if(url.pathname==='/app'||url.pathname==='/workspace')
      return html(res,200,injectAssetVersion(fs.readFileSync(path.join(PUBLIC,'index.html'),'utf8')));
    const file=url.pathname.slice(1);
    const full=path.join(PUBLIC,path.normalize(file));
    if(!full.startsWith(PUBLIC)||!fs.existsSync(full)||fs.statSync(full).isDirectory()){
      res.writeHead(404,{'content-type':'text/html'}); return res.end('Not found'); }
    const ext=path.extname(full);
    let buf=fs.readFileSync(full);
    /* Visuals are stored base64 (repo push is text-only); decode to real
       WebP bytes for the browser, cached. Binary files pass through. */
    if((ext==='.webp'&&buf.subarray(0,4).toString()!=='RIFF')||(ext==='.mp4'&&buf.subarray(4,8).toString()!=='ftyp')||(ext==='.jpg'&&buf[0]!==0xff)){
      if(!webpCache.has(full)) webpCache.set(full,Buffer.from(buf.toString('utf8').trim(),'base64'));
      buf=webpCache.get(full);
    }
    if(ext==='.html') buf=Buffer.from(injectAssetVersion(buf.toString('utf8')));
    res.writeHead(200,{'content-type':TYPES[ext]||'application/octet-stream',
      'cache-control':['.html','.css','.js'].includes(ext)?'no-cache, must-revalidate':'public, max-age=86400',
      'content-length':buf.length});
    return res.end(buf);
  }catch(e){ return json(res,e.statusCode||400,{error:e.message}); }
});
process.on('unhandledRejection',e=>console.error('GENESIS unhandledRejection:',e&&e.name||'error'));
/* Graceful shutdown: Railway sends SIGTERM on every redeploy/variable
   change. Without a handler the process dies abruptly and Railway
   reports the old deployment as crashed (the crash notifications
   Princeflexzy kept getting while the site itself stayed up).
   Close cleanly and exit 0 so redeploys are not crashes. */
let shuttingDown=false;
function gracefulShutdown(signal){
  if(shuttingDown) return; shuttingDown=true;
  console.log(`GENESIS ${signal} received — shutting down cleanly`);
  const force=setTimeout(()=>process.exit(0),8000); force.unref();
  try{ server.closeIdleConnections&&server.closeIdleConnections(); }catch{}
  server.close(()=>process.exit(0));
}
if(require.main===module){
  process.on('SIGTERM',()=>gracefulShutdown('SIGTERM'));
  process.on('SIGINT',()=>gracefulShutdown('SIGINT'));
  server.listen(process.env.PORT||4173,()=>console.log(`GENESIS on http://localhost:${process.env.PORT||4173} assets=${ASSET_VERSION}`));
}
module.exports={server,memory,ASSET_VERSION,injectAssetVersion,gracefulShutdown};

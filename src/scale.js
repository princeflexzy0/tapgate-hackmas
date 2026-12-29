'use strict';
/** GENESIS scale layer: credits, plans, templates, creative tools, help,
 * WhatsApp agent concept, Agensi package, domain candidates, billing rails.
 * No provider is contacted here and no charge is created. */
const PLANS=[
 {id:'free',commissionBps:0,commissionPercent:0,name:'Free',priceUsd:0,priceNgn:0,monthlyCredits:30,creditsOnce:true,appLimit:1,publishLimit:0,publish:false,bank:false,watermark:true,voice:true,image:false,logo:true,screenshot:false,memo:false,whatsapp:false,customDomain:false,export:false,tagline:'Taste GENESIS: one private draft with watermark. Publishing starts at Starter.'},
 {id:'starter',commissionBps:800,commissionPercent:8,name:'Starter',priceUsd:5,priceNgn:5000,monthlyCredits:200,appLimit:3,publishLimit:1,publish:true,bank:true,watermark:false,voice:true,image:false,logo:true,screenshot:false,memo:false,whatsapp:false,customDomain:false,export:true,highlight:true,tagline:'Go live: publish one app, connect your bank and get paid.'},
 {id:'personal',commissionBps:500,commissionPercent:5,name:'Personal',priceUsd:15,priceNgn:15000,monthlyCredits:500,appLimit:10,publishLimit:3,publish:true,bank:true,watermark:false,voice:true,image:true,logo:true,screenshot:true,memo:true,whatsapp:false,customDomain:true,export:true,tagline:'Publish 3 apps on your own domain with lower commission.'},
 {id:'pro',commissionBps:400,commissionPercent:4,name:'Pro',priceUsd:30,priceNgn:30000,monthlyCredits:1500,appLimit:25,publishLimit:10,publish:true,bank:true,watermark:false,voice:true,image:true,logo:true,screenshot:true,memo:true,whatsapp:true,customDomain:true,export:true,tagline:'Business-in-a-box: 10 published apps, WhatsApp, payments and CRM.'},
 {id:'team',commissionBps:300,commissionPercent:3,name:'Team',priceUsd:99,priceNgn:99000,monthlyCredits:6000,appLimit:null,publishLimit:null,publish:true,bank:true,watermark:false,voice:true,image:true,logo:true,screenshot:true,memo:true,whatsapp:true,customDomain:true,export:true,tagline:'Unlimited published apps, shared workspace, roles and audit history.'}];
const CREDIT_COSTS={generate:10,evolve:2,voiceMinute:1,image:5,logo:8,screenshot:15,memo:10,whatsappDraft:2,businessBox:25,export:0,publish:0};
const CREDIT_PACKS=[
 {id:'starter',credits:250,priceUsd:5,priceNgn:5000},
 {id:'creator',credits:1000,priceUsd:15,priceNgn:15000},
 {id:'studio',credits:4000,priceUsd:49,priceNgn:49000}];
const TEMPLATES=[
 ['store','Online store','Business','An ecommerce website for my store with shop, product pages, pricing, login, privacy and contact'],
 ['salon','Salon bookings','Business','Bookings for my salon with services, prices and confirmed stages'],
 ['crm','Client CRM','Business','A CRM for my clients with payments, next steps and Friday invoice reminders'],
 ['restaurant','Restaurant','Business','A restaurant website with menu, prices, reservations and contact'],
 ['portfolio','Portfolio','Creator','A portfolio website for my work with projects, pricing and contact'],
 ['course','Course / school','Creator','A course website with lessons, pricing, login and student progress'],
 ['business-box','Business-in-a-Box','Business','A complete business-in-a-box for my business: multi-page website with shop and pricing, WhatsApp customer agent, Paystack payments, and a client CRM with follow-up reminders'],
 ['invoice-crm','Invoices + CRM','Business','A client CRM with invoices, payment status, next steps and weekly follow-up reminders'],
 ['project','Project tracker','Projects','A project tracker with tasks, deadlines, owners and status stages'],
 ['study','Study planner','Projects','A study planner with subjects, revision tasks and exam countdown'],
 ['whatsapp-shop','WhatsApp shop agent','WhatsApp','A WhatsApp shop assistant that answers product questions and drafts orders for my approval'],
 ['family','Family hub','Personal','A family planner for chores, shopping, birthdays and reminders'],
].map(([id,name,category,prompt])=>({id,name,category,prompt,cost:id==='business-box'?CREDIT_COSTS.businessBox:CREDIT_COSTS.generate}));
const BUSINESS_BOX={name:'Business-in-a-Box',costCredits:25,includes:['Multi-page website / store','WhatsApp customer agent (approval-gated)','Paystack payments (international cards converted by the customer bank)','Client CRM + follow-up reminders','Logo, public link, custom domain, export'],tagline:'One prompt. Your whole business online.'};
const HELP=[
 {step:1,title:'Say what you need',body:'Tap Speak or type one sentence. Example: “A store for my fashion brand with prices and my phone number.”'},
 {step:2,title:'Watch it build',body:'GENESIS creates the app or website, its pages, logo, records and memory in seconds.'},
 {step:3,title:'Edit without code',body:'Change words, colours, images, logo, pages and products in the visual editor, or just tell GENESIS what to change.'},
 {step:4,title:'Use credits for power tools',body:'Images, logos, screenshot recreation and WhatsApp drafts use credits. Your balance and every charge are shown before you spend.'},
 {step:5,title:'Publish and get paid',body:'Free is a private watermarked taste. Starter ($5/mo) publishes one app and connects your bank; Personal adds your own domain.'},
 {step:6,title:'Approve before anything leaves',body:'Messages, sharing and external actions stay locked until you tap approve. Export your code and data any time.'}];
const DOMAIN_CANDIDATES=['genesisfactory.app','getgenesis.app','genesisbuild.app','trygenesis.app','genesissoftware.app','buildwithgenesis.com','genesisliving.app','mygenesis.app'];
function planById(id){return PLANS.find(p=>p.id===id)||PLANS[0];}
/* Plain-English limits for the current plan (2026-12-29: non-subscribers
   must see exactly what is limited and what paying unlocks). */
function planLimits(lib){
  const b=ensureBilling(lib),plan=planById(b.plan);
  const feat=(id,label,included,unlock)=>({id,label,included:Boolean(included),unlock});
  return{planId:plan.id,planName:plan.name,balance:b.balance,
    appLimit:plan.appLimit,publishLimit:plan.publishLimit,monthlyCredits:plan.monthlyCredits,creditsOnce:Boolean(plan.creditsOnce),
    commissionPercent:plan.commissionPercent,
    features:[
      feat('apps',(plan.appLimit?plan.appLimit:'Unlimited')+' draft app'+(plan.appLimit===1?'':'s')+' · '+(plan.creditsOnce?plan.monthlyCredits+' credits once, no monthly refill':plan.monthlyCredits+' credits/mo'),true,'Starter'),
      feat('publish',plan.publish?('Publish '+(plan.publishLimit||'unlimited')+' app'+(plan.publishLimit===1?'':'s')+' on a GENESIS link'):'Publish a public link',plan.publish,'Starter $5/mo'),
      feat('payments',plan.bank?('Connect bank + checkout ('+plan.commissionPercent+'% GENESIS commission)'):'Connect bank + checkout',plan.bank,'Starter $5/mo'),
      feat('watermark',plan.watermark?'Preview has GENESIS watermark':'No watermark',!plan.watermark,'Starter $5/mo'),
      feat('export','Export JSON / HTML / ZIP',plan.export,'Starter $5/mo'),
      feat('customDomain','Your own custom domain / DNS',plan.customDomain,'Personal $15/mo'),
      feat('image','AI image + video generation',plan.image,'Personal $15/mo'),
      feat('screenshot','Screenshot / memo recreation',plan.screenshot,'Personal $15/mo'),
      feat('whatsapp','WhatsApp customer agent',plan.whatsapp,'Pro $30/mo'),
    ],
    note:plan.id==='free'
      ?'Free is a taste only: 1 private draft, 30 credits once (no monthly refill), watermarked preview. You cannot publish, connect a bank, use a custom domain or export. Starter ($5/mo) unlocks publishing 1 app + bank checkout.'
      :'Your '+plan.name+' plan includes everything marked included below.'};
}
function requirePlan(lib,feature,actionLabel){
  const plan=planById(ensureBilling(lib).plan);
  if(plan[feature]) return plan;
  const unlock={publish:'Starter ($5/mo or ₦5,000/mo)',bank:'Starter ($5/mo or ₦5,000/mo)',export:'Starter ($5/mo or ₦5,000/mo)',customDomain:'Personal ($15/mo)',whatsapp:'Pro ($30/mo)'}[feature]||'a paid plan';
  const e=new Error((actionLabel||feature)+' needs '+unlock+' — your '+plan.name+' plan does not include it. Upgrade in Credits & plans.');
  e.code='plan_required'; e.statusCode=402; throw e;
}
function requirePublish(lib,apps,appId){
  const plan=requirePlan(lib,'publish','Publishing a public link');
  const published=(apps||[]).filter(a=>a.shared&&a.id!==appId);
  if(plan.publishLimit!=null&&published.length>=plan.publishLimit){
    const e=new Error('Your '+plan.name+' plan can publish '+plan.publishLimit+' app'+(plan.publishLimit===1?'':'s')+' — unpublish one or upgrade in Credits & plans to publish more.');
    e.code='publish_limit'; e.statusCode=402; throw e;
  }
  return plan;
}
function ensureBilling(lib){
  const period=new Date().toISOString().slice(0,7);
  if(!lib.billing) lib.billing={plan:'free',balance:PLANS[0].monthlyCredits,ledger:[{action:'welcome',credits:PLANS[0].monthlyCredits,at:new Date().toISOString(),note:'Free taste credits — once, no monthly refill'}],period};
  const b=lib.billing;
  if(!Array.isArray(b.ledger)) b.ledger=[];
  // Free credits are once-only (multi-account abuse defence is the publish
  // gate; no monthly refill to farm). Paid credits come from Paystack.
  if(b.plan==='free') b.period=period;
  return b;
}
function billingState(lib,geo){const b=ensureBilling(lib);const sub=b.subscription?{provider:'paystack',planId:b.subscription.planId||b.plan,status:b.subscription.status||null,subscriptionCode:b.subscription.subscriptionCode||null,nextPaymentDate:b.subscription.nextPaymentDate||null,lastPaidAt:b.subscription.lastPaidAt||null}:null;
  const g=geo&&geo.displayCurrency?geo:{country:null,nigeria:false,displayCurrency:'USD',displaySymbol:'$',cardOnly:true,channels:['card'],chargeCurrency:'NGN',note:'Prices in US dollars. Card payment only through Paystack — your card is charged the dollar equivalent and GENESIS settles in naira.'};
  const ng=g.displayCurrency==='NGN';
  const annotate=item=>({...item,displayCurrency:g.displayCurrency,displayPrice:ng?item.priceNgn:item.priceUsd,displayLabel:(ng?'₦'+item.priceNgn.toLocaleString():'$'+item.priceUsd)});
  return{provider:'paystack',currency:'NGN',displayCurrency:g.displayCurrency,geo:g,cardOnly:true,channels:['card'],sellerCommission:{planId:b.plan,commissionBps:planById(b.plan).commissionBps,commissionPercent:planById(b.plan).commissionPercent,tiers:Object.fromEntries(PLANS.map(p=>[p.id,p.commissionPercent])),note:'Seller sales: Starter 8% · Personal 5% · Pro 4% · Team 3% GENESIS commission; Free cannot sell. The seller keeps the rest via Paystack split.'},plan:annotate(planById(b.plan)),balance:b.balance,ledger:b.ledger.slice(-20).reverse(),plans:PLANS.map(annotate),creditCosts:CREDIT_COSTS,creditPacks:CREDIT_PACKS.map(annotate),period:b.period,subscription:sub,
    note:'Paystack only, card payment. '+g.note+' Credits are granted only after Paystack confirms payment.'};}
function charge(lib,action){
  const b=ensureBilling(lib),plan=planById(b.plan),cost=CREDIT_COSTS[action]??0;
  const feature={image:'image',logo:'logo',screenshot:'screenshot',memo:'memo',whatsappDraft:'whatsapp'}[action];
  if(feature&&!plan[feature]){const e=new Error(`${action} needs a higher plan — ${plan.name} does not include it. Upgrade or choose another tool.`);e.code='plan_required';throw e;}
  if(cost>b.balance){const e=new Error(`Not enough credits: ${action} costs ${cost}, you have ${b.balance}. Buy a credit pack or upgrade.`);e.code='insufficient_credits';throw e;}
  b.balance-=cost;
  const entry={action,credits:-cost,balance:b.balance,at:new Date().toISOString()};
  b.ledger=[...b.ledger,entry].slice(-100);
  return entry;
}
function hash(s){let h=0;for(const c of String(s))h=(h*31+c.charCodeAt(0))>>>0;return h;}
const PALETTES=[['#5e6ad2','#ff7a59'],['#0f766e','#f59e0b'],['#7c3aed','#ec4899'],['#0369a1','#22c55e'],['#b45309','#111827']];
function svgData(svg){return 'data:image/svg+xml;utf8,'+encodeURIComponent(svg);}
function clean(s,n=80){return String(s||'').replace(/[<>&"']/g,'').trim().slice(0,n);}
function generateImage(prompt=''){
  const p=clean(prompt,90)||'GENESIS creation';const[a,b]=PALETTES[hash(p)%PALETTES.length];
  const circles=Array.from({length:7},(_,i)=>`<circle cx="${90+i*95}" cy="${110+((hash(p+i)%180))}" r="${34+(hash(p+'r'+i)%58)}" fill="${i%2?a:b}" opacity=".28"/>`).join('');
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1200" height="800" fill="#f7f5ef"/>${circles}<rect x="90" y="500" width="1020" height="190" rx="36" fill="url(#g)"/><text x="140" y="585" font-family="Arial" font-size="52" font-weight="700" fill="white">${p}</text><text x="140" y="640" font-family="Arial" font-size="28" fill="white" opacity=".85">Created with GENESIS</text></svg>`;
  return{type:'image',prompt:p,url:svgData(svg),provider:process.env.GEMINI_API_KEY||process.env.OPENAI_API_KEY?'provider-key-configured':'genesis-svg-fallback',note:'Deterministic GENESIS artwork. Set GEMINI_API_KEY or OPENAI_API_KEY for provider image generation.'};
}
function generateLogo(brand='GENESIS',style='gradient'){
  const name=clean(brand,40)||'GENESIS';const initials=name.split(/\s+/).map(w=>w[0]).join('').slice(0,2).toUpperCase();
  const[a,b]=PALETTES[hash(name)%PALETTES.length];
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect x="36" y="36" width="440" height="440" rx="116" fill="${style==='outline'?'white':'url(#g)'}" stroke="${a}" stroke-width="10"/><text x="256" y="300" text-anchor="middle" font-family="Arial" font-size="150" font-weight="800" fill="${style==='outline'?a:'white'}">${initials}</text><circle cx="392" cy="118" r="28" fill="${b}"/></svg>`;
  return{type:'logo',brand:name,initials,style,url:svgData(svg),svg,provider:'genesis-vector'};
}
function recreateFromReference({memo='',screenshotName='',notes=''}={}){
  const text=clean([memo,notes].filter(Boolean).join(' '),600);
  const colors=[...String(text).matchAll(/#[0-9a-f]{6}/gi)].map(m=>m[0].toLowerCase());
  const pages=['home','pricing','contact','privacy'].filter(p=>new RegExp(p,'i').test(text));
  const prompt=text?`Recreate this reference as an original GENESIS site: ${text}`:'Recreate the uploaded screenshot layout as an original GENESIS site with hero, features, pricing and contact';
  return{prompt,detected:{colors:[...new Set(colors)],pages:pages.length?pages:['home','pricing','contact'],screenshotName:clean(screenshotName,80)||null},
    note:'Original recreation from layout/notes — GENESIS does not copy protected artwork or text verbatim.'};
}
function whatsappState(){
  const configured=Boolean(process.env.WHATSAPP_ACCESS_TOKEN&&process.env.WHATSAPP_PHONE_NUMBER_ID);
  return{configured,mode:configured?'configured':'setup_required',
    concept:'Customer messages your WhatsApp business number → GENESIS answers from your app memory, drafts orders/replies, and waits for your approval before sending anything sensitive.',
    approvalGate:true};
}
function agensiPackage(baseUrl=''){
  return{name:'GENESIS — Living Software Skill',version:'1.0.0',priceUsd:29,creatorSharePercent:70,agensiSharePercent:30,
    payout:'USDC on Solana via Zoneless for Nigeria (14 days after sale, $3.50 minimum) per Agensi docs',
    description:'Turn a spoken or written description into a living private app or multi-page site with memory, visual editing, publish link, custom domain and export.',
    files:['SKILL.md','manifest.json','README.md'],listingUrl:'https://www.agensi.io/sell',appUrl:baseUrl||null,
    status:'package_prepared_not_submitted'};
}
function billingRails(){
  return[
   {id:'paystack',label:'Paystack',regions:'Nigeria settlement in naira; international cards converted by the customer bank',configured:Boolean(process.env.PAYSTACK_SECRET_KEY)}];
}
async function checkDomains(fetchImpl=global.fetch){
  const out=[];
  for(const domain of DOMAIN_CANDIDATES){
    try{
      const r=await fetchImpl(`https://rdap.org/domain/${domain}`,{headers:{accept:'application/rdap+json'}});
      out.push({domain,status:r.status===404?'possibly_available':r.ok?'registered':'unknown',httpStatus:r.status,note:'Confirm price/availability at registrar before buying.'});
    }catch{out.push({domain,status:'unknown',note:'RDAP check failed — confirm at registrar.'});}
  }
  return out;
}
module.exports={requirePlan,requirePublish,BUSINESS_BOX,PLANS,CREDIT_COSTS,CREDIT_PACKS,TEMPLATES,HELP,DOMAIN_CANDIDATES,planById,ensureBilling,billingState,charge,generateImage,generateLogo,recreateFromReference,whatsappState,agensiPackage,billingRails,checkDomains,planLimits};

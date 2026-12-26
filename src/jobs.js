'use strict';
// Demo fixtures only — no live listings, no real recipients, nothing is sent.
const JOBS = [
  { id:'rag-production', title:'Senior Engineer: RAG Prototype to Production', company:'Northstar Labs (demo)', location:'Remote, worldwide', tags:['rag','fastapi','python','ai','llm'], rate:50, currency:'USD/hr', eligible:true, channel:'careers-page', posted:'2h ago' },
  { id:'ai-automation', title:'AI Automation Engineer', company:'Workflow Co (demo)', location:'Remote, EMEA', tags:['ai','automation','node','llm','fullstack'], rate:42, currency:'USD/hr', eligible:true, channel:'careers-page', posted:'5h ago' },
  { id:'lead-fullstack', title:'Lead Fullstack Engineer', company:'SaaS Studio (demo)', location:'Remote, worldwide', tags:['fullstack','react','node','typescript','saas'], rate:38, currency:'USD/hr', eligible:true, channel:'careers-page', posted:'1d ago' },
  { id:'data-platform', title:'Sr Data Platform Engineer', company:'DataCo (demo)', location:'Remote, US', tags:['data','platform','spark'], rate:65, currency:'USD/hr', eligible:true, channel:'email', inbox:'reasonable-accommodations@dataco.example', posted:'3h ago' },
  { id:'sales-engineer', title:'AI Sales Engineer', company:'SellFast (demo)', location:'Remote, US', tags:['ai','sales'], rate:55, currency:'USD/hr', eligible:true, channel:'email', inbox:'sales@sellfast.example', posted:'4h ago' },
  { id:'junior-react', title:'Junior React Developer', company:'Local Agency (demo)', location:'On-site, Lagos', tags:['react','typescript'], rate:15, currency:'USD/hr', eligible:true, channel:'careers-page', posted:'6h ago' },
  { id:'us-only-ml', title:'Machine Learning Engineer', company:'Stateside AI (demo)', location:'Remote, US only', tags:['ai','python','ml'], rate:70, currency:'USD/hr', eligible:false, eligibilityNote:'US work authorisation required', channel:'careers-page', posted:'1h ago' },
];
module.exports = { JOBS };

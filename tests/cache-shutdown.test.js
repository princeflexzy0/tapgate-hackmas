'use strict';
const test=require('node:test'); const assert=require('node:assert');
const {server,ASSET_VERSION,injectAssetVersion}=require('../server');
test('asset version injected into css/js urls (cache-bust)',()=>{
  assert.match(ASSET_VERSION,/^[a-f0-9]{12}$/);
  const out=injectAssetVersion('<link rel="stylesheet" href="styles.css"><script src="app.js"></script><script src="site.js"></script>');
  assert.ok(out.includes(`styles.css?v=${ASSET_VERSION}`));
  assert.ok(out.includes(`app.js?v=${ASSET_VERSION}`));
  assert.ok(out.includes(`site.js?v=${ASSET_VERSION}`));
});
test('railway starts node directly so SIGTERM reaches graceful shutdown',()=>{
  /* Regression (28 Dec crash email): startCommand "npm start" put npm
     between Railway and node. SIGTERM killed npm (exit 143), the node
     child never got the signal, gracefulShutdown never ran, and Railway
     reported every redeploy's old deployment as crashed. */
  const cfg=require('../railway.json');
  assert.equal(cfg.deploy.startCommand,'node server.js');
  assert.equal(cfg.deploy.healthcheckPath,'/api/health');
});
test('live headers: html/css no-cache, health has assetVersion',async()=>{
  await new Promise(r=>server.listen(0,r));
  const base=`http://127.0.0.1:${server.address().port}`;
  try{
    const home=await fetch(base+'/'); const body=await home.text();
    assert.ok(body.includes(`styles.css?v=${ASSET_VERSION}`),'landing links versioned css');
    const css=await fetch(base+`/styles.css?v=${ASSET_VERSION}`);
    assert.match(css.headers.get('cache-control')||'',/no-cache/);
    assert.ok((await css.text()).includes('--bg:#ffd9ad'),'strong colour vars in css');
    const health=await (await fetch(base+'/api/health')).json();
    assert.equal(health.ok,true); assert.equal(health.assetVersion,ASSET_VERSION);
  }finally{ await new Promise(r=>server.close(r)); }
});

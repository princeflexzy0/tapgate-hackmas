'use strict';
/* GENESIS public pages: scroll reveals, visual fallbacks, header state.
   Progressive enhancement only — pages are complete without this file. */
(function(){
  var reduced=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Broken/missing visual -> keep the premium gradient frame, drop the img. */
  document.querySelectorAll('img[data-visual]').forEach(function(img){
    function fail(){ img.classList.add('visual-missing');
      var f=img.closest('.visual-frame'); if(f)f.classList.add('visual-fallback'); }
    if(img.complete){if(img.naturalWidth===0)fail();else img.classList.add('visual-loaded');}
    img.addEventListener('error',fail);
    img.addEventListener('load',function(){ img.classList.add('visual-loaded'); });
  });

  /* Reveal on scroll: explicit [data-reveal] plus sensible defaults. */
  var targets=document.querySelectorAll(
    '[data-reveal],.lp-step,.lp-features article,.lp-publish-card,.lp-provider,'+
    '.plan,.note,.faq details,.legal h2,.visual-frame,.split-copy');
  if(reduced||!('IntersectionObserver' in window)){
    targets.forEach(function(el){el.classList.add('revealed');});
  }else{
    targets.forEach(function(el,i){
      el.classList.add('reveal');
      el.style.transitionDelay=Math.min((i%4)*70,210)+'ms';
    });
    var io=new IntersectionObserver(function(entries){
      entries.forEach(function(e){
        if(e.isIntersecting){e.target.classList.add('revealed');io.unobserve(e.target);}
      });
    },{rootMargin:'0px 0px -8% 0px',threshold:0});
    targets.forEach(function(el){io.observe(el);});
    /* Safety: never leave content hidden if IO misbehaves. */
    setTimeout(function(){targets.forEach(function(el){el.classList.add('revealed');});},1200);
  }

  /* Sticky header shadow once scrolled. */
  var header=document.querySelector('.lp-header,.top');
  if(header){
    var onScroll=function(){header.classList.toggle('is-scrolled',window.scrollY>8);};
    window.addEventListener('scroll',onScroll,{passive:true}); onScroll();
  }
})();

/* Revamp: scroll progress, sticky CTA, footer year/back-to-top. */
(function(){
  var reduced=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var bar=document.createElement('div');bar.className='lp-progress';bar.setAttribute('aria-hidden','true');
  document.body.appendChild(bar);
  var cta=document.querySelector('[data-sticky-cta]');
  var ticking=false;
  function update(){
    ticking=false;
    var max=document.documentElement.scrollHeight-window.innerHeight;
    var p=max>0?Math.min(1,window.scrollY/max):0;
    bar.style.transform='scaleX('+p+')';
    if(cta)cta.classList.toggle('show',window.scrollY>520&&p<0.92);
  }
  window.addEventListener('scroll',function(){
    if(!ticking){ticking=true;requestAnimationFrame(update);}
  },{passive:true});
  update();
  document.querySelectorAll('[data-year]').forEach(function(el){
    el.textContent=String(new Date().getFullYear());
  });
  document.querySelectorAll('[data-back-top]').forEach(function(a){
    a.addEventListener('click',function(e){
      e.preventDefault();
      window.scrollTo({top:0,behavior:reduced?'auto':'smooth'});
    });
  });
})();

/* IP-based pricing: Nigeria sees naira, everywhere else US dollars.
   Server resolves country from edge headers / client IP (/api/geo);
   the browser never chooses its own currency. */
(function(){
  if(!document.querySelector('[data-price-usd]'))return;
  fetch('/api/geo',{headers:{accept:'application/json'}}).then(function(r){return r.json();}).then(function(d){
    var geo=d&&d.geo; if(!geo)return;
    var ng=geo.displayCurrency==='NGN';
    document.querySelectorAll('[data-price-usd]').forEach(function(el){
      var v=ng?Number(el.getAttribute('data-price-ngn')):Number(el.getAttribute('data-price-usd'));
      el.textContent=ng?'₦'+v.toLocaleString():'$'+v;
    });
    document.querySelectorAll('[data-geo-note]').forEach(function(el){
      el.childNodes[0].textContent=ng
        ?'Prices in naira, card payment through Paystack. Every plan includes monthly credits; extra packs from '
        :'Prices in US dollars, card payment only through Paystack. Every plan includes monthly credits; extra packs from ';
    });
    document.querySelectorAll('[data-geo-chip]').forEach(function(el){
      el.textContent=ng?'Paystack only · naira card checkout':'Paystack only · USD card checkout';
    });
  }).catch(function(){});
})();

/* Signed-in visitors on public pages get a clear way back into the
   workspace instead of Sign in / Start free. */
(function(){
  if(!document.querySelector('.lp-header-cta,.lp-signin'))return;
  fetch('/api/state',{headers:{accept:'application/json'}})
    .then(function(r){return r.json();})
    .then(function(d){
      if(!d||!d.user||!d.user.signedIn)return;
      document.querySelectorAll('.lp-signin').forEach(function(a){
        a.textContent='Open workspace'; a.setAttribute('href','/app');
      });
      document.querySelectorAll('.lp-cta-btn').forEach(function(a){
        a.textContent='Open workspace →'; a.setAttribute('href','/app');
      });
      document.querySelectorAll('[data-sticky-cta]').forEach(function(a){
        a.setAttribute('href','/app');
        var b=a.querySelector('b'); if(b)b.textContent='Open workspace →';
        var s=a.querySelector('span'); if(s)s.textContent='Welcome back';
      });
    }).catch(function(){});
})();

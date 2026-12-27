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
    },{rootMargin:'0px 0px -8% 0px',threshold:.08});
    targets.forEach(function(el){io.observe(el);});
    /* Safety: never leave content hidden if IO misbehaves. */
    setTimeout(function(){targets.forEach(function(el){el.classList.add('revealed');});},3500);
  }

  /* Sticky header shadow once scrolled. */
  var header=document.querySelector('.lp-header,.top');
  if(header){
    var onScroll=function(){header.classList.toggle('is-scrolled',window.scrollY>8);};
    window.addEventListener('scroll',onScroll,{passive:true}); onScroll();
  }
})();

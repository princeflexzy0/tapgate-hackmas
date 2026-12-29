'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { generateSite, renderSiteHtml, publicSite } = require('../src/site');

const ALL_PAGES = ['home', 'shop', 'product', 'pricing', 'login', 'privacy', 'contact'];
const SECTION_TYPES = new Set(['hero', 'features', 'products', 'pricing', 'testimonials', 'faq', 'cta', 'contact', 'form']);

function bloom() {
  return generateSite(
    'Build an ecommerce store called Bloom & Co selling handmade candles $24, '
    + 'linen tote £38 and ceramic mug €18. Emerald and cream colors. '
    + 'Contact hello@bloom.co or +234 801 234 5678',
  );
}

test('generateSite: deterministic — same prompt, byte-identical site', () => {
  assert.deepEqual(bloom(), bloom());
  assert.equal(JSON.stringify(bloom()), JSON.stringify(bloom()));
  assert.throws(() => generateSite(''), /Describe the website/);
  assert.throws(() => generateSite(), /Describe the website/);
});

test('generateSite: ecommerce extraction — brand, contact, colours, priced products', () => {
  const site = bloom();
  assert.equal(site.type, 'ecommerce');
  assert.equal(site.brand, 'Bloom & Co');
  assert.equal(site.title, 'Bloom & Co');
  assert.equal(site.slug, 'bloom-and-co');
  assert.equal(site.email, 'hello@bloom.co');
  assert.equal(site.phone, '+234 801 234 5678');
  assert.equal(site.contact.phone, '+234 801 234 5678');
  assert.equal(site.theme.primary, '#0f766e', 'emerald becomes primary');
  assert.equal(site.theme.background, '#f7f1e3', 'cream becomes background');
  assert.equal(site.theme.mode, 'light');
  assert.deepEqual(site.products.map((p) => [p.name, p.price, p.currency]), [
    ['Handmade Candles', 24, 'USD'],
    ['Linen Tote', 38, 'GBP'],
    ['Ceramic Mug', 18, 'EUR'],
  ]);
  assert.equal(site.products[0].priceLabel, '$24');
  assert.equal(site.products[1].priceLabel, '£38');
  for (const p of site.products) {
    assert.match(p.image, /^https:\/\/images\.unsplash\.com\/photo-/);
    assert.ok(p.id && p.description && p.category);
  }
});

test('generateSite: hex colours, currency codes and opts win over the prompt', () => {
  const site = generateSite(
    'An online store called Kicks selling Alpha Runner NGN 85000, Beta Cap USD 25 '
    + 'and Gamma Socks 12 EUR. Colors #112233 and #ff8800',
  );
  assert.equal(site.theme.primary, '#112233');
  assert.equal(site.theme.accent, '#ff8800');
  assert.deepEqual(site.products.map((p) => p.priceLabel), ['₦85,000', '$25', '€12']);

  const custom = generateSite('a shop', {
    brand: 'Custom Co', slug: 'custom-co', accent: '#123abc',
    phone: '+44 20 7946 0958', email: 'hi@custom.example',
    products: [{ name: 'Widget', price: 9.5, image: 'https://evil.example/x.png' }],
  });
  assert.equal(custom.brand, 'Custom Co');
  assert.equal(custom.slug, 'custom-co');
  assert.equal(custom.phone, '+44 20 7946 0958');
  assert.equal(custom.products.length, 1);
  assert.equal(custom.products[0].priceLabel, '$9.50');
  assert.match(custom.products[0].image, /^https:\/\/images\.unsplash\.com\//,
    'non-Unsplash product images are replaced');
});

test('generateSite: type detection across site kinds', () => {
  const cases = [
    ['A portfolio website for Ada Lens, a photographer in Lagos', 'portfolio', 'Ada Lens'],
    ['Website for Sunrise Bakery, a cafe and bakery with a menu, in Abuja', 'restaurant', 'Sunrise Bakery'],
    ['A SaaS platform called Loopwork for team automation', 'saas', 'Loopwork'],
    ['Build a gym website called Forge Fitness with membership pricing and login', 'fitness', 'Forge Fitness'],
    ['A website for my plumbing business with services and pricing', 'business', null],
    ['A beauty salon website called Velvet with online booking', 'beauty', 'Velvet'],
    ['An online shop selling sneakers, watches and bags', 'ecommerce', null],
    ['A landing page for our neighbourhood book club', 'generic', null],
  ];
  for (const [prompt, type, brand] of cases) {
    const site = generateSite(prompt);
    assert.equal(site.type, type, prompt);
    if (brand) assert.equal(site.brand, brand, prompt);
    assert.ok(site.brand.length >= 2 && site.slug, 'always branded + slugged');
    assert.ok(site.products.length >= 3, `${type} has products/services`);
    assert.ok(site.plans.length >= 3, `${type} has pricing plans`);
    assert.match(site.hero.image, /^https:\/\/images\.unsplash\.com\/photo-/);
    assert.ok(site.features.length >= 4 && site.testimonials.length >= 3 && site.faqs.length >= 3);
  }
});

test('generateSite: SaaS plan prices are plans, not products', () => {
  const site = generateSite(
    'A SaaS platform called Loopwork with Starter $19/month, Growth $49/month and Scale $99/month, violet',
  );
  assert.deepEqual(site.plans.map((p) => [p.name, p.priceLabel]), [
    ['Starter', '$19/month'], ['Growth', '$49/month'], ['Scale', '$99/month'],
  ]);
  assert.equal(site.theme.primary, '#7c3aed');
});

test('generateSite: ecommerce gets every page; others a relevant connected subset', () => {
  const shop = bloom();
  assert.deepEqual(shop.pages.map((p) => p.slug), ALL_PAGES);
  assert.deepEqual(shop.nav.map((n) => n.slug), ALL_PAGES, 'nav covers every page');

  const portfolio = generateSite('A portfolio website for Ada Lens, a photographer');
  assert.deepEqual(portfolio.pages.map((p) => p.slug), ['home', 'pricing', 'privacy', 'contact']);
  assert.ok(!portfolio.pages.some((p) => p.slug === 'shop'), 'no shop for a portfolio');

  const saas = generateSite('A SaaS platform called Loopwork');
  assert.ok(saas.pages.some((p) => p.slug === 'login'), 'SaaS gets login');
  assert.ok(!saas.pages.some((p) => p.slug === 'shop'));

  const generic = generateSite('A landing page for our neighbourhood book club');
  assert.deepEqual(generic.pages.map((p) => p.slug), ['home', 'privacy', 'contact']);

  for (const site of [shop, portfolio, saas, generic]) {
    assert.deepEqual(site.nav.map((n) => n.slug), site.pages.map((p) => p.slug),
      'nav and pages always match');
    for (const page of site.pages) {
      assert.ok(page.title && page.sections.length >= 2, `${page.slug} has content`);
      for (const section of page.sections) {
        assert.ok(SECTION_TYPES.has(section.type), `known section type ${section.type}`);
      }
    }
  }
  const homeSections = shop.pages[0].sections.map((s) => s.type);
  for (const needed of ['hero', 'features', 'products', 'testimonials', 'faq', 'cta']) {
    assert.ok(homeSections.includes(needed), `home has ${needed}`);
  }
});

test('generateSite: dark prompts and unpriced product lists', () => {
  const dark = generateSite('A portfolio for Ada Lens, black and gold, dark and moody');
  assert.equal(dark.theme.mode, 'dark');
  assert.equal(dark.theme.primary, '#171321');
  assert.equal(dark.theme.accent, '#b8860b');

  const listed = generateSite('An online store called Pantry selling honey, granola and jam');
  assert.deepEqual(listed.products.slice(0, 3).map((p) => p.name), ['Honey', 'Granola', 'Jam']);
  assert.ok(listed.products.every((p) => p.price > 0 && p.priceLabel));
});

test('publicSite: whitelist only, secrets stripped, deep-frozen', () => {
  const site = bloom();
  const pub = publicSite({
    ...site,
    prompt: 'SECRET-PROMPT', apiKey: 'SECRET-KEY', history: [{ v: 1 }],
    pendingActions: [{ body: 'SECRET-DRAFT' }], ownerEmail: 'owner@private.example',
  });
  const serialised = JSON.stringify(pub);
  for (const leak of ['SECRET-PROMPT', 'SECRET-KEY', 'SECRET-DRAFT', 'owner@private.example',
    'prompt', 'pendingActions', 'history']) {
    assert.ok(!serialised.includes(leak), `publicSite must not contain ${leak}`);
  }
  assert.equal(pub.brand, 'Bloom & Co');
  assert.equal(pub.phone, '+234 801 234 5678', 'public contact details survive');
  assert.deepEqual(pub.pages.map((p) => p.slug), ALL_PAGES);
  assert.ok(Object.isFrozen(pub) && Object.isFrozen(pub.pages) && Object.isFrozen(pub.products[0]));
  assert.throws(() => { pub.brand = 'hacked'; }, TypeError);
  assert.throws(() => publicSite(null), TypeError);

  // Hostile theme/image values are normalised, never passed through.
  const hostile = publicSite({
    ...site,
    theme: { primary: 'red;}</style><script>alert(1)</script>', background: 'url(evil)' },
    hero: { ...site.hero, image: 'javascript:alert(1)' },
  });
  assert.match(hostile.theme.primary, /^#[0-9a-f]{6}$/);
  assert.match(hostile.theme.background, /^#[0-9a-f]{6}$/);
  assert.match(hostile.hero.image, /^https:\/\/images\.unsplash\.com\//);
});

test('renderSiteHtml: every ecommerce page, nav connected to base/a/slug/page', () => {
  const site = bloom();
  for (const slug of ALL_PAGES) {
    const html = renderSiteHtml(site, slug, 'https://genesis.example/');
    assert.match(html, /^<!DOCTYPE html>/);
    assert.match(html, /<meta name="viewport"/);
    assert.ok(html.includes(`<link rel="canonical" href="https://genesis.example/a/bloom-and-co/${slug}">`),
      `${slug} canonical`);
    for (const target of ALL_PAGES) {
      assert.ok(html.includes(`href="https://genesis.example/a/bloom-and-co/${target}"`),
        `${slug} page links to ${target}`);
    }
    assert.ok(html.includes(`href="https://genesis.example/a/bloom-and-co/${slug}" aria-current="page"`),
      `${slug} marked current`);
    assert.match(html, /@media\(max-width:760px\)/, 'responsive');
    assert.ok(!/<link[^>]+rel="stylesheet"/.test(html), 'standalone: no external CSS');
    assert.ok(!/<script[^>]+src=/.test(html), 'standalone: no external JS');
  }
  // Base already pointing at the app, empty base, and hostile base.
  assert.ok(renderSiteHtml(site, 'shop', 'https://genesis.example/a/bloom-and-co')
    .includes('href="https://genesis.example/a/bloom-and-co/shop"'));
  assert.ok(renderSiteHtml(site, 'shop').includes('href="/a/bloom-and-co/shop"'));
  const hostile = renderSiteHtml(site, 'home', 'javascript:alert(1)');
  assert.ok(!hostile.includes('javascript:'));
  assert.ok(hostile.includes('href="/a/bloom-and-co/home"'));
  // Unknown / index page slugs fall back to home.
  assert.ok(renderSiteHtml(site, 'no-such-page', '').includes('aria-current="page"'));
  assert.match(renderSiteHtml(site, 'index', ''), /Bloom &amp; Co/);
  assert.throws(() => renderSiteHtml(null, 'home'), TypeError);
});

test('renderSiteHtml: product cards, cart drawer and checkout POST /api/checkout', () => {
  const site = bloom();
  const shop = renderSiteHtml(site, 'shop', 'https://genesis.example');
  for (const p of site.products) {
    assert.ok(shop.includes(p.name), `card for ${p.name}`);
    assert.ok(shop.includes(p.priceLabel), `price for ${p.name}`);
    assert.ok(shop.includes(`data-id="${p.id}"`), 'add-to-cart data');
  }
  assert.match(shop, /data-add-to-cart/);
  assert.match(shop, /class="cart-drawer"[^>]*role="dialog"/);
  assert.match(shop, /data-cart-items/);
  assert.match(shop, /data-checkout>Checkout securely<\/button>/);
  assert.match(shop, /fetch\('\/api\/checkout',\{method:'POST'/);
  assert.match(shop, /localStorage/);
  const product = renderSiteHtml(site, 'product', 'https://genesis.example');
  assert.ok(product.includes(site.products[0].name), 'product page features first product');
  assert.match(product, /Add to cart/);
  assert.match(product, /You may also like/);
  const pricing = renderSiteHtml(site, 'pricing', 'https://genesis.example');
  for (const plan of site.plans) assert.ok(pricing.includes(plan.name) && pricing.includes(plan.priceLabel));
});

test('renderSiteHtml: login is labelled non-functional; privacy/contact carry the phone', () => {
  const site = bloom();
  const login = renderSiteHtml(site, 'login', 'https://genesis.example');
  assert.match(login, /Demo login — non-functional/);
  assert.match(login, /do not enter a real password/i);
  assert.match(login, /type="password"/);
  assert.ok(!/fetch\([^)]*login/.test(login), 'login never posts credentials');

  for (const slug of ['privacy', 'contact']) {
    const html = renderSiteHtml(site, slug, 'https://genesis.example');
    assert.ok(html.includes('+234 801 234 5678'), `${slug} shows phone`);
    assert.ok(html.includes('href="tel:+2348012345678"'), `${slug} tel link`);
    assert.ok(html.includes('hello@bloom.co'), `${slug} shows email`);
  }
  assert.match(renderSiteHtml(site, 'privacy', ''), /Privacy Policy/);
  assert.match(renderSiteHtml(site, 'contact', ''), /Demo form/);
});

test('renderSiteHtml: everything user-supplied is escaped', () => {
  const site = generateSite('An ecommerce store selling shoes $50, hats $20 and bags $30', {
    brand: '<script>alert(1)</script>',
    products: [
      { name: '<img src=x onerror=alert(2)>', price: 10, description: '"><svg onload=alert(3)>' },
      { name: 'Normal Hat', price: 20 },
      { name: 'Normal Bag', price: 30 },
    ],
  });
  for (const slug of ALL_PAGES) {
    const html = renderSiteHtml(site, slug, 'https://genesis.example');
    assert.ok(!html.includes('<script>alert(1)</script>'), `${slug}: no raw brand script`);
    assert.ok(!html.includes('<img src=x onerror'), `${slug}: no raw product img`);
    assert.ok(!html.includes('<svg onload'), `${slug}: no raw svg`);
  }
  assert.ok(renderSiteHtml(site, 'home', '').includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('renderSiteHtml: accepts an app wrapper or a plain app object', () => {
  const wrapped = { title: 'Wrapped', slug: 'wrapped', site: generateSite('A portfolio for Ada Lens') };
  const html = renderSiteHtml(wrapped, 'contact', 'https://genesis.example');
  assert.ok(html.includes('href="https://genesis.example/a/wrapped/contact"'));
  assert.ok(html.includes('Ada Lens'));

  const plain = renderSiteHtml({ title: 'My CRM', slug: 'my-crm', prompt: 'A business website with pricing' },
    'home', 'https://genesis.example');
  assert.ok(plain.includes('href="https://genesis.example/a/my-crm/home"'));
  assert.match(plain, /^<!DOCTYPE html>/);
});

test('renderSiteHtml: only Unsplash images are external assets', () => {
  const html = renderSiteHtml(bloom(), 'home', 'https://genesis.example');
  const external = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(external.length > 0);
  for (const url of external) {
    assert.ok(url.startsWith('https://images.unsplash.com/')
      || url.startsWith('https://genesis.example/a/bloom-and-co/'), `unexpected external URL ${url}`);
  }
});

const decodeFavicon = (bm) => decodeURIComponent(bm.favicon.split(',').slice(1).join(','));

test('brandMark: auto-generated initials/style/shape/icon/colors + favicon on every site', () => {
  const site = bloom();
  assert.deepEqual(
    [site.brandMark.initials, site.brandMark.style, site.brandMark.shape, site.brandMark.icon],
    ['BC', 'gradient', 'rounded', '✦']);
  assert.equal(site.brandMark.colors.primary, site.theme.primary);
  assert.equal(site.brandMark.colors.accent, site.theme.accent);
  assert.match(site.brandMark.colors.foreground, /^#[0-9a-f]{6}$/);
  assert.equal(site.brandMark.logoUrl, '');
  assert.equal(site.logoUrl, '');
  assert.ok(site.brandMark.favicon.startsWith('data:image/svg+xml,'));
  const svg = decodeFavicon(site.brandMark);
  assert.match(svg, /<svg[^>]+viewBox="0 0 64 64"/);
  assert.ok(svg.includes('>BC</text>'), 'favicon carries the initials');
  assert.ok(svg.includes(site.theme.primary) && svg.includes('linearGradient'));
  assert.ok(svg.includes('✦'), 'favicon carries the icon');

  // Type-appropriate defaults differ, and single-word brands get one initial.
  const portfolio = generateSite('A portfolio website for Ada Lens, a photographer');
  assert.deepEqual(
    [portfolio.brandMark.initials, portfolio.brandMark.style, portfolio.brandMark.shape],
    ['AL', 'outline', 'square']);
  assert.match(decodeFavicon(portfolio.brandMark), /stroke="#[0-9a-f]{6}"/);
  const saas = generateSite('A SaaS platform called Loopwork for team automation');
  assert.equal(saas.brandMark.initials, 'L');
  // Deterministic: regenerating yields the identical mark (favicon included).
  assert.deepEqual(bloom().brandMark, site.brandMark);
});

test('brandMark: opts override is honoured and sanitised; logoUrl replaces the mark', () => {
  const custom = generateSite('An online store called Kicks selling shoes $50', {
    brandMark: {
      initials: 'xyz!', style: 'outline', shape: 'circle', icon: 'star',
      colors: { primary: '#112233', accent: '#ff8800', foreground: '#fefefe' },
    },
  });
  assert.deepEqual(custom.brandMark, {
    initials: 'XYZ', style: 'outline', shape: 'circle', icon: '★',
    colors: { primary: '#112233', accent: '#ff8800', foreground: '#fefefe' },
    logoUrl: '', favicon: custom.brandMark.favicon,
  });
  assert.match(decodeFavicon(custom.brandMark), /<circle[^>]+stroke="#112233"/);

  const logo = 'https://cdn.example.com/kicks-logo.png';
  const withLogo = generateSite('An online store called Kicks selling shoes $50', { logoUrl: logo });
  assert.equal(withLogo.brandMark.logoUrl, logo);
  assert.equal(withLogo.brandMark.favicon, logo, 'custom logo becomes the favicon');
  assert.equal(withLogo.images.logo, logo);
  const html = renderSiteHtml(withLogo, 'login', 'https://genesis.example');
  assert.equal((html.match(/data-brand-mark/g) || []).length, 3, 'nav + footer + login');
  assert.equal((html.match(new RegExp(`<img src="${logo.replace(/\//g, '\\/')}"`, 'g')) || []).length, 3);
  assert.ok(html.includes(`<link rel="icon" href="${logo}">`));
  assert.ok(html.includes(`<meta property="og:image" content="${logo}">`));
  assert.ok(html.includes('<meta property="og:image:alt" content="Kicks logo">'));
});

test('brandMark: publicSite derives it for legacy sites and strips hostile values', () => {
  const site = bloom();
  const legacy = { ...site }; delete legacy.brandMark; delete legacy.logoUrl;
  const pub = publicSite(legacy);
  assert.equal(pub.brandMark.initials, 'BC', 'legacy site without a mark gets one');
  assert.ok(pub.brandMark.favicon.startsWith('data:image/svg+xml,'));
  assert.ok(Object.isFrozen(pub.brandMark) && Object.isFrozen(pub.brandMark.colors));

  const hostile = publicSite({
    ...site,
    brandMark: {
      initials: '<script>alert(1)</script>', style: 'evil', shape: 'url(x)',
      icon: '<svg onload=alert(2)>',
      colors: { primary: 'red;}</style><script>alert(3)</script>', accent: 'url(evil)' },
      logoUrl: 'javascript:alert(4)',
    },
  });
  assert.equal(hostile.brandMark.initials, 'SCR');
  assert.equal(hostile.brandMark.style, 'gradient', 'unknown style falls back to type default');
  assert.equal(hostile.brandMark.shape, 'rounded');
  assert.equal(hostile.brandMark.icon, '');
  assert.match(hostile.brandMark.colors.primary, /^#[0-9a-f]{6}$/);
  assert.match(hostile.brandMark.colors.accent, /^#[0-9a-f]{6}$/);
  assert.equal(hostile.brandMark.logoUrl, '', 'javascript: logo is dropped');
  const html = renderSiteHtml(hostile, 'home', 'https://genesis.example');
  assert.ok(!html.includes('javascript:') && !html.includes('<svg onload'));

  // Uploaded raster logo (editor FileReader data URI) survives publicSite,
  // becomes the favicon, but never the og:image (scrapers need a real URL).
  const upload = 'data:image/png;base64,iVBORw0KGgo=';
  const uploaded = publicSite({ ...site, brandMark: { ...site.brandMark, logoUrl: upload } });
  assert.equal(uploaded.brandMark.logoUrl, upload);
  assert.equal(uploaded.brandMark.favicon, upload);
  const upHtml = renderSiteHtml(uploaded, 'home', 'https://genesis.example');
  assert.ok(upHtml.includes(`<img src="${upload}"`));
  assert.match(upHtml, /<meta property="og:image" content="https:\/\/images\.unsplash\.com\//);
  // SVG uploads are not accepted as data URIs.
  assert.equal(publicSite({ ...site, logoUrl: 'data:image/svg+xml;base64,PHN2Zz4=' })
    .brandMark.logoUrl, '');
});

test('renderSiteHtml: brand mark in nav/footer/login, favicon + og/twitter meta', () => {
  const site = bloom();
  const home = renderSiteHtml(site, 'home', 'https://genesis.example');
  assert.equal((home.match(/data-brand-mark/g) || []).length, 2, 'nav + footer');
  assert.ok(home.includes('class="brand-mark brand-mark-rounded brand-mark-gradient"'));
  assert.ok(home.includes('<span class="brand-mark-text">BC</span>'));
  assert.ok(home.includes('<span class="brand-mark-icon">✦</span>'));
  assert.ok(home.includes(`--brand-primary:${site.brandMark.colors.primary}`));
  assert.ok(home.includes(`<link rel="icon" href="${site.brandMark.favicon}" type="image/svg+xml">`));
  assert.ok(home.includes(`<link rel="apple-touch-icon" href="${site.brandMark.favicon}">`));
  assert.ok(home.includes('<meta property="og:site_name" content="Bloom &amp; Co">'));
  assert.ok(home.includes(`<meta name="theme-color" content="${site.brandMark.colors.primary}">`));
  assert.match(home, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(home, /<meta name="twitter:image" content="https:\/\/images\.unsplash\.com\//);

  const login = renderSiteHtml(site, 'login', 'https://genesis.example');
  assert.equal((login.match(/data-brand-mark/g) || []).length, 3, 'nav + footer + login form');
  assert.match(login, /<div class="login-brand"><span class="brand-mark [^"]*brand-mark-large"/);
});

test('editor: brand-mark controls with logo URL + upload exist in public/app.js', () => {
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  for (const id of ['bmPreview', 'bmInitials', 'bmStyle', 'bmShape', 'bmIcon',
    'bmPrimary', 'bmAccent', 'bmForeground', 'bmLogoUrl', 'bmLogoUpload', 'bmLogoSave', 'bmLogoStatus']) {
    assert.ok(appJs.includes(id), `editor has #${id}`);
  }
  assert.match(appJs, /accept="image\/png,image\/jpeg,image\/webp,image\/gif"/);
  assert.match(appJs, /Save logo/, 'explicit save-logo button');
  assert.match(appJs, /downscale\(f,512/, 'logo downscaled before save');
  assert.match(appJs, /st\.brandMark=readBrandMark\(\)/, 'save persists the brand mark');
});

test('GENESIS contact email is the temporary Gmail on contact/legal/landing', () => {
  for (const f of ['contact.html','privacy.html','refunds.html','security.html','landing.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
    assert.ok(html.includes('mailto:emmanuelatere44@gmail.com'), f + ' mailto');
  }
});

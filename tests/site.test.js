'use strict';
const test = require('node:test');
const assert = require('node:assert');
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

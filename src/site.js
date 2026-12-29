'use strict';
/**
 * GENESIS site generator — Lovable-quality multi-page sites, deterministically.
 *
 * generateSite(prompt, opts) turns one sentence into a complete site model:
 * type detection (ecommerce / business / portfolio / restaurant / SaaS / …),
 * extraction of brand, phone, email, colours and priced products when the
 * prompt mentions them, connected pages (home/shop/product/pricing/login/
 * privacy/contact — all of them for ecommerce, a relevant subset otherwise),
 * themed sections, and stable Unsplash imagery. No randomness, no clock:
 * the same prompt always produces the same site.
 *
 * renderSiteHtml(app, pageSlug, baseUrl) renders one page as a premium,
 * responsive, standalone HTML document (inline CSS/JS, Unsplash images
 * only). Nav links are `${baseUrl}/a/${slug}/${pageSlug}`. Product cards
 * feed a working cart drawer whose checkout button POSTs to /api/checkout.
 * The login form is explicitly labelled non-functional (demo) and never
 * sends credentials anywhere.
 *
 * publicSite(site) is the sanitising whitelist used before anything is
 * rendered or shared: prompts, history and unknown/secret fields never
 * cross it, colours must be hex, images must be images.unsplash.com, and
 * every string is cleaned (rendering additionally HTML-escapes everything).
 *
 * Every site also carries an auto-generated, editable brandMark
 * ({ initials, style, shape, icon, colors:{primary,accent,foreground},
 * logoUrl, favicon }): derived deterministically from brand/type/theme,
 * overridable via opts.brandMark (or a logoUrl), rendered in the nav,
 * footer and login form, and used for the favicon + social meta. A custom
 * logo may be an https URL or an uploaded raster data URI.
 */

/* --------------------------------------------------------------- utilities */
const cleanText = (value, max = 500) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

function slugify(input, fallback = 'site') {
  const slug = String(input ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 48).replace(/-+$/g, '');
  return slug || fallback;
}
const titleCase = (s) => cleanText(s, 120).replace(/\b\w/g, (c) => c.toUpperCase());
function hashOf(str) { // FNV-1a — stable across runs and machines
  let h = 0x811c9dc5;
  for (const ch of String(str)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
const pick = (arr, seed, offset = 0) => arr[(parseInt(hashOf(seed), 36) + offset) % arr.length];
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
const clone = (o) => JSON.parse(JSON.stringify(o));

/* ------------------------------------------------------------------ colours */
const NAMED_COLOURS = {
  emerald: '#0f766e', teal: '#0f766e', green: '#15803d', sage: '#7d8c74',
  mint: '#34d399', forest: '#14532d', olive: '#65a30d', lime: '#84cc16',
  navy: '#1e3a5f', blue: '#2563eb', sky: '#0284c7', indigo: '#4f46e5',
  violet: '#7c3aed', purple: '#7c3aed', lavender: '#a78bfa', plum: '#6d28d9',
  pink: '#db2777', rose: '#e11d48', blush: '#f9a8d4', coral: '#f97362',
  red: '#dc2626', burgundy: '#7f1d3a', maroon: '#7f1d1d', orange: '#ea580c',
  amber: '#d97706', gold: '#b8860b', golden: '#b8860b', yellow: '#ca8a04',
  brown: '#92400e', terracotta: '#c2410c', rust: '#9a3412', peach: '#fdba74',
  cream: '#f7f1e3', ivory: '#faf6ec', beige: '#e7dcc8', sand: '#e5d5b8',
  black: '#171321', charcoal: '#27272a', ink: '#221c35', slate: '#475569',
  grey: '#6b7280', gray: '#6b7280', silver: '#9ca3af', white: '#ffffff',
  turquoise: '#0e7490', cyan: '#0891b2', magenta: '#c026d3', fuchsia: '#c026d3',
};
const LIGHT_COLOURS = new Set(['cream', 'ivory', 'beige', 'sand', 'white', 'blush', 'peach', 'lavender', 'mint', 'silver']);
const HEX_RE = /^#[0-9a-f]{6}$/i;
const safeColour = (v, fallback) => (HEX_RE.test(String(v || '')) ? String(v).toLowerCase() : fallback);
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function extractColours(prompt, opts) {
  const found = [];
  const push = (hex, name) => {
    const value = safeColour(hex, null);
    if (value && !found.some((c) => c.hex === value)) found.push({ hex: value, name: name || value });
  };
  for (const hex of String(prompt).match(/#[0-9a-f]{6}\b/gi) || []) push(hex);
  const lower = ` ${String(prompt).toLowerCase()} `;
  const named = Object.keys(NAMED_COLOURS)
    .map((name) => ({ name, at: lower.search(new RegExp(`\\b${name}\\b`)) }))
    .filter((c) => c.at >= 0).sort((a, b) => a.at - b.at);
  for (const c of named) push(NAMED_COLOURS[c.name], c.name);
  if (opts.accent) push(opts.accent, 'accent');
  if (opts.primary) push(opts.primary, 'primary');
  if (Array.isArray(opts.colors)) for (const c of opts.colors) push(NAMED_COLOURS[String(c).toLowerCase()] || c, String(c).toLowerCase());
  if (Array.isArray(opts.colours)) for (const c of opts.colours) push(NAMED_COLOURS[String(c).toLowerCase()] || c, String(c).toLowerCase());
  return found;
}
const TYPE_PALETTES = {
  ecommerce: ['#7c3aed', '#db2777'], business: ['#1e3a5f', '#0f766e'],
  portfolio: ['#171321', '#b8860b'], restaurant: ['#9a3412', '#d97706'],
  saas: ['#4f46e5', '#0891b2'], agency: ['#171321', '#f97362'],
  fitness: ['#15803d', '#84cc16'], beauty: ['#db2777', '#a78bfa'],
  realestate: ['#14532d', '#b8860b'], education: ['#2563eb', '#f59e0b'],
  health: ['#0f766e', '#0284c7'], nonprofit: ['#0f766e', '#f59e0b'],
  event: ['#7c3aed', '#f97362'], generic: ['#4f46e5', '#db2777'],
};
function mixHex(a, b, ratio) {
  const ch = (hex, i) => parseInt(hex.slice(i, i + 2), 16);
  const mix = (i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * ratio).toString(16).padStart(2, '0');
  return `#${mix(1)}${mix(3)}${mix(5)}`;
}
function buildTheme(type, colours, prompt, opts) {
  const [defPrimary, defAccent] = TYPE_PALETTES[type] || TYPE_PALETTES.generic;
  const darkWords = /\b(dark|black|charcoal|midnight|noir)\b/i.test(prompt);
  const light = colours.find((c) => LIGHT_COLOURS.has(c.name));
  const saturated = colours.filter((c) => !LIGHT_COLOURS.has(c.name));
  const primary = safeColour(opts.primary, null) || (saturated[0] && saturated[0].hex) || defPrimary;
  const accent = safeColour(opts.accent, null)
    || (saturated.find((c) => c.hex !== primary) || {}).hex
    || (saturated.length ? mixHex(primary, luminance(primary) < 0.2 ? '#ffffff' : '#000000', 0.32) : defAccent);
  const dark = Boolean(opts.dark) || darkWords || (opts.theme === 'dark');
  const background = dark ? '#12101c' : (light ? light.hex : '#faf8f4');
  const surface = dark ? '#1d1a2e' : '#ffffff';
  const ink = luminance(background) < 0.35 ? '#f5f2ff' : '#1d1930';
  const muted = luminance(background) < 0.35 ? '#b6b0cc' : '#655f7a';
  const names = colours.map((c) => c.name).filter((n) => !n.startsWith('#'));
  return {
    name: cleanText(opts.themeName || (names.length ? names.join(' & ') : `${type} signature`), 60),
    mode: dark ? 'dark' : 'light',
    primary, accent, background, surface, ink, muted,
    gradient: [primary, accent],
    radius: '20px',
    font: 'ui-sans-system, system-ui, -apple-system, "Segoe UI", sans-serif',
    displayFont: 'Georgia, "Times New Roman", serif',
  };
}

/* --------------------------------------------------------------- brand mark */
const BRAND_MARK_STYLES = ['gradient', 'solid', 'outline', 'soft'];
const BRAND_MARK_SHAPES = ['rounded', 'circle', 'square', 'pill', 'diamond'];
const BRAND_MARK_ICONS = ['', '✦', '◆', '●', '▲', '✿', '⚡', '★', '♥'];
const BRAND_MARK_ICON_ALIASES = {
  sparkle: '✦', star: '★', diamond: '◆', circle: '●', dot: '●',
  triangle: '▲', flower: '✿', bolt: '⚡', lightning: '⚡', heart: '♥', none: '',
};
// [style, shape, icon] auto-picked per site type — deterministic, no clock.
const BRAND_MARK_DEFAULTS = {
  ecommerce: ['gradient', 'rounded', '✦'], business: ['solid', 'rounded', '◆'],
  portfolio: ['outline', 'square', '◆'], restaurant: ['soft', 'circle', '✿'],
  saas: ['gradient', 'rounded', '⚡'], agency: ['solid', 'diamond', '◆'],
  fitness: ['solid', 'diamond', '▲'], beauty: ['soft', 'circle', '✿'],
  realestate: ['solid', 'square', '▲'], education: ['gradient', 'circle', '★'],
  health: ['soft', 'rounded', '♥'], nonprofit: ['soft', 'circle', '♥'],
  event: ['gradient', 'pill', '✦'], generic: ['gradient', 'rounded', '✦'],
};
function deriveInitials(brand) {
  const stop = new Set(['and', 'the', 'of', 'for', '&']);
  const words = cleanText(brand, 80).split(/[^A-Za-z0-9&]+/)
    .filter((w) => w && !stop.has(w.toLowerCase()));
  if (!words.length) return 'S';
  return words.slice(0, 2).map((w) => w[0].toUpperCase()).join('');
}
function safeLogoUrl(value) {
  const url = String(value || '').trim();
  // Uploaded logo (editor FileReader pattern): raster data URIs only, capped.
  if (url.length <= 2000000
    && /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(url)) return url;
  if (url.length <= 2048 && /^https:\/\/[^\s"'<>\\]+$/i.test(url)) {
    try { if (new URL(url).hostname) return url; } catch { /* fall through */ }
  }
  return '';
}
function brandMarkSvg(mark) {
  const { primary, accent, foreground } = mark.colors;
  const fill = mark.style === 'gradient' ? 'url(#g)'
    : mark.style === 'soft' ? mixHex(primary, '#ffffff', 0.82)
      : mark.style === 'outline' ? 'none' : primary;
  const stroke = mark.style === 'outline' ? ` stroke="${primary}" stroke-width="4"` : '';
  const shape = {
    rounded: `<rect x="2" y="2" width="60" height="60" rx="16" fill="${fill}"${stroke}/>`,
    circle: `<circle cx="32" cy="32" r="30" fill="${fill}"${stroke}/>`,
    square: `<rect x="2" y="2" width="60" height="60" rx="6" fill="${fill}"${stroke}/>`,
    pill: `<rect x="2" y="12" width="60" height="40" rx="20" fill="${fill}"${stroke}/>`,
    diamond: `<polygon points="32,2 62,32 32,62 2,32" fill="${fill}"${stroke}/>`,
  }[mark.shape] || '';
  const textFill = (mark.style === 'outline' || mark.style === 'soft') ? primary : foreground;
  const fontSize = mark.initials.length >= 3 ? 19 : mark.initials.length === 2 ? 25 : 31;
  const font = mark.style === 'outline' ? 'Georgia,serif' : 'system-ui,sans-serif';
  const icon = mark.icon
    ? `<circle cx="51" cy="13" r="10" fill="${accent}"/><text x="51" y="17" font-size="11" fill="#ffffff" text-anchor="middle">${escapeHtml(mark.icon)}</text>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`
    + (mark.style === 'gradient'
      ? `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${primary}"/><stop offset="1" stop-color="${accent}"/></linearGradient></defs>`
      : '')
    + shape
    + `<text x="32" y="${32 + fontSize * 0.36}" font-size="${fontSize}" font-family="${font}" font-weight="700" fill="${textFill}" text-anchor="middle">${escapeHtml(mark.initials)}</text>`
    + icon + '</svg>';
}
const brandMarkFaviconDataUri = (mark) => `data:image/svg+xml,${encodeURIComponent(brandMarkSvg(mark))}`;
/**
 * Normalise (or auto-generate) a brandMark. Any partial/hostile input is
 * whitelisted: unknown style/shape/icon fall back to the type default,
 * colours must be hex, initials are 1–3 alphanumerics, logoUrl must be
 * https or an uploaded raster data URI.
 */
function normaliseBrandMark(rawInput, ctx = {}) {
  const raw = typeof rawInput === 'string' ? { initials: rawInput }
    : (rawInput && typeof rawInput === 'object' ? rawInput : {});
  const theme = ctx.theme && typeof ctx.theme === 'object' ? ctx.theme : {};
  const [defStyle, defShape, defIcon] = BRAND_MARK_DEFAULTS[ctx.type] || BRAND_MARK_DEFAULTS.generic;
  const colours = (raw.colors && typeof raw.colors === 'object' ? raw.colors : null)
    || (raw.colours && typeof raw.colours === 'object' ? raw.colours : {});
  const primary = safeColour(colours.primary || raw.primary, safeColour(theme.primary, '#4f46e5'));
  const accent = safeColour(colours.accent || raw.accent, safeColour(theme.accent, primary));
  const foreground = safeColour(colours.foreground || colours.text || raw.foreground,
    luminance(primary) < 0.35 ? '#ffffff' : '#1d1930');
  const iconRaw = raw.icon === undefined ? defIcon : String(raw.icon);
  const mark = {
    initials: String(raw.initials || '').replace(/[^A-Za-z0-9&]/g, '').slice(0, 3).toUpperCase()
      || deriveInitials(ctx.brand),
    style: BRAND_MARK_STYLES.includes(raw.style) ? raw.style : defStyle,
    shape: BRAND_MARK_SHAPES.includes(raw.shape) ? raw.shape : defShape,
    icon: BRAND_MARK_ICONS.includes(iconRaw) ? iconRaw
      : (BRAND_MARK_ICON_ALIASES[iconRaw.toLowerCase()] ?? ''),
    colors: { primary, accent, foreground },
    logoUrl: safeLogoUrl(raw.logoUrl || raw.imageUrl || raw.logo || raw.image || ctx.logoUrl),
  };
  mark.favicon = mark.logoUrl || brandMarkFaviconDataUri(mark);
  return mark;
}

/* ------------------------------------------------------------------- images */
const img = (id, w = 1200) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${w}&q=80`;
const IMAGES = {
  store: 'photo-1441986300917-64674bd600d8', fashion: 'photo-1483985988355-763728e1935b',
  rack: 'photo-1445205170230-053b83016050', watch: 'photo-1523275335684-37898b6baf30',
  headphones: 'photo-1505740420928-5e560c06d30e', shoe: 'photo-1542291026-7eec264c27ff',
  sneaker: 'photo-1560343090-f0409e92791a', camera: 'photo-1526170375885-4d8ecf77b99f',
  perfume: 'photo-1541643600914-78b084683601', skincare: 'photo-1556228720-195a672e8a03',
  serum: 'photo-1620916566398-39f1143ab7be', cosmetics: 'photo-1512496015851-a90fb38ba796',
  makeup: 'photo-1596462502278-27bfdc403348', bag: 'photo-1584917865442-de89df76afd3',
  handbag: 'photo-1548036328-c9fa89d128fa', ring: 'photo-1515562141207-7a88fb7ce338',
  tshirt: 'photo-1521572163474-6864f9cf17ab', jeans: 'photo-1542272604-787c3835535d',
  jacket: 'photo-1551028719-00167b16eac5', candleHome: 'photo-1586023492125-27b2c045efd7',
  interior: 'photo-1493663284031-b7e3aefcae8e', interiorDark: 'photo-1583847268964-b28dc8f51f92',
  food: 'photo-1504674900247-0877df9cc836', restaurant: 'photo-1517248135467-4c7edcad34c4',
  fineDining: 'photo-1414235077428-338989a2e8c0', pizza: 'photo-1565299624946-b28f40a0ae38',
  burger: 'photo-1568901346375-23c9450c58cd', salad: 'photo-1546069901-ba9599a7e63c',
  coffee: 'photo-1509042239860-f550ce710b93', coffeeCup: 'photo-1495474472287-4d71bcdd2085',
  dessert: 'photo-1558961363-fa8fdf82db35', bread: 'photo-1509440159596-0249088772ff',
  fitness: 'photo-1571019613454-1cb2f99b2d8b', gym: 'photo-1534438327276-14e5300c3a48',
  weights: 'photo-1517836357463-d25dfeac3438', yoga: 'photo-1544367567-0f2fcb009e0b',
  salon: 'photo-1560066984-138dadb4c035', beauty: 'photo-1522337660859-02fbefca4702',
  laptop: 'photo-1467232004584-a241de8bcf5d', desk: 'photo-1499951360447-b19be8fe80f5',
  analytics: 'photo-1460925895917-afdab827c52f', dashboard: 'photo-1551288049-bebda4e38f71',
  office: 'photo-1497366216548-37526070297c', building: 'photo-1486406146926-c627a92ad1ab',
  house: 'photo-1568605114967-8130f3a36994', modernHouse: 'photo-1600585154340-6161a56a0cda',
  medical: 'photo-1576091160399-112ba8d25d1d', doctor: 'photo-1579684385127-1ef15d508118',
  education: 'photo-1503676260728-1c00da094a0b', learning: 'photo-1522202176988-66273c2fd55f',
  event: 'photo-1492684223066-81342ee5ff30', conference: 'photo-1475721027785-f74eccf877e2',
  checkout: 'photo-1556742049-0cfed4f6a45d', gadgets: 'photo-1550009158-9ebf69173e03',
  phone: 'photo-1511707171634-5f897ff02aa9', circuit: 'photo-1518770660439-4636190af475',
  team: 'photo-1522071820081-009f0129c71c', meeting: 'photo-1552664730-d307ca884978',
};
const PRODUCT_IMAGE_RULES = [
  [/shoe|sneaker|trainer|boot|heel/i, IMAGES.shoe], [/watch/i, IMAGES.watch],
  [/headphone|earbud|speaker/i, IMAGES.headphones], [/camera|lens/i, IMAGES.camera],
  [/perfume|fragrance|cologne/i, IMAGES.perfume], [/serum|oil|moistur|cream|skincare|glow/i, IMAGES.serum],
  [/lipstick|makeup|cosmetic|mascara|foundation/i, IMAGES.makeup],
  [/bag|tote|purse|backpack/i, IMAGES.bag], [/ring|necklace|jewel|earring|bracelet/i, IMAGES.ring],
  [/shirt|tee|top|dress|skirt|hoodie|sweater/i, IMAGES.tshirt], [/jean|trouser|pant/i, IMAGES.jeans],
  [/jacket|coat/i, IMAGES.jacket], [/candle|mug|cup|vase|lamp|chair|sofa|home|decor/i, IMAGES.candleHome],
  [/coffee|espresso|latte/i, IMAGES.coffee], [/cake|pastry|dessert|cookie|brownie/i, IMAGES.dessert],
  [/bread|sourdough|croissant/i, IMAGES.bread], [/pizza/i, IMAGES.pizza],
  [/burger|sandwich/i, IMAGES.burger], [/salad|bowl|meal/i, IMAGES.salad],
  [/phone|tablet|laptop|gadget|device/i, IMAGES.gadgets],
  [/yoga|mat|dumbbell|fitness|workout/i, IMAGES.fitness],
];
function imageForProduct(name, fallbackIds, seed) {
  for (const [re, id] of PRODUCT_IMAGE_RULES) if (re.test(name)) return img(id, 900);
  return img(pick(fallbackIds, `${seed}:${name}`), 900);
}
function safeImageUrl(value, fallback) {
  const url = String(value || '').trim();
  return /^https:\/\/images\.unsplash\.com\/photo-[a-z0-9-]+(\?[a-z0-9=&%_-]*)?$/i.test(url)
    ? url : fallback;
}

/* ------------------------------------------------------------------- money */
const CURRENCIES = {
  USD: '$', GBP: '£', EUR: '€', NGN: '₦', KES: 'KSh ', GHS: 'GH₵', ZAR: 'R',
  CAD: '$', AUD: '$', INR: '₹', JPY: '¥',
};
const SYMBOL_TO_CURRENCY = { $: 'USD', '£': 'GBP', '€': 'EUR', '₦': 'NGN', '₹': 'INR', '¥': 'JPY' };
function formatMoney(amount, currency = 'USD') {
  const n = Number.isFinite(+amount) ? Math.max(0, +amount) : 0;
  const symbol = CURRENCIES[currency] || `${currency} `;
  const body = n.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2,
  });
  return `${symbol}${body}`;
}
function scalePrice(usd, currency) {
  // Local purchasing-power scale for seeded prices (not FX rates).
  const rates = { NGN: 300, KES: 45, GHS: 5, ZAR: 8, INR: 30, JPY: 150, GBP: 0.8, EUR: 0.92, CAD: 1.36, AUD: 1.5 };
  const raw = usd * (rates[currency] || 1);
  return currency === 'NGN' ? Math.round(raw / 100) * 100 : Math.round(raw * 100) / 100;
}

/* -------------------------------------------------------------- extraction */
function extractEmail(prompt, opts) {
  const candidate = cleanText(opts.email || (String(prompt).match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [''])[0], 120).toLowerCase();
  return /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(candidate) ? candidate : '';
}
function extractPhone(prompt, opts) {
  if (opts.phone) {
    const p = cleanText(opts.phone, 32);
    const digits = p.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) return p;
  }
  const text = String(prompt).replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ');
  const matches = text.match(/(?:\+\d{1,3}[\s().-]*)?(?:\(?\d{3,4}\)?[\s.-]*){2,4}\d{3,4}/g) || [];
  for (const raw of matches) {
    const phone = raw.trim().replace(/\s+/g, ' ');
    const digits = phone.replace(/\D/g, '');
    // Reject prices / years / short fragments masquerading as numbers.
    if (digits.length >= 7 && digits.length <= 15 && !/^\d{4}$/.test(digits)) return phone;
  }
  return '';
}
const BRAND_STOP = /\s+(?:website|site|store|shop|online store|ecommerce|e-commerce|landing page|web ?site|app|platform|for|selling|that|which|with|in|based)\b.*$/i;
function tidyBrand(raw) {
  let brand = cleanText(raw, 60)
    .replace(/^(?:the|a|an|my|our)\s+/i, '')
    .replace(BRAND_STOP, '')
    .replace(/[.,;:!?]+$/, '')
    .trim();
  brand = brand.split(/\s+/).slice(0, 5).join(' ');
  if (!brand || /^(website|site|store|shop|business|company|portfolio|app|platform|page)$/i.test(brand)) return '';
  if (/^(build|create|make|design|i|we|please)\b/i.test(brand)) return '';
  return brand;
}
function extractBrand(prompt, opts, type) {
  const fromOpts = tidyBrand(opts.brand || opts.name || opts.title || '');
  if (fromOpts) return fromOpts;
  const text = String(prompt);
  const patterns = [
    /(?:called|named|brand(?:ed)?(?:\s+is)?|business name is|shop name is|store name is)\s+["“']?([A-Z0-9][\w&'’.-]*(?:\s+(?:&|and|[A-Z0-9][\w&'’.-]*)){0,4})/,
    /(?:website|site|store|shop|portfolio|landing page|platform|app)\s+for\s+["“']?([A-Z][\w&'’.-]*(?:\s+(?:&|and|[A-Z][\w&'’.-]*)){0,4})/,
    /["“]([A-Z][^"”]{1,40})["”]/,
    /^([A-Z][\w&'’.-]*(?:\s+(?:&|and|[A-Z][\w&'’.-]*)){0,3})\s+(?:is|—|-)\s+(?:a|an|the)\b/,
    /\bfor\s+([A-Z][\w&'’.-]*(?:\s+(?:&|and|[A-Z][\w&'’.-]*)){0,3})(?:,|\.|$|\s+(?:selling|based|in)\b)/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) { const brand = tidyBrand(m[1]); if (brand) return brand; }
  }
  const fallbacks = {
    ecommerce: ['North & Co', 'Atelier Lane', 'Kindred Goods', 'Maison Market'],
    portfolio: ['Studio North', 'Atelier One', 'The Portfolio'], restaurant: ['Ember & Oak', 'The Daily Table', 'Saffron House'],
    saas: ['Northstar', 'Loopwork', 'Clearstack'], fitness: ['Pulse Studio', 'Forge Fitness', 'Form & Flow'],
    beauty: ['Lumière Studio', 'Glow Atelier', 'Velvet Beauty'], agency: ['Northlight Studio', 'Bold & Co'],
    realestate: ['Keystone Homes', 'Harbour Properties'], education: ['Brightpath Academy', 'Learnwell'],
    health: ['Carepoint Clinic', 'Wellnest Health'], nonprofit: ['Hope Collective', 'Bright Futures'],
    event: ['Gather Events', 'Golden Hour Events'], business: ['North & Co', 'Summit Group', 'Brightline'],
    generic: ['North & Co', 'Atelier Lane', 'Brightline'],
  };
  return pick(fallbacks[type] || fallbacks.generic, prompt);
}
function extractLocation(prompt, opts) {
  if (opts.location) return cleanText(opts.location, 80);
  const m = String(prompt).match(/\b(?:based in|located in|in)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)(?:,|\.|$|\s+(?:selling|with|for|and)\b)/);
  return m && !/^(The|This|Our|Your)$/.test(m[1]) ? m[1] : '';
}

/* ------------------------------------------------------------ type detection */
const TYPE_RULES = [
  ['ecommerce', 10, /\b(e-?commerce|online (store|shop|boutique)|storefront|checkout|shopping cart|add to cart|sell online|selling online)\b/i],
  ['ecommerce', 6, /\b(shop|store|boutique)\b[^.]{0,60}\b(sell|selling|products?|checkout|order)\b/i],
  ['ecommerce', 5, /\b(sell|selling)\b[^.]{0,80}[$£€₦]/i],
  ['portfolio', 9, /\b(portfolio|photographer|photography|resume|cv site|personal (site|website|brand)|freelance designer|illustrator|artist)\b/i],
  ['saas', 9, /\b(saas|software platform|web app|dashboard (app|platform)|subscription software|api platform|ai tool|automation platform)\b/i],
  ['restaurant', 9, /\b(restaurant|cafe|café|bakery|bistro|food truck|catering|menu|coffee shop|pizzeria|kitchen)\b/i],
  ['fitness', 9, /\b(gym|fitness|yoga|pilates|personal trainer|workout|CrossFit)\b/i],
  ['beauty', 8, /\b(salon|barber|spa|beauty studio|nail studio|makeup artist|skincare clinic)\b/i],
  ['realestate', 9, /\b(real estate|estate agent|properties|property listings|homes for sale|realtor)\b/i],
  ['education', 8, /\b(school|academy|courses?|tutoring|e-?learning|training (centre|center)|bootcamp)\b/i],
  ['health', 8, /\b(clinic|dental|dentist|therapy|therapist|medical|healthcare|pharmacy|doctor)\b/i],
  ['nonprofit', 8, /\b(nonprofit|non-profit|charity|foundation|ngo|donations?|fundrais)/i],
  ['event', 8, /\b(event (planning|planner)|wedding planner|conference|festival|party planning)\b/i],
  ['agency', 8, /\b(agency|marketing studio|design studio|consulting firm|consultancy|creative studio)\b/i],
  ['business', 5, /\b(business|company|services|consulting|law firm|accounting|construction|cleaning|plumbing|logistics)\b/i],
  ['ecommerce', 3, /\b(shop|store|products?|boutique|merch)\b/i],
];
const TYPE_LABELS = {
  ecommerce: 'Online store', business: 'Business', portfolio: 'Portfolio',
  restaurant: 'Restaurant', saas: 'SaaS platform', agency: 'Agency',
  fitness: 'Fitness studio', beauty: 'Beauty studio', realestate: 'Real estate',
  education: 'Education', health: 'Health & care', nonprofit: 'Nonprofit',
  event: 'Events', generic: 'Website',
};
function detectType(prompt, opts) {
  const wanted = slugify(opts.type || opts.kind || '', '');
  if (wanted && TYPE_LABELS[wanted]) return wanted;
  const scores = new Map();
  for (const [type, weight, re] of TYPE_RULES) {
    if (re.test(prompt)) scores.set(type, (scores.get(type) || 0) + weight);
  }
  let best = 'generic'; let bestScore = 0;
  for (const [type, score] of scores) if (score > bestScore) { best = type; bestScore = score; }
  return best;
}
function detectNiche(prompt) {
  const rules = [
    ['fashion', /\b(fashion|clothing|clothes|apparel|dress|shoes|sneakers|streetwear|boutique)\b/i],
    ['beauty', /\b(beauty|skincare|makeup|cosmetics|perfume|fragrance|glow|serum)\b/i],
    ['food', /\b(food|bakery|cake|coffee|restaurant|cafe|snacks|meals|kitchen)\b/i],
    ['home', /\b(home|furniture|decor|candle|interior|living|kitchenware)\b/i],
    ['tech', /\b(tech|gadget|phone|laptop|electronics|device|software)\b/i],
    ['jewellery', /\b(jewel|jewellery|jewelry|ring|necklace|gold|diamond)\b/i],
    ['fitness', /\b(fitness|gym|yoga|workout|sport)\b/i],
  ];
  for (const [niche, re] of rules) if (re.test(prompt)) return niche;
  return 'general';
}

/* ------------------------------------------------------------------ catalog */
const CATALOGS = {
  fashion: [
    ['Essential White Tee', 32, 'Heavyweight organic cotton with a clean, boxy fit.', IMAGES.tshirt, 'Bestseller', 'Apparel'],
    ['Sculpt Denim Jean', 68, 'Rigid denim, tapered leg, made to break in beautifully.', IMAGES.jeans, 'New', 'Denim'],
    ['Moto Leather Jacket', 189, 'Full-grain leather with matte hardware and quilted lining.', IMAGES.jacket, 'Limited', 'Outerwear'],
    ['Everyday Tote', 54, 'Structured carry-all that fits a 14-inch laptop.', IMAGES.bag, 'Bestseller', 'Bags'],
    ['Court Sneaker', 94, 'Cushioned sole and minimalist profile for every day.', IMAGES.sneaker, '', 'Footwear'],
    ['Heritage Watch', 149, 'Sapphire glass, brushed steel, quiet confidence.', IMAGES.watch, 'Icon', 'Accessories'],
  ],
  beauty: [
    ['Radiance Serum', 42, 'Vitamin-C brightening serum for a lit-from-within glow.', IMAGES.serum, 'Bestseller', 'Skincare'],
    ['Velvet Matte Lipstick', 24, 'Weightless colour that stays put without drying.', IMAGES.makeup, 'New', 'Makeup'],
    ['Botanical Face Oil', 38, 'Cold-pressed oils that seal in moisture overnight.', IMAGES.skincare, '', 'Skincare'],
    ['Signature Eau de Parfum', 86, 'Warm amber, citrus peel and a whisper of vanilla.', IMAGES.perfume, 'Icon', 'Fragrance'],
    ['Glow Essentials Set', 64, 'The three-step ritual: cleanse, treat, illuminate.', IMAGES.cosmetics, 'Set', 'Sets'],
    ['Silk Finish Foundation', 34, 'Buildable coverage with a real-skin finish.', IMAGES.beauty, '', 'Makeup'],
  ],
  food: [
    ['Signature Sourdough', 12, 'Slow-fermented for 24 hours, baked at dawn.', IMAGES.bread, 'Daily', 'Bakery'],
    ['Celebration Cake', 48, 'Three layers, your message, zero shortcuts.', IMAGES.dessert, 'Made to order', 'Cakes'],
    ['House Espresso Beans 250g', 18, 'Single-origin, roasted in small weekly batches.', IMAGES.coffee, 'Bestseller', 'Coffee'],
    ['Seasonal Grain Bowl', 16, 'Roasted vegetables, herbed grains, tahini drizzle.', IMAGES.salad, 'Fresh', 'Kitchen'],
    ['Wood-Fired Margherita', 19, 'San Marzano tomatoes, fior di latte, basil.', IMAGES.pizza, '', 'Kitchen'],
    ['Smash Burger', 17, 'Double smashed patties, secret sauce, brioche bun.', IMAGES.burger, 'Popular', 'Kitchen'],
  ],
  home: [
    ['Sculpt Lounge Chair', 349, 'Steam-bent oak and bouclé upholstery.', IMAGES.candleHome, 'Icon', 'Furniture'],
    ['Amber Table Lamp', 129, 'Hand-blown glass with a warm, dimmable glow.', IMAGES.interior, 'New', 'Lighting'],
    ['Stoneware Dinner Set', 96, 'Twelve pieces, reactive glaze, dishwasher safe.', IMAGES.interiorDark, '', 'Tableware'],
    ['Linen Throw', 58, 'Stonewashed European linen in natural tones.', IMAGES.rack, 'Bestseller', 'Textiles'],
    ['Noir Candle No. 4', 36, 'Smoked cedar, fig and black pepper. 60-hour burn.', IMAGES.candleHome, '', 'Fragrance'],
    ['Gallery Wall Frame Set', 74, 'Six solid-oak frames with museum glass.', IMAGES.interior, 'Set', 'Decor'],
  ],
  tech: [
    ['Aurora Wireless Headphones', 199, 'Adaptive noise cancelling, 40-hour battery.', IMAGES.headphones, 'Bestseller', 'Audio'],
    ['Nova Smartphone', 749, 'Pro camera system and an all-day battery.', IMAGES.phone, 'New', 'Phones'],
    ['Studio Laptop 14"', 1299, 'Feather-light aluminium, creator-grade display.', IMAGES.laptop, 'Pro', 'Computers'],
    ['Optic Mirrorless Camera', 899, '24MP sensor, in-body stabilisation, 4K video.', IMAGES.camera, '', 'Cameras'],
    ['Pulse Smart Watch', 249, 'Health, sleep and training insights on your wrist.', IMAGES.watch, '', 'Wearables'],
    ['Creator Gadget Kit', 159, 'Lights, mounts and audio for content anywhere.', IMAGES.gadgets, 'Set', 'Accessories'],
  ],
  jewellery: [
    ['Solitaire Ring', 890, 'Hand-set stone on a recycled-gold band.', IMAGES.ring, 'Icon', 'Rings'],
    ['Heritage Watch', 640, 'Sapphire glass and a hand-finished movement.', IMAGES.watch, '', 'Watches'],
    ['Everyday Gold Hoops', 180, 'Lightweight 14k hoops you will never take off.', IMAGES.ring, 'Bestseller', 'Earrings'],
    ['Structured Evening Bag', 420, 'Italian leather with brushed-gold hardware.', IMAGES.handbag, 'Limited', 'Bags'],
    ['Signature Pendant', 260, 'A single drop of light on a fine chain.', IMAGES.ring, 'New', 'Necklaces'],
    ['Atelier Gift Set', 320, 'Ring, pendant and care kit in a keepsake box.', IMAGES.perfume, 'Set', 'Gifting'],
  ],
  fitness: [
    ['All-Access Membership', 49, 'Every class, every location, cancel anytime.', IMAGES.gym, 'Popular', 'Membership'],
    ['Personal Training x4', 160, 'Four 1:1 sessions with a tailored programme.', IMAGES.weights, '', 'Coaching'],
    ['Yoga & Mobility Pass', 29, 'Unlimited flow, yin and mobility classes.', IMAGES.yoga, 'New', 'Classes'],
    ['Strength Starter Kit', 79, 'Bands, grips and a training journal.', IMAGES.fitness, 'Set', 'Gear'],
    ['Nutrition Coaching', 89, 'Monthly plans and weekly check-ins.', IMAGES.salad, '', 'Coaching'],
    ['Day Pass', 15, 'Full access for one day. Bring a friend free.', IMAGES.gym, '', 'Membership'],
  ],
  general: [
    ['Signature Edition', 79, 'Our flagship piece, finished by hand.', IMAGES.store, 'Bestseller', 'Signature'],
    ['Everyday Essential', 39, 'The one customers reorder again and again.', IMAGES.fashion, '', 'Essentials'],
    ['Limited Release', 119, 'Small-batch run — when it is gone, it is gone.', IMAGES.rack, 'Limited', 'Limited'],
    ['Gift Set', 64, 'Beautifully boxed and ready to give.', IMAGES.checkout, 'Set', 'Gifting'],
    ['Studio Favourite', 54, 'Picked by the team, loved by regulars.', IMAGES.interior, '', 'Favourites'],
    ['Heritage Classic', 94, 'The original design, refined over years.', IMAGES.watch, 'Icon', 'Classics'],
  ],
};
const SERVICE_CATALOGS = {
  portfolio: [
    ['Signature Session', 350, 'A half-day shoot with 40 edited images.', IMAGES.camera, 'Popular', 'Photography'],
    ['Brand Story Package', 900, 'A full day of content for your launch.', IMAGES.laptop, '', 'Branding'],
    ['Wedding Collection', 2400, 'Full-day coverage and a fine-art album.', IMAGES.event, 'Premium', 'Weddings'],
    ['Editorial Day Rate', 1200, 'Campaign and magazine commissions.', IMAGES.fashion, '', 'Editorial'],
  ],
  business: [
    ['Intro Consultation', 49, 'A focused 30-minute call to map your goals.', IMAGES.meeting, 'Free', 'Consulting'],
    ['Essential Package', 499, 'Everything a growing business needs to start.', IMAGES.office, 'Popular', 'Packages'],
    ['Growth Package', 999, 'Strategy, delivery and monthly optimisation.', IMAGES.analytics, '', 'Packages'],
    ['Premium Partnership', 1999, 'A dedicated team on retainer.', IMAGES.building, 'Premium', 'Retainer'],
  ],
  saas: [
    ['Starter', 19, 'For small teams getting organised.', IMAGES.dashboard, '', 'Plans'],
    ['Growth', 49, 'Automation and insights for scaling teams.', IMAGES.analytics, 'Popular', 'Plans'],
    ['Scale', 99, 'Advanced controls, SSO and priority support.', IMAGES.circuit, '', 'Plans'],
    ['Enterprise', 249, 'Custom limits and a dedicated success manager.', IMAGES.office, 'Premium', 'Plans'],
  ],
};
const HERO_IMAGES = {
  ecommerce: [IMAGES.fashion, IMAGES.store, IMAGES.rack], business: [IMAGES.office, IMAGES.meeting, IMAGES.building],
  portfolio: [IMAGES.camera, IMAGES.laptop, IMAGES.fashion], restaurant: [IMAGES.restaurant, IMAGES.fineDining, IMAGES.food],
  saas: [IMAGES.dashboard, IMAGES.analytics, IMAGES.desk], agency: [IMAGES.team, IMAGES.office, IMAGES.meeting],
  fitness: [IMAGES.gym, IMAGES.fitness, IMAGES.weights], beauty: [IMAGES.beauty, IMAGES.salon, IMAGES.cosmetics],
  realestate: [IMAGES.modernHouse, IMAGES.house, IMAGES.interior], education: [IMAGES.learning, IMAGES.education, IMAGES.desk],
  health: [IMAGES.doctor, IMAGES.medical, IMAGES.office], nonprofit: [IMAGES.team, IMAGES.event, IMAGES.learning],
  event: [IMAGES.event, IMAGES.conference, IMAGES.fineDining], generic: [IMAGES.office, IMAGES.desk, IMAGES.store],
};

/* ------------------------------------------------------- product extraction */
const PRICE_RE = /(?:([$£€₦₹¥])\s?(\d[\d,]*(?:\.\d{1,2})?)|(\b(?:USD|GBP|EUR|NGN|KES|GHS|ZAR|CAD|AUD|INR|JPY))\s?(\d[\d,]*(?:\.\d{1,2})?)|(\d[\d,]*(?:\.\d{1,2})?)\s?(USD|GBP|EUR|NGN|KES|GHS|ZAR|CAD|AUD|INR|JPY)\b)/g;
function tidyProductName(raw) {
  let name = cleanText(raw, 80)
    .replace(/^.*\b(?:called|platform|website|store|shop|app|site)\b[^,;:]*?\bwith\s+(?=[A-Z])/, '')
    .replace(/^(?:please\s+)?(?:build|create|make|design|i want|i need|we want|give me)\b[^,;:]*?\b(?:selling|sell|products?(?:\s+include)?|items?(?:\s+include)?|menu(?:\s+includes?)?|services?(?:\s+include)?|offering|offers?)\b/i, '')
    .replace(/^.*\b(?:selling|products?(?:\s+include)?|items?(?:\s+include)?|menu(?:\s+includes?)?|services?(?:\s+include)?|offering)\s*:?\s*/i, '')
    .replace(/^(?:and|with|plus|also|the|a|an|our|my)\s+/i, '')
    .replace(/\s+(?:for|at|priced at|only|from|-+|—|:)$/i, '')
    .replace(/^(?:for|at|only|from)\s+/i, '')
    .trim();
  // Keep the meaningful tail of a long clause ("handmade soy candles").
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length > 6) name = words.slice(-6).join(' ');
  if (!name || name.length < 2 || /^(website|store|shop|site|page|month|year|plan|pricing)$/i.test(name)) return '';
  if (/\b(website|ecommerce|online store|landing page)\b/i.test(name) && words.length > 3) return '';
  return titleCase(name.replace(/\b\w+@\S+/g, '').trim());
}
function extractPricedItems(prompt) {
  const text = String(prompt)
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ')
    .replace(/#[0-9a-f]{6}\b/gi, ' ');
  const items = []; const plans = [];
  let lastEnd = 0;
  for (const m of text.matchAll(PRICE_RE)) {
    const amount = parseFloat(String(m[2] || m[4] || m[5]).replace(/,/g, ''));
    const currency = SYMBOL_TO_CURRENCY[m[1]] || m[3] || m[6] || 'USD';
    const before = text.slice(lastEnd, m.index);
    const segment = before.split(/[,;•\n|]|\band\b/i).pop() || '';
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 24);
    const name = tidyProductName(segment);
    lastEnd = m.index + m[0].length;
    if (!name || !Number.isFinite(amount) || amount <= 0 || amount > 10000000) continue;
    const per = /^\s*(?:\/\s*(?:mo|month)|per month|monthly)\b/i.test(after) ? '/month'
      : /^\s*(?:\/\s*(?:yr|year)|per year|yearly|annually)\b/i.test(after) ? '/year' : '';
    if (per || /\b(plan|tier|subscription|membership)\b/i.test(segment)) {
      plans.push({ name: name.replace(/\s+(Plan|Tier|Subscription)$/i, ''), price: amount, currency, period: per || '/month' });
    } else {
      items.push({ name, price: amount, currency });
    }
  }
  const dedupe = (list) => [...new Map(list.map((i) => [slugify(i.name), i])).values()];
  return { items: dedupe(items).slice(0, 12), plans: dedupe(plans).slice(0, 6) };
}
function extractUnpricedItems(prompt) {
  const m = String(prompt).match(/\b(?:selling|products?\s+include|items?\s+include|menu\s+includes?|services?\s+include|offering|specialising in|specializing in)\s*:?\s+([^.;]+)/i);
  if (!m) return [];
  return m[1].split(/,|\band\b|&/i)
    .map((part) => tidyProductName(part.replace(/\b(?:online|in store|worldwide|with checkout|with delivery)\b/gi, '')))
    .filter(n=>n&&!/^(pages?|pricing|login|privacy|contact|shop|home|checkout|cart)$/i.test(n)).slice(0, 8);
}
function normaliseProduct(raw, index, ctx) {
  const source = typeof raw === 'string' ? { name: raw } : (raw || {});
  const name = cleanText(source.name || source.title || `Product ${index + 1}`, 80) || `Product ${index + 1}`;
  const currency = CURRENCIES[source.currency] ? source.currency : ctx.currency;
  const price = Number.isFinite(+source.price) && +source.price >= 0
    ? Math.round(+source.price * 100) / 100 : scalePrice(39 + index * 10, currency);
  const compareAt = Number.isFinite(+source.compareAt) && +source.compareAt > price
    ? Math.round(+source.compareAt * 100) / 100 : null;
  return {
    id: slugify(source.id || name, `product-${index + 1}`),
    name,
    description: cleanText(source.description || source.text || `A ${ctx.brand} favourite — crafted with care and ready to ship.`, 220),
    price, currency, priceLabel: formatMoney(price, currency),
    compareAt, compareAtLabel: compareAt ? formatMoney(compareAt, currency) : '',
    category: cleanText(source.category || ctx.category || 'Collection', 40),
    badge: cleanText(source.badge || '', 24),
    rating: Number.isFinite(+source.rating) ? Math.min(5, Math.max(0, +source.rating)) : 4.8,
    image: safeImageUrl(source.image, imageForProduct(name, ctx.imageIds, ctx.seed)),
  };
}
function buildProducts(prompt, opts, type, niche, currency, brand) {
  const imageIds = [...(CATALOGS[niche] || CATALOGS.general).map((c) => c[3]), ...(HERO_IMAGES[type] || HERO_IMAGES.generic)];
  const ctx = { currency, brand, category: titleCase(niche), imageIds, seed: prompt };
  if (Array.isArray(opts.products) && opts.products.length) {
    return opts.products.slice(0, 24).map((p, i) => normaliseProduct(p, i, ctx));
  }
  const { items } = extractPricedItems(prompt);
  const unpriced = items.length ? [] : extractUnpricedItems(prompt);
  const extracted = [...items, ...unpriced.map((name) => ({ name }))];
  const catalog = (type === 'ecommerce' || type === 'restaurant' || type === 'beauty' || type === 'fitness')
    ? (CATALOGS[niche] || CATALOGS.general)
    : (SERVICE_CATALOGS[type] || CATALOGS[niche] || CATALOGS.general);
  const seeded = catalog.map(([name, usd, description, imageId, badge, category]) => ({
    name, description, badge, category, image: img(imageId, 900),
    price: scalePrice(usd, currency), currency,
    compareAt: badge === 'Bestseller' ? scalePrice(Math.round(usd * 1.25), currency) : null,
  }));
  let chosen;
  if (extracted.length >= 3) chosen = extracted;
  else if (extracted.length) {
    const taken = new Set(extracted.map((p) => slugify(p.name)));
    chosen = [...extracted, ...seeded.filter((p) => !taken.has(slugify(p.name)))].slice(0, 6);
  } else chosen = seeded;
  // De-duplicate ids deterministically.
  const seen = new Map();
  return chosen.map((p, i) => {
    const product = normaliseProduct(p, i, ctx);
    const count = (seen.get(product.id) || 0) + 1;
    seen.set(product.id, count);
    if (count > 1) product.id = `${product.id}-${count}`;
    return product;
  });
}
function buildPlans(prompt, opts, type, currency, products) {
  const { plans: extracted } = extractPricedItems(prompt);
  const source = Array.isArray(opts.plans) && opts.plans.length ? opts.plans
    : extracted.length ? extracted : null;
  const defaults = {
    saas: [['Starter', 19, 'For small teams getting organised'], ['Growth', 49, 'Automation and insights for scaling teams'], ['Scale', 99, 'Advanced controls and priority support']],
    fitness: [['Starter', 29, 'Classes and gym access'], ['All-Access', 49, 'Everything, every location'], ['Coaching', 119, 'All-access plus personal training']],
    portfolio: [['Essential', 350, 'A focused session, beautifully delivered'], ['Signature', 900, 'The full story, start to finish'], ['Premium', 2400, 'White-glove, start to album']],
    ecommerce: [['Essential', 0, 'Free delivery over the threshold'], ['Plus', 9, 'Free express delivery and early drops'], ['VIP', 19, 'Concierge, gifts and first access']],
    restaurant: [['Lunch for Two', 45, 'Two courses and drinks, weekdays'], ['Family Feast', 95, 'Sharing platters for the whole table'], ['Private Dining', 350, 'The chef\'s room, your guest list']],
    beauty: [['Essential Glow', 45, 'Cut, finish and treatment'], ['Signature Ritual', 95, 'The full pamper, head to toe'], ['Bridal Party', 290, 'Your whole party, styled together']],
    business: [['Essential', 499, 'Everything a growing business needs to start'], ['Growth', 999, 'Strategy, delivery and monthly optimisation'], ['Premium', 1999, 'A dedicated team on retainer']],
    agency: [['Launch', 990, 'Brand and landing page to get you live'], ['Growth', 1990, 'Campaigns, content and optimisation'], ['Partner', 3990, 'Your full creative team on retainer']],
    education: [['Self-Paced', 29, 'Every course, learn at your speed'], ['Cohort', 79, 'Live classes and mentor feedback'], ['Mentorship', 149, '1:1 coaching until you ship']],
    health: [['Check-Up', 60, 'Full assessment and care plan'], ['Care Plan', 120, 'Monthly visits and priority booking'], ['Family', 220, 'Cover for the whole household']],
    nonprofit: [['Supporter', 10, 'Keep the lights on, every month'], ['Champion', 25, 'Fund a full programme place'], ['Patron', 100, 'Transformational, recurring impact']],
    event: [['Essential', 490, 'Planning essentials for intimate gatherings'], ['Signature', 1290, 'Full planning, styling and coordination'], ['Grand', 2990, 'White-glove, start to last dance']],
    realestate: [['Valuation', 0, 'Know what your home is worth'], ['Selling Package', 990, 'Photography, listings and viewings'], ['Premium Sale', 2490, 'Staging, film and negotiation']],
    generic: [['Essential', 49, 'Everything you need to begin'], ['Signature', 99, 'Our most-loved package'], ['Premium', 199, 'The complete, white-glove experience']],
  };
  const periodByType = {
    saas: '/month', fitness: '/month', ecommerce: '/month', education: '/month',
    health: '/month', nonprofit: '/month', portfolio: ' /project', agency: '/month',
    business: '/month', restaurant: ' /booking', beauty: ' /visit', event: ' /event',
    realestate: '', generic: '/month',
  };
  const rows = source || (defaults[type] || defaults.generic)
    .map(([name, usd, description]) => ({
      name, description, price: scalePrice(usd, currency), currency,
      period: periodByType[type] ?? '/month',
    }));
  const featuresByTier = [
    ['Core features included', 'Email support', 'Cancel anytime'],
    ['Everything in the previous tier', 'Priority support', 'Advanced options', 'Monthly check-in'],
    ['Everything in the previous tier', 'Dedicated specialist', 'Fastest turnaround', 'Exclusive extras'],
  ];
  return rows.slice(0, 4).map((plan, i) => {
    const p = typeof plan === 'string' ? { name: plan } : plan;
    const cur = CURRENCIES[p.currency] ? p.currency : currency;
    const price = Number.isFinite(+p.price) ? Math.max(0, +p.price) : scalePrice(49 * (i + 1), cur);
    const period = cleanText(p.period ?? (periodByType[type] ?? '/month'), 16);
    return {
      id: slugify(p.id || p.name || `plan-${i + 1}`),
      name: cleanText(p.name || `Plan ${i + 1}`, 48),
      description: cleanText(p.description || 'A thoughtful package, tailored to you.', 160),
      price, currency: cur, period,
      priceLabel: `${formatMoney(price, cur)}${period}`,
      featured: Boolean(p.featured) || i === Math.min(1, rows.length - 1),
      features: (Array.isArray(p.features) ? p.features : featuresByTier[Math.min(i, 2)])
        .map((f) => cleanText(f, 80)).filter(Boolean).slice(0, 6),
    };
  });
}

/* ------------------------------------------------------------------ content */
const COPY = {
  ecommerce: {
    eyebrow: 'New season · just landed', headline: (b) => `Objects of desire, made by ${b}.`,
    sub: 'Small-batch quality, honest pricing and delivery that actually arrives on time. Shop the collection everyone is talking about.',
    features: [['Crafted to last', 'Materials chosen for years of use, not seasons of trends.'], ['Fast, tracked delivery', 'Dispatched within 24 hours with live tracking to your door.'], ['Easy 30-day returns', 'Changed your mind? Returns are free and painless.'], ['Secure checkout', 'Encrypted payments with buyer protection on every order.']],
  },
  portfolio: {
    eyebrow: 'Portfolio · selected work', headline: (b) => `${b} — work that speaks first.`,
    sub: 'A curated selection of recent projects, commissions and collaborations. Available for new work worldwide.',
    features: [['Award-calibre craft', 'Every project finished to exhibition standard.'], ['Clear process', 'Brief, concept, delivery — no surprises, ever.'], ['Fast turnaround', 'Most commissions delivered within two weeks.'], ['Worldwide availability', 'Based locally, working with clients everywhere.']],
  },
  restaurant: {
    eyebrow: 'Now serving', headline: (b) => `Come hungry. Leave happy. — ${b}`,
    sub: 'Seasonal menus, local ingredients and a room that feels like a celebration. Book a table or order ahead.',
    features: [['Seasonal menu', 'Dishes that follow the market, not the freezer.'], ['Local ingredients', 'Sourced from farms we know by name.'], ['Book in seconds', 'Tables, events and private dining in one tap.'], ['Dietary friendly', 'Vegan, gluten-free and allergy-aware options.']],
  },
  saas: {
    eyebrow: 'The modern workspace', headline: (b) => `${b} turns busywork into done work.`,
    sub: 'Automate the repetitive, surface the important, and give your team their afternoons back. Start free in minutes.',
    features: [['Automations that think', 'Rules and AI that handle the follow-ups for you.'], ['Real-time insights', 'Dashboards your whole team actually reads.'], ['Enterprise-grade security', 'SSO, audit logs and encryption at rest.'], ['Support that answers', 'Humans, in under an hour, around the clock.']],
  },
  fitness: {
    eyebrow: 'Train with intent', headline: (b) => `Stronger every week at ${b}.`,
    sub: 'Coach-led classes, smart programming and a community that shows up for you. Your first class is on us.',
    features: [['Coach-led classes', 'Expert programming for every level.'], ['Flexible membership', 'Pause or cancel anytime, no lock-ins.'], ['Track your progress', 'Strength, streaks and milestones in one place.'], ['Community energy', 'Train alongside people who cheer loudest.']],
  },
  beauty: {
    eyebrow: 'Beauty, elevated', headline: (b) => `Leave glowing, every time — ${b}.`,
    sub: 'Considered treatments, premium products and stylists who listen first. Book your chair today.',
    features: [['Expert stylists', 'Trained in the latest techniques, always.'], ['Premium products', 'Kind to hair, skin and the planet.'], ['Easy booking', 'Reserve in under a minute, reschedule freely.'], ['Honest advice', 'We recommend what suits you — nothing more.']],
  },
  generic: {
    eyebrow: 'Welcome', headline: (b) => `${b}, done properly.`,
    sub: 'Thoughtful service, honest pricing and results you can measure. See what we can do for you.',
    features: [['Quality first', 'Work we are proud to put our name on.'], ['Honest pricing', 'Clear quotes before we begin.'], ['Fast turnaround', 'Deadlines we set are deadlines we keep.'], ['Support that cares', 'Real people, quick answers.']],
  },
};
COPY.business = COPY.generic; COPY.agency = COPY.generic; COPY.realestate = COPY.generic;
COPY.education = COPY.generic; COPY.health = COPY.generic; COPY.nonprofit = COPY.generic; COPY.event = COPY.generic;

function buildContent(type, brand, prompt) {
  const copy = COPY[type] || COPY.generic;
  const names = [['Amara O.', 'Verified customer'], ['James L.', 'Regular since day one'], ['Priya S.', 'Referred two friends']];
  const quotes = {
    ecommerce: ['Quality you can feel the moment it arrives. I have already ordered twice more.', 'Fast delivery, beautiful packaging, and it looks even better in person.', 'Customer care sorted my exchange in one message. Rare these days.'],
    generic: ['Professional, warm and completely reliable. Exactly what we needed.', 'Clear communication from first call to final delivery.', 'The results spoke for themselves — we signed up for more.'],
  };
  const q = quotes[type] || quotes.generic;
  return {
    eyebrow: copy.eyebrow,
    headline: copy.headline(brand),
    subheadline: copy.sub,
    features: copy.features.map(([title, text], i) => ({
      icon: ['✦', '◆', '●', '▲'][i % 4], title, text,
    })),
    testimonials: names.map(([name, role], i) => ({
      name, role, quote: q[i], rating: 5, initials: name.split(' ').map((w) => w[0]).join(''),
    })),
    faqs: [
      { q: `How do I get started with ${brand}?`, a: type === 'ecommerce'
        ? 'Browse the shop, add your favourites to the cart and check out securely. You will get tracking as soon as your order ships.'
        : 'Send us a message from the contact page or call us — we reply within one business day with next steps.' },
      { q: 'What payment methods do you accept?', a: 'Major cards and secure online checkout. Every payment is encrypted and you always receive a receipt.' },
      { q: type === 'ecommerce' ? 'What is your returns policy?' : 'Can I change or cancel?',
        a: type === 'ecommerce'
          ? 'Unused items can be returned within 30 days for a full refund. Start a return from your order email.'
          : 'Yes — reschedule or cancel with reasonable notice and we will sort the rest. No drama, no hidden fees.' },
      { q: 'How quickly will I hear back?', a: 'Within one business day, usually much sooner. For anything urgent, calling is fastest.' },
    ],
  };
}

/* -------------------------------------------------------------------- pages */
const PAGE_DEFS = {
  home: { label: 'Home', title: 'Home' },
  shop: { label: 'Shop', title: 'Shop' },
  product: { label: 'Product', title: 'Product' },
  pricing: { label: 'Pricing', title: 'Pricing' },
  login: { label: 'Login', title: 'Login' },
  privacy: { label: 'Privacy', title: 'Privacy Policy' },
  contact: { label: 'Contact', title: 'Contact' },
};
const ALL_PAGES = Object.keys(PAGE_DEFS);
function choosePages(type, prompt, opts) {
  if (Array.isArray(opts.pages) && opts.pages.length) {
    const wanted = opts.pages.map((p) => slugify(typeof p === 'string' ? p : p.slug, '')).filter((p) => PAGE_DEFS[p]);
    if (wanted.length) return [...new Set(['home', ...wanted])].sort((a, b) => ALL_PAGES.indexOf(a) - ALL_PAGES.indexOf(b));
  }
  if (type === 'ecommerce') return [...ALL_PAGES];
  const byType = {
    portfolio: ['home', 'pricing', 'contact', 'privacy'],
    business: ['home', 'pricing', 'contact', 'privacy'],
    agency: ['home', 'pricing', 'contact', 'privacy'],
    restaurant: ['home', 'shop', 'pricing', 'contact', 'privacy'],
    saas: ['home', 'pricing', 'login', 'contact', 'privacy'],
    fitness: ['home', 'pricing', 'login', 'contact', 'privacy'],
    beauty: ['home', 'shop', 'pricing', 'contact', 'privacy'],
    realestate: ['home', 'shop', 'contact', 'privacy'],
    education: ['home', 'pricing', 'login', 'contact', 'privacy'],
    health: ['home', 'pricing', 'contact', 'privacy'],
    nonprofit: ['home', 'pricing', 'contact', 'privacy'],
    event: ['home', 'pricing', 'contact', 'privacy'],
    generic: ['home', 'contact', 'privacy'],
  };
  const pages = new Set(byType[type] || byType.generic);
  const lower = prompt.toLowerCase();
  if (/\b(login|log in|sign in|account|members? area|dashboard)\b/.test(lower)) pages.add('login');
  if (/\b(shop|store|buy|order online|checkout|cart)\b/.test(lower)) { pages.add('shop'); pages.add('product'); }
  if (/\b(pricing|prices|plans|packages|rates)\b/.test(lower)) pages.add('pricing');
  if (/\b(product page|product detail)\b/.test(lower)) pages.add('product');
  return ALL_PAGES.filter((p) => pages.has(p));
}
function sectionsFor(page, site) {
  const s = (type, heading, subheading, items) => ({
    type, id: `${page}-${type}`, heading, subheading: subheading || '',
    ...(items ? { items: clone(items) } : {}),
  });
  const { brand, features, products, plans, testimonials, faqs } = site;
  switch (page) {
    case 'home': return [
      s('hero', site.hero.headline, site.hero.subheadline),
      s('features', `Why ${brand}`, 'The details that make the difference.', features),
      ...(products.length ? [s('products', site.type === 'ecommerce' ? 'Featured collection' : 'Featured', 'Hand-picked favourites, ready when you are.', products.slice(0, 4))] : []),
      s('testimonials', 'Loved by customers', 'Real words from real people.', testimonials),
      s('faq', 'Questions, answered', '', faqs),
      s('cta', `Ready when you are`, `Join the people who chose ${brand}.`),
    ];
    case 'shop': return [
      s('hero', 'Shop the collection', 'Everything in one place — add to cart and check out securely.'),
      s('products', 'All products', `${products.length} pieces, curated for you.`, products),
      s('features', 'Shopping with confidence', '', features),
      s('faq', 'Before you order', '', faqs),
      s('cta', 'Not sure where to start?', 'Our bestsellers are a very good place.'),
    ];
    case 'product': return [
      s('hero', products[0] ? products[0].name : 'Featured product', products[0] ? products[0].description : ''),
      s('features', 'The details', '', features),
      s('products', 'You may also like', '', products.slice(1, 5)),
      s('faq', 'Product questions', '', faqs),
      s('cta', 'Make it yours', 'Secure checkout, tracked delivery, easy returns.'),
    ];
    case 'pricing': return [
      s('hero', 'Simple, honest pricing', 'No hidden fees. No surprises. Cancel anytime.'),
      s('pricing', 'Choose your plan', '', plans),
      s('features', 'Every plan includes', '', features),
      s('faq', 'Pricing questions', '', faqs),
      s('cta', 'Still deciding?', 'Talk to us — we will point you to the right fit.'),
    ];
    case 'login': return [
      s('hero', 'Welcome back', 'Sign in to manage orders, bookings and preferences.'),
      s('form', 'Sign in', 'Demo login — accounts are not connected yet.'),
      s('features', 'Your account, your way', '', features),
      s('cta', 'New here?', `Create your ${brand} account in minutes.`),
    ];
    case 'privacy': return [
      s('hero', 'Privacy Policy', `How ${brand} collects, uses and protects your information.`),
      s('contact', 'Privacy questions', 'Contact us about your data at any time.'),
      s('faq', 'Your rights', '', faqs),
    ];
    case 'contact': return [
      s('hero', 'Talk to a human', 'Questions, orders, partnerships — we read everything.'),
      s('contact', 'Reach us', '', []),
      s('form', 'Send a message', 'We reply within one business day.'),
      s('faq', 'Quick answers', '', faqs),
    ];
    default: return [s('hero', brand, '')];
  }
}

/* -------------------------------------------------------------- generateSite */
function generateSite(prompt, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const text = cleanText(prompt, 4000);
  if (!text && !options.brand && !options.title) {
    throw new Error('Describe the website you need first');
  }
  const type = detectType(text, options);
  const niche = detectNiche(text);
  const brand = extractBrand(text, options, type);
  const email = extractEmail(text, options);
  const phone = extractPhone(text, options);
  const location = extractLocation(text, options);
  const colours = extractColours(text, options);
  const theme = buildTheme(type, colours, text, options);
  const brandMark = normaliseBrandMark(
    options.brandMark || (options.initials || options.logoUrl || options.logo
      ? { initials: options.initials, logoUrl: options.logoUrl || options.logo } : null),
    { brand, theme, type, logoUrl: options.logoUrl || options.logo });
  const priced = extractPricedItems(text);
  const currency = CURRENCIES[options.currency] ? options.currency
    : (priced.items[0] || priced.plans[0] || {}).currency
    || (/\b(nigeria|lagos|abuja|naira)\b/i.test(text) ? 'NGN'
      : /\b(london|uk|britain)\b/i.test(text) ? 'GBP' : 'USD');
  const products = buildProducts(text, options, type, niche, currency, brand);
  const plans = buildPlans(text, options, type, currency, products);
  const content = buildContent(type, brand, text);
  const pageSlugs = choosePages(type, text, options);
  const heroImage = img(pick(HERO_IMAGES[type] || HERO_IMAGES.generic, text || brand), 1600);
  const tagline = cleanText(options.tagline || content.eyebrow, 100);
  const description = cleanText(options.description || content.subheadline, 280);
  const ctaTarget = pageSlugs.includes('shop') ? 'shop' : pageSlugs.includes('pricing') ? 'pricing' : 'contact';

  const site = {
    id: `site_${hashOf(text || brand)}`,
    slug: slugify(options.slug || brand),
    brand, title: brand, name: brand,
    type, kind: type, kindLabel: TYPE_LABELS[type], niche,
    tagline, description,
    prompt: text,
    contact: { email, phone, location },
    email, phone, location,
    currency, currencySymbol: CURRENCIES[currency] || currency,
    theme, accent: theme.primary,
    brandMark, logoUrl: brandMark.logoUrl,
    colours: colours.map((c) => c.hex), colors: colours.map((c) => c.hex),
    hero: {
      eyebrow: content.eyebrow, headline: content.headline,
      subheadline: content.subheadline, image: heroImage,
      primaryCta: { label: type === 'ecommerce' ? 'Shop the collection' : 'Get started', page: ctaTarget },
      secondaryCta: { label: 'Contact us', page: 'contact' },
    },
    images: {
      hero: heroImage,
      logo: brandMark.logoUrl,
      gallery: [...new Set(products.map((p) => p.image))].slice(0, 6),
    },
    features: content.features,
    products, plans, pricing: plans,
    testimonials: content.testimonials,
    faqs: content.faqs,
    nav: pageSlugs.map((slug) => ({ label: PAGE_DEFS[slug].label, slug, href: slug })),
    pages: [],
    version: 1,
    source: 'deterministic',
  };
  site.pages = pageSlugs.map((slug) => ({
    slug, label: PAGE_DEFS[slug].label, title: PAGE_DEFS[slug].title,
    description: slug === 'home' ? description
      : `${PAGE_DEFS[slug].title} — ${brand}. ${description}`,
    sections: sectionsFor(slug, site),
  }));
  return site;
}

/* --------------------------------------------------------------- publicSite */
const SECTION_TYPES = new Set(['hero', 'features', 'products', 'pricing', 'testimonials', 'faq', 'cta', 'contact', 'form']);
function sanitiseSection(raw, pageSlug, ctx) {
  if (!raw || typeof raw !== 'object' || !SECTION_TYPES.has(raw.type)) return null;
  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, 24).map((item, i) => {
    if (!item || typeof item !== 'object') return null;
    if (raw.type === 'products') return normaliseProduct(item, i, ctx);
    if (raw.type === 'pricing') {
      const cur = CURRENCIES[item.currency] ? item.currency : ctx.currency;
      const price = Number.isFinite(+item.price) ? Math.max(0, +item.price) : 0;
      const period = cleanText(item.period, 16);
      return {
        id: slugify(item.id || item.name || `plan-${i + 1}`),
        name: cleanText(item.name, 48), description: cleanText(item.description, 160),
        price, currency: cur, period, priceLabel: `${formatMoney(price, cur)}${period}`,
        featured: Boolean(item.featured),
        features: (Array.isArray(item.features) ? item.features : []).map((f) => cleanText(f, 80)).filter(Boolean).slice(0, 6),
      };
    }
    const out = {};
    for (const key of ['icon', 'title', 'text', 'name', 'role', 'quote', 'initials', 'q', 'a']) {
      if (item[key] != null) out[key] = cleanText(item[key], key === 'quote' || key === 'a' ? 400 : 160);
    }
    if (Number.isFinite(+item.rating)) out.rating = Math.min(5, Math.max(0, +item.rating));
    return Object.keys(out).length ? out : null;
  }).filter(Boolean);
  return {
    type: raw.type,
    id: slugify(raw.id || `${pageSlug}-${raw.type}`),
    heading: cleanText(raw.heading, 160),
    subheading: cleanText(raw.subheading, 320),
    ...(Array.isArray(raw.items) ? { items } : {}),
  };
}
/**
 * Sanitised, deep-frozen public view of a site (or an app carrying one).
 * Whitelist only — prompt/history/secrets/unknown fields never cross.
 */
function publicSite(input) {
  if (!input || typeof input !== 'object') throw new TypeError('publicSite needs a site or app object');
  const raw = input.site && typeof input.site === 'object'
    ? {
      ...input.site, slug: input.slug || input.site.slug,
      ...(input.brandMark ? { brandMark: input.brandMark } : {}),
      ...(input.logoUrl ? { logoUrl: input.logoUrl } : {}),
    }
    : input;
  const base = Array.isArray(raw.pages) && raw.pages.length ? raw
    : generateSite(raw.prompt || raw.title || raw.brand || 'A beautiful website', {
      brand: raw.brand || raw.title, slug: raw.slug, accent: raw.accent,
      email: raw.email, phone: raw.phone,
      brandMark: raw.brandMark, logoUrl: raw.logoUrl,
    });
  const brand = cleanText(base.brand || base.title || 'Untitled', 80) || 'Untitled';
  const type = TYPE_LABELS[base.type] ? base.type : (TYPE_LABELS[base.kind] ? base.kind : 'generic');
  const currency = CURRENCIES[base.currency] ? base.currency : 'USD';
  const rawTheme = base.theme && typeof base.theme === 'object' ? base.theme : {};
  const [defPrimary, defAccent] = TYPE_PALETTES[type] || TYPE_PALETTES.generic;
  const theme = {
    name: cleanText(rawTheme.name || `${type} signature`, 60),
    mode: rawTheme.mode === 'dark' ? 'dark' : 'light',
    primary: safeColour(rawTheme.primary || base.accent, defPrimary),
    accent: safeColour(rawTheme.accent, defAccent),
    background: safeColour(rawTheme.background, rawTheme.mode === 'dark' ? '#12101c' : '#faf8f4'),
    surface: safeColour(rawTheme.surface, rawTheme.mode === 'dark' ? '#1d1a2e' : '#ffffff'),
    ink: safeColour(rawTheme.ink, rawTheme.mode === 'dark' ? '#f5f2ff' : '#1d1930'),
    muted: safeColour(rawTheme.muted, rawTheme.mode === 'dark' ? '#b6b0cc' : '#655f7a'),
    radius: /^\d{1,3}px$/.test(rawTheme.radius || '') ? rawTheme.radius : '20px',
  };
  theme.gradient = [theme.primary, theme.accent];
  const brandMark = normaliseBrandMark(base.brandMark, {
    brand, theme, type, logoUrl: base.logoUrl || (base.images || {}).logo,
  });
  const ctx = {
    currency, brand, category: 'Collection', seed: brand,
    imageIds: HERO_IMAGES[type] || HERO_IMAGES.generic,
  };
  const products = (Array.isArray(base.products) ? base.products : [])
    .slice(0, 24).map((p, i) => normaliseProduct(p, i, ctx));
  const plans = buildPlans('', { plans: Array.isArray(base.plans) ? base.plans : base.pricing }, type, currency, products);
  const contactRaw = base.contact && typeof base.contact === 'object' ? base.contact : {};
  const email = extractEmail('', { email: contactRaw.email || base.email || '' });
  const phone = extractPhone('', { phone: contactRaw.phone || base.phone || '' });
  const heroRaw = base.hero && typeof base.hero === 'object' ? base.hero : {};
  const heroImage = safeImageUrl(heroRaw.image || (base.images || {}).hero,
    img((HERO_IMAGES[type] || HERO_IMAGES.generic)[0], 1600));

  const pageMap = new Map();
  for (const page of Array.isArray(base.pages) ? base.pages : []) {
    const slug = slugify(page && page.slug, '');
    if (!PAGE_DEFS[slug] || pageMap.has(slug)) continue;
    const sections = (Array.isArray(page.sections) ? page.sections : [])
      .map((s) => sanitiseSection(s, slug, ctx)).filter(Boolean).slice(0, 10);
    pageMap.set(slug, {
      slug, label: cleanText(page.label || PAGE_DEFS[slug].label, 32),
      title: cleanText(page.title || PAGE_DEFS[slug].title, 80),
      description: cleanText(page.description, 280),
      sections: sections.length ? sections : [{ type: 'hero', id: `${slug}-hero`, heading: brand, subheading: '' }],
    });
  }
  if (!pageMap.has('home')) {
    pageMap.set('home', {
      slug: 'home', label: 'Home', title: 'Home', description: cleanText(base.description, 280),
      sections: [{ type: 'hero', id: 'home-hero', heading: brand, subheading: cleanText(base.description, 280) }],
    });
  }
  const pages = ALL_PAGES.filter((slug) => pageMap.has(slug)).map((slug) => pageMap.get(slug));
  const cleanList = (list, keys, max) => (Array.isArray(list) ? list : []).slice(0, max)
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const out = {};
      for (const key of keys) if (item[key] != null) out[key] = cleanText(item[key], 400);
      if (Number.isFinite(+item.rating)) out.rating = Math.min(5, Math.max(0, +item.rating));
      return Object.keys(out).length ? out : null;
    }).filter(Boolean);

  return deepFreeze({
    id: cleanText(base.id, 64) || `site_${hashOf(brand)}`,
    slug: slugify(base.slug || brand),
    brand, title: brand, name: brand,
    type, kind: type, kindLabel: TYPE_LABELS[type],
    tagline: cleanText(base.tagline, 100),
    description: cleanText(base.description, 280),
    contact: { email, phone, location: cleanText(contactRaw.location || base.location, 80) },
    email, phone, location: cleanText(contactRaw.location || base.location, 80),
    currency, currencySymbol: CURRENCIES[currency] || currency,
    theme, accent: theme.primary,
    brandMark, logoUrl: brandMark.logoUrl,
    hero: {
      eyebrow: cleanText(heroRaw.eyebrow, 80),
      headline: cleanText(heroRaw.headline || brand, 160),
      subheadline: cleanText(heroRaw.subheadline || base.description, 320),
      image: heroImage,
      primaryCta: {
        label: cleanText((heroRaw.primaryCta || {}).label || 'Get started', 48),
        page: PAGE_DEFS[(heroRaw.primaryCta || {}).page] ? heroRaw.primaryCta.page : 'contact',
      },
      secondaryCta: {
        label: cleanText((heroRaw.secondaryCta || {}).label || 'Contact us', 48),
        page: PAGE_DEFS[(heroRaw.secondaryCta || {}).page] ? heroRaw.secondaryCta.page : 'contact',
      },
    },
    images: {
      hero: heroImage,
      logo: brandMark.logoUrl,
      gallery: [...new Set(products.map((p) => p.image))].slice(0, 6),
    },
    features: cleanList(base.features, ['icon', 'title', 'text'], 8),
    products, plans, pricing: plans,
    testimonials: cleanList(base.testimonials, ['name', 'role', 'quote', 'initials'], 8),
    faqs: cleanList(base.faqs, ['q', 'a'], 10),
    nav: pages.map((p) => ({ label: p.label, slug: p.slug, href: p.slug })),
    pages,
    version: Number.isFinite(+base.version) ? +base.version : 1,
    public: true,
  });
}

/* ----------------------------------------------------------------- rendering */
function siteRoot(site, baseUrl) {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!base) return `/a/${site.slug}`;
  if (!/^(?:https?:\/\/|\/)[^\s"'<>\\]*$/i.test(base) || /^(?:javascript|data|vbscript):/i.test(base)) {
    return `/a/${site.slug}`;
  }
  return base.endsWith(`/a/${site.slug}`) ? base : `${base}/a/${site.slug}`;
}
const stars = (rating) => '★'.repeat(Math.round(Math.min(5, Math.max(0, rating || 5)))) + '☆'.repeat(5 - Math.round(Math.min(5, Math.max(0, rating || 5))));

function renderSiteHtml(app, pageSlug = 'home', baseUrl = '', opts = {}) {
  const preview = Boolean(opts && opts.preview);
  if (!app || typeof app !== 'object') throw new TypeError('renderSiteHtml needs a site or app object');
  const site = publicSite(app);
  const wanted = slugify(String(pageSlug || 'home').replace(/^\/+|\/+$/g, '') || 'home', 'home');
  const page = site.pages.find((p) => p.slug === (wanted === 'index' ? 'home' : wanted))
    || site.pages.find((p) => p.slug === 'home') || site.pages[0];
  const root = preview && opts.root ? String(opts.root).replace(/\/+$/,'') : siteRoot(site, baseUrl);
  const urlFor = (slug) => `${root}/${slug}`;
  const t = site.theme;
  const featured = site.products[0];
  const hasShop = site.pages.some((p) => p.slug === 'shop');
  const hasProduct = site.pages.some((p) => p.slug === 'product');

  const navLinks = site.nav.map((item) =>
    `<a href="${escapeHtml(urlFor(item.slug))}"${item.slug === page.slug ? ' aria-current="page" class="active"' : ''}>${escapeHtml(item.label)}</a>`).join('');
  const footerLinks = site.nav.map((item) =>
    `<a href="${escapeHtml(urlFor(item.slug))}">${escapeHtml(item.label)}</a>`).join('');
  const bm = site.brandMark;
  const brandMarkHtml = (extra = '') => `<span class="brand-mark brand-mark-${bm.shape} brand-mark-${bm.style}${bm.logoUrl ? ' has-logo' : ''}${extra ? ` ${extra}` : ''}" data-brand-mark data-initials-length="${bm.initials.length}" aria-hidden="true">${bm.logoUrl
    ? `<img src="${escapeHtml(bm.logoUrl)}" alt="">`
    : `<span class="brand-mark-text">${escapeHtml(bm.initials)}</span>${bm.icon ? `<span class="brand-mark-icon">${escapeHtml(bm.icon)}</span>` : ''}`}</span>`;
  const brandLockup = () => `<a class="brand" href="${escapeHtml(urlFor('home'))}">${brandMarkHtml()}<span>${escapeHtml(site.brand)}</span></a>`;

  const productCard = (p) => `
        <article class="card product" data-product-card>
          <div class="card-media">
            <img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" loading="lazy">
            ${p.badge ? `<span class="badge">${escapeHtml(p.badge)}</span>` : ''}
          </div>
          <div class="card-body">
            <p class="eyebrow-sm">${escapeHtml(p.category)}</p>
            <h3>${hasProduct ? `<a href="${escapeHtml(urlFor('product'))}">${escapeHtml(p.name)}</a>` : escapeHtml(p.name)}</h3>
            <p class="muted">${escapeHtml(p.description)}</p>
            <p class="rating" aria-label="Rated ${escapeHtml(p.rating)} out of 5">${stars(p.rating)} <span>${escapeHtml(p.rating)}</span></p>
            <div class="price-row">
              <p class="price">${escapeHtml(p.priceLabel)}${p.compareAtLabel ? ` <s>${escapeHtml(p.compareAtLabel)}</s>` : ''}</p>
              <button type="button" class="btn btn-small" data-add-to-cart
                data-id="${escapeHtml(p.id)}" data-name="${escapeHtml(p.name)}"
                data-price="${escapeHtml(p.price)}" data-currency="${escapeHtml(p.currency)}"
                data-image="${escapeHtml(p.image)}"${preview ? ' disabled aria-disabled="true" title="Preview only — publish with Starter to sell"' : ''}>${preview ? 'Preview only' : 'Add to cart'}</button>
            </div>
          </div>
        </article>`;

  const sectionHtml = (section) => {
    const head = (section.heading || section.subheading) && section.type !== 'hero' ? `
      <div class="section-head">
        ${section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : ''}
        ${section.subheading ? `<p>${escapeHtml(section.subheading)}</p>` : ''}
      </div>` : '';
    switch (section.type) {
      case 'hero': {
        if (page.slug === 'product' && featured) return `
    <section class="hero product-hero"><div class="wrap hero-grid">
      <div class="hero-copy">
        <p class="eyebrow">${escapeHtml(featured.category)}${featured.badge ? ` · ${escapeHtml(featured.badge)}` : ''}</p>
        <h1>${escapeHtml(featured.name)}</h1>
        <p class="lede">${escapeHtml(featured.description)}</p>
        <p class="rating big">${stars(featured.rating)} <span>${escapeHtml(featured.rating)} · loved by customers</span></p>
        <p class="price huge">${escapeHtml(featured.priceLabel)}${featured.compareAtLabel ? ` <s>${escapeHtml(featured.compareAtLabel)}</s>` : ''}</p>
        <div class="hero-actions">
          <button type="button" class="btn btn-primary" data-add-to-cart data-open-cart
            data-id="${escapeHtml(featured.id)}" data-name="${escapeHtml(featured.name)}"
            data-price="${escapeHtml(featured.price)}" data-currency="${escapeHtml(featured.currency)}"
            data-image="${escapeHtml(featured.image)}"${preview ? ' disabled aria-disabled="true" title="Preview only — publish with Starter to sell"' : ''}>${preview ? 'Preview only' : 'Add to cart'}</button>
          ${hasShop ? `<a class="btn btn-ghost" href="${escapeHtml(urlFor('shop'))}">Back to shop</a>` : ''}
        </div>
        <ul class="trust"><li>Secure checkout</li><li>Tracked delivery</li><li>30-day returns</li></ul>
      </div>
      <div class="hero-media"><img src="${escapeHtml(featured.image)}" alt="${escapeHtml(featured.name)}"></div>
    </div></section>`;
        if (page.slug === 'home') return `
    <section class="hero"><div class="wrap hero-grid">
      <div class="hero-copy">
        <p class="eyebrow">${escapeHtml(site.hero.eyebrow || site.tagline)}</p>
        <h1>${escapeHtml(site.hero.headline)}</h1>
        <p class="lede">${escapeHtml(site.hero.subheadline)}</p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="${escapeHtml(urlFor(site.hero.primaryCta.page))}">${escapeHtml(site.hero.primaryCta.label)}</a>
          <a class="btn btn-ghost" href="${escapeHtml(urlFor(site.hero.secondaryCta.page))}">${escapeHtml(site.hero.secondaryCta.label)}</a>
        </div>
        <ul class="trust"><li>★★★★★ customer rated</li><li>Secure checkout</li><li>Support within a day</li></ul>
      </div>
      <div class="hero-media">
        <img src="${escapeHtml(site.hero.image)}" alt="${escapeHtml(site.brand)}">
        ${featured ? `<div class="float-card"><img src="${escapeHtml(featured.image)}" alt=""><div><strong>${escapeHtml(featured.name)}</strong><span>${escapeHtml(featured.priceLabel)}</span></div></div>` : ''}
      </div>
    </div></section>`;
        return `
    <section class="hero hero-inner"><div class="wrap">
      <p class="eyebrow">${escapeHtml(site.brand)}</p>
      <h1>${escapeHtml(section.heading || page.title)}</h1>
      ${section.subheading ? `<p class="lede">${escapeHtml(section.subheading)}</p>` : ''}
    </div></section>`;
      }
      case 'features': {
        const items = (section.items && section.items.length ? section.items : site.features);
        return `<section class="section"><div class="wrap">${head}
      <div class="grid grid-4">${items.map((f) => `
        <article class="card feature"><span class="feature-icon" aria-hidden="true">${escapeHtml(f.icon || '✦')}</span>
          <h3>${escapeHtml(f.title)}</h3><p class="muted">${escapeHtml(f.text)}</p></article>`).join('')}
      </div></div></section>`;
      }
      case 'products': {
        let items = (section.items && section.items.length ? section.items : site.products);
        if (page.slug === 'product' && featured) items = items.filter((p) => p.id !== featured.id);
        if (!items.length) return '';
        return `<section class="section"><div class="wrap">${head}
      <div class="grid grid-3">${items.map(productCard).join('')}
      </div>${hasShop && page.slug === 'home' ? `<p class="center"><a class="btn btn-ghost" href="${escapeHtml(urlFor('shop'))}">View the full collection</a></p>` : ''}
      </div></section>`;
      }
      case 'pricing': {
        const plans = (section.items && section.items.length ? section.items : site.plans);
        return `<section class="section"><div class="wrap">${head}
      <div class="grid grid-3 pricing-grid">${plans.map((plan) => `
        <article class="card plan${plan.featured ? ' featured' : ''}">
          ${plan.featured ? '<span class="badge">Most popular</span>' : ''}
          <h3>${escapeHtml(plan.name)}</h3>
          <p class="muted">${escapeHtml(plan.description)}</p>
          <p class="price huge">${escapeHtml(plan.priceLabel)}</p>
          <ul class="checklist">${(plan.features || []).map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>
          <a class="btn ${plan.featured ? 'btn-primary' : 'btn-ghost'} btn-block" href="${escapeHtml(urlFor(site.pages.some((p) => p.slug === 'login') ? 'login' : 'contact'))}">Choose ${escapeHtml(plan.name)}</a>
        </article>`).join('')}
      </div></div></section>`;
      }
      case 'testimonials': {
        const items = (section.items && section.items.length ? section.items : site.testimonials);
        return `<section class="section section-tint"><div class="wrap">${head}
      <div class="grid grid-3">${items.map((item) => `
        <figure class="card quote"><p class="rating">${stars(item.rating || 5)}</p>
          <blockquote>“${escapeHtml(item.quote)}”</blockquote>
          <figcaption><span class="avatar" aria-hidden="true">${escapeHtml(item.initials || (item.name || '?')[0])}</span>
          <span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.role || '')}</small></span></figcaption>
        </figure>`).join('')}
      </div></div></section>`;
      }
      case 'faq': {
        const items = (section.items && section.items.length ? section.items : site.faqs);
        return `<section class="section"><div class="wrap narrow">${head}
      ${items.map((f) => `<details class="faq"><summary>${escapeHtml(f.q)}</summary><p>${escapeHtml(f.a)}</p></details>`).join('')}
      </div></section>`;
      }
      case 'cta': return `
    <section class="section"><div class="wrap"><div class="cta">
      <h2>${escapeHtml(section.heading)}</h2>
      ${section.subheading ? `<p>${escapeHtml(section.subheading)}</p>` : ''}
      <div class="hero-actions center">
        <a class="btn btn-light" href="${escapeHtml(urlFor(site.hero.primaryCta.page))}">${escapeHtml(site.hero.primaryCta.label)}</a>
        <a class="btn btn-outline-light" href="${escapeHtml(urlFor('contact'))}">Contact us</a>
      </div>
    </div></div></section>`;
      case 'contact': {
        const tel = site.phone ? `tel:${site.phone.replace(/[^\d+]/g, '')}` : '';
        return `<section class="section"><div class="wrap">${head}
      <div class="grid grid-3">
        <article class="card feature"><span class="feature-icon" aria-hidden="true">☎</span><h3>Call us</h3>
          <p class="muted">${site.phone ? `<a href="${escapeHtml(tel)}">${escapeHtml(site.phone)}</a>` : 'Phone number coming soon — message us below.'}</p></article>
        <article class="card feature"><span class="feature-icon" aria-hidden="true">✉</span><h3>Email</h3>
          <p class="muted">${site.email ? `<a href="mailto:${escapeHtml(site.email)}">${escapeHtml(site.email)}</a>` : 'Use the form and we will reply by email.'}</p></article>
        <article class="card feature"><span class="feature-icon" aria-hidden="true">◎</span><h3>Visit</h3>
          <p class="muted">${escapeHtml(site.location || 'Online, everywhere — with support in your timezone.')}</p></article>
      </div></div></section>`;
      }
      case 'form': {
        if (page.slug === 'login') return `<section class="section"><div class="wrap narrow">${head}
      <form class="card form-card" data-demo-form="login" aria-describedby="login-note">
        <div class="login-brand">${brandMarkHtml('brand-mark-large')}<strong>${escapeHtml(site.brand)}</strong></div>
        <p class="notice" id="login-note"><strong>Demo login — non-functional.</strong>
        Accounts are not connected yet, so this form does not sign you in and nothing you type is sent or stored.
        Please do not enter a real password.</p>
        <label>Email <input type="email" name="email" autocomplete="email" placeholder="you@example.com"></label>
        <label>Password <input type="password" name="password" autocomplete="current-password" placeholder="••••••••"></label>
        <button type="submit" class="btn btn-primary btn-block">Sign in (demo)</button>
        <p class="form-status" role="status" aria-live="polite"></p>
        <p class="muted center">New to ${escapeHtml(site.brand)}? <a href="${escapeHtml(urlFor('contact'))}">Contact us</a> to get started.</p>
      </form></div></section>`;
        return `<section class="section"><div class="wrap narrow">${head}
      <form class="card form-card" data-demo-form="contact" aria-describedby="contact-note">
        <p class="notice" id="contact-note"><strong>Demo form.</strong> Messages are not sent yet — please
        ${site.phone ? `call <a href="tel:${escapeHtml(site.phone.replace(/[^\d+]/g, ''))}">${escapeHtml(site.phone)}</a>` : 'reach us using the details above'}
        ${site.email ? `or email <a href="mailto:${escapeHtml(site.email)}">${escapeHtml(site.email)}</a>` : ''}.</p>
        <div class="form-row">
          <label>Your name <input type="text" name="name" autocomplete="name" placeholder="First and last name"></label>
          <label>Email <input type="email" name="email" autocomplete="email" placeholder="you@example.com"></label>
        </div>
        <label>Message <textarea name="message" rows="5" placeholder="How can we help?"></textarea></label>
        <button type="submit" class="btn btn-primary btn-block">Send message (demo)</button>
        <p class="form-status" role="status" aria-live="polite"></p>
      </form></div></section>`;
      }
      default: return '';
    }
  };

  const privacyBody = page.slug === 'privacy' ? `
    <section class="section"><div class="wrap narrow prose">
      <h2>What we collect</h2>
      <p>${escapeHtml(site.brand)} collects only the information needed to serve you: contact details you
      share with us, order and booking details, and basic analytics about how this site is used.</p>
      <h2>How we use it</h2>
      <p>To fulfil orders, reply to enquiries, improve our service and — only with your permission — send
      occasional updates. We never sell your personal information.</p>
      <h2>Payments &amp; checkout</h2>
      <p>Payments are processed by our payment provider over an encrypted connection. Card details are
      never stored on this website.</p>
      <h2>Cookies</h2>
      <p>We use essential cookies (such as remembering your cart on this device) and, where enabled,
      privacy-respecting analytics. You can clear cookies in your browser at any time.</p>
      <h2>Your rights</h2>
      <p>You may ask to see, correct or delete the personal information we hold about you. Contact us and
      we will respond within one business day.</p>
      <h2>Contact us about privacy</h2>
      <p>${site.phone ? `Call <a href="tel:${escapeHtml(site.phone.replace(/[^\d+]/g, ''))}">${escapeHtml(site.phone)}</a>` : 'Reach us via the contact page'}
      ${site.email ? `or email <a href="mailto:${escapeHtml(site.email)}">${escapeHtml(site.email)}</a>` : ''}
      ${site.location ? `· ${escapeHtml(site.location)}` : ''}.</p>
    </div></section>` : '';

  const title = page.slug === 'home' ? `${site.brand} — ${site.tagline || site.kindLabel}` : `${page.title} · ${site.brand}`;
  const description = page.description || site.description;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${escapeHtml(site.brand)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="${escapeHtml(/^https:\/\//i.test(bm.logoUrl) ? bm.logoUrl : site.hero.image)}">
<meta property="og:image:alt" content="${escapeHtml(bm.logoUrl ? `${site.brand} logo` : site.brand)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${escapeHtml(/^https:\/\//i.test(bm.logoUrl) ? bm.logoUrl : site.hero.image)}">
<meta name="theme-color" content="${escapeHtml(bm.colors.primary)}">
<link rel="canonical" href="${escapeHtml(urlFor(page.slug))}">
<link rel="icon" href="${escapeHtml(bm.favicon)}"${bm.logoUrl ? '' : ' type="image/svg+xml"'}>
<link rel="apple-touch-icon" href="${escapeHtml(bm.favicon)}">
<style>
:root{--primary:${t.primary};--accent:${t.accent};--bg:${t.background};--surface:${t.surface};--ink:${t.ink};--muted:${t.muted};--radius:${t.radius};--brand-primary:${bm.colors.primary};--brand-accent:${bm.colors.accent};--brand-fg:${bm.colors.foreground};--line:color-mix(in srgb,var(--ink) 12%,transparent);--shadow:0 24px 60px color-mix(in srgb,var(--ink) 14%,transparent)}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.6;-webkit-font-smoothing:antialiased}
img{max-width:100%;display:block}a{color:var(--primary);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:1180px;margin:0 auto;padding:0 22px}.narrow{max-width:760px}.center{text-align:center}.muted{color:var(--muted)}
h1,h2,h3{font-family:Georgia,"Times New Roman",serif;line-height:1.08;letter-spacing:-.02em;margin:0 0 .45em}
h1{font-size:clamp(40px,6.4vw,72px)}h2{font-size:clamp(30px,4.4vw,46px)}h3{font-size:21px}
.lede{font-size:clamp(17px,2.2vw,21px);color:var(--muted);max-width:600px}
.eyebrow{text-transform:uppercase;letter-spacing:.16em;font-size:12px;font-weight:800;color:var(--accent)}
.eyebrow-sm{text-transform:uppercase;letter-spacing:.12em;font-size:11px;font-weight:800;color:var(--accent);margin:0 0 6px}
.site-header{position:sticky;top:0;z-index:50;backdrop-filter:blur(16px);background:color-mix(in srgb,var(--bg) 84%,transparent);border-bottom:1px solid var(--line)}
.header-inner{display:flex;align-items:center;gap:22px;min-height:72px}
.brand{display:flex;align-items:center;gap:11px;font-family:Georgia,serif;font-size:22px;font-weight:700;color:var(--ink)}
.brand:hover{text-decoration:none}
.brand-mark{position:relative;width:38px;height:38px;flex:0 0 auto;border-radius:12px;display:grid;place-items:center;color:var(--brand-fg);background:linear-gradient(135deg,var(--brand-primary),var(--brand-accent));font-family:ui-sans-system,system-ui,sans-serif;font-size:19px;font-weight:800;letter-spacing:.02em;line-height:1}
.brand-mark-text{display:block}
.brand-mark[data-initials-length="2"] .brand-mark-text{font-size:15px}
.brand-mark[data-initials-length="3"] .brand-mark-text{font-size:12px}
.brand-mark-solid{background:var(--brand-primary)}
.brand-mark-outline{background:transparent;border:2px solid var(--brand-primary);color:var(--brand-primary);font-family:Georgia,"Times New Roman",serif}
.brand-mark-soft{background:color-mix(in srgb,var(--brand-primary) 14%,var(--surface));color:var(--brand-primary)}
.brand-mark-circle{border-radius:50%}
.brand-mark-square{border-radius:5px}
.brand-mark-pill{border-radius:999px;width:auto;min-width:48px;padding:0 12px}
.brand-mark-diamond{border-radius:9px;transform:rotate(45deg) scale(.84)}
.brand-mark-diamond .brand-mark-text{transform:rotate(-45deg)}
.brand-mark-icon{position:absolute;top:-7px;right:-7px;width:17px;height:17px;border-radius:50%;display:grid;place-items:center;background:var(--brand-accent);color:#fff;font-size:9px;line-height:1;border:2px solid var(--bg)}
.brand-mark-diamond .brand-mark-icon{transform:rotate(-45deg)}
.brand-mark.has-logo{background:var(--surface);border:1px solid var(--line);overflow:hidden;padding:3px}
.brand-mark.has-logo img{width:100%;height:100%;object-fit:contain}
.brand-mark-large{width:58px;height:58px;font-size:27px;border-radius:17px}
.brand-mark-large[data-initials-length="2"] .brand-mark-text{font-size:22px}
.brand-mark-large[data-initials-length="3"] .brand-mark-text{font-size:17px}
.brand-mark-large.brand-mark-circle{border-radius:50%}
.brand-mark-large.brand-mark-square{border-radius:7px}
.brand-mark-large.brand-mark-pill{border-radius:999px;width:auto;min-width:72px;padding:0 18px}
.login-brand{display:grid;justify-items:center;gap:10px;text-align:center}
.login-brand strong{font-family:Georgia,"Times New Roman",serif;font-size:23px;line-height:1.15}
.main-nav{display:flex;gap:4px;margin-left:auto;flex-wrap:wrap}
.main-nav a{color:var(--ink);padding:8px 13px;border-radius:999px;font-weight:600;font-size:15px}
.main-nav a:hover{background:color-mix(in srgb,var(--primary) 10%,transparent);text-decoration:none}
.main-nav a.active{background:var(--primary);color:#fff}
.cart-button{position:relative;border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:999px;padding:9px 16px;font:inherit;font-weight:700;cursor:pointer}
.cart-count{position:absolute;top:-7px;right:-5px;background:var(--accent);color:#fff;border-radius:999px;min-width:22px;height:22px;display:grid;place-items:center;font-size:12px;padding:0 5px}
.nav-toggle{display:none;margin-left:auto;border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:12px;padding:9px 13px;font:inherit;font-weight:700;cursor:pointer}
.hero{position:relative;overflow:hidden;padding:clamp(48px,8vw,96px) 0 clamp(40px,6vw,72px)}
.hero::before{content:"";position:absolute;inset:-30% -10% auto;height:560px;background:radial-gradient(closest-side,color-mix(in srgb,var(--accent) 26%,transparent),transparent),radial-gradient(closest-side,color-mix(in srgb,var(--primary) 22%,transparent),transparent);background-position:85% 10%,8% 0;background-size:560px 560px,640px 640px;background-repeat:no-repeat;pointer-events:none}
.hero-grid{position:relative;display:grid;grid-template-columns:1.05fr .95fr;gap:clamp(28px,5vw,64px);align-items:center}
.hero-inner{padding-bottom:8px}.hero-inner .lede{max-width:720px}
.hero-actions{display:flex;gap:12px;flex-wrap:wrap;margin:28px 0 20px}.hero-actions.center{justify-content:center}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border-radius:999px;padding:14px 26px;font:inherit;font-weight:750;cursor:pointer;border:1px solid transparent;transition:transform .18s ease,box-shadow .18s ease}
.btn:hover{transform:translateY(-2px);text-decoration:none}
.btn-primary{background:linear-gradient(135deg,var(--primary),var(--accent));color:#fff;box-shadow:0 14px 34px color-mix(in srgb,var(--primary) 38%,transparent)}
.btn-ghost{background:var(--surface);color:var(--ink);border-color:var(--line)}
.btn-light{background:#fff;color:#1d1930}.btn-outline-light{border-color:rgba(255,255,255,.65);color:#fff}
.btn-small{padding:10px 18px;font-size:14px}.btn-block{width:100%}
.btn[disabled]{opacity:.55;cursor:not-allowed;transform:none}
.trust{display:flex;gap:18px;flex-wrap:wrap;list-style:none;padding:0;margin:0;color:var(--muted);font-size:14px;font-weight:650}
.hero-media{position:relative}
.hero-media>img{width:100%;height:min(560px,72vw);object-fit:cover;border-radius:calc(var(--radius) + 12px);box-shadow:var(--shadow)}
.float-card{position:absolute;left:-18px;bottom:26px;display:flex;gap:12px;align-items:center;background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:10px 16px 10px 10px;box-shadow:var(--shadow)}
.float-card img{width:54px;height:54px;object-fit:cover;border-radius:12px}
.float-card strong{display:block;line-height:1.25}.float-card span{color:var(--accent);font-weight:800}
.section{padding:clamp(40px,6vw,76px) 0}
.section-tint{background:color-mix(in srgb,var(--primary) 6%,var(--bg))}
.section-head{max-width:680px;margin-bottom:34px}.section-head p{color:var(--muted);font-size:18px;margin:0}
.grid{display:grid;gap:20px}.grid-3{grid-template-columns:repeat(3,1fr)}.grid-4{grid-template-columns:repeat(4,1fr)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);overflow:hidden}
.product{transition:transform .2s ease,box-shadow .2s ease}.product:hover{transform:translateY(-5px);box-shadow:var(--shadow)}
.card-media{position:relative}.card-media img{width:100%;height:250px;object-fit:cover}
.badge{position:absolute;top:14px;left:14px;background:var(--ink);color:var(--bg);border-radius:999px;padding:4px 12px;font-size:12px;font-weight:800;letter-spacing:.04em}
.card-body{padding:20px}.card-body h3 a{color:var(--ink)}
.rating{color:#e8a100;letter-spacing:.08em;margin:8px 0}.rating span{color:var(--muted);letter-spacing:0;font-size:14px}.rating.big{font-size:18px}
.price-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px}
.price{font-size:21px;font-weight:850;margin:0}.price s{color:var(--muted);font-weight:500;font-size:16px}
.price.huge{font-size:36px;margin:12px 0}
.feature{padding:26px}.feature-icon{width:48px;height:48px;border-radius:15px;display:grid;place-items:center;font-size:21px;color:#fff;background:linear-gradient(135deg,var(--primary),var(--accent));margin-bottom:16px}
.plan{padding:30px;position:relative}.plan.featured{border:2px solid var(--primary);box-shadow:var(--shadow)}
.plan .badge{position:static;display:inline-block;background:linear-gradient(135deg,var(--primary),var(--accent));color:#fff;margin-bottom:14px}
.checklist{list-style:none;padding:0;margin:18px 0 26px;display:grid;gap:9px}
.checklist li::before{content:"✓ ";color:var(--accent);font-weight:900}
.quote{padding:28px;margin:0}.quote blockquote{font-family:Georgia,serif;font-size:20px;line-height:1.45;margin:10px 0 20px}
.quote figcaption{display:flex;gap:12px;align-items:center}.quote small{display:block;color:var(--muted)}
.avatar{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,var(--primary),var(--accent));color:#fff;font-weight:800}
.faq{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px 22px;margin-bottom:12px}
.faq summary{font-weight:750;cursor:pointer}.faq p{color:var(--muted);margin-bottom:4px}
.cta{border-radius:calc(var(--radius) + 12px);padding:clamp(36px,6vw,64px);text-align:center;color:#fff;background:linear-gradient(135deg,var(--primary),var(--accent));box-shadow:var(--shadow)}
.cta p{opacity:.92;font-size:18px}
.prose h2{font-size:28px;margin-top:34px}.prose p{color:var(--muted);font-size:17px}
.form-card{padding:clamp(24px,4vw,40px);display:grid;gap:16px}
.form-card label{display:grid;gap:7px;font-weight:700}
.form-card input,.form-card textarea{font:inherit;padding:13px 15px;border:1px solid var(--line);border-radius:13px;background:var(--bg);color:var(--ink);width:100%}
.form-card input:focus,.form-card textarea:focus{outline:3px solid color-mix(in srgb,var(--primary) 35%,transparent);border-color:var(--primary)}
.form-row{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.notice{background:color-mix(in srgb,var(--accent) 12%,var(--surface));border:1px solid color-mix(in srgb,var(--accent) 40%,transparent);border-radius:14px;padding:14px 16px;margin:0}
.form-status{min-height:1.4em;margin:0;font-weight:650}
.site-footer{border-top:1px solid var(--line);padding:52px 0 34px;margin-top:20px}
.footer-grid{display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:32px}
.footer-nav{display:grid;gap:8px;align-content:start}.footer-nav a{color:var(--muted)}
.footer-note{color:var(--muted);font-size:14px;border-top:1px solid var(--line);margin-top:36px;padding-top:20px;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap}
.cart-overlay{position:fixed;inset:0;background:rgba(15,12,28,.52);opacity:0;pointer-events:none;transition:opacity .25s;z-index:80}
.cart-overlay.open{opacity:1;pointer-events:auto}
.cart-drawer{position:fixed;top:0;right:0;height:100dvh;width:min(430px,94vw);background:var(--surface);color:var(--ink);z-index:90;transform:translateX(105%);transition:transform .3s ease;display:flex;flex-direction:column;box-shadow:-24px 0 60px rgba(0,0,0,.25)}
.cart-drawer.open{transform:none}
.cart-head{display:flex;align-items:center;justify-content:space-between;padding:22px;border-bottom:1px solid var(--line)}
.cart-head h2{font-size:26px;margin:0}
.icon-button{border:1px solid var(--line);background:var(--bg);color:var(--ink);width:40px;height:40px;border-radius:50%;font-size:18px;cursor:pointer}
.cart-items{flex:1;overflow:auto;padding:18px 22px;display:grid;gap:16px;align-content:start}
.cart-item{display:grid;grid-template-columns:64px 1fr auto;gap:13px;align-items:center}
.cart-item img{width:64px;height:64px;object-fit:cover;border-radius:13px}
.cart-item strong{display:block;line-height:1.3}.cart-item small{color:var(--muted)}
.qty{display:inline-flex;align-items:center;gap:9px;margin-top:6px}
.qty button{width:27px;height:27px;border-radius:50%;border:1px solid var(--line);background:var(--bg);color:var(--ink);cursor:pointer;font:inherit}
.remove{background:none;border:0;color:var(--accent);cursor:pointer;font:inherit;font-size:13px;padding:0;margin-top:4px}
.cart-foot{padding:22px;border-top:1px solid var(--line);display:grid;gap:12px}
.cart-total{display:flex;justify-content:space-between;font-size:19px}
.cart-empty{text-align:center;color:var(--muted);padding:44px 10px}
.toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,80px);background:var(--ink);color:var(--bg);padding:13px 22px;border-radius:999px;font-weight:700;z-index:100;transition:transform .3s ease;box-shadow:var(--shadow);max-width:92vw;text-align:center}
.toast.show{transform:translate(-50%,0)}
:focus-visible{outline:3px solid color-mix(in srgb,var(--accent) 65%,transparent);outline-offset:2px}
@media(max-width:980px){.grid-4{grid-template-columns:repeat(2,1fr)}.grid-3{grid-template-columns:repeat(2,1fr)}.hero-grid{grid-template-columns:1fr}.hero-media>img{height:420px}}
@media(max-width:760px){
  .nav-toggle{display:block}.cart-button{margin-left:0}
  .main-nav{display:none;position:absolute;top:72px;left:16px;right:16px;background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:12px;box-shadow:var(--shadow);flex-direction:column}
  .main-nav.open{display:flex}.main-nav a{padding:12px 14px}
  .grid-3,.grid-4,.footer-grid,.form-row{grid-template-columns:1fr}
  .float-card{left:12px}.card-media img{height:220px}
}
@media(prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
</style>
</head>
<body data-site-slug="${escapeHtml(site.slug)}" data-currency="${escapeHtml(site.currency)}"${preview ? ' data-preview="1"' : ''}>
${preview ? `<div role="note" style="position:sticky;top:0;z-index:200;background:#10231c;color:#f5eeda;text-align:center;padding:12px 16px;font:700 15px system-ui">Preview — publish with Starter to go live. Checkout and forms are switched off in preview.</div>` : ''}
<header class="site-header"><div class="wrap header-inner">
  ${brandLockup()}
  <button type="button" class="nav-toggle" data-nav-toggle aria-expanded="false" aria-controls="main-nav">Menu</button>
  <nav class="main-nav" id="main-nav" aria-label="Main navigation">${navLinks}</nav>
  <button type="button" class="cart-button" data-open-cart-button aria-haspopup="dialog">Cart <span class="cart-count" data-cart-count>0</span></button>
</div></header>
<main>
${page.sections.map(sectionHtml).join('\n')}
${privacyBody}
</main>
<footer class="site-footer"><div class="wrap">
  <div class="footer-grid">
    <div>
      ${brandLockup()}
      <p class="muted">${escapeHtml(site.description)}</p>
      ${site.phone ? `<p><a href="tel:${escapeHtml(site.phone.replace(/[^\d+]/g, ''))}">${escapeHtml(site.phone)}</a></p>` : ''}
      ${site.email ? `<p><a href="mailto:${escapeHtml(site.email)}">${escapeHtml(site.email)}</a></p>` : ''}
    </div>
    <nav class="footer-nav" aria-label="Footer navigation"><strong>Explore</strong>${footerLinks}</nav>
    <div class="footer-nav"><strong>Good to know</strong>
      <span class="muted">Secure checkout</span><span class="muted">Tracked delivery</span>
      <span class="muted">Support within one business day</span>
      ${site.location ? `<span class="muted">${escapeHtml(site.location)}</span>` : ''}
    </div>
  </div>
  <div class="footer-note"><span>© <span data-year></span> ${escapeHtml(site.brand)}. All rights reserved.</span>
  <span>${escapeHtml(site.kindLabel)}${site.location ? ` · ${escapeHtml(site.location)}` : ''}</span></div>
</div></footer>

<div class="cart-overlay" data-cart-overlay></div>
<aside class="cart-drawer" data-cart-drawer role="dialog" aria-modal="true" aria-label="Shopping cart" aria-hidden="true">
  <div class="cart-head"><h2>Your cart</h2>
    <button type="button" class="icon-button" data-close-cart aria-label="Close cart">×</button></div>
  <div class="cart-items" data-cart-items></div>
  <div class="cart-foot">
    <div class="cart-total"><span>Subtotal</span><strong data-cart-total>${escapeHtml(formatMoney(0, site.currency))}</strong></div>
    <p class="muted" style="margin:0">Taxes and delivery calculated at checkout.</p>
    <button type="button" class="btn btn-primary btn-block" data-checkout${preview ? ' disabled aria-disabled="true"' : ''}>${preview ? 'Preview only — checkout off' : 'Checkout securely'}</button>
    <p class="form-status" data-checkout-status role="status" aria-live="polite"></p>
  </div>
</aside>
<div class="toast" data-toast role="status" aria-live="polite"></div>
<script>
(function(){
  'use strict';
  var slug=document.body.dataset.siteSlug||'site';
  var isPreview=document.body.dataset.preview==='1';
  var currency=document.body.dataset.currency||'USD';
  var symbols={USD:'$',GBP:'\\u00A3',EUR:'\\u20AC',NGN:'\\u20A6',KES:'KSh ',GHS:'GH\\u20B5',ZAR:'R',INR:'\\u20B9',JPY:'\\u00A5',CAD:'$',AUD:'$'};
  function money(n){var s=symbols[currency]||(currency+' ');return s+Number(n||0).toLocaleString('en-US',{minimumFractionDigits:Number.isInteger(n)?0:2,maximumFractionDigits:2});}
  var year=document.querySelector('[data-year]');if(year)year.textContent=new Date().getFullYear();
  var navToggle=document.querySelector('[data-nav-toggle]'),nav=document.getElementById('main-nav');
  if(navToggle&&nav)navToggle.addEventListener('click',function(){
    var open=nav.classList.toggle('open');navToggle.setAttribute('aria-expanded',String(open));
  });
  var cart=[];
  try{var saved=JSON.parse(localStorage.getItem('genesis-cart:'+slug)||'[]');
    if(Array.isArray(saved))cart=saved.filter(function(i){return i&&i.id&&isFinite(i.price)&&i.price>=0&&i.qty>0;}).slice(0,50);
  }catch(e){cart=[];}
  var drawer=document.querySelector('[data-cart-drawer]'),overlay=document.querySelector('[data-cart-overlay]'),
      itemsEl=document.querySelector('[data-cart-items]'),totalEl=document.querySelector('[data-cart-total]'),
      countEl=document.querySelector('[data-cart-count]'),toastEl=document.querySelector('[data-toast]'),
      checkoutBtn=document.querySelector('[data-checkout]'),statusEl=document.querySelector('[data-checkout-status]');
  var toastTimer=null;
  function toast(msg){if(!toastEl)return;toastEl.textContent=msg;toastEl.classList.add('show');
    clearTimeout(toastTimer);toastTimer=setTimeout(function(){toastEl.classList.remove('show');},2600);}
  function save(){try{localStorage.setItem('genesis-cart:'+slug,JSON.stringify(cart));}catch(e){}}
  function totals(){return cart.reduce(function(a,i){return{count:a.count+i.qty,total:a.total+i.price*i.qty};},{count:0,total:0});}
  function render(){
    var t=totals();if(countEl)countEl.textContent=t.count;if(totalEl)totalEl.textContent=money(t.total);
    if(checkoutBtn)checkoutBtn.disabled=isPreview||!cart.length;
    if(!itemsEl)return;itemsEl.textContent='';
    if(!cart.length){var empty=document.createElement('div');empty.className='cart-empty';
      empty.textContent='Your cart is empty — add something you love.';itemsEl.appendChild(empty);return;}
    cart.forEach(function(item){
      var row=document.createElement('div');row.className='cart-item';
      var img=document.createElement('img');img.src=item.image||'';img.alt='';row.appendChild(img);
      var mid=document.createElement('div');
      var name=document.createElement('strong');name.textContent=item.name;mid.appendChild(name);
      var price=document.createElement('small');price.textContent=money(item.price)+' each';mid.appendChild(price);
      var qty=document.createElement('div');qty.className='qty';
      var minus=document.createElement('button');minus.type='button';minus.textContent='\\u2212';minus.setAttribute('aria-label','Decrease quantity');
      minus.addEventListener('click',function(){item.qty-=1;if(item.qty<1)cart=cart.filter(function(i){return i!==item;});save();render();});
      var num=document.createElement('span');num.textContent=item.qty;
      var plus=document.createElement('button');plus.type='button';plus.textContent='+';plus.setAttribute('aria-label','Increase quantity');
      plus.addEventListener('click',function(){item.qty=Math.min(99,item.qty+1);save();render();});
      qty.appendChild(minus);qty.appendChild(num);qty.appendChild(plus);mid.appendChild(qty);
      var remove=document.createElement('button');remove.type='button';remove.className='remove';remove.textContent='Remove';
      remove.addEventListener('click',function(){cart=cart.filter(function(i){return i!==item;});save();render();});
      mid.appendChild(remove);row.appendChild(mid);
      var line=document.createElement('strong');line.textContent=money(item.price*item.qty);row.appendChild(line);
      itemsEl.appendChild(row);
    });
  }
  function openCart(){if(drawer){drawer.classList.add('open');drawer.setAttribute('aria-hidden','false');}
    if(overlay)overlay.classList.add('open');}
  function closeCart(){if(drawer){drawer.classList.remove('open');drawer.setAttribute('aria-hidden','true');}
    if(overlay)overlay.classList.remove('open');}
  document.querySelectorAll('[data-open-cart-button]').forEach(function(b){b.addEventListener('click',openCart);});
  document.querySelectorAll('[data-close-cart]').forEach(function(b){b.addEventListener('click',closeCart);});
  if(overlay)overlay.addEventListener('click',closeCart);
  document.addEventListener('keydown',function(e){if(e.key==='Escape')closeCart();});
  document.querySelectorAll('[data-add-to-cart]').forEach(function(btn){
    btn.addEventListener('click',function(){
      var id=btn.dataset.id,price=parseFloat(btn.dataset.price);
      if(!id||!isFinite(price)||price<0)return;
      if(btn.dataset.currency)currency=btn.dataset.currency;
      var existing=cart.find(function(i){return i.id===id;});
      if(existing)existing.qty=Math.min(99,existing.qty+1);
      else cart.push({id:id,name:btn.dataset.name||'Item',price:price,qty:1,image:btn.dataset.image||''});
      save();render();toast((btn.dataset.name||'Item')+' added to cart');
      if(btn.hasAttribute('data-open-cart'))openCart();
    });
  });
  if(checkoutBtn)checkoutBtn.addEventListener('click',function(){
    if(isPreview){if(statusEl)statusEl.textContent='Preview only — publish with Starter to take payments.';return;}
    if(!cart.length)return;
    checkoutBtn.disabled=true;checkoutBtn.textContent='Starting checkout\\u2026';
    if(statusEl)statusEl.textContent='';
    fetch('/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({slug:slug,currency:currency,
        items:cart.map(function(i){return{id:i.id,name:i.name,price:i.price,qty:i.qty};}),
        total:totals().total})})
      .then(function(res){return res.json().catch(function(){return{};}).then(function(data){return{ok:res.ok,data:data};});})
      .then(function(result){
        var url=result.data&&(result.data.url||result.data.checkoutUrl);
        if(result.ok&&url&&(/^(https:\\/\\/|\\/)/.test(url))){window.location.href=url;return;}
        if(result.ok){if(statusEl)statusEl.textContent='Checkout started — check your email for the payment link.';toast('Checkout started');}
        else if(statusEl)statusEl.textContent=(result.data&&result.data.error)||'Checkout is not available yet — please contact us to complete your order.';
      })
      .catch(function(){if(statusEl)statusEl.textContent='Checkout is not available yet — please contact us to complete your order.';})
      .finally(function(){checkoutBtn.disabled=isPreview||!cart.length;checkoutBtn.textContent=isPreview?'Preview only — checkout off':'Checkout securely';});
  });
  document.querySelectorAll('[data-demo-form]').forEach(function(form){
    form.addEventListener('submit',function(e){
      e.preventDefault();
      var status=form.querySelector('.form-status');
      if(form.dataset.demoForm==='login'){
        var pw=form.querySelector('input[type=password]');if(pw)pw.value='';
        if(status)status.textContent='Demo login: accounts are not connected yet, so nothing was sent or stored.';
      }else if(status)status.textContent='Demo form: your message was not sent. Please use the phone or email above.';
    });
  });
  render();
})();
</script>
</body>
</html>
`;
}

module.exports = {
  generateSite, renderSiteHtml, publicSite,
  normaliseBrandMark, brandMarkFaviconDataUri, deriveInitials,
  BRAND_MARK_STYLES, BRAND_MARK_SHAPES, BRAND_MARK_ICONS,
};

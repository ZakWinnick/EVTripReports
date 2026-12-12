import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const HOME_DESCRIPTION =
  'Custom EV trip plans for your car, route, and dates. See a sample plan with charging stops, available backups, and dated sources.';
const PLANS_DESCRIPTION =
  'Get an EV trip plan for your car, adapter, and dates. Compare $19, $39, and $79 plans, see a sample, and tell us where you want to go.';

function lin(channel) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function contrast(hex, background) {
  const lum = (value) => {
    const n = Number.parseInt(value.slice(1), 16);
    return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  };
  const [hi, lo] = [lum(hex), lum(background)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

async function source(path) {
  return readFile(new URL(path, import.meta.url), 'utf8');
}

test('home title, descriptions, and home structured data', async () => {
  const home = await source('../src/pages/index.astro');
  const plans = await source('../src/pages/plans.astro');
  const layout = await source('../src/layouts/Base.astro');
  const html = await source('../dist/index.html');
  assert.match(html, /<title>EV Trip Reports \| Custom EV Road Trip Plans<\/title>/);
  assert.match(html, /property="og:title" content="EV Trip Reports \| Custom EV Road Trip Plans"/);
  assert.match(home, new RegExp(`description="${HOME_DESCRIPTION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.ok(HOME_DESCRIPTION.length <= 160, HOME_DESCRIPTION.length);
  assert.match(plans, new RegExp(`description="${PLANS_DESCRIPTION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.ok(PLANS_DESCRIPTION.length <= 160, String(PLANS_DESCRIPTION.length));
  assert.equal(layout.includes("title === 'EV Trip Reports'"), false);
  assert.ok(layout.includes('const fullTitle = brandFirst ? `EV Trip Reports | ${title}` : `${title} | EV Trip Reports`;'));
  assert.match(home, /'@type': 'WebSite'/);
  assert.match(home, /'@type': 'Organization'/);
  assert.match(home, /Custom charging plans for EV road trips\./);
  assert.equal(home.includes('Rangeway'), false);
  assert.equal(HOME_DESCRIPTION.includes('\u2014') || HOME_DESCRIPTION.includes('\u2013'), false);
  assert.equal(PLANS_DESCRIPTION.includes('\u2014') || PLANS_DESCRIPTION.includes('\u2013'), false);
});

test('social image tags and the 1200 by 630 card', async () => {
  const layout = await source('../src/layouts/Base.astro');
  assert.match(layout, /property="og:image"/);
  assert.match(layout, /property="og:site_name" content="EV Trip Reports"/);
  assert.match(layout, /name="twitter:card" content="summary_large_image"/);
  assert.match(layout, /\/og\.png/);
  const png = await readFile(new URL('../public/og.png', import.meta.url));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test('the homepage photo caption uses the short credit and About carries the full attribution', async () => {
  const home = await source('../dist/index.html');
  const about = await source('../dist/about/index.html');
  const caption = home.match(/<figcaption[^>]*>([^]*?Photo via[^]*?)<\/figcaption>/)?.[1];
  assert.ok(caption);
  assert.match(caption.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(), /Photo via Flickr, CC BY 2\.0$/);
  assert.doesNotMatch(home, /Thank You \(22 Millions\+\) views|<summary>Full credit/);
  assert.match(about, /California Winter Scenery[^]*?by Thank You \(22 Millions\+\) views[^]*?CC BY 2\.0[^]*?Cropped for the homepage\./);
});

test('public content has a support page and the current analytics script without signup forms', async () => {
  for (const path of ['', 'plans/', 'sample-plan/', 'guides/la-to-las-vegas/', 'contact/']) {
    const html = await source(`../dist/${path}index.html`);
    assert.match(html, /<script\b[^>]*\bdefer\b[^>]*src="https:\/\/tinylytics\.app\/js\/script\.js"[^>]*data-site="yTazdLcW53ZLKkX41y8k"/, path);
    assert.doesNotMatch(html, /newsletter-band|New corridor guides and charger changes/, path);
    assert.match(html, /href="\/contact\/">Contact<\/a>/, path);
    if (path === 'contact/') assert.match(html, /href="mailto:support@evtripreports\.com"/);
  }
});

test('sample route map links to charging areas within the sample and labels the guide separately', async () => {
  const sample = await source('../dist/sample-plan/index.html');
  const stopAnchors = new Set([...sample.matchAll(/href="#(stop-[\w-]+)"/g)].map((match) => match[1]));
  assert.ok(stopAnchors.size > 1);
  for (const anchor of stopAnchors) assert.ok(sample.includes(`id="${anchor}"`), anchor);
  assert.doesNotMatch(sample, /href="\/guides\/[^"]+#stop-/);
  assert.match(sample, /href="\/guides\/la-to-las-vegas\/">public I-15 reference guide<\/a>/);
});

test('mobile menu, skip link, and form autocomplete', async () => {
  const layout = await source('../src/layouts/Base.astro');
  const css = await source('../src/styles/global.css');
  const plans = await source('../src/pages/plans.astro');
  const find = await source('../src/pages/find-my-plans.astro');
  const body = layout.slice(layout.indexOf('<body>'));
  assert.match(body, /<body>\s*<a class="skip" href="#main">Skip to content<\/a>/);
  assert.match(layout, /<details class="menu">\s*<summary>Menu<\/summary>/);
  assert.match(layout, /href: '\/find-my-plans\/', label: 'Find My Plans'/);
  assert.match(layout, /<nav class="nav__links" aria-label="Main">/);
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*\.nav__links \{ display: none; \}[\s\S]*\.menu \{ display: block;/);
  assert.match(css, /^\.menu \{ display: none;/m);
  assert.match(plans, /autocomplete="name"/);
  assert.match(plans, /autocomplete="email"/);
  assert.match(find, /autocomplete="email"/);
});

test('compare-table pay buttons open the intake form, and checkout still follows a saved form', async () => {
  const plans = await source('../src/pages/plans.astro');
  const prices = await source('../src/data/plans.js');
  assert.match(plans, /href="#request" data-tier=\{t\.name\}/);
  assert.equal(plans.includes('href={t.stripeUrl}'), false);
  assert.match(plans, /a\.pay-link/);
  assert.match(plans, /select\.value = name/);
  assert.match(plans, /if \(tier\?\.stripeUrl\)/);
  assert.match(plans, /window\.location\.href = next\.toString\(\)/);
  assert.match(plans, /Save Details and Pay/);
  assert.match(plans, /role="img" aria-label="Included"/);
  assert.match(plans, /role="img" aria-label="Not included"/);
  assert.match(prices, /https:\/\/buy\.stripe\.com\/dRmeVd3ui5XF9r06iq5sA00/);
  assert.match(prices, /https:\/\/buy\.stripe\.com\/aFa8wP2qeadVeLk36e5sA01/);
  assert.match(prices, /https:\/\/buy\.stripe\.com\/28E14naWKeub9r05em5sA02/);
});

test('ink and control colors meet the contrast floors', async () => {
  const css = await source('../src/styles/global.css');
  const plans = await source('../src/pages/plans.astro');
  const find = await source('../src/pages/find-my-plans.astro');
  const ink = css.match(/--ink-3:\s*(#[0-9a-f]{6})/)[1];
  const control = css.match(/--control:\s*(#[0-9a-f]{6})/)[1];
  assert.ok(contrast(ink, '#ffffff') >= 4.5, contrast(ink, '#ffffff'));
  assert.ok(contrast(ink, '#f3f4f2') >= 4.5, contrast(ink, '#f3f4f2'));
  assert.ok(contrast(control, '#ffffff') >= 3, contrast(control, '#ffffff'));
  assert.ok(contrast(control, '#f3f4f2') >= 3, contrast(control, '#f3f4f2'));
  assert.match(css, /\.pill--ghost \{[^}]*var\(--control\)/);
  assert.match(plans, /\.form input, \.form select, \.form textarea \{[^}]*var\(--control\)/);
  assert.match(find, /\.form input \{[^}]*var\(--control\)/);
});

test('the dc-to-nyc guide does not cite the Marlton EA station page that returns 404', async () => {
  const text = await readFile(new URL('../src/data/routes/dc-to-nyc.json', import.meta.url), 'utf8');
  assert.equal(text.includes('/locate-charger/nj/marlton/307-rte-70-w/240408/'), false);
  assert.match(text, /search 307 Rte 70 W, Marlton, NJ \(EA station 240408\)/);
  assert.equal(text.includes('\u2014') || text.includes('\u2013'), false);
});

test('checkout return is neutral and custom requests are not limited to published corridors', async () => {
  const plans = await source('../src/pages/plans.astro');
  const intake = await source('../functions/api/intake.js');
  assert.match(plans, /id="checkout-return"[^>]*hidden/);
  assert.match(plans, /This page cannot confirm a payment/);
  assert.doesNotMatch(plans, /Payment received|!paid &&|match\.status !==/);
  assert.match(plans, /if \(!form \|\| !msg \|\| returning\) return/);
  assert.doesNotMatch(intake, /UNSUPPORTED_MESSAGE|corridors: CORRIDORS/);
  assert.match(intake, /Route research required/);
});

test('the plans page offers the workbook without a checkout link until one is set', async () => {
  const plans = await source('../src/pages/plans.astro');
  const layout = await source('../src/layouts/Base.astro');
  const start = plans.indexOf('id="plan-it-yourself"');
  const section = plans.slice(start, plans.indexOf('</section>', start));
  assert.ok(section.length > 200);
  assert.ok(start > plans.indexOf('id="request"'), 'the workbook follows the request form');
  assert.match(section, /Plan It Yourself/);
  assert.match(section, /What's Inside/);
  assert.match(section, /Instant download \(PDF and spreadsheet\)/);
  assert.match(section, /id="workbook-buy"[^>]*hidden/);
  assert.match(section, /Get the Workbook: \$24/);
  assert.match(section, /doesn’t apply to the Route Plan/);
  assert.match(section, /\/images\/workbook-pages-1440\.webp/);
  assert.equal(section.includes('digital download'), false);
  assert.equal(section.includes('buy.stripe.com'), false);
  assert.equal(section.includes('\u2014') || section.includes('\u2013'), false);
  assert.equal(section.includes('Rangeway'), false);
  const text = section.replace(/<[^>]+>/g, ' ').replace(/\{[^}]*\}/g, ' ');
  for (const sentence of text.split(/(?<=[.?!])\s+/)) {
    assert.equal(/^and\b/i.test(sentence.trim()), false, sentence.slice(0, 80));
  }
  assert.match(plans, /fetch\('\/api\/workbook'\)/);
  assert.match(plans, /#request, #plan-it-yourself/);
  assert.match(layout, /href="\/plans\/#plan-it-yourself">EV Road Trip Workbook/);
});

test('guide filters handle highways, punctuation, and multiword searches', async () => {
  const { matchesGuide } = await import('../src/lib/field-guide-client.js');
  assert.equal(matchesGuide('Washington, DC to NYC I-95', 'dc I95'), true);
  assert.equal(matchesGuide('Washington, DC to NYC I-95', 'dc i-95'), true);
  assert.equal(matchesGuide('SF to Lake Tahoe San Francisco I-80', 'san francisco'), true);
  assert.equal(matchesGuide('Los Angeles to Las Vegas', 'chicago'), false);
  assert.equal(matchesGuide('Any route', ''), true);
});

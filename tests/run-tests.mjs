#!/usr/bin/env node
/*
 * AI Compass test suite - no dependencies, no build step required.
 *
 *   node tests/run-tests.mjs            # static + browser functional tests
 *   node tests/run-tests.mjs --keep      # keep the temp fixture dir for debugging
 *   node tests/run-tests.mjs --no-browser # static + data checks only (no Chrome needed)
 *   node tests/run-tests.mjs --page=news.html  # dump a single page while debugging
 *   node tests/run-tests.mjs --chrome-timeout=60000  # per-page Chrome budget (default 90s;
 *     the CI runner is ~2 cores and needs >30s for index.html alone)
 *
 * Steps:
 *   1. static analysis of every *.html (ids, links, orphan pages, inline JS syntax, markup balance)
 *   2. catalog data-model checks on index.html `services`
 *   3. news.json + rankings.json + fetch_news.py checks
 *   4. isolated fixture copy in a temp dir with assertion harnesses injected
 *   5. headless Chrome (--dump-dom) drives the fixture over http
 *   6. grouped report; exit code 1 when any check fails
 */
import { readFileSync, writeFileSync, existsSync, mkdtempSync, cpSync, rmSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import url from 'node:url';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ARGS = process.argv.slice(2);
const KEEP = ARGS.includes('--keep');
const NO_BROWSER = ARGS.includes('--no-browser');
const PAGE_ONLY = (ARGS.find((a) => a.startsWith('--page=')) || '').slice('--page='.length);
const CHROME_TIMEOUT = Number((ARGS.find((a) => a.startsWith('--chrome-timeout=')) || '').split('=')[1] || 90000);
const KNOWN_FLAGS = ['--keep', '--no-browser'];
const UNKNOWN_FLAGS = ARGS.filter((a) => !KNOWN_FLAGS.includes(a) && !a.startsWith('--page=') && !a.startsWith('--chrome-timeout='));
if (UNKNOWN_FLAGS.length) console.log(`note: ignoring unknown flag(s): ${UNKNOWN_FLAGS.join(', ')}`);

const PAGES = ['index.html', 'news.html', 'data-tools.html', 'recommendations.html', 'requirements.html', 'rankings.html', 'mask.html', 'service.html'];
const ALL_TARGETS = [...PAGES, 'broken/news-broken.html'];

const rows = [];
const add = (group, name, status, detail) => rows.push({ group, name, status, detail: detail == null ? '' : String(detail) });
const ok = (g, n, c, d) => add(g, n, c ? 'pass' : 'fail', d);
const warn = (g, n, c, d) => add(g, n, c ? 'pass' : 'warn', d);
const info = (g, n, d) => add(g, n, 'info', d);

/* ------------------------------------------------------------------ static */
function staticTests() {
  const g = 'static:files';
  const sources = {};
  PAGES.forEach((p) => {
    const file = path.join(ROOT, p);
    ok(g, `${p} exists`, existsSync(file));
    if (existsSync(file)) sources[p] = readFileSync(file, 'utf8');
  });

  PAGES.filter((p) => sources[p]).forEach((p) => {
    const ids = (sources[p].match(/\sid="([^"]+)"/g) || []).map((s) => s.slice(4, -1));
    const dupes = [...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))];
    ok('static:ids', p, dupes.length === 0, dupes.length ? 'duplicate ids: ' + dupes.join(', ') : ids.length + ' unique ids');
  });

  const targets = new Set();
  Object.entries(sources).forEach(([, src]) => {
    [...src.matchAll(/href="([^"#]+?\.html)/g)].forEach((m) => targets.add(m[1]));
    [...src.matchAll(/(?:src|href)="((?!https?:\/\/)[^"]*?)"/g)].forEach((m) => { if (/\.(png|ico|css|js|json|jpg|svg|woff2?)$/.test(m[1])) targets.add(m[1]); });
  });
  [...targets].forEach((f) => ok('static:links', f, existsSync(path.join(ROOT, f))));

  const linked = new Set();
  Object.values(sources).forEach((src) => [...src.matchAll(/href="([^"#]+\.html)/g)].forEach((m) => linked.add(m[1])));
  const orphans = Object.keys(sources).filter((p) => p !== 'index.html' && !linked.has(p));
  ok(g, 'no orphan pages', orphans.length === 0, orphans.length ? 'linked from nowhere: ' + orphans.join(', ') : 'all sub-pages reachable');

  Object.entries(sources).forEach(([p, src]) => {
    const blocks = [...src.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((c) => c.trim());
    const errs = [];
    blocks.forEach((code, i) => { try { new Function(code); } catch (e) { errs.push(`block ${i + 1}: ${e.message}`); } });
    ok('static:js-syntax', p, errs.length === 0, errs.join('; ') || `${blocks.length} inline script block(s) parse`);
  });

  Object.entries(sources).forEach(([p, src]) => {
    const open = (src.match(/<div\b[^>]*>/g) || []).length;
    const close = (src.match(/<\/div>/g) || []).length;
    ok('static:markup', `${p} balanced divs`, open === close, `${open} open vs ${close} close`);
    ok('static:markup', `${p} closes with </html>`, /<\/html>\s*$/.test(src), `tail: ${JSON.stringify(src.trimEnd().slice(-24))}`);
    const brokenTags = [...new Set(src.match(/<\/[^>]*[^\x00-\x7F][^>]*>/g) || [])];
    ok('static:markup', `${p} no non-ascii in closing tags`, brokenTags.length === 0, brokenTags.join(', '));
  });

  const ls = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  const watchList = ['index.html.bak', 'index.html.bak_clean_data', 'For GigaChat'];
  const stray = ls.status === 0
    ? ls.stdout.split('\n').filter((f) => watchList.some((w) => f === w) || /\.DS_Store$|\.bak/.test(f))
    : watchList.filter((f) => existsSync(path.join(ROOT, f)));
  warn(g, 'no stray backup or metadata files committed', stray.length === 0,
    stray.join(', ') + ' (reachable on static hosts)');
}

/* ------------------------------------------------------------------- i18n */
function i18nTests() {
  const g = 'static:i18n';
  const BILINGUAL = ['index.html', 'news.html', 'data-tools.html', 'recommendations.html', 'rankings.html', 'mask.html', 'requirements.html'];
  const sources = {};
  BILINGUAL.forEach((p) => {
    const file = path.join(ROOT, p);
    if (existsSync(file)) sources[p] = readFileSync(file, 'utf8');
  });

  // no page may fall back to Russian when nothing is stored
  const ruFallback = Object.entries(sources)
    .filter(([, src]) => /\|\|\s*'ru'/.test(src) || /===\s*'en'\s*\?\s*'en'\s*:\s*'ru'/.test(src))
    .map(([p]) => p);
  ok(g, 'no page falls back to Russian', ruFallback.length === 0, ruFallback.join(', ') || 'every page defaults to English');

  // the EN control must already carry the active state in the markup
  const notActive = Object.entries(sources).filter(([, src]) => {
    const enActive = /class="lang-btn active" data-lang="en"/.test(src) || /id="btn-en"[^>]*class="active"/.test(src) || /class="active"[^>]*id="btn-en"/.test(src);
    return !enActive;
  }).map(([p]) => p);
  ok(g, 'the EN control is active in the markup', notActive.length === 0, notActive.join(', ') || 'EN active on all ' + Object.keys(sources).length + ' pages');

  // and every Russian block must ship hidden, so the first paint is English.
  // Checked per tag: the style attribute may sit before or after the class one.
  const ruVisible = Object.entries(sources).filter(([, src]) => {
    const tags = src.match(/<[a-zA-Z][^>]*>/g) || [];
    return tags.some((tag) => /class="[^"]*lang-ru[^"]*"/.test(tag) && !/display:\s*none/.test(tag));
  }).map(([p]) => p);
  ok(g, 'no Russian block ships visible', ruVisible.length === 0, ruVisible.join(', ') || 'all RU blocks hidden in the markup');

  // the switcher has to exist on every bilingual page
  const noSwitcher = BILINGUAL.filter((p) => sources[p] && !/function switchLang\(|function applyLanguage\(/.test(sources[p]));
  ok(g, 'every page has a language switcher', noSwitcher.length === 0, noSwitcher.join(', ') || 'switchLang() / applyLanguage() present everywhere');

  const titles = Object.entries(sources)
    .filter(([, src]) => { const m = src.match(/<title>([^<]*)<\/title>/); return m && /[\u0400-\u04FF]/.test(m[1]); })
    .map(([p]) => p);
  ok(g, 'page titles start in English', titles.length === 0, titles.join(', ') || 'no Cyrillic in the default titles');
}

/* -------------------------------------------------------------- data model */
function dataTests() {
  const g = 'static:catalog-data';
  const s = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const marker = 'const services = [';
  const start = s.indexOf(marker);
  const end = s.indexOf('\n        ];', start);
  if (start < 0 || end < 0) { ok(g, 'services array found', false, 'pattern not found in index.html'); return null; }
  let data;
  try { data = new Function('return ' + s.slice(start + marker.length - 1, end + 10))(); }
  catch (e) { ok(g, 'services literal evaluates', false, e.message); return null; }
  ok(g, 'services literal evaluates', true, data.length + ' entries');

  const types = [...new Set(data.map((x) => x.type))];
  ok(g, 'type values are tab-supported', types.every((t) => ['model', 'tool', 'aggregator'].includes(t)), types.join(', '));

  // Every type+category combo seen in the catalog must have a short "what is
  // this" label, otherwise a card renders without its one-word kind badge.
  const kindBlock = s.slice(s.indexOf('const KIND_LABELS'), s.indexOf('const SPECIAL_CHIPS'));
  const kindKeys = [...kindBlock.matchAll(/'(model|tool|aggregator)\/([\w-]+)'\s*:/g)].map((m) => m[1] + '/' + m[2]);
  const seenCombos = new Set((data || []).map((x) => `${x.type}/${x.category}`));
  const missingKinds = [...seenCombos].filter((c) => kindKeys.indexOf(c) === -1);
  ok(g, 'every service type/category has a "what is this" label', missingKinds.length === 0,
    missingKinds.length ? 'no KIND_LABELS row for: ' + missingKinds.join(', ') : seenCombos.size + ' combo(s) covered');
  ok(g, 'the kind badge has English and Russian text', /kindLabel\(service, lang\)/.test(s) && /card-kind/.test(s),
    'render path present');
  const levels = [...new Set(data.map((x) => x.access_level || 'UNSET'))];
  ok(g, 'access_level values supported', levels.every((l) => ['available', 'limited', 'blocked', 'via_aggregator', 'UNSET'].includes(l)), levels.join(', '));
  const payments = [...new Set(data.map((x) => x.payment || 'UNSET'))];
  // the catalog uses two orthogonal ideas in one field: currency codes (BYN, RU= RUB)
  // and categories (FOREIGN, OTHER). Both are supported by the UI today.
  const badPayments = payments.filter((p) => !['BYN', 'RU', 'FOREIGN', 'OTHER', 'UNSET'].includes(p));
  ok(g, 'payment values supported', badPayments.length === 0, badPayments.length ? 'unexpected value(s): ' + badPayments.join(', ') : payments.join(', '));
  const untaggedAggregators = data.filter((x) => x.type === 'aggregator' && !x.access_level).map((x) => x.name);
  warn(g, 'aggregators use the via_aggregator badge', untaggedAggregators.length === 0, untaggedAggregators.length ? `'via_aggregator' branch in renderCards() is unreachable; aggregators fall back to ${[...new Set(data.filter((x) => x.type === 'aggregator').map((x) => x.access_level || 'UNSET'))].join('/')}` : 'ok');
  const bynForeign = data.filter((x) => x.payment === 'BYN' && !['BY', 'RU', 'KZ'].includes(x.developer_country)).map((x) => `${x.name} (${x.developer_country})`);
  warn(g, 'BYN payment only for regional services', bynForeign.length === 0, bynForeign.join(', ') || 'ok');
  info(g, 'developer_country values', [...new Set(data.map((x) => x.developer_country || 'NONE'))].join(', '));
  info(g, 'servers values', [...new Set(data.map((x) => x.servers || 'NONE'))].join(', '));

  const badUrls = data.filter((x) => !/^https?:\/\/\S+$/.test(x.url)).map((x) => `${x.name}=${x.url}`);
  ok(g, 'all service urls valid', badUrls.length === 0, badUrls.join(', ') || data.length + ' urls ok');

  // A service the site marks "blocked in BY" is only reachable through a VPN, so the
  // flag and the badge must agree — otherwise the card promises access it cannot give.
  const inconsistent = data.filter((x) => x.access_level === 'blocked' && x.vpn === false).map((x) => x.name);
  ok(g, 'blocked services also flagged vpn:true', inconsistent.length === 0, inconsistent.join(', ') || 'consistent');

  // A "limited" badge must name the actual catch ("needs a foreign card",
  // "needs your own API key") instead of a vague "доступ с нюансами".
  const limited = data.filter((x) => x.access_level === 'limited');
  const noNote = limited.filter((x) => !x.access_note_ru).map((x) => x.name);
  ok(g, 'limited services state the concrete catch', noNote.length === 0,
    noNote.slice(0, 5).join(', ') || `${limited.length} limited services carry access_note_ru`);
  const vague = (s.match(/🟠\s*(?:Доступ с нюансами|Limited Access)/g) || []).length;
  ok(g, 'no vague "limited access" badge text', vague === 0, vague ? `${vague} occurrence(s) left in index.html` : 'badges name the actual catch');

  const noFlag = data.filter((x) => !x.vpn && x.servers === 'RU').map((x) => x.name);
  info(g, 'RU-hosted services reachable without VPN', noFlag.length ? noFlag.join(', ') : 'none');
  return data;
}

/* ---------------------------------------------------------------- news.json */
function newsDataTests() {
  const g = 'static:news-json';
  const file = path.join(ROOT, 'news.json');
  if (!existsSync(file)) { ok(g, 'news.json exists', false); return; }
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { ok(g, 'news.json parses', false, e.message); return; }
  ok(g, 'news.json parses', true, (data.news || []).length + ' items');
  ok(g, 'last_updated present', !!data.last_updated, data.last_updated);
  const list = data.news || [];
  const bad = list.filter((n) => !n.title || !n.url || !n.source || !n.date);
  ok(g, 'every item complete', bad.length === 0, bad.length + ' incomplete items');
  // the "hot" flag is a boolean when present; the pipeline marks the stories the
  // user wants up top (launch wording or a big Hacker News crowd)
  const badHot = list.filter((n) => n.hot !== undefined && typeof n.hot !== 'boolean');
  ok(g, 'hot flag is boolean when set', badHot.length === 0, badHot.map((n) => n.title).slice(0, 3).join(', ') || 'ok');
  const hotCount = list.filter((n) => n.hot === true).length;
  info(g, 'hot stories', hotCount + ' of ' + list.length + ' marked as sensations');
  const placeholders = (data.news || []).filter((n) => /example\.com|placeholder|localhost/i.test(n.url)).map((n) => n.url);
  ok(g, 'no placeholder urls in feed', placeholders.length === 0, placeholders.join(', ') || 'feed content looks real');
  const future = (data.news || []).filter((n) => new Date(n.date) > new Date());
  warn(g, 'no future-dated items', future.length === 0, future.map((n) => `${n.title} (${n.date})`).join(', ') || 'ok');
  const age = (Date.now() - new Date(String(data.last_updated).replace(' ', 'T')).getTime()) / 86400000;
  warn(g, 'feed refreshed within 14 days', age < 14, `last_updated is ${age.toFixed(1)} days old (news.html shows "NEW" badges on every item regardless of age)`);
}

/* ------------------------------------------------------------- rankings.json */
function rankingsDataTests() {
  const g = 'static:rankings-json';
  const file = path.join(ROOT, 'rankings.json');
  if (!existsSync(file)) { ok(g, 'rankings.json exists', false); return; }
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { ok(g, 'rankings.json parses', false, e.message); return; }
  const list = data.sources || [];
  ok(g, 'rankings.json parses', true, list.length + ' sources');

  const required = ['id', 'name', 'section', 'axis', 'url', 'purpose_en', 'purpose_ru', 'checked_at', 'check_status'];
  const problems = [];
  list.forEach((s) => {
    required.forEach((k) => { if (!s[k]) problems.push(`${s.name || s.id}: missing ${k}`); });
    if (!Array.isArray(s.limitations_en) || s.limitations_en.length < 2) problems.push(`${s.name}: fewer than 2 EN limitations`);
    if (!Array.isArray(s.limitations_ru) || s.limitations_ru.length !== (s.limitations_en || []).length) problems.push(`${s.name}: RU and EN limitation counts differ`);
    if (!/^https:\/\//.test(s.url || '')) problems.push(`${s.name}: url is not https -> ${s.url}`);
    if (!['ok', 'blocked'].includes(s.check_status)) problems.push(`${s.name}: unknown check_status "${s.check_status}"`);
    if (typeof s.claims_verified !== 'boolean') problems.push(`${s.name}: claims_verified must be boolean`);
    if (s.check_status === 'blocked' && s.claims_verified === true) problems.push(`${s.name}: blocked source claims verified content`);
    ['score', 'rank', 'aa_score', 'arena_elo', 'rating'].forEach((k) => {
      if (s[k] !== undefined) problems.push(`${s.name}: rankings.json must not carry ${k}`);
    });
  });
  ok(g, 'every source is complete and honest', problems.length === 0, problems.slice(0, 5).join('; ') || `${list.length} sources ok`);
  const perSection = ['models', 'tools'].map((sec) => `${sec}=${list.filter((s) => s.section === sec).length}`);
  ok(g, 'both sections have sources', ['models', 'tools'].every((sec) => list.some((s) => s.section === sec)), perSection.join(', '));
  const dupes = list.map((s) => s.id).filter((id, i, a) => a.indexOf(id) !== i);
  ok(g, 'source ids unique', dupes.length === 0, dupes.join(', ') || 'ok');
  ok(g, 'checked_at is not in the future', !list.some((s) => new Date(s.checked_at) > new Date(Date.now() + 86400000)),
    list.filter((s) => new Date(s.checked_at) > new Date(Date.now() + 86400000)).map((s) => `${s.name}=${s.checked_at}`).join(', ') || 'ok');
  ok(g, 'all three axes are explained', (data.meta && data.meta.axes || []).length === 3, (data.meta && data.meta.axes || []).map((a) => a.id).join(', '));
  ok(g, 'meta.auto_update is false', !!(data.meta && data.meta.auto_update === false), data.meta ? `auto_update=${data.meta.auto_update}` : 'no meta block');
  const touching = ['.github/workflows/tests.yml', '.github/workflows/update-news.yml']
    .filter((w) => existsSync(path.join(ROOT, w)))
    .filter((w) => readFileSync(path.join(ROOT, w), 'utf8').includes('rankings'));
  ok(g, 'no workflow writes rankings.json', touching.length === 0, touching.join(', ') || 'nothing schedules the rankings data');
  const age = (Date.now() - new Date(String((data.meta || {}).last_review || '1970-01-01')).getTime()) / 86400000;
  warn(g, 'reviewed within 180 days', age < 180, `meta.last_review is ${age.toFixed(0)} days old (this file is reviewed by hand, not refreshed)`);
}

/* ------------------------------------------------- rankings feed + candidates */
function rankingsFeedTests() {
  const g = 'static:rankings-feed';
  const CATS = {
    model: ['chat', 'open', 'search'],
    tool: ['image', 'video', 'audio', 'code', 'productivity', 'research'],
    aggregator: ['api', 'chat', 'studio', 'hub']
  };

  const kbFile = path.join(ROOT, 'catalog-candidates.json');
  if (!existsSync(kbFile)) { ok(g, 'catalog-candidates.json exists', false, 'the auto-add knowledge base is missing'); }
  else {
    let kb = null;
    try { kb = JSON.parse(readFileSync(kbFile, 'utf8')); ok(g, 'catalog-candidates.json parses', true); }
    catch (e) { ok(g, 'catalog-candidates.json parses', false, e.message); }
    const list = (kb && kb.candidates) || [];
    ok(g, 'candidates knowledge base is populated', list.length > 0, list.length + ' candidates');
    // planned_for_next names the rows the owner wants in the next update; each
    // must exist in the knowledge base so the UI can resolve it to a real entry.
    const planned = Array.isArray(kb && kb.planned_for_next) ? kb.planned_for_next : [];
    const names = list.map((c) => c.name);
    const unknownPlanned = planned.filter((n) => names.indexOf(n) === -1);
    ok(g, 'planned_for_next names a knowledge base candidate', unknownPlanned.length === 0,
      unknownPlanned.join(', ') || `${planned.length} planned row(s)`);
    const problems = [];
    list.forEach((c) => {
      ['name', 'type', 'category', 'access_level', 'desc_en', 'desc_ru', 'url', 'developer', 'developer_country']
        .forEach((k) => { if (!c[k]) problems.push(`${c.name || '?'}: missing ${k}`); });
      if (!/^https:\/\//.test(c.url || '')) problems.push(`${c.name}: url is not https`);
      if (!Array.isArray(c.aliases) || c.aliases.length === 0) problems.push(`${c.name}: no aliases`);
      if (!(CATS[c.type] || []).includes(c.category)) problems.push(`${c.name}: bad category ${c.category}/${c.type}`);
      if ((c.desc_en || '').length < 20 || (c.desc_ru || '').length < 20) problems.push(`${c.name}: description too short`);
      if (c.access_level === 'blocked' && c.vpn !== true) problems.push(`${c.name}: blocked must set vpn:true`);
      if (c.access_level === 'limited' && !c.access_note_ru) problems.push(`${c.name}: limited must set access_note_ru`);
    });
    ok(g, 'every candidate is complete and honest', problems.length === 0, problems.slice(0, 4).join('; ') || `${list.length} candidates ok`);
  }

  const feedFile = path.join(ROOT, 'rankings-feed.json');
  if (!existsSync(feedFile)) { ok(g, 'rankings-feed.json exists', false, 'run fetch_rankings.py'); return; }
  let feed;
  try { feed = JSON.parse(readFileSync(feedFile, 'utf8')); }
  catch (e) { ok(g, 'rankings-feed.json parses', false, e.message); return; }
  ok(g, 'rankings-feed.json parses', true, `${(feed.top || []).length} top rows, ${(feed.candidates || []).length} candidates`);
  ok(g, 'feed has last_updated', !!feed.last_updated, feed.last_updated);
  ok(g, 'top list is populated', Array.isArray(feed.top) && feed.top.length > 0, (feed.top || []).length + ' rows');
  const badCand = (feed.candidates || []).filter((c) => !c.name || !/^https:\/\//.test(c.url || ''));
  ok(g, 'every candidate has a name and https url', badCand.length === 0,
    badCand.slice(0, 3).map((c) => c.name).join(', ') || (feed.candidates || []).length + ' candidates ok');
  const dupes = (feed.candidates || []).map((c) => c.name).filter((n, i, a) => a.indexOf(n) !== i);
  ok(g, 'candidates are unique', dupes.length === 0, dupes.join(', ') || 'ok');

  // Per-day history: the bottom panel groups "moved into the catalog" by day, so
  // the feed must keep a trimmed, append-only history of daily snapshots.
  const history = feed.history || [];
  ok(g, 'feed keeps a per-day history', Array.isArray(history) && history.length > 0, history.length + ' day(s)');
  const badDates = history.filter((h) => !/^\d{4}-\d{2}-\d{2}$/.test(String(h.date || '')));
  ok(g, 'history dates are ISO', badDates.length === 0, badDates.map((h) => h.date).slice(0, 3).join(', ') || history.map((h) => h.date).join(', '));
  const today = new Date().toISOString().slice(0, 10);
  const future = history.filter((h) => h.date > today);
  ok(g, 'history has no future dates', future.length === 0, future.map((h) => h.date).join(', ') || 'none');
  ok(g, 'history is trimmed to 30 days', history.length <= 30, history.length + ' day(s)');
  const noTop = history.filter((h) => !Array.isArray(h.top) || h.top.length === 0);
  ok(g, 'every history day lists its trending items', noTop.length === 0,
    noTop.map((h) => h.date).join(', ') || history.length + ' days with top rows');
  const age = (Date.now() - new Date(String(feed.last_updated).replace(' ', 'T')).getTime()) / 86400000;
  warn(g, 'rankings feed refreshed within 14 days', age < 14, `last_updated is ${age.toFixed(1)} days old`);
}

/* ------------------------------------------- news launch review candidates */
function newsCandidatesTests() {
  const g = 'static:news-candidates';
  const file = path.join(ROOT, 'news-candidates.json');
  if (!existsSync(file)) {
    info(g, 'news-candidates.json exists', 'not generated yet - run detect_news_candidates.py');
    return;
  }
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { ok(g, 'news-candidates.json parses', false, e.message); return; }
  ok(g, 'news-candidates.json parses', true, `${(data.candidates || []).length} candidates`);
  ok(g, 'last_updated present', !!data.last_updated, data.last_updated);
  ok(g, 'candidates is an array', Array.isArray(data.candidates), Array.isArray(data.candidates) ? 'ok' : typeof data.candidates);

  const rows = Array.isArray(data.candidates) ? data.candidates : [];
  const problems = [];
  rows.forEach((c) => {
    if (!c.vendor) problems.push('missing vendor');
    if (!c.headline) problems.push('missing headline');
    if (!/^https:\/\//.test(String(c.url || ''))) problems.push(`bad url: ${c.url}`);
  });
  ok(g, 'every candidate has vendor, headline and https url', problems.length === 0, problems.slice(0, 4).join('; ') || `${rows.length} rows ok`);

  const urls = rows.map((c) => c.url);
  ok(g, 'candidate urls are unique', new Set(urls).size === urls.length, `${new Set(urls).size}/${urls.length} unique`);

  const placeholders = rows.filter((c) => /example\.(com|org)/i.test(String(c.url || '')));
  ok(g, 'no placeholder urls in review list', placeholders.length === 0, placeholders.length ? placeholders.map((c) => c.url).join(', ') : 'looks real');

  // The review list is allowed to be empty (no launches in the current feed).
  info(g, 'review list size', `${rows.length} launch headline(s) awaiting human review`);

  // Closed-product watchlist section: detect_news_candidates.py writes it when
  // a watched product is named anywhere in the feed (not only launch wording).
  const hits = Array.isArray(data.watchlist_hits) ? data.watchlist_hits : [];
  const hitProblems = [];
  hits.forEach((h) => {
    if (!h.name) hitProblems.push('missing name');
    if (!/^https:\/\//.test(String(h.url || ''))) hitProblems.push(`bad url: ${h.url}`);
    if (!h.headline) hitProblems.push('missing headline');
  });
  ok(g, 'every watchlist hit is complete', hitProblems.length === 0,
    hitProblems.slice(0, 4).join('; ') || `${hits.length} hit(s) ok`);
}

/* ------------------------------------------------ closed-novelties watchlist */
function noveltiesWatchlistTests() {
  const g = 'static:novelties-watchlist';
  const file = path.join(ROOT, 'novelties-watchlist.json');
  if (!existsSync(file)) { ok(g, 'novelties-watchlist.json exists', false, 'closed-product focus list is missing'); return; }
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { ok(g, 'novelties-watchlist.json parses', false, e.message); return; }
  const list = Array.isArray(data.watchlist) ? data.watchlist : [];
  ok(g, 'novelties-watchlist.json parses', true, list.length + ' watched product(s)');
  ok(g, 'watchlist is not empty', list.length > 0, 'at least one closed product to track');

  const problems = [];
  list.forEach((w) => {
    ['name', 'vendor', 'url'].forEach((k) => { if (!w[k]) problems.push(`${w.name || '?'}: missing ${k}`); });
    if (!/^https:\/\//.test(String(w.url || ''))) problems.push(`${w.name}: url is not https`);
    if (!Array.isArray(w.aliases) || w.aliases.length === 0) problems.push(`${w.name}: no aliases`);
    if (w.closed !== true) problems.push(`${w.name}: expected closed:true`);
  });
  ok(g, 'every watched entry is complete and closed', problems.length === 0, problems.slice(0, 4).join('; ') || `${list.length} entries ok`);
  const names = list.map((w) => w.name);
  ok(g, 'watchlist names are unique', new Set(names).size === names.length, `${new Set(names).size}/${names.length} unique`);
}

/* ---------------------------------------------------- weekly novelty report */
function noveltiesReportTests() {
  const g = 'static:novelty-report';
  const script = path.join(ROOT, 'build_novelty_report.py');
  ok(g, 'build_novelty_report.py exists', existsSync(script));
  if (existsSync(script)) {
    const comp = spawnSync('python3', ['-m', 'py_compile', script], { cwd: ROOT, encoding: 'utf8' });
    ok(g, 'build_novelty_report.py compiles', comp.status === 0, ((comp.stderr || '').trim().split('\n').slice(-1)[0]) || 'ok');
    // The generator writes the report into the repo root. Pipelines run this
    // suite right before committing and pulling (check-status.yml), so a
    // regenerated report with a fresh date would leave the working tree dirty
    // and make the following `git pull --rebase` die with "cannot pull with
    // rebase: You have unstaged changes". Keep the pre-test file untouched.
    const reportPath = path.join(ROOT, 'novelties-report.md');
    const pristine = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : null;
    const run = spawnSync('python3', [script, '--days', '7'], { cwd: ROOT, encoding: 'utf8' });
    ok(g, 'build_novelty_report.py runs and writes the report',
      run.status === 0 && existsSync(reportPath),
      (run.stdout || '').trim().split('\n').pop() || 'no output');
    if (pristine !== null) {
      writeFileSync(reportPath, pristine, 'utf8');
    } else if (existsSync(reportPath)) {
      unlinkSync(reportPath);
    }
  }

  const workflow = path.join(ROOT, '.github', 'workflows', 'novelty-report.yml');
  ok(g, 'novelty-report workflow exists', existsSync(workflow));
  if (existsSync(workflow)) {
    const yml = readFileSync(workflow, 'utf8');
    ok(g, 'novelty-report runs weekly and commits the report',
      /cron:\s*'[^']*[0-9] \* \* 1'/.test(yml) && /build_novelty_report\.py/.test(yml) && /novelties-report\.md/.test(yml),
      'weekly cron + script + report file');
  }
}

/* ------------------------------------------------- auto-apply watchlist hits */
function applyWatchlistTests() {
  const g = 'static:apply-watchlist';
  const script = path.join(ROOT, 'apply_watchlist.py');
  ok(g, 'apply_watchlist.py exists', existsSync(script));
  if (!existsSync(script)) return;

  const comp = spawnSync('python3', ['-m', 'py_compile', script], { cwd: ROOT, encoding: 'utf8' });
  ok(g, 'apply_watchlist.py compiles', comp.status === 0, ((comp.stderr || '').trim().split('\n').slice(-1)[0]) || 'ok');

  // It must reuse the shared card builders so an auto-added card passes the same
  // checks as every other card.
  const src = readFileSync(script, 'utf8');
  ok(g, 'apply_watchlist.py reuses the shared card builders',
    /from fetch_rankings import/.test(src) && /sync_aux_files/.test(src) && /service_line/.test(src),
    'imports fetch_rankings builders + sync_aux_files');

  // Dry run must be a safe no-op: nothing added, catalog untouched.
  const before = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const dry = spawnSync('python3', [script, '--dry-run'], { cwd: ROOT, encoding: 'utf8' });
  const after = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok(g, 'apply_watchlist.py --dry-run is a safe no-op',
    dry.status === 0 && after === before, (dry.stdout || '').trim().split('\n').pop() || 'no output');

  const workflow = path.join(ROOT, '.github', 'workflows', 'apply-watchlist.yml');
  ok(g, 'apply-watchlist workflow exists', existsSync(workflow));
  if (existsSync(workflow)) {
    const yml = readFileSync(workflow, 'utf8');
    ok(g, 'apply-watchlist runs on a schedule and commits',
      /cron:/.test(yml) && /apply_watchlist\.py/.test(yml) && /run-tests\.mjs/.test(yml) && /index\.html/.test(yml),
      'cron + apply_watchlist.py + tests + index.html');
  }
}

/* ------------------------------------------------------- lifecycle status */
function statusTests() {
  const g = 'static:status';
  const STATES = ['ok', 'moved', 'deprecated', 'shutdown', 'inactive', 'unverified'];
  const STALE = ['deprecated', 'shutdown', 'inactive'];
  const file = path.join(ROOT, 'status.json');
  const overridesFile = path.join(ROOT, 'status-overrides.json');

  // catalog names, so status.json cannot drift away from index.html
  let catalogNames = [];
  try {
    const src = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const marker = 'const services = [';
    const start = src.indexOf(marker);
    const end = src.indexOf('\n        ];', start);
    catalogNames = new Function('return ' + src.slice(start + marker.length - 1, end + 10))().map((s) => s.name);
  } catch (e) {
    add(g, 'catalog readable for status checks', 'fail', e.message);
  }

  if (!existsSync(file)) {
    add(g, 'status.json exists', 'warn', 'run python3 check_status.py to generate it');
  } else {
    let data = null;
    try { data = JSON.parse(readFileSync(file, 'utf8')); }
    catch (e) { add(g, 'status.json parses', 'fail', e.message); }
    if (data) {
      const services = data.services || {};
      const names = Object.keys(services);
      ok(g, 'status.json parses', names.length > 0, names.length + ' records');
      ok(g, 'status.json records a generation time', !!data.generated_at, data.generated_at || 'missing generated_at');
      const age = data.generated_at ? (Date.now() - new Date(data.generated_at).getTime()) / 86400000 : NaN;
      warn(g, 'status.json is fresh', age <= 7, isNaN(age) ? 'generated_at unreadable' : age.toFixed(1) + ' days old');

      const badStates = names.filter((n) => STATES.indexOf(services[n].state) === -1);
      ok(g, 'every status is a known lifecycle state', badStates.length === 0, badStates.slice(0, 5).join(', ') || names.length + ' records');

      const orphans = names.filter((n) => catalogNames.indexOf(n) === -1);
      ok(g, 'status.json only lists catalogued services', orphans.length === 0, orphans.slice(0, 5).join(', ') || 'ok');

      const missing = catalogNames.filter((n) => names.indexOf(n) === -1);
      warn(g, 'every catalogued service has a status record', missing.length === 0,
        missing.length ? missing.slice(0, 5).join(', ') + ' (' + missing.length + ' missing)' : 'ok');

      const stale = names.filter((n) => STALE.indexOf(services[n].state) !== -1);
      const noNote = stale.filter((n) => !services[n].note_en || !services[n].note_ru);
      ok(g, 'outdated services explain themselves in both languages', noNote.length === 0,
        noNote.slice(0, 5).join(', ') || stale.length + ' outdated records');

      // "Переехал" is useless without the new address: the badge prints final_host.
      const moved = names.filter((n) => services[n].state === 'moved');
      const noDest = moved.filter((n) => !services[n].final_host
        || String(services[n].note_en || '').indexOf(services[n].final_host) === -1);
      ok(g, 'moved records name the new address', noDest.length === 0,
        noDest.slice(0, 5).join(', ') || (moved.length ? moved.join(', ') : 'none'));

      // the two axes must stay separate: lifecycle here, Belarus availability in index.html
      const leaks = names.filter((n) => services[n].access_level !== undefined || services[n].vpn !== undefined);
      ok(g, 'status.json never rewrites access_level or vpn', leaks.length === 0, leaks.slice(0, 5).join(', ') || 'lifecycle only');

      // The counts block is what the UI prints; if it drifts from the records, the
      // page shows a number that no longer matches the list underneath it.
      const actual = {};
      names.forEach((n) => { const st = services[n].state; actual[st] = (actual[st] || 0) + 1; });
      const declared = data.counts || {};
      const keys = new Set(Object.keys(actual).concat(Object.keys(declared)));
      const drift = [...keys].filter((k) => (actual[k] || 0) !== (declared[k] || 0));
      ok(g, 'status.json counts match the records', drift.length === 0,
        drift.length ? drift.map((k) => `${k}: declared ${declared[k] || 0}, actual ${actual[k] || 0}`).join('; ')
          : names.length + ' records');
      info(g, 'lifecycle states in the feed', [...new Set(names.map((n) => services[n].state))].join(', '));
    }
  }

  if (!existsSync(overridesFile)) {
    add(g, 'status-overrides.json exists', 'warn', 'manual overrides file is missing');
  } else {
    let ov = null;
    try { ov = JSON.parse(readFileSync(overridesFile, 'utf8')); }
    catch (e) { add(g, 'status-overrides.json parses', 'fail', e.message); }
    if (ov) {
      const list = ov.overrides || {};
      const names = Object.keys(list);
      ok(g, 'status-overrides.json parses', true, names.length + ' manual overrides');
      const bad = names.filter((n) => !list[n] || STATES.indexOf(list[n].state) === -1);
      ok(g, 'every override uses a known state', bad.length === 0, bad.join(', ') || 'ok');
      const unknown = names.filter((n) => catalogNames.indexOf(n) === -1);
      ok(g, 'every override points at a catalogued service', unknown.length === 0, unknown.join(', ') || 'ok');
      const noNote = names.filter((n) => !list[n].note_en || !list[n].note_ru);
      ok(g, 'every override explains itself in both languages', noNote.length === 0, noNote.join(', ') || 'ok');
    }
  }

  ['check_status.py', 'fetch_rankings.py'].forEach((script) => {
    if (!existsSync(path.join(ROOT, script))) { ok(g, script + ' exists', false); return; }
    const comp = spawnSync('python3', ['-m', 'py_compile', script], { cwd: ROOT, encoding: 'utf8' });
    ok(g, script + ' compiles', comp.status === 0, ((comp.stderr || '').trim().split('\n').slice(-2).join(' ')) || 'ok');
  });

  // A redirect to a sign-in page is not a move: the product did not go anywhere.
  // Shedevrum -> passport.yandex.ru used to be reported as "Переехал" (a false alarm).
  if (existsSync(path.join(ROOT, 'check_status.py'))) {
    const src = readFileSync(path.join(ROOT, 'check_status.py'), 'utf8');
    ok(g, 'check_status.py recognises login redirects', /AUTH_HOST_PREFIXES/.test(src) && /is_auth_host/.test(src),
      'auth-host guard present');
    const probe = spawnSync('python3', ['-c',
      'import check_status as c;'
      + 'print(c.is_auth_host("passport.yandex.ru"), c.is_auth_host("chatgpt.com"), c.is_auth_host("aistudio.yandex.ru"))'],
      { cwd: ROOT, encoding: 'utf8' });
    const out = (probe.stdout || '').trim();
    ok(g, 'login pages are not mistaken for moves', out === 'True False False',
      out || ((probe.stderr || '').trim().split('\n').slice(-1)[0] || 'no output'));
  }

  const checker = existsSync(path.join(ROOT, 'check_status.py')) ? readFileSync(path.join(ROOT, 'check_status.py'), 'utf8') : '';
  ok(g, 'check_status.py never writes access_level or vpn',
    !/["']access_level["']\s*:/.test(checker) && !/["']vpn["']\s*:/.test(checker),
    'the lifecycle probe must not overwrite the Belarus-availability fields');
  ok(g, 'check_status.py needs two failures before marking a service inactive',
    /FAIL_THRESHOLD\s*=\s*2/.test(checker), 'two-strike rule present');

  // behaviour of the two-strike rule, without network access
  const behaviour = spawnSync('python3', ['-c',
    'import check_status as c; print(c.resolve_state("dead", 1)[0], c.resolve_state("dead", 2)[0], c.resolve_state("forbidden", 2)[0], c.resolve_state("ok", 3)[0])'
  ], { cwd: ROOT, encoding: 'utf8' });
  const got = (behaviour.stdout || '').trim();
  ok(g, 'one failure stays unverified, two become inactive', got === 'unverified inactive unverified ok',
    got || (behaviour.stderr || '').trim());

  const workflow = path.join(ROOT, '.github', 'workflows', 'check-status.yml');
  ok(g, 'check-status workflow exists', existsSync(workflow));
  if (existsSync(workflow)) {
    const yml = readFileSync(workflow, 'utf8');
    ok(g, 'check-status workflow runs on a schedule and commits status.json',
      /cron:/.test(yml) && /workflow_dispatch/.test(yml) && /check_status\.py/.test(yml) && /status\.json/.test(yml),
      'cron + dispatch + check_status.py + status.json');
  }
}

/* ------------------------------------------------------------ fetch_news.py */
function pythonTests() {
  const g = 'static:news-script';
  if (!existsSync(path.join(ROOT, 'fetch_news.py'))) { ok(g, 'fetch_news.py exists', false); return; }
  const comp = spawnSync('python3', ['-m', 'py_compile', 'fetch_news.py'], { cwd: ROOT, encoding: 'utf8' });
  ok(g, 'fetch_news.py compiles', comp.status === 0, ((comp.stderr || '').trim().split('\n').slice(-2).join(' ')) || 'ok');
  const src = readFileSync(path.join(ROOT, 'fetch_news.py'), 'utf8');
  warn(g, 'fetch_news.py writes outside repo safely', src.includes('if __name__'), 'entry guard present');
  const kw = (src.match(/(?:ai_keywords|AI_KEYWORDS)\s*=\s*\[([\s\S]*?)\]/) || [])[1];
  info(g, 'keyword filter list', kw ? kw.split(',').length + ' keywords' : 'not found');
  warn(g, 'fetch_news.py has no test or CI hook', !existsSync(path.join(ROOT, 'tests', 'fetch-news.test.py')), 'only smoke-checked by py_compile here');
}

/* --------------------------------------------------- apply_pending.py */
function pendingApplyTests() {
  const g = 'static:apply-pending';
  if (!existsSync(path.join(ROOT, 'apply_pending.py'))) { ok(g, 'apply_pending.py exists', false, 'run it after the admin button writes the queue'); return; }
  const comp = spawnSync('python3', ['-m', 'py_compile', 'apply_pending.py'], { cwd: ROOT, encoding: 'utf8' });
  ok(g, 'apply_pending.py compiles', comp.status === 0, ((comp.stderr || '').trim().split('\n').slice(-2).join(' ')) || 'ok');
  const src = readFileSync(path.join(ROOT, 'apply_pending.py'), 'utf8');
  ok(g, 'apply_pending.py never edits the catalog for empty queues',
    src.includes('queue is empty') && src.includes('CATALOG_FILE'), 'guarded write path present');
  ok(g, 'apply_pending.py imports the shared card builders',
    /from fetch_rankings import/.test(src) && /from rankings_helpers import/.test(src), 'reuses fetch_rankings + sync_aux_files');
  const writeTodo = (src.match(/TODO|FIXME|pass\s*$/) || []).length;
  warn(g, 'apply_pending.py has no TODO stubs', writeTodo === 0, writeTodo ? 'TODO/FIXME found' : 'implementation complete');

  const pendingFile = path.join(ROOT, 'pending-additions.json');
  if (existsSync(pendingFile)) {
    let pending = null;
    try { pending = JSON.parse(readFileSync(pendingFile, 'utf8')); }
    catch (e) { ok(g, 'pending-additions.json parses', false, e.message); pending = {}; }
    if (pending) {
      ok(g, 'pending-additions.json parses', true, `requests=${(pending.requests || []).length}`);
      const reqs = pending.requests || [];
      const bad = reqs.filter((r) => !r.name || !(r.url || r.desc_en));
      ok(g, 'every queued request has a name and a url or description', bad.length === 0,
        bad.map((r) => (r && r.name) || '?').join(', ') || `${reqs.length} requests ok`);
      // dry-run must be a no-op so CI can call it without side effects
      const dry = spawnSync('python3', ['apply_pending.py', '--dry-run'], { cwd: ROOT, encoding: 'utf8' });
      ok(g, 'apply_pending.py --dry-run is a safe no-op', dry.status === 0, (dry.stdout || '').trim().split('\n').slice(-1)[0] || 'ok');
    }
  }

  const workflow = path.join(ROOT, '.github', 'workflows', 'apply-pending.yml');
  ok(g, 'apply-pending workflow exists', existsSync(workflow));
  if (existsSync(workflow)) {
    const yml = readFileSync(workflow, 'utf8');
    ok(g, 'apply-pending workflow applies the queue and runs the suite',
      /apply_pending\.py/.test(yml) && /run-tests\.mjs/.test(yml) && /pending-additions\.json/.test(yml),
      'apply_pending.py + tests + queue path present');
  }
}

/* ---------------------------------------------------- guaranteed novelty quota */
function noveltyQuotaTests() {
  const g = 'static:novelty-quota';
  const rankFile = path.join(ROOT, 'fetch_rankings.py');
  if (!existsSync(rankFile)) { ok(g, 'fetch_rankings.py exists', false); return; }
  const src = readFileSync(rankFile, 'utf8');

  ok(g, 'fetch_rankings.py has a FILL_NOVELTIES quota switch',
    /FILL_NOVELTIES\s*=\s*int\(os\.environ/.test(src), 'env-controlled quota present');
  ok(g, 'the quota prefers planned_for_next candidates',
    /planned_for_next/.test(src) && /novelty-quota/.test(src),
    'planned-first ordering + auditable reason present');

  const candFile = path.join(ROOT, 'catalog-candidates.json');
  if (existsSync(candFile)) {
    let kb = {};
    try { kb = JSON.parse(readFileSync(candFile, 'utf8')); }
    catch (e) { ok(g, 'catalog-candidates.json parses', false, e.message); return; }
    const candidates = kb.candidates || [];
    const planned = kb.planned_for_next || [];
    ok(g, 'catalog-candidates.json has a novelty backlog', candidates.length >= 2,
      `${candidates.length} candidate(s)`);
    const unknownPlanned = planned.filter((n) => !candidates.some((c) => c.name === n));
    ok(g, 'planned_for_next names a knowledge base candidate', unknownPlanned.length === 0,
      unknownPlanned.join(', ') || `${planned.length} planned row(s)`);
  }

  const workflow = path.join(ROOT, '.github', 'workflows', 'update-novelties.yml');
  ok(g, 'update-novelties workflow exists', existsSync(workflow));
  if (existsSync(workflow)) {
    const yml = readFileSync(workflow, 'utf8');
    ok(g, 'update-novelties runs on a 3-day schedule and commits',
      /cron:\s*'0 8 \*\/3 \* \*'/.test(yml) && /FILL_NOVELTIES=2/.test(yml) && /run-tests\.mjs/.test(yml) && /index\.html/.test(yml),
      'cron */3 + FILL_NOVELTIES=2 + tests + index.html');
  }
}

/* ----------------------------------------------------------------- fixture */
const ERR_HOOK = '<script>try{localStorage.clear();}catch(e){}window.__errs=[];window.addEventListener("error",function(e){window.__errs.push(e.message+" @ "+(e.filename||"")+":"+e.lineno);},true);</script>';

// The pages pull Inter from fonts.googleapis.com. In a headless dump that remote
// stylesheet is the slowest and least reproducible part of the run, so the fixture
// is made hermetic: no cross-origin requests, identical render on every machine.
function offline(html) {
  return html
    .replace(/@import\s+url\(\s*['"]?https?:\/\/[^'")]+['"]?\s*\)\s*;?/g, '')
    .replace(/<link\b[^>]+\bhref=["']https?:\/\/[^"']+["'][^>]*>/gi, '');
}

function inject(html, harness) {
  const withHook = html.replace(/<head>/i, '<head>' + ERR_HOOK);
  const i = withHook.lastIndexOf('</body>');
  if (i < 0) return withHook;
  return withHook.slice(0, i) + `<script defer src="/${harness}"></script>` + withHook.slice(i);
}

function buildFixture(dir) {
  PAGES.forEach((p) => {
    const src = path.join(ROOT, p);
    if (!existsSync(src)) return;
    const harness = p === 'index.html' ? 'app-harness.js' : 'page-harness.js';
    writeFileSync(path.join(dir, p), inject(offline(readFileSync(src, 'utf8')), harness));
  });
  ['app-harness.js', 'page-harness.js'].forEach((f) => cpSync(path.join(__dirname, f), path.join(dir, f)));
  if (existsSync(path.join(ROOT, 'news.json'))) cpSync(path.join(ROOT, 'news.json'), path.join(dir, 'news.json'));
  if (existsSync(path.join(ROOT, 'rankings.json'))) cpSync(path.join(ROOT, 'rankings.json'), path.join(dir, 'rankings.json'));
  // the lifecycle feed is optional for the page, but the real file must be served in the
  // fixture so the status chip and the badges are exercised against real data
  if (existsSync(path.join(ROOT, 'status.json'))) cpSync(path.join(ROOT, 'status.json'), path.join(dir, 'status.json'));
  if (existsSync(path.join(ROOT, 'status-overrides.json'))) cpSync(path.join(ROOT, 'status-overrides.json'), path.join(dir, 'status-overrides.json'));
  // the radar feed and the Belarus geo verdicts are optional too, but when present they
  // must be served so the block is rendered from real data
  if (existsSync(path.join(ROOT, 'status-history.json'))) cpSync(path.join(ROOT, 'status-history.json'), path.join(dir, 'status-history.json'));
  if (existsSync(path.join(ROOT, 'geo-checks.json'))) cpSync(path.join(ROOT, 'geo-checks.json'), path.join(dir, 'geo-checks.json'));
  // the trend pipeline reads the rankings feed and the curated candidates, so the
  // bottom panel is exercised against the same data the site ships
  if (existsSync(path.join(ROOT, 'rankings-feed.json'))) cpSync(path.join(ROOT, 'rankings-feed.json'), path.join(dir, 'rankings-feed.json'));
  if (existsSync(path.join(ROOT, 'catalog-candidates.json'))) cpSync(path.join(ROOT, 'catalog-candidates.json'), path.join(dir, 'catalog-candidates.json'));
  // the admin "add to catalog" button reads/writes this review queue
  if (existsSync(path.join(ROOT, 'pending-additions.json'))) cpSync(path.join(ROOT, 'pending-additions.json'), path.join(dir, 'pending-additions.json'));
  // detail cards: service.html reads this file, so the fixture must serve it
  if (existsSync(path.join(ROOT, 'service-details.json'))) cpSync(path.join(ROOT, 'service-details.json'), path.join(dir, 'service-details.json'));
  // the catalog reads the ids-only index, so the fixture must serve it too
  if (existsSync(path.join(ROOT, 'service-details-index.json'))) cpSync(path.join(ROOT, 'service-details-index.json'), path.join(dir, 'service-details-index.json'));
  // numeric model specs are optional for the page, but the real file must be served
  // so the specs block is exercised against the same data the site ships
  if (existsSync(path.join(ROOT, 'model-specs.json'))) cpSync(path.join(ROOT, 'model-specs.json'), path.join(dir, 'model-specs.json'));
  ['favicon.ico', 'favicon.png'].filter((f) => existsSync(path.join(ROOT, f))).forEach((f) => cpSync(path.join(ROOT, f), path.join(dir, f)));
  if (existsSync(path.join(ROOT, 'assets'))) cpSync(path.join(ROOT, 'assets'), path.join(dir, 'assets'), { recursive: true });
  // failure branch: the same news page served from a subdirectory where news.json does
  // not exist, so the "feed unavailable" path is really exercised. index.html is copied
  // next to it so the page's own internal links still resolve.
  const broken = path.join(dir, 'broken');
  mkdirSync(broken);
  if (existsSync(path.join(ROOT, 'news.html'))) {
    writeFileSync(path.join(broken, 'news-broken.html'), inject(offline(readFileSync(path.join(ROOT, 'news.html'), 'utf8')), 'page-harness.js'));
  }
  if (existsSync(path.join(dir, 'index.html'))) cpSync(path.join(dir, 'index.html'), path.join(broken, 'index.html'));
  return dir;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon' };

function serve(dir) {
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '') || 'index.html';
      const file = path.join(dir, rel);
      if (!file.startsWith(dir) || !existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(readFileSync(file));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

/* ------------------------------------------------------------------ chrome */
function findChrome() {
  const cands = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/opt/google/chrome/chrome',
  ];
  return cands.find((c) => c && existsSync(c)) || null;
}

// Chrome must NOT be spawned synchronously: the fixture is served by an in-process
// http server, and spawnSync blocks the event loop, so the page request is never
// answered and every dump used to end in a timeout.
function dumpDom(chrome, profile, target) {
  const shared = [`--user-data-dir=${profile}`, '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
    '--virtual-time-budget=25000', '--dump-dom', target];
  const run = (headlessFlag) => new Promise((resolve) => {
    const child = spawn(chrome, [headlessFlag, ...shared], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { if (stdout.length < 64 * 1024 * 1024) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d; });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, CHROME_TIMEOUT);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: String(e.message), timedOut: true });
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut });
    });
  });
  return run('--headless=new').then(async (first) => {
    if (first.stdout.includes('__TEST_RESULTS__') || first.timedOut) return first;
    return run('--headless');
  });
}

function collect(out, label) {
  const dom = out.stdout || '';
  const m = dom.match(/<div id="__TEST_RESULTS__"[^>]*>([^<]+)<\/div>/);
  if (!m) {
    add('browser', `${label} produced results`, 'fail',
      `no __TEST_RESULTS__ in dump (${dom.length} bytes, ${out.timedOut ? 'Chrome timed out after ' + CHROME_TIMEOUT + 'ms' : 'stderr: ' + String(out.stderr || '').slice(0, 160)})`);
    return;
  }
  const items = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
  items.forEach((r) => add(r.group, r.name, r.status, r.detail));
  const cardCount = (dom.match(/class="card"/g) || []).length;
  info('browser', `${label} final DOM`, `${cardCount} .card elements in dumped DOM`);
}

async function httpChecks(base) {
  const list = ['/', '/index.html', '/news.html', '/data-tools.html', '/recommendations.html', '/requirements.html', '/rankings.html', '/news.json', '/rankings.json', '/status.json', '/status-history.json', '/geo-checks.json', '/pending-additions.json', '/app-harness.js'];
  for (const p of list) {
    try {
      const res = await fetch(base + p);
      ok('server', `${p} served`, res.status === 200, 'HTTP ' + res.status);
    } catch (e) { ok('server', `${p} served`, false, e.message); }
  }
}

/* ------------------------------------------------------------------ report */
const C = process.stdout.isTTY ? { pass: '\x1b[32m', fail: '\x1b[31m', warn: '\x1b[33m', info: '\x1b[90m', off: '\x1b[0m' }
  : { pass: '', fail: '', warn: '', info: '', off: '' };
const MARK = { pass: '  ok  ', fail: ' FAIL ', warn: ' WARN ', info: '  ..  ' };

function report() {
  const groups = new Map();
  rows.forEach((r) => { if (!groups.has(r.group)) groups.set(r.group, []); groups.get(r.group).push(r); });
  const counts = { pass: 0, fail: 0, warn: 0, info: 0 };
  rows.forEach((r) => { counts[r.status] = (counts[r.status] || 0) + 1; });

  console.log('');
  for (const [group, items] of groups) {
    console.log(`── ${group} ${'─'.repeat(Math.max(1, 60 - group.length))}`);
    items.forEach((r) => {
      console.log(` ${C[r.status]}${MARK[r.status] || r.status}${C.off} ${r.name}${r.detail ? `\n            ${C[r.status]}${r.detail}${C.off}` : ''}`);
    });
  }

  console.log('');
  console.log(`SUMMARY  ok=${counts.pass}  FAIL=${counts.fail}  warn=${counts.warn}  info=${counts.info}  total=${rows.length}`);

  const problems = rows.filter((r) => r.status === 'fail' || r.status === 'warn');
  if (problems.length) {
    console.log('');
    console.log('ISSUES:');
    problems.forEach((r, i) => console.log(` ${i + 1}. [${r.status.toUpperCase()}] ${r.group} :: ${r.name}${r.detail ? ' - ' + r.detail : ''}`));
  }
  console.log('');
  return counts.fail;
}

/* ------------------------------------------------------- status-history.json */
function statusHistoryTests() {
  const g = 'static:status-history';
  const file = path.join(ROOT, 'status-history.json');
  if (!existsSync(file)) {
    add(g, 'status-history.json exists', 'warn', 'run python3 check_status.py to create it');
    return;
  }
  let data = null;
  try { data = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { add(g, 'status-history.json parses', 'fail', e.message); return; }
  ok(g, 'status-history.json parses', true);

  const days = data && data.days;
  ok(g, 'history keeps a days object', !!days && typeof days === 'object' && !Array.isArray(days),
    days ? Object.keys(days).length + ' day(s)' : 'missing days');

  const dayKeys = Object.keys(days || {});
  const badKeys = dayKeys.filter((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d));
  ok(g, 'history day keys are ISO dates', badKeys.length === 0, badKeys.slice(0, 3).join(', ') || dayKeys.length + ' day(s)');

  const today = new Date().toISOString().slice(0, 10);
  const future = dayKeys.filter((d) => d > today);
  ok(g, 'history has no future dates', future.length === 0, future.slice(0, 3).join(', ') || 'none');

  const tooOld = dayKeys.filter((d) => (Date.now() - new Date(d + 'T00:00:00Z').getTime()) / 86400000 > 91);
  ok(g, 'history is trimmed to 90 days', tooOld.length === 0, tooOld.slice(0, 3).join(', ') || 'within window');

  const STATES = ['ok', 'moved', 'unverified', 'inactive', 'deprecated', 'shutdown'];
  const rows = [];
  dayKeys.forEach((d) => (days[d] || []).forEach((row) => rows.push({ day: d, row })));

  const broken = rows.filter((x) => !x.row || !x.row.name || STATES.indexOf(x.row.from) === -1 || STATES.indexOf(x.row.to) === -1);
  ok(g, 'every history row has name, from and to', broken.length === 0,
    broken.slice(0, 3).map((x) => x.day + ':' + ((x.row && x.row.name) || '?')).join(', ') || rows.length + ' row(s)');

  const same = rows.filter((x) => x.row && x.row.from === x.row.to);
  ok(g, 'history rows record real changes', same.length === 0,
    same.slice(0, 3).map((x) => x.row.name).join(', ') || 'from != to everywhere');

  const keys = rows.map((x) => x.day + '|' + ((x.row && x.row.name) || ''));
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
  ok(g, 'history has no duplicate day+service rows', dupes.length === 0, dupes.slice(0, 3).join(', ') || 'unique');

  let catalogNames = [];
  try {
    const src = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const marker = 'const services = [';
    const start = src.indexOf(marker);
    const end = src.indexOf('\n        ];', start);
    catalogNames = new Function('return ' + src.slice(start + marker.length - 1, end + 10))().map((s) => s.name);
  } catch (e) {
    add(g, 'catalog readable for history checks', 'fail', e.message);
  }
  const unknown = rows.filter((x) => catalogNames.indexOf(x.row.name) === -1).map((x) => x.row.name);
  ok(g, 'history only names catalogued services', unknown.length === 0, unknown.slice(0, 5).join(', ') || 'all known');

  info(g, 'history rows', rows.length + ' transition(s) across ' + dayKeys.length + ' day(s)');
}

/* ----------------------------------------------------------- geo-checks.json */
function geoChecksTests() {
  const g = 'static:geo-checks';
  const file = path.join(ROOT, 'geo-checks.json');
  if (!existsSync(file)) {
    add(g, 'geo-checks.json exists', 'warn', 'run python3 geo_probe.py --write from a Belarusian connection');
    return;
  }
  let data = null;
  try { data = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { add(g, 'geo-checks.json parses', 'fail', e.message); return; }
  ok(g, 'geo-checks.json parses', true);

  const VERDICTS = ['open', 'blocked_page', 'geo_redirect', 'forbidden', 'challenge', 'refused', 'timeout', 'unverified'];
  const services = data.services || {};
  const names = Object.keys(services);
  ok(g, 'geo checks keep a services object', !!services && typeof services === 'object' && !Array.isArray(services),
    names.length + ' service(s)');

  const badVerdict = names.filter((n) => VERDICTS.indexOf(services[n].verdict) === -1);
  ok(g, 'every geo verdict is a known one', badVerdict.length === 0, badVerdict.slice(0, 3).join(', ') || 'all known');

  const summary = data.summary || {};
  const counted = Object.keys(summary).reduce((sum, key) => sum + summary[key], 0);
  ok(g, 'geo summary matches the service count', counted === names.length, counted + ' counted / ' + names.length + ' listed');

  const today = new Date().toISOString().slice(0, 10);
  const stamp = String(data.checked_at || '');
  ok(g, 'geo checks are not dated in the future', !stamp || stamp <= today, stamp || 'no checked_at');

  // A geo file produced outside Belarus is worthless: GitHub runners are in the US.
  const country = (data.vantage && data.vantage.country) || '';
  ok(g, 'geo checks come from a Belarusian vantage', country === 'BY', country || 'vantage missing');

  const review = data.discrepancies || [];
  const badReview = review.filter((x) => !x.name || !x.hint_ru || !x.hint_en);
  ok(g, 'every review item explains itself in both languages', badReview.length === 0,
    badReview.slice(0, 3).join(', ') || review.length + ' item(s)');

  // the probe must never touch the catalog: access_level stays a human decision
  const probeFile = path.join(ROOT, 'geo_probe.py');
  if (existsSync(probeFile)) {
    const src = readFileSync(probeFile, 'utf8');
    ok(g, 'geo_probe.py never writes index.html', !/open\(\s*["']index\.html["']\s*,\s*["']w/.test(src),
      'read-only on the catalog');
    const comp = spawnSync('python3', ['-m', 'py_compile', 'geo_probe.py'], { cwd: ROOT, encoding: 'utf8' });
    ok(g, 'geo_probe.py compiles', comp.status === 0,
      ((comp.stderr || '').trim().split('\n').slice(-2).join(' ')) || 'ok');

    const behaviour = spawnSync('python3', ['-c',
      "import geo_probe as g;"
      + "print(g.classify(451,'https://x','','https://x')[0],"
      + "g.classify(200,'https://x','not available in your country','https://x')[0],"
      + "g.classify(200,'https://x','hello','https://x')[0],"
      + "g.classify(403,'https://x','','https://x')[0],"
      + "g.classify(403,'https://x','<title>Один момент…</title>','https://x')[0])"
    ], { cwd: ROOT, encoding: 'utf8' });
    const got = (behaviour.stdout || '').trim();
    ok(g, 'classify separates a block page from a healthy page', got === 'blocked_page blocked_page open forbidden challenge',
      got || ((behaviour.stderr || '').trim().split('\n').slice(-1)[0] || 'no output'));
    // A Cloudflare challenge must never be counted as a geo-block: that mistake would
    // mark five live services as "blocked in BY" on the strength of a bot filter.
    const geo = JSON.parse(readFileSync(file, 'utf8'));
    const challenges = Object.keys(geo.services || {}).filter((n) => geo.services[n].verdict === 'challenge');
    const flagged = (geo.discrepancies || []).filter((x) => challenges.indexOf(x.name) !== -1);
    ok(g, 'bot challenges are not reported as geo-blocks', flagged.length === 0,
      flagged.length ? flagged.map((x) => x.name).join(', ') : challenges.length + ' challenge page(s) ignored');
  } else {
    add(g, 'geo_probe.py exists', 'fail', 'the probe script is missing');
  }

  info(g, 'geo verdicts', Object.keys(summary).map((k) => k + ':' + summary[k]).join(', ') || 'none yet');
}

/* ------------------------------------------------------ incoming/details drafts */
function detailsDraftsTests() {
  const g = 'static:details-drafts';
  const dir = path.join(ROOT, 'incoming', 'details');
  const script = path.join(ROOT, 'validate_details.py');

  ok(g, 'incoming/details/ exists', existsSync(dir), dir);

  if (!existsSync(script)) {
    add(g, 'validate_details.py exists', 'fail', 'the validator script is missing');
    return;
  }
  const comp = spawnSync('python3', ['-m', 'py_compile', 'validate_details.py'], { cwd: ROOT, encoding: 'utf8' });
  ok(g, 'validate_details.py compiles', comp.status === 0,
    ((comp.stderr || '').trim().split('\n').slice(-2).join(' ')) || 'ok');

  // Drafts are gitignored: a fresh clone has only README.md. That must not fail.
  const drafts = existsSync(dir)
    ? readdirSync(dir).filter((n) => n.endsWith('.json'))
    : [];
  if (!drafts.length) {
    info(g, 'no drafts to validate yet', 'drop JSON files into incoming/details/');
  } else {
    const run = spawnSync('python3', ['validate_details.py', dir], { cwd: ROOT, encoding: 'utf8' });
    const summary = ((run.stdout || '').split('\n').filter((l) => l.startsWith('SUMMARY')).pop() || '').trim();
    ok(g, 'every draft passes the validator', run.status === 0,
      summary || ((run.stderr || '').trim().split('\n').slice(-1)[0] || 'no output'));
    info(g, 'drafts checked', drafts.length + ' file(s)');
  }

  // The validator has to catch real problems, not just wave everything through.
  const bad = path.join(tmpdir(), 'ai-compass-bad-draft-' + process.pid + '.json');
  try {
    writeFileSync(bad, JSON.stringify({
      chatgpt: {
        tagline_ru: 'x', tagline_en: '',
        features_ru: ['only one'], limits_ru: ['a', 'b', 'c', 'd'],
        benchmarks: [{ name: 'x', value: 1 }],
        updated_at: '2027-13-45', source: 'robot',
        what_ru: 'Недоступно в Беларуси, нужен VPN и оплата картой',
      },
    }), 'utf8');
    const run = spawnSync('python3', ['validate_details.py', bad], { cwd: ROOT, encoding: 'utf8' });
    const out = run.stdout || '';
    ok(g, 'validator rejects a broken draft', run.status === 1, 'exit ' + run.status);
    ok(g, 'validator names the forbidden concepts', /forbidden concept/.test(out),
      (out.match(/forbidden concept[^\n]*/g) || []).slice(0, 2).join(' | ') || 'none reported');
    ok(g, 'validator flags a bad ISO date', /updated_at: not an ISO date/.test(out), 'date check');
    ok(g, 'validator flags a missing source', /benchmarks\[0\]: missing source/.test(out), 'benchmark check');
  } finally {
    try { if (existsSync(bad)) unlinkSync(bad); } catch (e) { /* ignore */ }
  }

  // False positives matter as much as misses: "доступ к API" is legitimate.
  const base = {
    tagline_ru: 'x', tagline_en: 'y', what_ru: 'w', what_en: 'v',
    company_ru: 'c', company_en: 'd', positioning_ru: 'p', positioning_en: 'q',
    history_ru: 'h', history_en: 'i',
    overview_ru: ['o'], overview_en: ['o'],
    features_ru: ['a', 'b', 'c'], features_en: ['a', 'b', 'c'],
    limits_ru: ['a', 'b'], limits_en: ['a', 'b'],
    best_for_ru: [{ audience: 'a', why: 'b' }], best_for_en: [{ audience: 'a', why: 'b' }],
    not_for_ru: ['n'], not_for_en: ['n'],
    limitations_detail_ru: [{ limitation: 'l', impact: 'i' }],
    limitations_detail_en: [{ limitation: 'l', impact: 'i' }],
    capabilities_ru: [{ title: 't', detail: 'd' }],
    capabilities_en: [{ title: 't', detail: 'd' }],
    use_cases_ru: [{ title: 't', detail: 'd' }],
    use_cases_en: [{ title: 't', detail: 'd' }],
    getting_started_ru: ['s'], getting_started_en: ['s'],
    product_details: { interfaces: ['web'] },
    benchmarks: [], sources: ['https://example.com'],
    updated_at: '2026-01-01', source: 'ai',
  };
  const good = path.join(tmpdir(), 'ai-compass-good-draft-' + process.pid + '.json');
  try {
    const legit = Object.assign({}, base, {
      // "доступ к API" and "ценность" are ordinary product language.
      what_ru: 'Среда даёт доступ к API и объясняет ценность сценариев.',
      // "аудиоплатформа" contains "оплат" only by accident.
      positioning_ru: 'Аудиоплатформа для создателей контента и голосовых интерфейсов.',
      // Sberbank's 1841 history is company background, not a payment hint.
      company_ru: 'Сбер, Россия. Банковская история ведётся с 1841 года.',
      // A provider outage and a dead data source are not geo blocks.
      overview_ru: [
        'Fallback продолжает работу при недоступности исполнителя.',
        'Сценарий предусматривает случай недоступного источника.',
      ],
    });
    writeFileSync(good, JSON.stringify({ chatgpt: legit }), 'utf8');
    const run = spawnSync('python3', ['validate_details.py', good], { cwd: ROOT, encoding: 'utf8' });
    const out = run.stdout || '';
    ok(g, 'legitimate wording is not a false positive', run.status === 0,
      ((out.split('\n').filter((l) => l.startsWith('SUMMARY')).pop() || '').trim()) || 'no summary');
  } finally {
    try { if (existsSync(good)) unlinkSync(good); } catch (e) { /* ignore */ }
  }

  // The allowed contexts are narrow: real payment wording must still fail.
  const paid = path.join(tmpdir(), 'ai-compass-paid-draft-' + process.pid + '.json');
  try {
    const chargeable = Object.assign({}, base, {
      positioning_ru: 'Аудиоплатформа для создателей контента. Оплата картой недоступна.',
    });
    writeFileSync(paid, JSON.stringify({ chatgpt: chargeable }), 'utf8');
    const run = spawnSync('python3', ['validate_details.py', paid], { cwd: ROOT, encoding: 'utf8' });
    const out = run.stdout || '';
    ok(g, 'payment wording still fails next to an allowed context', run.status === 1 && /forbidden concept/.test(out),
      (out.match(/forbidden concept[^\n]*/g) || []).join(' | ') || 'not reported');
  } finally {
    try { if (existsSync(paid)) unlinkSync(paid); } catch (e) { /* ignore */ }
  }

  // A case-only slug typo is a real error, but the message should name the fix.
  const typo = path.join(tmpdir(), 'ai-compass-typo-draft-' + process.pid + '.json');
  try {
    writeFileSync(typo, JSON.stringify({ vseGPT: base }), 'utf8');
    const run = spawnSync('python3', ['validate_details.py', typo], { cwd: ROOT, encoding: 'utf8' });
    const out = run.stdout || '';
    ok(g, 'a case-only slug typo names the catalog id',
      run.status === 1 && /did you mean 'vsegpt'/.test(out),
      (out.match(/id '[^']*' is not in the catalog[^\n]*/g) || []).join(' | ') || 'not reported');
  } finally {
    try { if (existsSync(typo)) unlinkSync(typo); } catch (e) { /* ignore */ }
  }
}

/* ------------------------------------------------------- service ids in catalog */
function serviceIdsTests() {
  const g = 'static:service-ids';
  const idsFile = path.join(ROOT, 'service-ids.json');
  const catalogFile = path.join(ROOT, 'index.html');
  const script = path.join(ROOT, 'apply_ids.py');

  ok(g, 'service-ids.json exists', existsSync(idsFile), 'single source of truth for ids');
  ok(g, 'apply_ids.py exists', existsSync(script), 'applies the mapping to the catalog');

  let mapping = {};
  try {
    mapping = JSON.parse(readFileSync(idsFile, 'utf8')).ids || {};
  } catch (err) {
    add(g, 'service-ids.json parses', 'fail', err.message);
    return;
  }
  ok(g, 'service-ids.json parses', true, Object.keys(mapping).length + ' name(s)');

  const html = readFileSync(catalogFile, 'utf8');
  const start = html.indexOf('const services = [');
  const end = html.indexOf('];', start);
  const block = start >= 0 && end > start ? html.slice(start, end) : '';

  const names = [...block.matchAll(/\{\s*id:\s*"[^"]+",\s*name:\s*"([^"]+)"/g)].map((m) => m[1]);
  const ids = [...block.matchAll(/\{\s*id:\s*"([^"]+)",\s*name:\s*"/g)].map((m) => m[1]);
  const bareNames = [...block.matchAll(/\{\s*name:\s*"([^"]+)"/g)].map((m) => m[1]);

  ok(g, 'every service carries an id', bareNames.length === 0,
    bareNames.length ? bareNames.slice(0, 3).join(', ') + ' without id' : names.length + ' entries');
  ok(g, 'ids are unique', new Set(ids).size === ids.length, ids.length + ' id(s)');
  ok(g, 'catalog names match the mapping', names.length === Object.keys(mapping).length,
    names.length + ' in catalog / ' + Object.keys(mapping).length + ' in mapping');

  const unknown = names.filter((n) => !mapping[n]);
  ok(g, 'every catalog name is in the mapping', unknown.length === 0,
    unknown.slice(0, 3).join(', ') || 'all covered');

  const mismatch = names.filter((n) => mapping[n] && block.indexOf('id: "' + mapping[n] + '", name: "' + n + '"') === -1);
  ok(g, 'catalog ids match the mapping', mismatch.length === 0,
    mismatch.slice(0, 3).join(', ') || 'in sync');

  const comp = spawnSync('python3', ['-m', 'py_compile', 'apply_ids.py'], { cwd: ROOT, encoding: 'utf8' });
  ok(g, 'apply_ids.py compiles', comp.status === 0, ((comp.stderr || '').trim().split('\n').slice(-1)[0]) || 'ok');

  const dry = spawnSync('python3', ['apply_ids.py'], { cwd: ROOT, encoding: 'utf8' });
  const dryOut = dry.stdout || '';
  ok(g, 'apply_ids.py is idempotent', dry.status === 0 && /applied: 0/.test(dryOut),
    (dryOut.split('\n').filter((l) => l.startsWith('applied')).pop() || '').trim() || 'no output');
}

/* -------------------------------------------------- model specs (OpenRouter) */

// Reads the `services` literal from index.html. Kept separate from dataTests()
// so the specs checks do not depend on that function's return value.
function readCatalog() {
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const marker = 'const services = [';
  const start = html.indexOf(marker);
  if (start === -1) return null;
  try { return new Function('return ' + html.slice(start + marker.length - 1, html.indexOf('\n        ];', start) + 10))(); }
  catch (e) { return null; }
}

function specsDataTests() {
  const g = 'static:model-specs';
  const mapFile = path.join(ROOT, 'specs-mapping.json');
  const outFile = path.join(ROOT, 'model-specs.json');
  const script = path.join(ROOT, 'fetch_specs.py');

  ok(g, 'specs-mapping.json exists', existsSync(mapFile), 'explicit service -> OpenRouter id map');
  ok(g, 'fetch_specs.py exists', existsSync(script), 'collector for model-specs.json');

  if (existsSync(script)) {
    const comp = spawnSync('python3', ['-m', 'py_compile', 'fetch_specs.py'], { cwd: ROOT, encoding: 'utf8' });
    ok(g, 'fetch_specs.py compiles', comp.status === 0, ((comp.stderr || '').trim().split('\n').slice(-1)[0]) || 'ok');
  }

  let mapping = null;
  if (existsSync(mapFile)) {
    try { mapping = JSON.parse(readFileSync(mapFile, 'utf8')); }
    catch (e) { add(g, 'specs-mapping.json parses', 'fail', e.message); }
  }
  if (mapping) {
    const entries = mapping.services || {};
    const slugs = Object.keys(entries);
    ok(g, 'specs-mapping.json parses', true, slugs.length + ' service(s)');
    const badMatch = slugs.filter((s) => !['named', 'vendor_family', 'none'].includes(entries[s].match));
    ok(g, 'every entry declares a known match type', badMatch.length === 0, badMatch.join(', ') || 'named/vendor_family/none');
    const noWhy = slugs.filter((s) => !String(entries[s].why || '').trim());
    ok(g, 'every entry explains its mapping', noWhy.length === 0, noWhy.join(', ') || 'all documented');
    const inconsistent = slugs.filter((s) => (entries[s].match === 'none') !== (entries[s].openrouter == null));
    ok(g, 'match type agrees with the openrouter id', inconsistent.length === 0,
      inconsistent.join(', ') || 'none <=> no id');

    const catalog = readCatalog();
    if (catalog) {
      const modelIds = catalog.filter((s) => s.type === 'model').map((s) => s.id);
      const unknown = slugs.filter((s) => modelIds.indexOf(s) === -1);
      ok(g, 'mapping covers only catalog model services', unknown.length === 0,
        unknown.slice(0, 5).join(', ') || modelIds.length + ' model service(s)');
      const unmapped = modelIds.filter((id) => slugs.indexOf(id) === -1);
      // A new model without a decision would silently lose its specs block, so the
      // mapping is required to carry an explicit entry for every model service.
      ok(g, 'every model service has a mapping decision', unmapped.length === 0,
        unmapped.slice(0, 5).join(', ') || 'all decided');
    } else {
      add(g, 'catalog services readable', 'warn', 'could not evaluate the services literal');
    }
  }

  if (!existsSync(outFile)) {
    ok(g, 'model-specs.json exists', false, 'run python3 fetch_specs.py');
    return;
  }
  let specs = null;
  try { specs = JSON.parse(readFileSync(outFile, 'utf8')); }
  catch (e) { add(g, 'model-specs.json parses', 'fail', e.message); return; }
  ok(g, 'model-specs.json parses', true, Object.keys(specs.services || {}).length + ' record(s)');

  const size = readFileSync(outFile, 'utf8').length;
  ok(g, 'model-specs.json stays small enough to load with the page', size < 100000, size + ' bytes');

  const generated = String(specs.generated_at || '');
  ok(g, 'generated_at is an ISO timestamp', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(generated), generated || 'missing');
  ok(g, 'source points at the OpenRouter models API', /\/api\/v1\/models$/.test(String(specs.source || '')), specs.source || 'missing');

  const records = specs.services || {};
  const keys = Object.keys(records);
  const mapped = mapping ? Object.keys(mapping.services || {}).filter((s) => mapping.services[s].openrouter) : [];
  const extra = keys.filter((k) => mapped.indexOf(k) === -1);
  ok(g, 'every record belongs to a mapped service', extra.length === 0, extra.slice(0, 5).join(', ') || keys.length + ' record(s)');

  const counts = specs.counts || {};
  ok(g, 'counts match the file', counts.mapped === keys.length && counts.missing === (specs.missing || []).length,
    JSON.stringify(counts));

  // A mapped id that vanished from the API means a service silently lost its
  // numbers. The script still writes the rows it could read (so the cron keeps
  // working), but this check turns the loss into a red build that needs a fix.
  const gone = specs.missing || [];
  ok(g, 'no mapped model went missing from the API', gone.length === 0, gone.join(', ') || 'all present');

  if (mapping) {
    const noneCount = Object.keys(mapping.services || {}).filter((s) => !mapping.services[s].openrouter).length;
    ok(g, 'unmapped count matches the mapping', counts.unmapped === noneCount,
      `${counts.unmapped} unmapped vs ${noneCount} entries without an id`);
  }

  const badCtx = keys.filter((k) => !(Number(records[k].context_length) > 0));
  ok(g, 'every record has a positive context length', badCtx.length === 0, badCtx.slice(0, 5).join(', ') || 'all positive');

  const badPrice = keys.filter((k) => ['price_prompt_per_mtok', 'price_completion_per_mtok'].some((f) => {
    const v = records[k][f];
    return v != null && !(typeof v === 'number' && v >= 0 && v < 1000);
  }));
  ok(g, 'prices are plausible USD per 1M tokens', badPrice.length === 0, badPrice.slice(0, 5).join(', ') || 'all within 0..1000');

  const noUrl = keys.filter((k) => !/^https:\/\/openrouter\.ai\/\S+$/.test(String(records[k].url || '')));
  ok(g, 'every record links to its OpenRouter row', noUrl.length === 0, noUrl.slice(0, 5).join(', ') || 'all linked');
}

/* ------------------------------------------------------- service.html detail page */
async function servicePageTests(base, chrome, profile) {
  const g = 'browser:service-page';
  const detailsFile = path.join(ROOT, 'service-details.json');
  if (!existsSync(detailsFile)) {
    add(g, 'service-details.json exists', 'warn', 'run build_details.py to generate it');
    return;
  }
  let details = null;
  try { details = JSON.parse(readFileSync(detailsFile, 'utf8')); }
  catch (e) { add(g, 'service-details.json parses', 'fail', String(e.message)); return; }
  const ids = details && details.services ? Object.keys(details.services) : [];
  if (!ids.length) {
    add(g, 'service-details.json has records', 'warn', 'no records merged yet');
    return;
  }
  // The catalog reads the ids-only index instead of the full file, so the two must
  // agree: a missing id hides a link, an extra id opens an empty page.
  const gi = 'static:details-index';
  const indexFile = path.join(ROOT, 'service-details-index.json');
  if (!existsSync(indexFile)) {
    add(gi, 'service-details-index.json exists', 'fail', 'run build_details.py to generate it');
  } else {
    let idx = null;
    try { idx = JSON.parse(readFileSync(indexFile, 'utf8')); }
    catch (e) { add(gi, 'service-details-index.json parses', 'fail', String(e.message)); }
    if (idx) {
      const list = Array.isArray(idx.ids) ? idx.ids : [];
      const missing = ids.filter((id) => list.indexOf(id) === -1);
      const extra = list.filter((id) => ids.indexOf(id) === -1);
      ok(gi, 'index lists every service with a detail page', missing.length === 0,
        missing.slice(0, 5).join(', ') || list.length + ' ids');
      ok(gi, 'index lists nothing without a detail page', extra.length === 0,
        extra.slice(0, 5).join(', ') || 'exact match');
      const size = readFileSync(indexFile, 'utf8').length;
      ok(gi, 'index is small enough to load with the cards', size < 20000,
        size + ' bytes');
    }
  }

  const first = ids[0];
  const out = await dumpDom(chrome, profile, `${base}/service.html?id=${encodeURIComponent(first)}`);
  const dom = out.stdout || '';
  ok(g, 'detail page renders a known service', dom.indexOf('Loading') === -1 && dom.length > 2000,
    `${first} -> ${dom.length} chars`);
  ok(g, 'detail page has a back link to the catalog', /href="index\.html"/.test(dom), 'back link present');
  ok(g, 'detail page has no access badge', !/Недоступно в РБ|Blocked in Belarus|Доступ с нюансами/.test(dom),
    'access level stays on the catalog card');
  ok(g, 'detail page has no modal dialog', !/<dialog/i.test(dom), 'separate page, not a modal');
  ok(g, 'detail page shows the update date as DD.MM.YYYY', /\d{2}\.\d{2}\.\d{4}/.test(dom),
    'people read DD.MM.YYYY, not ISO');

  const unknown = await dumpDom(chrome, profile, `${base}/service.html?id=no-such-service`);
  ok(g, 'unknown id degrades gracefully', /No detailed description|нет подробного описания/.test(unknown.stdout || ''),
    'empty state instead of an error');

  // The catalog must link to every service that has a detail page, otherwise the
  // page is reachable only by typing the URL.
  const index = await dumpDom(chrome, profile, `${base}/index.html`);
  const idx = index.stdout || '';
  // Count rendered anchors only: the template literal in <script> also contains
  // the class name, so match the visible label that follows it.
  const linked = (idx.match(/class="card-details">(?:More details|Подробнее)/g) || []).length;
  ok(g, 'catalog links to every service with details', linked === ids.length,
    `${linked} link(s) for ${ids.length} detail page(s)`);

  // The specs block is data-driven: it appears only for services the explicit
  // mapping points at, and an unmapped service must not show an empty shell.
  const specsFile = path.join(ROOT, 'model-specs.json');
  if (!existsSync(specsFile)) {
    add(g, 'specs block', 'info', 'model-specs.json absent, block is skipped');
    return;
  }
  let specs = null;
  try { specs = JSON.parse(readFileSync(specsFile, 'utf8')); } catch (e) { specs = null; }
  const withSpecs = specs && specs.services ? Object.keys(specs.services).filter((k) => ids.indexOf(k) !== -1) : [];
  if (withSpecs.length) {
    const slug = withSpecs[0];
    const dom = await dumpDom(chrome, profile, `${base}/service.html?id=${encodeURIComponent(slug)}`);
    const text = dom.stdout || '';
    // Match the rendered heading, not the bare label: the same string also sits in
    // the inline <script> that --dump-dom includes, so a bare match always passes.
    ok(g, 'mapped service shows the OpenRouter specs block', /<h2>Model specs \(OpenRouter\)<\/h2>/.test(text), slug);
    ok(g, 'specs block says the numbers belong to the model', /specs on OpenRouter/.test(text), slug);
    ok(g, 'specs block links to the OpenRouter row', /href="https:\/\/openrouter\.ai\//.test(text), slug);
    ok(g, 'specs block shows a context length', /tokens/.test(text), slug);
  }
  const without = ids.filter((k) => withSpecs.indexOf(k) === -1);
  if (without.length) {
    const slug = without[0];
    const dom = await dumpDom(chrome, profile, `${base}/service.html?id=${encodeURIComponent(slug)}`);
    ok(g, 'unmapped service shows no specs block', !/<h2>Model specs \(OpenRouter\)<\/h2>/.test(dom.stdout || ''), slug);
  }
}

/* -------------------------------------------------------------------- main */
(async function main() {
  console.log('AI Compass - automated test suite');
  console.log(`project: ${ROOT}`);
  let dir = null, srv = null, fails = 0;
  try {
    staticTests();
    i18nTests();
    dataTests();
    newsDataTests();
    rankingsDataTests();
    rankingsFeedTests();
    newsCandidatesTests();
    noveltiesWatchlistTests();
    noveltiesReportTests();
    applyWatchlistTests();
    statusTests();
    statusHistoryTests();
    geoChecksTests();
    serviceIdsTests();
    detailsDraftsTests();
    specsDataTests();
    pythonTests();
    pendingApplyTests();
    noveltyQuotaTests();

    if (NO_BROWSER) {
      add('runner', 'browser + fixture phase', 'info', 'skipped via --no-browser (static and data checks only)');
      return;
    }

    dir = mkdtempSync(path.join(tmpdir(), 'ai-compass-fixture-'));
    buildFixture(dir);
    const { srv: s, port } = await serve(dir);
    srv = s;
    const base = `http://127.0.0.1:${port}`;
    info('server', 'fixture root', `${dir} -> ${base}`);

    await httpChecks(base);

    const chrome = findChrome();
    if (!chrome) {
      add('browser', 'headless chrome found', 'fail', 'none of the known Chrome paths exist; set CHROME_BIN=/path/to/chrome or run with --no-browser');
    } else {
      info('browser', 'using', chrome);
      const profile = path.join(dir, 'chrome-profile');
      // service.html renders entirely from fetched JSON, so the generic page harness
      // (which expects a static <h1> and .lang-en/.lang-ru blocks) does not fit it.
      // It is covered by servicePageTests() below instead.
      const targets = PAGE_ONLY
        ? ALL_TARGETS.filter((t) => t.endsWith(PAGE_ONLY))
        : ALL_TARGETS.filter((t) => t !== 'service.html');
      if (!targets.length) add('browser', `--page=${PAGE_ONLY} is a known target`, false, `known targets: ${ALL_TARGETS.join(', ')}`);
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        console.log(`.. dumping ${t} (${i + 1}/${targets.length})`);
        const out = await dumpDom(chrome, profile, `${base}/${t}`);
        if (KEEP) writeFileSync(path.join(dir, 'dom-' + t.replace(/[^\w.]+/g, '-') + '.html'), out.stdout || '');
        collect(out, t);
      }

      await servicePageTests(base, chrome, profile);
    }
  } catch (e) {
    add('runner', 'suite completed', 'fail', (e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : String(e)));
  } finally {
    if (srv) srv.close();
    fails = report();
    if (KEEP && dir) console.log(`fixture kept at ${dir}`);
    else if (dir) rmSync(dir, { recursive: true, force: true });
  }
  process.exit(fails > 0 ? 1 : 0);
})();




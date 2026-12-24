/*
 * Injected assertion harness for index.html (AI Compass catalog page).
 * Loaded by tests/run-tests.mjs as a classic deferred script, so it shares the
 * global scope with the inline app script and can read `services` / `renderCards`.
 * Results are emitted as base64-JSON inside <div id="__TEST_RESULTS__">.
 */
(function () {
  var R = [];
  function add(group, name, status, detail) {
    R.push({ group: group, name: name, status: status, detail: detail == null ? '' : String(detail) });
  }
  function ok(g, n, c, d) { add(g, n, c ? 'pass' : 'fail', d); }
  function warn(g, n, c, d) { add(g, n, c ? 'pass' : 'warn', d); }
  var CYR = /[\u0400-\u04FF]/;

  // App declares `const services` at top level -> global lexical binding (not a window prop).
  var DATA = null;
  try { DATA = eval('services'); } catch (e) { add('index:data', 'services global available', 'fail', e.message); }
  // renderCards is a function declaration -> real window property, so it can be wrapped to count calls.
  var renderCalls = 0;
  var nativeRender = window.renderCards;
  if (typeof nativeRender === 'function') {
    window.renderCards = function () { renderCalls++; return nativeRender.apply(this, arguments); };
  }

  function cards() { return Array.prototype.slice.call(document.querySelectorAll('#cards-container .card')); }
  // The h3 wraps a decorative <span> star (tier-1 quality marker), so textContent
  // would return "ChatGPT\n⭐". Strip it: the card name is the text before the span.
  function cardName(c) {
    var h = c.querySelector('h3');
    if (!h) return '';
    var name = h.childNodes.length
      ? Array.prototype.map.call(h.childNodes, function (n) {
          return n.nodeType === 3 ? n.textContent : '';
        }).join('')
      : h.textContent;
    return name.replace(/\s+/g, ' ').trim();
  }
  function cardDesc(c) { var p = c.querySelector('p'); return p ? p.textContent.trim() : ''; }
  function names() { return cards().map(cardName); }
  function expectedOrder(list, key) {
    var ACCESS_RANK = { available: 0, via_aggregator: 1, limited: 2, blocked: 3 };
    function rank(s) { var r = ACCESS_RANK[s.access_level]; return r === undefined ? 4 : r; }
    return list.slice().sort(function (a, b) {
      if (key === 'name') return a.name.localeCompare(b.name);
      if (key === 'access') {
        var delta = rank(a) - rank(b);
        return delta !== 0 ? delta : a.name.localeCompare(b.name);
      }
      return ((b[key] || 0) - (a[key] || 0));
    }).map(function (s) { return s.name; });
  }
  var DATA_ORDER_SNAPSHOT = null; // taken once, to prove rendering never mutates `services`
  function clickTab(type) {
    var b = document.querySelector('.tab-btn[data-type="' + type + '"]');
    if (b) b.click();
    return !!b;
  }
  function setSort(value) {
    var sel = document.getElementById('sort-select');
    sel.value = value;
    sel.dispatchEvent(new Event('change'));
  }
  function setSearch(text) {
    var inp = document.getElementById('search-input');
    inp.value = text;
    inp.dispatchEvent(new Event('input'));
  }
  function visibleText(el) { return el && el.style.display !== 'none'; }

  function dataTests() {
    var g = 'index:data';
    if (!Array.isArray(DATA) || DATA.length === 0) {
      add(g, 'catalog data loaded', 'fail', 'services array missing or empty');
      return false;
    }
    ok(g, 'catalog data loaded', true, DATA.length + ' services');
    DATA_ORDER_SNAPSHOT = DATA.map(function (s) { return s.name; }).join('|');

    var TAB_TYPES = ['model', 'tool', 'aggregator'];
    var ACCESS = ['available', 'limited', 'blocked', 'via_aggregator'];
    var REQUIRED = ['name', 'type', 'access_level', 'url', 'developer', 'developer_country', 'desc_en', 'desc_ru'];
    var bad = [];
    DATA.forEach(function (s) {
      REQUIRED.forEach(function (k) { if (s[k] === undefined) bad.push(s.name + ': missing ' + k); });
      if (s.type && TAB_TYPES.indexOf(s.type) === -1) bad.push(s.name + ': type "' + s.type + '" has no tab');
      if (s.access_level && ACCESS.indexOf(s.access_level) === -1) bad.push(s.name + ': unknown access_level "' + s.access_level + '"');
      if (s.url && !/^https?:\/\/[^\s]+$/.test(s.url)) bad.push(s.name + ': bad url ' + s.url);
      if (s.aa_score_unverified != null && typeof s.aa_score_unverified !== 'number') bad.push(s.name + ': aa_score_unverified is not a number');
      if (s.arena_elo_unverified != null && typeof s.arena_elo_unverified !== 'number') bad.push(s.name + ': arena_elo_unverified is not a number');
      if (!s.desc_en || s.desc_en.length < 30) bad.push(s.name + ': desc_en too short');
      if (!s.desc_ru || !CYR.test(s.desc_ru)) bad.push(s.name + ': desc_ru is not Russian');
      if (s.desc_en && CYR.test(s.desc_en)) bad.push(s.name + ': desc_en contains Cyrillic');
    });
    ok(g, 'every service has a valid schema', bad.length === 0, bad.slice(0, 6).join('; ') || 'all ' + DATA.length + ' rows ok');

    var dupes = DATA.map(function (s) { return s.name; }).filter(function (n, i, a) { return a.indexOf(n) !== i; });
    ok(g, 'service names unique', dupes.length === 0, dupes.join(', ') || 'no duplicates');

    var emptyTabs = TAB_TYPES.filter(function (t) { return !DATA.some(function (s) { return s.type === t; }); });
    var perTab = TAB_TYPES.map(function (t) { return t + '=' + DATA.filter(function (s) { return s.type === t; }).length; }).join(', ');
    ok(g, 'every tab has at least one service', emptyTabs.length === 0, emptyTabs.length ? 'empty tabs: ' + emptyTabs.join(', ') : perTab);

    var noAccess = DATA.filter(function (s) { return !s.access_level; }).map(function (s) { return s.name; });
    warn(g, 'access_level set on every service', noAccess.length === 0, noAccess.length ? 'falls back to vpn flag for: ' + noAccess.slice(0, 5).join(', ') : 'ok');

    // Third-party numbers in the data are research notes, not published ratings: they must keep
    // the *_unverified names so nothing can render or sort by them by accident.
    var legacyNames = DATA.filter(function (s) {
      return s.aa_score !== undefined || s.arena_elo !== undefined;
    }).map(function (s) { return s.name; });
    ok(g, 'score fields carry the *_unverified names', legacyNames.length === 0,
      legacyNames.length ? 'rename to *_unverified: ' + legacyNames.slice(0, 5).join(', ') : 'no bare aa_score / arena_elo keys in data');
    return true;
  }

  function defaultLangTests() {
    var g = 'index:i18n';
    var ruBtn = document.querySelector('.lang-btn[data-lang="ru"]');
    var enBtn = document.querySelector('.lang-btn[data-lang="en"]');
    ok(g, 'English is the default language', !!enBtn && enBtn.classList.contains('active'),
      enBtn ? 'EN active=' + enBtn.classList.contains('active') + ', RU active=' + (ruBtn ? ruBtn.classList.contains('active') : 'n/a') : 'no EN button');
    var ruHdr = document.querySelector('header h2.lang-ru');
    var enHdr = document.querySelector('header h2.lang-en');
    ok(g, 'the English subtitle is shown on load',
      !!enHdr && enHdr.style.display !== 'none' && (!ruHdr || ruHdr.style.display === 'none'),
      'en=' + (enHdr ? JSON.stringify(enHdr.style.display) : 'n/a') + ' ru=' + (ruHdr ? JSON.stringify(ruHdr.style.display) : 'n/a'));
    var ruText = document.querySelectorAll('.lang-ru');
    var enText = document.querySelectorAll('.lang-en');
    var ruHidden = Array.prototype.slice.call(ruText).filter(function (el) { return el.style.display === 'none'; });
    var enHidden = Array.prototype.slice.call(enText).filter(function (el) { return el.style.display === 'none'; });
    ok(g, 'no Russian block is visible on load', ruText.length > 0 && ruHidden.length === ruText.length,
      ruHidden.length + '/' + ruText.length + ' RU hidden, ' + enHidden.length + '/' + enText.length + ' EN hidden');
    ok(g, 'the browser tab title is English on load', !CYR.test(document.title), '"' + document.title + '"');

    // a stored choice must win over the English default
    var storedWins = false;
    try {
      localStorage.setItem('lang', 'ru');
      applyLanguage(savedLanguage());
      storedWins = ruBtn.classList.contains('active');
      localStorage.removeItem('lang');
      applyLanguage(savedLanguage());
      storedWins = storedWins && enBtn.classList.contains('active');
    } catch (e) {
      storedWins = false;
    }
    ok(g, 'a saved choice overrides the English default', storedWins,
      storedWins ? 'stored "ru" wins, nothing stored falls back to English' : 'applyLanguage/savedLanguage did not follow localStorage');

    if (enBtn) enBtn.click(); // normalise the remaining checks to English
  }

  function renderTests() {
    var g = 'index:render';
    var el = cards();
    ok(g, 'cards rendered on load', el.length > 0, el.length + ' cards, ' + DATA.length + ' services');
    ok(g, 'all services visible in "All" tab', el.length === DATA.length, 'missing ' + (DATA.length - el.length));

    var orphanCards = el.filter(function (c) { return !DATA.some(function (s) { return s.name === cardName(c); }); }).map(cardName);
    ok(g, 'cards map to known services', orphanCards.length === 0, orphanCards.join(', ') || 'ok');

    var noDesc = el.filter(function (c) { return cardDesc(c).length < 20; }).map(cardName);
    ok(g, 'every card has a description', noDesc.length === 0, noDesc.join(', ') || 'ok');

    // Short "what is this" badge: one or two words answering "is it a model, a
    // tool, a platform?". Absent on a card means kindLabel() had no row for it.
    var noKind = el.filter(function (c) {
      var k = c.querySelector('.card-kind');
      return !k || !k.textContent.trim();
    }).map(cardName);
    ok(g, 'every card carries a short "what is this" badge', noKind.length === 0,
      noKind.slice(0, 4).join(', ') || el.length + ' cards with .card-kind');
    var kindText = el.filter(function (c) {
      var k = c.querySelector('.card-kind');
      return k && !/^[A-Za-z][A-Za-z &-]*$/.test(k.textContent.trim());
    }).map(cardName);
    ok(g, 'kind badges render in English by default', kindText.length === 0,
      kindText.slice(0, 4).join(', ') || 'all .card-kind readable in EN');

    var links = el.map(function (c) { return c.querySelector('a.card-link'); });
    var badLinks = links.filter(function (a) { return !a || !/^https?:\/\//.test(a.getAttribute('href') || ''); });
    ok(g, 'every card links to a service site', badLinks.length === 0, badLinks.length + ' broken links');
    var noTarget = links.filter(function (a) { return a && a.getAttribute('target') !== '_blank'; });
    warn(g, 'external links open in a new tab', noTarget.length === 0, noTarget.length + ' links without target=_blank');

    var noTags = el.filter(function (c) { var t = c.querySelector('.card-tags'); return !t || !t.textContent.trim(); }).map(cardName);
    ok(g, 'every card has status tags', noTags.length === 0, noTags.join(', ') || 'ok');

    // A "limited" badge must say what the catch is; the generic "доступ с нюансами"
    // label told the reader nothing and contradicted the site's own geo-block page.
    var limitedCards = el.filter(function (c) { return c.querySelector('.tag-limited'); });
    var VAGUE = ['Доступ с нюансами', 'Limited Access'];
    var vague = limitedCards.filter(function (c) {
      var t = c.querySelector('.tag-limited').textContent.trim();
      return VAGUE.some(function (v) { return t.indexOf(v) !== -1; });
    }).map(cardName);
    ok(g, 'limited badges name the actual catch', vague.length === 0,
      vague.slice(0, 4).join(', ') || limitedCards.length + ' limited badges spell out the catch');
    var noTitle = limitedCards.filter(function (c) { return !c.querySelector('.tag-limited').getAttribute('title'); });
    warn(g, 'limited badges expose the full note on hover', noTitle.length === 0, noTitle.length + ' badge(s) without title');

    var COUNTRY = { US: 'United States', CN: 'China', RU: 'Russia', BY: 'Belarus', KZ: 'Kazakhstan', FR: 'France' };
    var noCountry = el.filter(function (c) {
      var s = DATA.filter(function (x) { return x.name === cardName(c); })[0];
      if (!s || !s.developer_country) return false;
      var label = COUNTRY[s.developer_country];
      return label && c.textContent.indexOf(label) === -1;
    }).map(cardName);
    ok(g, 'every card names the developer country in full', noCountry.length === 0,
      noCountry.slice(0, 4).join(', ') || el.length + ' cards show the country');

    var domTiers = cards().map(function (c) { return parseInt(c.getAttribute('data-tier'), 10); });
    var tiersMono = domTiers.every(function (t, i) { return i === 0 || t >= domTiers[i - 1]; });
    ok(g, 'default sort puts giants and tops first (tiers non-decreasing)', tiersMono,
      'tiers: ' + domTiers.slice(0, 10).join(''));
    ok(g, 'default sort starts with tier-1 giants', domTiers[0] === 1, 'first tier: ' + domTiers[0]);
    var cardText = document.getElementById('cards-container').textContent;
    ok(g, 'no star glyphs on cards', cardText.indexOf('\u2605') === -1 && cardText.indexOf('\u2606') === -1, 'card text is free of \u2605 / \u2606');
    var scoreChip = cards().filter(function (c) {
      var head = c.querySelector('h3');
      return head && /\d{2,4}\s*★/.test(head.parentElement.textContent);
    }).map(cardName);
    ok(g, 'no numeric rating chip next to the title', scoreChip.length === 0, scoreChip.join(', ') || 'titles carry no third-party score');
  }

  function sortTests() {
    var g = 'index:sort';
    var sel = document.getElementById('sort-select');
    var opts = Array.prototype.slice.call(sel.options);
    var values = opts.map(function (o) { return o.value; });
    ok(g, 'sort control offers priority, availability and name', values.join('|') === 'priority|access|name', values.join(', '));
    ok(g, 'priority is the selected default', sel.options[sel.selectedIndex].value === 'priority', 'selected=' + sel.options[sel.selectedIndex].value);
    ok(g, 'no rating sort options remain', values.indexOf('aa_score') === -1 && values.indexOf('arena_elo') === -1, values.join(', '));

    var labels = {};
    opts.forEach(function (o) { labels[o.value] = o.textContent.trim(); });
    add(g, 'sort option labels', 'info', JSON.stringify(labels));
    ok(g, 'label for "priority" mentions top/giants', /top|giant|топ|гигант/i.test(labels.priority || ''), 'got "' + labels.priority + '"');
    ok(g, 'label for "access" mentions availability', /availab|доступн/i.test(labels.access || ''), 'got "' + labels.access + '"');
    ok(g, 'label for "name" mentions Name', /name|назван/i.test(labels.name || ''), 'got "' + labels.name + '"');

    var beforeP = renderCalls;
    setSort('priority');
    ok(g, 'sorting by priority re-renders', renderCalls > beforeP, renderCalls - beforeP + ' render call(s)');
    var pTiers = cards().map(function (c) { return parseInt(c.getAttribute('data-tier'), 10); });
    ok(g, 'priority order keeps tiers non-decreasing', pTiers.every(function (t, i) { return i === 0 || t >= pTiers[i - 1]; }), pTiers.slice(0, 10).join(''));
    ok(g, 'priority order shows tier-1 first', pTiers[0] === 1, 'first tier: ' + pTiers[0]);
    ok(g, 'card count stable for priority', cards().length === DATA.length, cards().length + '/' + DATA.length);

    ['access', 'name'].forEach(function (key) {
      var before = renderCalls;
      setSort(key);
      ok(g, 'sorting by ' + key + ' re-renders', renderCalls > before, renderCalls - before + ' render call(s)');
      var exp = expectedOrder(DATA, key);
      var got = names();
      ok(g, 'order correct for ' + key, got.join('|') === exp.join('|'), got.slice(0, 4).join(', ') + ' vs expected ' + exp.slice(0, 4).join(', '));
      ok(g, 'card count stable for ' + key, got.length === DATA.length, got.length + '/' + DATA.length);
    });
    var byAccess = expectedOrder(DATA, 'access');
    var byName = expectedOrder(DATA, 'name');
    ok(g, 'availability order differs from alphabetical', byAccess.join('|') !== byName.join('|'),
      'first divergence at index ' + byAccess.findIndex(function (n, i) { return n !== byName[i]; }));
    setSort('access');

    var RANK = { available: 0, via_aggregator: 1, limited: 2, blocked: 3 };
    var domRanks = names().map(function (n) {
      var s = DATA.filter(function (x) { return x.name === n; })[0];
      return s ? (RANK[s.access_level] === undefined ? 4 : RANK[s.access_level]) : 4;
    });
    var inversions = 0;
    for (var k = 1; k < domRanks.length; k++) { if (domRanks[k] < domRanks[k - 1]) inversions++; }
    ok(g, 'DOM never shows a blocked service above an available one', inversions === 0,
      inversions + ' inversions; ranks ' + domRanks.slice(0, 8).join('') + '...');
    ok(g, 'sorting never mutates the services array',
      DATA.map(function (s) { return s.name; }).join('|') === DATA_ORDER_SNAPSHOT,
      'data drifted, starts with ' + DATA.slice(0, 3).map(function (s) { return s.name; }).join(', '));
  }

  function searchTests() {
    var g = 'index:search';
    setSearch('chatgpt');
    ok(g, 'exact name search returns one card', names().join(',') === 'ChatGPT', names().join(', '));

    setSearch('CLAUDE');
    ok(g, 'search is case-insensitive', names().indexOf('Claude') !== -1, names().join(', '));

    setSearch('openai');
    ok(g, 'search matches developer', names().length > 0 && names().indexOf('ChatGPT') !== -1, names().join(', '));

    setSearch('zzqqxx-nothing');
    var empty = document.getElementById('cards-container').textContent;
    ok(g, 'unknown query shows empty state', /No services found/i.test(empty), empty.trim().slice(0, 60));

    setSearch('видео');
    var withVideo = DATA.filter(function (s) { return s.has_video; }).map(function (s) { return s.name; });
    ok(g, 'russian feature keyword "видео"', names().length > 0, names().length + ' cards; services with has_video: ' + withVideo.length + ' [' + withVideo.slice(0, 5).join(', ') + ']');

    setSearch('бесплат');
    var freeNames = DATA.filter(function (s) { return s.free; }).map(function (s) { return s.name; });
    ok(g, 'russian keyword "бесплат" filters free services', names().length > 0 && names().every(function (n) { return freeNames.indexOf(n) !== -1; }), names().length + ' cards vs ' + freeNames.length + ' free services');

    setSearch('vpn');
    var vpnNeeded = DATA.filter(function (s) { return s.vpn; }).map(function (s) { return s.name; });
    ok(g, 'keyword "vpn" includes every service that needs VPN',
      vpnNeeded.every(function (n) { return names().indexOf(n) !== -1; }),
      names().length + ' cards; services with vpn:true = ' + vpnNeeded.length);

    setSearch('флагманск');
    var ruDescHits = DATA.filter(function (s) { return ((s.desc_en || '') + ' ' + (s.desc_ru || '')).toLowerCase().indexOf('флагманск') !== -1; }).map(function (s) { return s.name; });
    ok(g, 'search covers Russian descriptions', ruDescHits.length > 0 && ruDescHits.every(function (n) { return names().indexOf(n) !== -1; }),
      names().length + ' cards for "флагманск"; matching descriptions: ' + ruDescHits.length);

    setSearch('flagship');
    var enDescHits = DATA.filter(function (s) { return ((s.desc_en || '') + ' ' + (s.desc_ru || '')).toLowerCase().indexOf('flagship') !== -1; }).map(function (s) { return s.name; });
    ok(g, 'search covers English descriptions', enDescHits.length > 0 && enDescHits.every(function (n) { return names().indexOf(n) !== -1; }),
      names().length + ' cards for "flagship"; matching descriptions: ' + enDescHits.length);

    setSearch('');
    ok(g, 'clearing search restores catalog', names().length === DATA.length, names().length + '/' + DATA.length);
  }

  function tabTests() {
    var g = 'index:tabs';
    var TAB_TYPES = ['model', 'tool', 'aggregator', 'all'];
    TAB_TYPES.forEach(function (t) {
      var clicked = clickTab(t);
      if (!clicked) { add(g, 'tab ' + t + ' exists', 'fail', 'no .tab-btn[data-type=' + t + ']'); return; }
      var exp = t === 'all' ? DATA.length : DATA.filter(function (s) { return s.type === t; }).length;
      ok(g, 'tab ' + t + ' filters cards', names().length === exp, names().length + ' cards, expected ' + exp);
      var wrong = cards().filter(function (c) { var s = DATA.filter(function (x) { return x.name === cardName(c); })[0]; return t !== 'all' && s && s.type !== t; }).map(cardName);
      ok(g, 'tab ' + t + ' shows only its type', wrong.length === 0, wrong.slice(0, 4).join(', '));
      var d = document.querySelector('#tab-description .lang-en');
      ok(g, 'tab ' + t + ' updates description', d && d.textContent.length > 10, d ? d.textContent.slice(0, 40) : 'description element missing');
      var countEl = document.querySelector('.tab-btn[data-type="' + t + '"] .tab-count');
      ok(g, 'tab ' + t + ' shows its service count',
        !!countEl && parseInt(countEl.textContent, 10) === exp,
        countEl ? countEl.textContent + ' shown, expected ' + exp : 'count element missing');
    });
    clickTab('all');
  }

  function categoryTests() {
    var g = 'index:category';
    var CATS = {
      model: ['chat', 'open', 'search'],
      tool: ['image', 'video', 'audio', 'code', 'productivity', 'research'],
      aggregator: ['api', 'chat', 'studio', 'hub']
    };
    var bad = DATA.filter(function (s) { return !s.category || (CATS[s.type] || []).indexOf(s.category) === -1; });
    ok(g, 'every service carries a valid category', bad.length === 0,
      bad.map(function (s) { return s.name + '=' + s.category + '/' + s.type; }).slice(0, 5).join(', ') || DATA.length + ' services categorised');

    var chips = document.querySelectorAll('#category-chips .chip');
    ok(g, 'category chip row is rendered', chips.length > 0, chips.length + ' chips');

    clickTab('tool');
    var videoChip = document.querySelector('#category-chips .chip[data-cat="video"]');
    ok(g, 'tool tab offers a video chip', !!videoChip, videoChip ? videoChip.textContent.trim() : 'missing');
    if (videoChip) {
      videoChip.click();
      var videoTools = DATA.filter(function (s) { return s.type === 'tool' && s.category === 'video'; }).map(function (s) { return s.name; });
      ok(g, 'video chip shows only video tools', names().length === videoTools.length && names().every(function (n) { return videoTools.indexOf(n) !== -1; }),
        names().length + ' shown vs ' + videoTools.length);
      var hint = document.getElementById('chip-hint');
      ok(g, 'the hint explains the active category', !!hint && hint.textContent.trim().length > 10, hint ? hint.textContent.trim().slice(0, 60) : 'no #chip-hint');
      var videoChipTitle = videoChip.getAttribute('title') || '';
      ok(g, 'chips carry a tooltip', videoChipTitle.length > 5, videoChipTitle.slice(0, 50));
    }

    clickTab('all');
    var noVpnChip = document.querySelector('#category-chips .chip[data-cat="__no_vpn"]');
    ok(g, 'no-VPN chip is present', !!noVpnChip, noVpnChip ? noVpnChip.textContent.trim() : 'missing');
    if (noVpnChip) {
      noVpnChip.click();
      var usable = DATA.filter(function (s) { return s.vpn === false && s.access_level !== 'blocked'; }).map(function (s) { return s.name; });
      ok(g, 'no-VPN chip hides everything that needs a VPN',
        names().length === usable.length && names().every(function (n) { return usable.indexOf(n) !== -1; }),
        names().length + ' shown vs ' + usable.length);
    }

    var allChip = document.querySelector('#category-chips .chip[data-cat="all"]');
    var newChip = document.querySelector('#category-chips .chip[data-cat="__new"]');
    ok(g, 'new chip is present', !!newChip, newChip ? newChip.textContent.trim() : 'missing');
    var newNames = DATA.filter(function (s) {
      if (!s.added_at) return false;
      var t = new Date(s.added_at).getTime();
      return !isNaN(t) && (Date.now() - t) / 86400000 <= 30;
    }).map(function (s) { return s.name; });
    ok(g, 'the catalog has recently added services to badge', newNames.length > 0, newNames.length + ' services added in the last 30 days');
    if (newChip) {
      newChip.click();
      ok(g, 'new chip shows only recently added services',
        names().length === newNames.length && names().every(function (n) { return newNames.indexOf(n) !== -1; }),
        names().length + ' shown vs ' + newNames.length);

      // The "New" chip must lead with the most recently added cards: the order
      // comes from added_at (descending), not from the default priority sort.
      var orderedNames = names();
      var dated = DATA.filter(function (s) { return s.added_at; })
        .sort(function (a, b) { return new Date(b.added_at) - new Date(a.added_at); })
        .map(function (s) { return s.name; });
      var firstVisible = orderedNames.filter(function (n) { return dated.indexOf(n) !== -1; });
      var sortedFirst = dated.filter(function (n) { return firstVisible.indexOf(n) !== -1; });
      ok(g, 'new chip sorts the most recent additions first',
        firstVisible.join('|') === sortedFirst.join('|'),
        (firstVisible[0] || '') + ' … vs … ' + (sortedFirst[0] || ''));
    }

    if (allChip) allChip.click();
    clickTab('all');
    ok(g, 'chip reset restores the full catalog', names().length === DATA.length, names().length + '/' + DATA.length);
    var badges = cards().filter(function (c) { return c.querySelector('.tag-new'); }).length;
    ok(g, 'recently added cards carry a New badge', badges === newNames.length, badges + ' badges vs ' + newNames.length + ' new services');

    var geoRow = document.querySelectorAll('#geo-chips .chip');
    ok(g, 'geography chip row is rendered', geoRow.length >= 4, geoRow.length + ' chips');
    var cnChip = document.querySelector('#geo-chips .chip[data-geo="cn"]');
    ok(g, 'the China chip exists', !!cnChip, cnChip ? cnChip.textContent.trim() : 'missing');
    if (cnChip) {
      cnChip.click();
      var cnNames = DATA.filter(function (s) { return s.developer_country === 'CN'; }).map(function (s) { return s.name; });
      ok(g, 'the China chip shows only Chinese services',
        names().length === cnNames.length && names().every(function (n) { return cnNames.indexOf(n) !== -1; }),
        names().length + ' shown vs ' + cnNames.length);
      var otherChip = document.querySelector('#geo-chips .chip[data-geo="other"]');
      if (otherChip) {
        otherChip.click();
        var otherNames = DATA.filter(function (s) { return ['US', 'CN', 'RU'].indexOf(s.developer_country) === -1; }).map(function (s) { return s.name; });
        ok(g, 'the Other-countries chip excludes US/CN/RU',
          names().length === otherNames.length && names().every(function (n) { return otherNames.indexOf(n) !== -1; }),
          names().length + ' shown vs ' + otherNames.length);
      }
      var anyChip = document.querySelector('#geo-chips .chip[data-geo="__all"]');
      if (anyChip) anyChip.click();
      ok(g, 'clearing the geography filter restores the catalog', names().length === DATA.length, names().length + '/' + DATA.length);
    }
  }

  function lifecycleTests() {
    var g = 'index:status';
    ok(g, 'window.SERVICE_STATUS is an object', !!window.SERVICE_STATUS && typeof window.SERVICE_STATUS === 'object',
      typeof window.SERVICE_STATUS);

    var chip = document.querySelector('#category-chips .chip[data-cat="__stale"]');
    ok(g, 'the outdated / not working chip exists', !!chip, chip ? chip.textContent.trim() : 'missing');

    // three sample services on purpose: one available, one limited, one blocked in BY
    var available = DATA.filter(function (s) { return s.access_level === 'available'; })[0];
    var limited = DATA.filter(function (s) { return s.access_level === 'limited'; })[0];
    var blocked = DATA.filter(function (s) { return s.access_level === 'blocked'; })[0];
    if (!available || !limited || !blocked) {
      add(g, 'sample services for the lifecycle test', 'warn', 'catalog lacks one of available / limited / blocked');
      return;
    }

    var original = window.SERVICE_STATUS;
    window.SERVICE_STATUS = {};
    window.SERVICE_STATUS[available.name] = { state: 'inactive', note_en: 'no answer for two checks', note_ru: 'нет ответа две проверки', checked_at: '2026-11-20' };
    window.SERVICE_STATUS[limited.name] = { state: 'deprecated', note_en: 'replaced by a newer product', note_ru: 'заменён новым продуктом', checked_at: '2026-11-20' };
    window.SERVICE_STATUS[blocked.name] = { state: 'inactive', note_en: 'shut down by the vendor', note_ru: 'закрыт вендором', checked_at: '2026-11-20' };
    renderChips();
    renderCards();

    var staleNames = [available.name, limited.name, blocked.name];
    chip = document.querySelector('#category-chips .chip[data-cat="__stale"]');
    if (chip) {
      chip.click();
      ok(g, 'the chip shows only services with a lifecycle problem',
        names().length === staleNames.length && names().every(function (n) { return staleNames.indexOf(n) !== -1; }),
        names().length + ' shown: ' + names().join(', '));
      var badge = cards().filter(function (c) { return c.querySelector('.tag-stale'); });
      ok(g, 'outdated cards carry a lifecycle badge', badge.length === staleNames.length, badge.length + ' badges');
      var withTitle = badge.filter(function (c) {
        var t = c.querySelector('.tag-stale');
        return t && (t.getAttribute('title') || '').length > 10;
      });
      ok(g, 'the badge explains why and when it was checked', withTitle.length === badge.length,
        withTitle.length + '/' + badge.length + ' badges carry a reason');
      var dimmed = cards().filter(function (c) { return c.classList.contains('card-stale'); });
      ok(g, 'outdated cards are visibly marked', dimmed.length === staleNames.length, dimmed.length + ' cards with .card-stale');
      var blockedCard = cards().filter(function (c) { return cardName(c) === blocked.name; })[0];
      ok(g, 'a service that is both blocked and dead shows both badges',
        !!blockedCard && !!blockedCard.querySelector('.tag-blocked') && !!blockedCard.querySelector('.tag-stale'),
        blockedCard ? 'access badge + lifecycle badge' : 'card missing');
    }

    // leave the lifecycle filter so the next checks see the whole catalog again
    var allChipReset = document.querySelector('#category-chips .chip[data-cat="all"]');
    if (allChipReset) allChipReset.click();

    // "Переехал" alone says nothing — the badge must name the new address.
    window.SERVICE_STATUS = {};
    window.SERVICE_STATUS[available.name] = {
      state: 'moved', final_host: 'example-moved.com',
      note_en: 'The site now redirects to example-moved.com.',
      note_ru: 'Сайт теперь перенаправляет на example-moved.com.',
      checked_at: '2026-11-20'
    };
    renderCards();
    var movedCard = cards().filter(function (c) { return cardName(c) === available.name; })[0];
    var movedBadge = movedCard && movedCard.querySelector('.tag-moved');
    ok(g, 'a moved card names the new address',
      !!movedBadge && movedBadge.textContent.indexOf('example-moved.com') !== -1,
      movedBadge ? movedBadge.textContent.trim() : 'badge missing');
    ok(g, 'the moved badge says the domain changed',
      !!movedBadge && movedBadge.textContent.indexOf('Domain changed') !== -1,
      movedBadge ? movedBadge.textContent.trim() : 'badge missing');

    // The two axes are independent: a service blocked in Belarus that is still alive must
    // NOT appear in the lifecycle chip, and must keep its access badge.
    window.SERVICE_STATUS = {};
    window.SERVICE_STATUS[blocked.name] = { state: 'ok', checked_at: '2026-11-20' };
    renderChips();
    renderCards();
    var aliveBlocked = cards().filter(function (c) { return cardName(c) === blocked.name; })[0];
    ok(g, 'a service blocked in Belarus but alive keeps its access badge only',
      !!aliveBlocked && !!aliveBlocked.querySelector('.tag-blocked') && !aliveBlocked.querySelector('.tag-stale'),
      aliveBlocked ? 'blocked badge only, no lifecycle badge' : 'card missing');

    var chipAgain = document.querySelector('#category-chips .chip[data-cat="__stale"]');
    if (chipAgain) {
      chipAgain.click();
      ok(g, 'nothing dead means the lifecycle chip is empty', names().length === 0, names().length + ' cards');
      var allChip = document.querySelector('#category-chips .chip[data-cat="all"]');
      if (allChip) allChip.click();
      ok(g, 'clearing the lifecycle chip restores the catalog', names().length === DATA.length,
        names().length + '/' + DATA.length);
    }

    window.SERVICE_STATUS = original;
    renderChips();
    renderCards();
  }

  function langTests() {
    var g = 'index:i18n';
    var ru = document.querySelector('.lang-btn[data-lang="ru"]');
    var en = document.querySelector('.lang-btn[data-lang="en"]');
    if (!ru || !en) { add(g, 'language buttons exist', 'fail', 'missing .lang-btn'); return; }

    var before = renderCalls;
    ru.click();
    var callsPerClick = renderCalls - before;
    ok(g, 'one render per language click', callsPerClick === 1, callsPerClick + ' renderCards() call(s) per language switch');

    var stored = 'unavailable';
    try { stored = localStorage.getItem('lang'); } catch (e) { stored = 'unavailable (' + e.name + ')'; }
    ok(g, 'the language choice is stored for the sub-pages', stored === 'ru', 'localStorage.lang=' + stored);

    var descCyr = cards().filter(function (c) { return CYR.test(cardDesc(c)); });
    ok(g, 'RU switch translates card descriptions', cards().length > 0 && descCyr.length === cards().length, descCyr.length + '/' + cards().length + ' cards in Russian');
    var kindCyr = cards().filter(function (c) {
      var k = c.querySelector('.card-kind');
      return k && CYR.test(k.textContent);
    });
    ok(g, 'RU switch translates the "what is this" badge', cards().length > 0 && kindCyr.length === cards().length,
      kindCyr.length + '/' + cards().length + ' .card-kind in Russian');
    var hdr = document.querySelector('header h2.lang-ru');
    warn(g, 'static RU blocks become visible', hdr && hdr.style.display !== 'none', hdr ? 'header RU subtitle shown' : 'no RU header element');
    var sel = document.getElementById('sort-select');
    var ruLabels = Array.prototype.slice.call(sel.options).map(function (o) { return o.textContent.trim(); });
    ok(g, 'sort labels translated to RU', ruLabels.some(function (t) { return CYR.test(t); }), ruLabels.join(' / '));
    var d = document.querySelector('#tab-description .lang-ru');
    ok(g, 'tab description translated to RU', d && CYR.test(d.textContent) && d.style.display !== 'none', d ? d.textContent.slice(0, 50) : 'element missing');
    ok(g, 'RU switch translates the browser tab title', CYR.test(document.title), '"' + document.title + '"');

    var before2 = renderCalls;
    en.click();
    ok(g, 'back to EN re-renders', renderCalls > before2, cards().filter(function (c) { return !CYR.test(cardDesc(c)); }).length + '/' + cards().length + ' cards in English');
    ok(g, 'EN switch restores the EN tab title', /AI Compass/.test(document.title) && !CYR.test(document.title), '"' + document.title + '"');
  }

  function uiTests() {
    var g = 'index:ui';
    var inline = Array.prototype.slice.call(document.querySelectorAll('script:not([src])')).map(function (s) { return s.textContent; }).join('\n');

    // The quick-filter buttons and the country selector were removed from the UI on purpose
    // (single-country catalog, tabs + search are the only filters). Guard against their
    // JS half coming back as dead code.
    ok(g, 'no dead country-filter lookup', !/getElementById\(\s*['"]country-filter['"]/.test(inline),
      'renderCards() must not read a #country-filter control that is not in the markup');

    ok(g, 'no dead .filter-btn handlers', !/querySelector(All)?\(\s*['"]\.filter-btn/.test(inline),
      'quick-filter handlers should be gone together with the buttons');

    ok(g, 'no dead .footer-text hook', !/querySelector\(\s*['"]\.footer-text['"]/.test(inline),
      'the footer is translated through .lang-en / .lang-ru markup, not .footer-text');

    var search = document.getElementById('search-input');
    ok(g, 'search placeholder initialized', !!search && search.placeholder.length > 0, '"' + (search ? search.placeholder : '') + '"');

    var header = document.querySelector('header');
    var headerText = header ? header.textContent.replace(/\s+/g, ' ').trim() : '';
    ok(g, 'header states the Belarus focus', /Belarus/i.test(headerText) || /Беларус/.test(headerText), headerText.slice(0, 90));

    var cbtn = document.querySelector('.country-btn');
    if (cbtn) {
      var n1 = cards().length;
      cbtn.click();
      ok(g, 'country button click has no side effects', cards().length === n1, n1 + ' -> ' + cards().length + ' cards (button has no handler; it is a static label)');
    }

    var warnBtn = document.querySelector('#security-warning button');
    if (warnBtn) {
      warnBtn.click();
      var w = document.getElementById('security-warning');
      ok(g, 'security warning can be dismissed', w.style.display === 'none', 'display=' + w.style.display);
    }
    add(g, 'language persistence', 'info', 'the language is stored in localStorage("lang") on the catalog page and on the sub-pages, so the choice survives navigation; English is used when nothing is stored');
  }

  // The radar block reads two optional files. Here the data is injected directly, so the
  // rendering is exercised without waiting for a fetch.
  function radarTests() {
    var g = 'index:radar';
    var section = document.getElementById('radar-section');
    var container = document.getElementById('radar-container');
    ok(g, 'the radar block exists', !!section && !!container, section ? 'present' : 'missing');
    if (!section || !container) return;

    var saved = window.RADAR_DATA;
    var today = new Date().toISOString().slice(0, 10);
    var days = {};
    days[today] = [
      { name: 'Gone Service', from: 'ok', to: 'inactive', reason: 'ok' },
      { name: 'Back Service', from: 'inactive', to: 'ok', reason: 'ok' }
    ];
    window.RADAR_DATA = {
      history: { days: days },
      geo: {
        checked_at: today,
        vantage: { country: 'BY' },
        summary: { open: 40, forbidden: 5 },
        discrepancies: [{ name: 'Review Service', catalog: 'limited', geo: 'forbidden' }]
      }
    };
    renderRadar();
    var text = container.textContent;
    ok(g, 'the radar names a service that stopped answering', text.indexOf('Gone Service') !== -1, text.slice(0, 90));
    ok(g, 'the radar names a service that came back', text.indexOf('Back Service') !== -1, text.slice(0, 90));
    ok(g, 'the radar shows the Belarus vantage', text.indexOf('BY') !== -1 || text.indexOf('Беларус') !== -1, text.slice(0, 90));
    ok(g, 'the radar lists a catalog/geo mismatch for review', text.indexOf('Review Service') !== -1, text.slice(0, 140));
    ok(g, 'the radar block is visible once it has data', section.style.display !== 'none', 'display=' + section.style.display);

    // no data at all -> the block stays hidden instead of showing an empty shell
    window.RADAR_DATA = null;
    renderRadar();
    ok(g, 'the radar hides itself without data', section.style.display === 'none', 'display=' + section.style.display);

    window.RADAR_DATA = saved;
  }

  // The trend pipeline block reads two optional data sets. Here the data is
  // injected directly so the three columns are exercised without waiting for fetch.
  function trendPipelineTests() {
    var g = 'index:trend-pipeline';
    var section = document.getElementById('trend-pipeline-section');
    var nowBox = document.getElementById('trend-now');
    var addedBox = document.getElementById('trend-added');
    var plannedBox = document.getElementById('trend-planned');
    ok(g, 'the trend pipeline block exists', !!section && !!nowBox && !!addedBox && !!plannedBox,
      section ? 'present' : 'missing');
    if (!section || !nowBox || !addedBox || !plannedBox) return;

    var savedData = null, savedKb = null, savedPlanned = null;
    var savedToken = null;
    try {
      savedData = eval('TREND_DATA'); savedKb = eval('TREND_KB'); savedPlanned = eval('TREND_PLANNED');
      savedToken = localStorage.getItem('ai_compass_admin_token') || '';
    } catch (e) { /* first run */ }
    try {
      eval('TREND_DATA = { top: [{ name: "Trend Model X", author: "vendor", source: "OpenRouter", in_catalog: false }, { name: "Catalog Member", author: "vendor3", source: "OpenRouter", in_catalog: true }], candidates: [{ name: "Candidate Y", author: "vendor2", source: "Hugging Face", url: "https://example.com" }] }');
      eval('TREND_KB = [{ name: "Curated Z", developer: "Vendor Z", url: "https://example.org" }, { name: "Planned W", developer: "Planned Works", url: "https://example.net" }]');
      eval('TREND_PLANNED = ["Planned W"]');
      // Logged-out visitors see the lists but never the admin "add" buttons.
      try { localStorage.removeItem('ai_compass_admin_token'); } catch (e) { /* private mode */ }
      // inject a fresh service with added_at so the "moved" column has a row
      var realServices = eval('services');
      var existing = realServices.filter(function (s) { return s.added_at; })[0];
      if (!existing) { add(g, 'catalog has an added_at service to badge', 'fail', 'no service with added_at in data'); }
      renderTrendPipeline();
    } catch (e) {
      add(g, 'trend pipeline rendered with injected data', 'fail', e.message);
      eval('TREND_DATA = savedData'); eval('TREND_KB = savedKb'); eval('TREND_PLANNED = savedPlanned');
      return;
    }

    ok(g, 'the trend panel renders three collapsible lists', section.querySelectorAll('details.trend-panel').length === 3,
      section.querySelectorAll('details.trend-panel').length + ' <details> dropdown(s)');
    ok(g, 'the add-to-catalog button is hidden for visitors', nowBox.querySelectorAll('.trend-add-btn').length === 0 && plannedBox.querySelectorAll('.trend-add-btn').length === 0,
      'no admin buttons without a token');
    ok(g, 'the in-trend column names a trending item', nowBox.textContent.indexOf('Trend Model X') !== -1, nowBox.textContent.slice(0, 90));
    ok(g, 'the in-trend column marks a catalog member', nowBox.innerHTML.indexOf('in catalog') !== -1, 'badge text present');
    var movedText = addedBox.textContent;
    ok(g, 'the moved column lists an added_at day', /\d{4}-\d{2}-\d{2}/.test(movedText), movedText.slice(0, 90));
    ok(g, 'the planned column names a feed candidate', plannedBox.textContent.indexOf('Candidate Y') !== -1, plannedBox.textContent.slice(0, 90));
    ok(g, 'the planned column includes curated candidates', plannedBox.textContent.indexOf('Curated Z') !== -1, plannedBox.textContent.slice(0, 120));
    ok(g, 'a planned_for_next row carries the next-update badge', /next update/.test(plannedBox.innerHTML) && plannedBox.textContent.indexOf('Planned W') !== -1, plannedBox.innerHTML.slice(0, 200));
    ok(g, 'the panel is visible once it has data', section.style.display !== 'none', 'display=' + section.style.display);

    // Admin with a token: the buttons appear and each carries a JSON payload.
    try {
      localStorage.setItem('ai_compass_admin_token', 'github_pat_test_token');
      renderTrendPipeline();
      var addBtns = nowBox.querySelectorAll('.trend-add-btn');
      ok(g, 'an admin with a token sees add buttons', addBtns.length >= 1, addBtns.length + ' button(s) in the in-trend list');
      var first = addBtns[0];
      var payload = first && first.dataset.add ? JSON.parse(first.dataset.add) : null;
      ok(g, 'the button payload names the service', !!payload && payload.name === 'Trend Model X', payload ? payload.name : 'no payload');
      localStorage.removeItem('ai_compass_admin_token');
      renderTrendPipeline();
    } catch (e) {
      add(g, 'admin add-button injection', 'fail', e.message);
      try { localStorage.removeItem('ai_compass_admin_token'); } catch (e2) { /* ignore */ }
    }

    // Bilingual re-render: applyLanguage() rebuilds the panel in the active language.
    try {
      applyLanguage('ru');
      ok(g, 'RU switch translates the panel headers', document.querySelector('#trend-pipeline-section .trend-col .lang-ru').style.display !== 'none',
        'RU header shown, EN header hidden');
      ok(g, 'RU switch keeps the columns populated', nowBox.textContent.indexOf('Trend Model X') !== -1 && plannedBox.textContent.indexOf('Candidate Y') !== -1,
        'columns still render in RU');
      ok(g, 'RU switch localises the next-update badge', /ближайший апдейт/.test(plannedBox.innerHTML), plannedBox.innerHTML.slice(0, 200));
      applyLanguage('en');
    } catch (e) { add(g, 'RU/EN panel switch', 'fail', e.message); }

    // Without the feed the "in trend" and "planned" columns go empty, but the
    // "moved" column keeps its content: it is built from the catalog's own
    // added_at history, so the panel stays visible instead of vanishing.
    try { eval('TREND_DATA = null'); eval('TREND_KB = []'); eval('TREND_PLANNED = []'); renderTrendPipeline(); } catch (e) { /* ignore */ }
    ok(g, 'empty feed empties the in-trend column', nowBox.querySelectorAll('.trend-item').length === 0, nowBox.innerHTML.slice(0, 80) || 'empty');
    ok(g, 'empty feed keeps the moved column', /\d{4}-\d{2}-\d{2}/.test(addedBox.textContent), addedBox.textContent.slice(0, 90));
    ok(g, 'the panel stays visible from catalog history alone', section.style.display !== 'none', 'display=' + section.style.display);

    try {
      eval('TREND_DATA = savedData'); eval('TREND_KB = savedKb'); eval('TREND_PLANNED = savedPlanned');
      if (savedToken) localStorage.setItem('ai_compass_admin_token', savedToken);
      renderTrendPipeline();
    } catch (e) { /* restore */ }
  }

  function emit() {
    var errs = window.__errs || [];
    ok('index:runtime', 'no uncaught JS errors', errs.length === 0, errs.slice(0, 4).join(' | '));
    add('index:runtime', 'render calls total', 'info', renderCalls + ' renderCards() invocations during the suite');
    var json = JSON.stringify(R);
    var d = document.createElement('div');
    d.id = '__TEST_RESULTS__';
    d.style.display = 'none';
    d.textContent = btoa(unescape(encodeURIComponent(json)));
    document.body.appendChild(d);
  }

  document.addEventListener('DOMContentLoaded', function () {
    try {
      if (dataTests()) { defaultLangTests(); renderTests(); sortTests(); searchTests(); tabTests(); categoryTests(); lifecycleTests(); radarTests(); trendPipelineTests(); langTests(); uiTests(); }
    } catch (e) {
      add('index:runtime', 'harness completed', 'fail', (e && e.message) + ' @ ' + (e && e.stack ? String(e.stack).split('\n')[1] : ''));
    }
    emit();
  });



})();

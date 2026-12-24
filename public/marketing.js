(function () {
  'use strict';

  var state = null;
  var tab = (location.hash || '#overview').slice(1);
  var msg = '';
  var openTerm = null; // term id whose details are open
  var armed = null; // remove buttons need two taps

  function $(id) { return document.getElementById(id); }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'className') node.className = v;
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    });
    (children || []).forEach(function (c) { if (c != null && c !== false) node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return node;
  }

  function api(path, body) {
    return fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      if (res.status === 401) { location.href = '/'; throw new Error('Log in first'); }
      return res.json().catch(function () { return {}; }).then(function (d) {
        if (!res.ok) throw new Error(d.error || 'Request failed (' + res.status + ')');
        return d;
      });
    });
  }

  function load(refresh) {
    $('status').textContent = refresh ? 'Fetching Google, Bing and the website…' : 'Loading…';
    return api('marketing' + (refresh ? '?refresh=1' : '')).then(function (d) { state = d; render(); })
      .catch(function (err) { $('status').textContent = err.message; });
  }

  function change(body) {
    return api('marketing', body).then(function (d) { state = d; msg = ''; armed = null; render(); })
      .catch(function (err) { msg = err.message; render(); });
  }

  // ── Words and numbers ──

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function longDate(iso) { var d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso); return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear(); }
  function num(n) { return n == null ? '–' : Math.round(n).toLocaleString('en-US'); }
  function money(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function todayIso() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

  // "+24%" or "−10%" against the earlier number, shown green or red
  function delta(now, before, lowerIsBetter) {
    if (before == null || now == null) return null;
    if (!before) return now ? el('span', { className: 'delta up', text: 'new' }) : null;
    var p = Math.round(((now - before) / before) * 100);
    var good = lowerIsBetter ? p < 0 : p > 0;
    return el('span', { className: 'delta ' + (p === 0 ? '' : good ? 'up' : 'down'), text: (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p) + '%' });
  }

  function stat(label, value, sub) {
    return el('div', { className: 'stat' }, [el('div', { className: 'stat-label', text: label }), el('div', { className: 'stat-value' }, [value]), sub ? el('div', { className: 'stat-sub' }, [sub]) : null]);
  }

  var SOURCE_NAMES = { google: 'Google', bing: 'Bing', chatgpt: 'ChatGPT / AI', instagram: 'Instagram', facebook: 'Facebook', bvm: 'BVM magazine / ads', yelp: 'Yelp', nextdoor: 'Nextdoor', marketplace: 'Marketplace', flyer: 'Flyer', referral: 'Word of mouth', website: 'Website (direct)', other: 'Other site', unknown: 'Not known' };
  var CHANNEL_NAMES = { call: 'Call', text: 'Text', email: 'Email', dm: 'Message', visit: 'Visit', form: 'Website form' };

  var PLATFORMS = {
    bvm: { name: 'BVM (Berkeley Hills Living)', link: 'https://dashboard.bestversionmedia.com/', source: 'bvm', fields: [
      ['metaImpressions', 'Meta ad impressions'], ['metaReach', 'Meta ad reach'], ['metaClicks', 'Meta ad clicks'],
      ['listingGoogle', 'Google listing views'], ['listingFacebook', 'Facebook listing views'],
      ['calls', 'Calls'], ['websiteClicks', 'Website clicks'], ['directions', 'Direction requests'], ['cost', 'Cost per month ($)']],
      how: 'BVM dashboard: Home shows the totals; Ads, then Meta, for the ad; Listings for views and clicks. Use the Last 90 days setting.' },
    gbp: { name: 'Google Business Profile', link: 'https://business.google.com/', source: 'google', fields: [
      ['views', 'Profile views'], ['searches', 'Searches showing you'], ['calls', 'Calls'], ['websiteClicks', 'Website clicks'], ['directions', 'Direction requests'], ['messages', 'Messages']],
      how: 'Search Google for "Lamoureaux Furniture", then Performance on your profile. Pick last month.' },
    instagram: { name: 'Instagram', link: 'https://www.instagram.com/lmx_furniture/', source: 'instagram', fields: [
      ['reach', 'Accounts reached'], ['profileVisits', 'Profile visits'], ['websiteTaps', 'Website link taps'], ['follows', 'New followers'], ['dms', 'Messages about work']],
      how: 'Instagram app: your profile, Professional dashboard, then Insights for the last 30 days.' }
  };

  // ── Layout ──

  function render() {
    if (!state) return;
    var s = state.search;
    $('status').textContent = s.fetchedAt ? 'Search data from ' + longDate(s.fetchedAt) : '';
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) { b.className = b.getAttribute('data-tab') === tab ? 'active' : ''; });
    var view = $('view');
    view.textContent = '';
    if (msg) view.appendChild(el('p', { className: 'error mk-msg', text: msg }));
    ({ overview: overview, terms: terms, inquiries: inquiries, platforms: platforms }[tab] || overview)(view);
  }

  $('tabs').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    tab = b.getAttribute('data-tab');
    history.replaceState(null, '', '#' + tab);
    msg = '';
    render();
  });
  $('refresh').addEventListener('click', function () { load(true); });
  window.addEventListener('hashchange', function () { tab = (location.hash || '#overview').slice(1); msg = ''; render(); });

  function card(title, children, extra) {
    return el('section', { className: 'card mk-card' + (extra ? ' ' + extra : '') }, [el('h2', { text: title })].concat(children));
  }

  // ── Overview ──

  function inquiriesSince(days) {
    var cut = Date.now() - days * 864e5;
    return state.inquiries.filter(function (i) { return Date.parse(i.at) >= cut; });
  }

  function bySource(list) {
    var by = {};
    list.forEach(function (i) { by[i.source] = (by[i.source] || 0) + 1; });
    return Object.keys(by).sort(function (a, b) { return by[b] - by[a]; }).map(function (k) { return { source: k, count: by[k] }; });
  }

  function bars(rows, total) {
    return el('div', { className: 'bars' }, rows.map(function (r) {
      return el('div', { className: 'bar-row' }, [
        el('span', { className: 'bar-label', text: SOURCE_NAMES[r.source] || r.source }),
        el('span', { className: 'bar' }, [el('span', { style: 'width:' + Math.max(4, Math.round((r.count / total) * 100)) + '%' })]),
        el('span', { className: 'bar-n', text: r.count })
      ]);
    }));
  }

  function searchTotals(engine) {
    var now = { impressions: 0, clicks: 0 }, before = { impressions: 0, clicks: 0 };
    state.terms.forEach(function (t) {
      var e = t.engines[engine];
      if (!e) return;
      now.impressions += e.impressions; now.clicks += e.clicks;
      before.impressions += e.before.impressions; before.clicks += e.before.clicks;
    });
    return { now: now, before: before };
  }

  function overview(view) {
    var d90 = inquiriesSince(90), d30 = inquiriesSince(30), d60 = inquiriesSince(60).filter(function (i) { return d30.indexOf(i) === -1; });
    view.appendChild(card('Inquiries', [
      el('div', { className: 'stats' }, [
        stat('Last 30 days', num(d30.length), delta(d30.length, d60.length)),
        stat('Last 90 days', num(d90.length)),
        stat('All time', num(state.inquiries.length))
      ]),
      d90.length ? bars(bySource(d90), d90.length) : el('p', { className: 'hint', text: 'No inquiries logged yet. Log calls and texts with Siri (see Inquiries), and website form messages will count themselves once the site is updated.' })
    ]));

    var s = state.search;
    var engines = [];
    ['google', 'bing'].forEach(function (e) {
      var name = e === 'google' ? 'Google' : 'Bing';
      if (!s.setup[e]) { engines.push(el('div', { className: 'stat' }, [el('div', { className: 'stat-label', text: name }), el('div', { className: 'hint', text: 'Not connected yet. See Search terms.' })])); return; }
      if (s.errors[e]) { engines.push(el('div', { className: 'stat' }, [el('div', { className: 'stat-label', text: name }), el('div', { className: 'error', text: s.errors[e] })])); return; }
      var t = searchTotals(e);
      engines.push(stat(name + ': times shown', num(t.now.impressions), delta(t.now.impressions, t.before.impressions)));
      engines.push(stat(name + ': clicks', num(t.now.clicks), delta(t.now.clicks, t.before.clicks)));
    });
    var missing = state.terms.filter(function (t) { return t.pages && !t.pages.length; });
    view.appendChild(card('Search, last 4 weeks, for your terms', [
      el('div', { className: 'stats' }, engines),
      missing.length ? el('p', { className: 'nudge' }, [missing.length + (missing.length === 1 ? ' term isn’t' : ' terms aren’t') + ' anywhere on lmxfurniture.com yet, so search engines and AI tools won’t connect you with them: ',
        el('strong', { text: missing.slice(0, 6).map(function (t) { return t.phrase; }).join(', ') + (missing.length > 6 ? '…' : '') })]) : null
    ]));

    var cards = Object.keys(PLATFORMS).map(function (id) { return platformSummary(id); });
    view.appendChild(el('div', { className: 'mk-grid' }, cards));
  }

  function snapshotsOf(id) { return state.snapshots.filter(function (x) { return x.platform === id; }); }

  function platformSummary(id) {
    var p = PLATFORMS[id];
    var list = snapshotsOf(id);
    var last = list[list.length - 1], prev = list[list.length - 2];
    var body = [];
    if (!last) body.push(el('p', { className: 'hint', text: 'No numbers yet.' }));
    else {
      body.push(el('p', { className: 'hint', text: (last.window || '') + ', as of ' + longDate(last.date) }));
      body.push(el('div', { className: 'stats small' }, p.fields.filter(function (f) { return last.values[f[0]] != null && f[0] !== 'cost'; }).slice(0, 6).map(function (f) {
        return stat(f[1], num(last.values[f[0]]), prev && prev.window === last.window ? delta(last.values[f[0]], prev.values[f[0]]) : null);
      })));
      if (id === 'bvm' && last.values.cost) {
        var from = Date.parse(last.date) - 90 * 864e5;
        var got = state.inquiries.filter(function (i) { return i.source === 'bvm' && Date.parse(i.at) >= from && Date.parse(i.at) <= Date.parse(last.date) + 864e5; }).length;
        var spent = last.values.cost * 3;
        body.push(el('p', { className: got ? '' : 'nudge' }, ['About ' + money(spent) + ' over these 90 days for ' + got + (got === 1 ? ' inquiry' : ' inquiries') + ' logged from BVM' + (got ? ' (' + money(spent / got) + ' each).' : '.')]));
      }
    }
    body.push(el('button', { className: 'link', text: 'Details and history', onclick: function () { tab = 'platforms'; history.replaceState(null, '', '#platforms'); render(); } }));
    return card(p.name, body);
  }

  // ── Search terms ──

  function engineCell(e, name) {
    if (!e) return el('span', { className: 'hint', text: '–' });
    return el('span', { className: 'eng' }, [
      el('span', { title: name + ': times shown in the last 4 weeks', text: num(e.impressions) + ' shown' }), ' ',
      delta(e.impressions, e.before.impressions),
      el('span', { className: 'hint', text: ' · ' + num(e.clicks) + ' clicks' + (e.position ? ' · spot ' + e.position : '') })
    ]);
  }

  function terms(view) {
    var s = state.search;
    view.appendChild(card('Your search terms', [
      el('p', { className: 'hint', text: 'The phrases you want to be found for. Numbers count every search containing all the words of a term over the last 4 weeks (Google runs about 3 days behind), with the change from the 4 weeks before. "Spot" is the average position in the results: 1 to 10 is the first page. "On the site" checks lmxfurniture.com for the words.' }),
      addTermForm(),
      termTable()
    ]));
    if (state.otherSearches.length) {
      view.appendChild(card('Other searches that found you', [
        el('p', { className: 'hint', text: 'Searches people actually used that none of your terms cover. Track the ones that fit the work you want.' }),
        el('table', { className: 'mk-table' }, [el('tbody', {}, state.otherSearches.map(function (q) {
          return el('tr', {}, [
            el('td', { text: q.query }),
            el('td', { className: 'hint', text: (q.engine === 'google' ? 'Google' : 'Bing') + ': ' + num(q.impressions) + ' shown · ' + num(q.clicks) + ' clicks · spot ' + q.position }),
            el('td', {}, [el('button', { className: 'small', text: 'Track', onclick: function () { change({ action: 'addTerm', phrase: q.query, theme: 'Found in search' }); } })])
          ]);
        }))])
      ]));
    }
    view.appendChild(setupCard());
  }

  function themes() {
    var seen = [];
    state.terms.forEach(function (t) { if (seen.indexOf(t.theme) === -1) seen.push(t.theme); });
    return seen;
  }

  function addTermForm() {
    var phrase = el('input', { placeholder: 'A phrase people might search, like restaurant tables' });
    var theme = el('input', { placeholder: 'Theme', list: 'theme-list' });
    return el('form', { className: 'mk-add', onsubmit: function (e) { e.preventDefault(); change({ action: 'addTerm', phrase: phrase.value, theme: theme.value }); } }, [
      phrase, theme, el('datalist', { id: 'theme-list' }, themes().map(function (t) { return el('option', { value: t }); })),
      el('button', { type: 'submit', className: 'small', text: 'Add term' })
    ]);
  }

  function termTable() {
    var box = el('div', {});
    themes().forEach(function (th) {
      box.appendChild(el('h3', { className: 'mk-theme', text: th }));
      var rows = state.terms.filter(function (t) { return t.theme === th; });
      box.appendChild(el('table', { className: 'mk-table terms' }, [
        el('thead', {}, [el('tr', {}, [el('th', { text: 'Term' }), el('th', { text: 'On the site' }), el('th', { text: 'Google' }), el('th', { text: 'Bing' }), el('th', {})])]),
        el('tbody', {}, rows.reduce(function (acc, t) {
          var pages = t.pages;
          acc.push(el('tr', { className: openTerm === t.id ? 'open' : '' }, [
            el('td', {}, [el('button', { className: 'link term-name', text: t.phrase, onclick: function () { openTerm = openTerm === t.id ? null : t.id; render(); } }), t.note ? el('div', { className: 'hint', text: t.note }) : null]),
            el('td', {}, [pages == null ? el('span', { className: 'hint', text: '–' }) : pages.length ? el('span', { className: 'ok', text: pages.length + (pages.length === 1 ? ' page' : ' pages') }) : el('span', { className: 'warn', text: 'Not yet' })]),
            el('td', {}, [engineCell(t.engines.google, 'Google')]),
            el('td', {}, [engineCell(t.engines.bing, 'Bing')]),
            el('td', {}, [el('button', { className: 'link danger', text: armed === t.id ? 'Tap again to remove' : 'Remove', onclick: function () {
              if (armed === t.id) change({ action: 'removeTerm', id: t.id }); else { armed = t.id; render(); }
            } })])
          ]));
          if (openTerm === t.id) acc.push(el('tr', { className: 'term-detail' }, [el('td', { colspan: '5' }, [termDetail(t)])]));
          return acc;
        }, []))
      ]));
    });
    return box;
  }

  function termDetail(t) {
    var note = el('input', { value: t.note || '', placeholder: 'A note, like where you added it to the site' });
    var parts = [];
    ['google', 'bing'].forEach(function (e) {
      var d = t.engines[e];
      if (!d || !d.queries.length) return;
      parts.push(el('div', {}, [el('strong', { text: (e === 'google' ? 'Google' : 'Bing') + ' searches: ' }), d.queries.map(function (q) { return q.query + ' (' + q.impressions + ' shown, spot ' + q.position + ')'; }).join(' · ')]));
    });
    if (t.pages && t.pages.length) {
      parts.push(el('div', { className: 'term-pages' }, [el('strong', { text: 'On: ' })].concat(t.pages.map(function (p) {
        return el('a', { href: 'https://lmxfurniture.com' + p, target: '_blank', rel: 'noopener', text: p });
      }))));
    }
    if (!parts.length) parts.push(el('p', { className: 'hint', text: 'No searches with these words found you in the last 4 weeks' + (state.search.setup.google ? '.' : ' (Google isn’t connected yet).') }));
    parts.push(el('form', { className: 'mk-add', onsubmit: function (e) { e.preventDefault(); change({ action: 'editTerm', id: t.id, note: note.value }); } }, [note, el('button', { type: 'submit', className: 'small', text: 'Save note' })]));
    parts.push(el('p', { className: 'hint', text: 'Added ' + longDate(t.added) + '.' }));
    return el('div', { className: 'term-box' }, parts);
  }

  function setupCard() {
    var s = state.search;
    var steps = [];
    if (!s.setup.google) steps.push(el('details', { open: true }, [el('summary', { text: 'Connect Google Search Console (free, about 10 minutes)' }), el('ol', {}, [
      'Ask Claude to walk you through it: it makes a Google Cloud "service account" (a robot login that can only read your search numbers).',
      'In Search Console, Settings, Users and permissions: add the service account’s email as a Restricted user.',
      'In Netlify, site lmxhome, Environment variables: set GSC_CLIENT_EMAIL and GSC_PRIVATE_KEY (tick "Contains secret values"), then ask Claude to redeploy.'
    ].map(function (x) { return el('li', { text: x }); }))]));
    if (!s.setup.bing) steps.push(el('details', { open: !steps.length }, [el('summary', { text: 'Connect Bing Webmaster Tools (free, about 5 minutes)' }), el('ol', {}, [
      'Sign in at bing.com/webmasters and add lmxfurniture.com (it can import the site from Google Search Console).',
      'Settings (gear), API access: generate an API key.',
      'In Netlify, site lmxhome, Environment variables: set BING_WEBMASTER_KEY to it (secret), then ask Claude to redeploy. Bing’s results also feed ChatGPT search.'
    ].map(function (x) { return el('li', { text: x }); }))]));
    Object.keys(s.errors || {}).forEach(function (k) { steps.push(el('p', { className: 'error', text: ({ google: 'Google', bing: 'Bing', site: 'Website check' })[k] + ': ' + s.errors[k] })); });
    if (!steps.length) steps.push(el('p', { className: 'hint', text: 'Google and Bing are connected. Search data refreshes every 12 hours, or with Refresh search data at the top.' }));
    steps.push(el('p', { className: 'hint', text: 'Checked ' + s.pages + ' pages of lmxfurniture.com for your terms.' }));
    return card('Connections', steps);
  }

  // ── Inquiries ──

  function sel(options, value) {
    return el('select', {}, Object.keys(options).map(function (k) { return el('option', { value: k, text: options[k], selected: k === value }); }));
  }

  function inquiries(view) {
    var when = el('input', { type: 'date', value: todayIso() });
    var source = sel(SOURCE_NAMES, 'google');
    var channel = sel(CHANNEL_NAMES, 'call');
    var about = el('input', { placeholder: 'What they want, like restaurant tables' });
    view.appendChild(card('Log an inquiry', [
      el('form', { className: 'mk-inq', onsubmit: function (e) {
        e.preventDefault();
        change({ action: 'addInquiry', at: when.value + 'T12:00:00', source: source.value, channel: channel.value, about: about.value });
      } }, [el('label', {}, ['Date', when]), el('label', {}, ['How they found you', source]), el('label', {}, ['How they reached you', channel]), el('label', { className: 'wide' }, ['About', about]), el('button', { type: 'submit', className: 'small', text: 'Add' })]),
      siriInquiry()
    ]));

    var all = state.inquiries.slice().reverse();
    view.appendChild(card('All inquiries', [
      all.length ? bars(bySource(all), all.length) : null,
      all.length ? el('table', { className: 'mk-table' }, [el('tbody', {}, all.map(function (i) {
        return el('tr', {}, [
          el('td', { className: 'nowrap', text: longDate(i.at) }),
          el('td', { text: SOURCE_NAMES[i.source] || i.source }),
          el('td', { text: CHANNEL_NAMES[i.channel] || i.channel }),
          el('td', {}, [i.about || '', i.page ? el('div', { className: 'hint', text: 'Form on ' + i.page + (i.landing && i.landing !== i.page ? ', first page ' + i.landing : '') + (i.referrer ? ', came from ' + i.referrer : '') }) : null, i.heard ? el('div', { className: 'hint', text: 'Siri heard: ' + i.heard }) : null]),
          el('td', {}, [el('button', { className: 'link danger', text: armed === i.id ? 'Tap again' : 'Remove', onclick: function () {
            if (armed === i.id) change({ action: 'removeInquiry', id: i.id }); else { armed = i.id; render(); }
          } })])
        ]);
      }))]) : el('p', { className: 'hint', text: 'None yet.' })
    ]));
  }

  function siriInquiry() {
    var link = location.origin + '/api/inquiry?key=' + state.siriKey;
    var note = el('span', { className: 'hint' });
    return el('details', { className: 'hours-setup' }, [
      el('summary', { text: 'Log calls and texts with Siri' }),
      el('ol', {}, [
        'In Shortcuts, long-press your Clock in shortcut, Duplicate, and open the copy.',
        'Change the Ask for Input prompt to: Where did they find you, and what do they want?',
        'In Get Contents of URL, replace the link with the one below (keep Method POST and the text field set to Provided Input).',
        'Rename it New inquiry.'
      ].map(function (x) { return el('li', { text: x }); })),
      el('p', {}, ['Then say "Hey Siri, new inquiry" and answer like "Google, restaurant tables" or "texted from Instagram about a bench". Say "undo" to take back the last one.']),
      el('div', { className: 'siri-link' }, [
        el('input', { type: 'text', readonly: true, value: link, onclick: function (e) { e.target.select(); } }),
        el('button', { className: 'small', text: 'Copy', onclick: function () {
          (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () { note.textContent = 'Copied.'; }, function () { note.textContent = 'Select the link and copy it.'; });
        } }), note
      ]),
      el('p', { className: 'hint', text: 'It uses the same private key as the hours clock. Making a new link on the Hours card changes both.' })
    ]);
  }

  // ── Platforms ──

  function platforms(view) {
    Object.keys(PLATFORMS).forEach(function (id) {
      var p = PLATFORMS[id];
      var list = snapshotsOf(id).slice().reverse();
      var inputs = {};
      var date = el('input', { type: 'date', value: todayIso() });
      var windowIn = el('input', { value: list[0] ? list[0].window : 'Last 30 days', placeholder: 'Period, like Last 90 days' });
      var table = list.length ? el('table', { className: 'mk-table' }, [
        el('thead', {}, [el('tr', {}, [el('th', { text: 'As of' })].concat(p.fields.map(function (f) { return el('th', { text: f[1] }); })).concat([el('th', {})]))]),
        el('tbody', {}, list.map(function (snap) {
          return el('tr', {}, [el('td', { className: 'nowrap' }, [longDate(snap.date), el('div', { className: 'hint', text: snap.window })])].concat(p.fields.map(function (f) {
            var v = snap.values[f[0]];
            return el('td', { text: v == null ? '–' : f[0] === 'cost' ? '$' + v.toFixed(2) : num(v) });
          })).concat([el('td', {}, [el('button', { className: 'link danger', text: armed === snap.id ? 'Tap again' : 'Remove', onclick: function () {
            if (armed === snap.id) change({ action: 'removeSnapshot', id: snap.id }); else { armed = snap.id; render(); }
          } })])]));
        }))
      ]) : el('p', { className: 'hint', text: 'No numbers yet.' });
      var form = el('form', { className: 'mk-snap', onsubmit: function (e) {
        e.preventDefault();
        var values = {};
        Object.keys(inputs).forEach(function (k) { values[k] = inputs[k].value; });
        change({ action: 'addSnapshot', platform: id, date: date.value, window: windowIn.value, values: values });
      } }, [el('label', {}, ['As of', date]), el('label', {}, ['Period', windowIn])].concat(p.fields.map(function (f) {
        inputs[f[0]] = el('input', { type: 'number', step: 'any', min: '0', value: f[0] === 'cost' && list[0] && list[0].values.cost ? list[0].values.cost : '' });
        return el('label', {}, [f[1], inputs[f[0]]]);
      })).concat([el('button', { type: 'submit', className: 'small', text: 'Save numbers' })]));
      view.appendChild(card(p.name, [
        el('p', { className: 'hint' }, [p.how + ' ', el('a', { href: p.link, target: '_blank', rel: 'noopener', text: 'Open it' })]),
        table,
        el('details', {}, [el('summary', { text: 'Add new numbers' }), form])
      ]));
    });
  }

  fetch('/api/auth-check').then(function (res) { if (res.ok) load(false); else location.href = '/'; }).catch(function () { location.href = '/'; });
})();

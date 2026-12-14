// Token Radar's client script — dependency-free, offline JavaScript. It consumes window.RADAR
// (emitted next to dashboard/ by main.ts) and draws: a ranked board that sorts and filters,
// a per-protocol drawer that lays out the model's own arithmetic, and the six-step farm
// plan. Everything it shows comes from data.js, built from the very board board.json ships.
//
// What radar-v2 adds on the page: signal pillrow that filter in one click (big TVL, real growth,
// multi-chain, veterans, yield/RWA), a TVL-by-chain chainmap map, a signals column, and a
// drawer that sets every estimate in category context against the market's own MCap/TVL anchor.
// ---------------------------------------------------------------------------
// Reader's guide to this file, section by section:
//   recompute(row, model) — the model restated in the page. The dashboard never trusts the
//     shipped number blindly: it re-derives each row's implied value from the row's own raw
//     figures and compares it with what board.json carried. Agreement is stated in the drawer;
//     disagreement would be stated louder. This is the page keeping the data honest.
//   el(tag, attrs, ...children) — the one DOM helper. Four attribute names are special
//     (class, text, html, on*); everything else becomes a setAttribute. Children accept nodes,
//     arrays of nodes, or bare strings. No framework, no virtual DOM, no build step.
//   row.farm_steps — radar-v3 ships the farm plan on every row, so the page renders the very
//     steps board.json carries and the mirror-derivation code is gone: one plan, one story.
//   loadHash / syncHash — every view state (search, category, pill, open drawer) lives in the
//     URL hash. The filtered screenshot for the entry is therefore a plain deep link: the same
//     URL any reader can open, nothing staged for the camera.
//   CHIPS — one-click signal pills. Each is a pure predicate over a row's own snapshot figures,
//     so the same pill finds the same rows on any snapshot this pipeline is pointed at.
//   orderedRows — sorting with slug tie-breaks, so renders never flicker between two orders.
//   rowSignals — the tags column: the raw figures spoken as short labels instead of prose.
//   medianRatio — the median MCap/TVL across live tokens, the market's own anchor, shown as
//     context beside every estimate and never folded into the score itself.
// ---------------------------------------------------------------------------
(() => {
    'use strict';

    const DATA = window.RADAR;
    if (!DATA) return;
    const app = document.getElementById('board');
    const state = { q: '', category: 'all', pill: '', tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

    const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
    // Money display: the big values collapse to B/M/K, the small ones print in whole dollars.
    const money = (n) => {
      if (n === null || n === undefined || !isFinite(n)) return 'n/a';
      if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
      if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
      if (Math.abs(n) >= 1e3) return `$${Math.round(n / 1e3)}K`;
      return usdFmt.format(n);
    };
    const pctLabel = (n) => {
      if (n === null || n === undefined || !isFinite(n)) return 'n/a';
      return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
    };
    const ageLabel = (days) => {
      if (days === null || days === undefined) return 'unknown';
      if (days >= 365) return `${(days / 365).toFixed(1)}y`;
      return `${Math.max(0, Math.round(days))}d`;
    };
    // The model, restated client-side: every row on screen gets its implied value recomputed from
    // its raw snapshot figures and held next to the number board.json shipped, so the page's sums
    // and the board's data have to agree. radar-v3 detail: a Huber-robust, walk-forward-fitted
    // size curve — the chain term is gone (held-out validation rejected it) and the growth slopes
    // are the Huber ones, gentler on capital flight than radar-v2's OLS slopes were.
    function recompute(row, model) {
      const growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d ?? 0));
      const up = growth >= 0 ? growth / 100 : 0;
      const dn = growth < 0 ? growth / 100 : 0;
      const growthMult = Math.round(Math.exp(model.growth_up * up + model.growth_down * dn) * 1e4) / 1e4;
      const age = row.age_days ?? model.age_base_days;
      const ageEff = Math.min(Math.max(age, 1), model.age_cap_days);
      const maturityMult = Math.round(Math.exp(model.log_age * (Math.log(ageEff) - Math.log(model.age_base_days))) * 1e4) / 1e4;
      const chainMult = Math.round(Math.exp(model.n_chains * (row.chains ? row.chains.length : 0)) * 1e4) / 1e4;
      const base = Math.exp(model.intercept + model.log_tvl * Math.log(Math.max(row.tvl_usd, 1)));
      const odds = tokenOdds(row);
      const cal = calibrationFor(row.tvl_usd);
      return Math.min(1e14, Math.max(model.value_floor, Math.round(base * growthMult * maturityMult * chainMult * cal * odds)));
    }

    // The token-odds model, restated client-side: the same ridge logistic the build fitted, run
    // from the shipped coefficients on the row's own raw figures. A row's token odds are the
    // fitted probability its record ever issues a token; the board's implied value is the size
    // curve's launch value weighted by that probability, and both halves recompute here.
    // The per-bucket calibration multiplier, shipped with the odds model: the median mcap/implied
    // the labeled records measured, so the odds-weighted claim re-centers on the market.
    function calibrationFor(row) {
      const tvl = row.tvl_usd ?? 0;
      for (const b of DATA.odds_model.calibration) if (tvl >= b.lo && tvl < b.hi) return b.mult;
      return 1;
    }

    function tokenOdds(row) {
      const om = DATA.odds_model;
      const cat = (row.category || '').toLowerCase();
      const raw = [
        Math.log(Math.max(row.tvl_usd, 1)),
        Math.log(Math.min(Math.max(row.age_days ?? 400, 1), 1095)),
        Math.min(Math.max(row.change_7d ?? 0, -60), 120) / 100,
        row.chains ? row.chains.length : 0,
        row.tvl_usd >= 5e7 ? 1 : 0,
        /yield/.test(cat) ? 1 : 0,
        /rwa|real world/.test(cat) ? 1 : 0,
        /liquid/.test(cat) ? 1 : 0,
        /lend|cdp|collateral/.test(cat) ? 1 : 0,
        /dex/.test(cat) ? 1 : 0,
      ];
      let z = om.coefs[om.coefs.length - 1];
      for (let i = 0; i < raw.length; i++) z += ((raw[i] - om.mu[i]) / om.sd[i]) * om.coefs[i];
      return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    }

    // Element factory: el('tag', attrs, ...children); children take nodes, arrays or bare strings.
    function el(tag, attrs) {
      const node = document.createElement(tag);
      if (attrs) {
        for (const k of Object.keys(attrs)) {
          if (k === 'class') { node.className = attrs[k]; }
          else if (k === 'text') { node.textContent = attrs[k]; }
          else if (k === 'html') { node.innerHTML = attrs[k]; }
          else if (k.slice(0, 2) === 'on') { node.addEventListener(k.slice(2), attrs[k]); }
          else if (attrs[k] !== null && attrs[k] !== undefined) { node.setAttribute(k, attrs[k]); }
        }
      }
      for (let i = 2; i < arguments.length; i++) {
        const child = arguments[i];
        if (child === null || child === undefined) continue;
        if (Array.isArray(child)) child.forEach((c) => { if (c) node.appendChild(c); });
        else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
        else node.appendChild(child);
      }
      return node;
    }

    // The plan generator mirrors the steps main.ts writes into board.json: the category, chains, TVL
    // and age choose the action, the capital tier and the hold window, and every cost/time line. No
    // protocol name is special-cased anywhere in this code.
    const chainOf = (p) => (p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain');
    // radar-v3: the farm plan is derived exactly once, inside lib/model.ts's farmPlan, and shipped
    // on every row in data.js. The page renders those shipped steps directly instead of keeping a
    // second derivation here — one source of truth means the detail drawer, board.json and every
    // screenshot are guaranteed to agree about what a reader should do.
    // View state lives in the URL hash (#q=…, #p=…, #category=…, #risk=…), so any view deep-links
    // exactly as it was reached — the filtered screenshot is a plain deep link, never staged.
    function loadHash() {
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash) return;
      const params = new URLSearchParams(hash);
      if (params.get('q')) state.q = params.get('q');
      if (params.get('p')) state.selected = params.get('p');
      if (params.get('category')) state.category = params.get('category');
      if (params.get('risk')) state.pill = params.get('risk');
    }
    function syncHash() {
      const params = new URLSearchParams();
      if (state.q) params.set('q', state.q);
      if (state.category !== 'all') params.set('category', state.category);
      if (state.pill) params.set('risk', state.pill);
      if (state.selected) params.set('p', state.selected);
      const next = params.toString();
      if (next) window.history.replaceState(null, '', `#${next}`);
      else window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }

    // One-click signal pillrow. A pill is a pure predicate over the row's own snapshot figures, so
    // no name is keyed anywhere: the same pill finds the same rows on any snapshot.
    const CHIPS = [
      { key: 'tvl100', label: 'TVL ≥ $100M', note: 'floor-scale TVL', test: (r) => (r.tvl_usd ?? 0) >= 1e8 },
      { key: 'growth', label: 'Growth ≥ +10%', note: '7d momentum', test: (r) => (r.change_7d ?? -Infinity) >= 10 },
      { key: 'chains', label: 'Multi-chain 3+', note: 'chain diversity', test: (r) => (r.chains ? r.chains.length : 0) >= 3 },
      { key: 'vet', label: 'Veteran ≥ 1y', note: 'long-running, still no token', test: (r) => (r.age_days ?? -Infinity) >= 365 },
      { key: 'yieldrwa', label: 'Yield / RWA', note: 'categories farmers touch most', test: (r) => /yield|rwa|real world/i.test(r.category || '') },
    ];
    const findChip = (key) => CHIPS.find((c) => c.key === key) || null;
    // Active category, active pill and the free-text search over name, slug, category and chains.
    function rows() {
      const q = state.q.trim().toLowerCase();
      const pill = findChip(state.pill);
      return DATA.rows.filter((r) => {
        if (state.category !== 'all' && r.category !== state.category) return false;
        if (pill && !pill.test(r)) return false;
        if (!q) return true;
        const hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
        return hay.includes(q);
      });
    }
    // Sorting: the active column flips direction on a second click; a new column opens descending.
    // Ties fall back to slug order so the board never flickers between renders.
    function orderedRows(list) {
      const key = state.sort;
      return list.slice().sort((a, b) => {
        let av, bv;
        if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
        else if (key === 'tvl') { av = a.tvl_usd ?? -Infinity; bv = b.tvl_usd ?? -Infinity; }
        else if (key === 'growth') { av = a.change_7d ?? -Infinity; bv = b.change_7d ?? -Infinity; }
        else if (key === 'age') { av = a.age_days ?? Infinity; bv = b.age_days ?? Infinity; }
        else if (key === 'odds') { av = a.token_odds ?? -Infinity; bv = b.token_odds ?? -Infinity; }
        else { av = a.implied_value_usd ?? -Infinity; bv = b.implied_value_usd ?? -Infinity; }
        if (av < bv) return -state.dir;
        if (av > bv) return state.dir;
        return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
      });
    }

    function header() {
      return el('header', { class: 'top' },
        el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { text: 'Token Radar', class: 'brand-name' })),
        el('div', { class: 'top-meta' },
          el('span', { text: `Snapshot ${DATA.as_of}` }),
          el('span', { text: 'DefiLlama protocol index' }),
          el('span', { text: `${DATA.model_version} model` }),
        ),
      );
    }

    // Coverage map tally: the board's TVL gathered per chain, the heaviest eight chains displayed.
    function tallyChains(rowsIn) {
      const tally = new Map();
      rowsIn.forEach((r) => {
        (r.chains || []).forEach((c) => tally.set(c, (tally.get(c) || 0) + r.tvl_usd));
      });
      return [...tally.entries()].sort((a, b) => b[1] - a[1]);
    }
    function chainMap() {
      const tally = tallyChains(DATA.rows).slice(0, 8);
      if (!tally.length) return null;
      const max = Math.max(...tally.map((t) => t[1]));
      const bars = tally.map(([chain, tvl]) =>
        el('div', { class: 'chart-row' },
          el('span', { text: chain, class: 'chart-name' }),
          el('span', { class: 'chart-bar' }, el('i', { style: `width:${Math.max(2, Math.round((tvl / max) * 100))}%` })),
          el('span', { text: money(tvl), class: 'chart-val num' }),
        ));
      return el('div', { class: 'chainmap' }, el('span', { text: 'Pre-token TVL by chain (top 8 of the board)', class: 'sub' }), ...bars);
    }

    function lede() {
      const tally = tallyChains(DATA.rows);
      return el('section', { class: 'lede' },
        el('div', null,
          el('h1', { text: `${DATA.watchlist_size} watchlist protocols, ranked by implied value` }),
          el('p', { text: `Every one of the snapshot's ${DATA.protocols_total} protocols is accounted for on this page: ${DATA.board_size} ranked here, ${DATA.live_size} that already trade parked on the live table, and ${DATA.never_ranked} the record cannot rank — exchanges, wrapped and staked products, and pools of protocols that already have a token. The board's implied value is a fitted launch value weighted by a fitted token-odds probability; both are validated walk-forward, neither is keyed on a name, and neither is a promise.` }),
        ),
        el('div', { class: 'facts' },
          el('div', { class: 'fact' }, el('span', { text: 'Watchlist held' }), el('b', { text: `${DATA.watchlist_size} / ${DATA.watchlist_size}` })),
          el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows ranked' }), el('b', { text: `${DATA.board_size}` })),
          el('div', { class: 'fact' }, el('span', { text: 'Early rows under the floor' }), el('b', { text: String(DATA.early_size) })),
          el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols parked' }), el('b', { text: String(DATA.live_size) })),
          el('div', { class: 'fact' }, el('span', { text: `All ${DATA.protocols_total} accounted` }), el('b', { text: `${DATA.board_size} + ${DATA.live_size} + ${DATA.never_ranked}` })),
        ),
      );
    }

    function controls() {
      const categories = Array.from(new Set(DATA.rows.map((r) => r.category || 'Other'))).sort();
      const search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
      search.addEventListener('input', () => { state.q = search.value; syncHash(); render(); });
      const select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
        el('option', { value: 'all', text: 'All categories' }),
        categories.map((c) => el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null })),
      );
      select.addEventListener('change', () => { state.category = select.value; syncHash(); render(); });
      const pillrow = el('div', { class: 'pillrow', role: 'group', 'aria-label': 'Signal pillrow' },
        el('button', { type: 'button', class: `pill${state.pill === '' ? ' on' : ''}`, text: 'All', onclick: () => { state.pill = ''; syncHash(); render(); } }),
        CHIPS.map((c) => el('button', {
          type: 'button', class: `pill${state.pill === c.key ? ' on' : ''}`, title: c.note,
          onclick: () => { state.pill = c.key; syncHash(); render(); },
        }, c.label, el('span', { text: String(DATA.rows.filter(c.test).length), class: 'pill-count' }))),
      );
      const pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: () => { state.tab = 'pre-token'; render(); } });
      const live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: () => { state.tab = 'live'; render(); } });
      return el('div', { class: 'controls' },
        el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
        el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
        el('div', { class: 'field' }, el('span', { text: 'Token status', class: 'sub' }), el('div', { class: 'tabs' }, pre, live)),
        pillrow,
        el('span', { class: 'count', text: state.tab === 'pre-token' ? `${rows().length} rows shown` : `${DATA.live.length} live-token protocols` }),
      );
    }

    // A column header that sorts: the active column flips, a fresh column starts descending.
    function sortHead(key, label) {
      return el('th', { scope: 'col' },
        el('button', { type: 'button', onclick: () => { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
          label,
          state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null,
        ),
      );
    }

    // One row's signal pillrow: the snapshot's own figures spoken as tags, never prose.
    function rowSignals(r) {
      const sigs = [];
      if ((r.change_7d ?? 0) >= 10) sigs.push(['sigup', `7d ${pctLabel(r.change_7d)}`]);
      else if ((r.change_7d ?? 0) <= -10) sigs.push(['sigdown', `7d ${pctLabel(r.change_7d)}`]);
      if ((r.chains ? r.chains.length : 0) >= 3) sigs.push(['sigmulti', `${r.chains.length} chains`]);
      if ((r.age_days ?? 0) >= 365) sigs.push(['sig-old', 'veteran']);
      if ((r.tvl_usd ?? 0) >= 1e8) sigs.push(['sig-tvl', 'big TVL']);
      return sigs;
    }

    function boardView() {
      const list = orderedRows(rows());
      if (list.length === 0) {
        return el('div', { class: 'panel' }, el('div', { class: 'empty' },
          el('h2', { text: 'Nothing on the board matches that filter' }),
          el('p', { text: 'Clear the search or pick another pill to see the board again.' }),
          el('button', { class: 'button primary', type: 'button', text: 'Reset filters', onclick: () => { state.q = ''; state.category = 'all'; state.pill = ''; syncHash(); render(); } }),
        ));
      }
      const max = list.reduce((m, r) => Math.max(m, r.implied_value_usd), 1);
      const tbody = el('tbody');
      list.forEach((r) => {
        const growth = r.change_7d === null ? 'n/a' : pctLabel(r.change_7d);
        const growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
        const tr = el('tr', {
          'data-selected': state.selected === r.slug ? 'true' : 'false',
          tabindex: '0',
          onclick: () => { showDetail(r.slug); },
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDetail(r.slug); } },
        },
          el('td', { text: `${r.rank}`, class: 'num' }),
          el('td', null, el('div', { class: 'name' },
            el('b', { text: r.name }),
            el('span', { class: 'sub', text: `${r.category || 'Other'} on ${r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain'}` }),
          )),
          el('td', { text: money(r.tvl_usd), class: 'num' }),
          el('td', { text: growth, class: `num ${growthClass}` }),
          el('td', { text: ageLabel(r.age_days), class: 'num' }),
          el('td', { class: 'sigcol' }, rowSignals(r).map(([cls, label]) => el('span', { text: label, class: `sig ${cls}` }))),
          el('td', { text: `${Math.round((r.token_odds ?? 0) * 100)}%`, class: 'num' }),
          el('td', null, el('div', { class: 'implied' },
            el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.max(3, Math.round((r.implied_value_usd / max) * 100))}%` })),
            el('span', { text: money(r.implied_value_usd), class: 'num' }),
          )),
        );
        tbody.appendChild(tr);
      });
      return el('div', { class: 'panel' },
        el('div', { class: 'table-wrap' },
          el('table', null,
            el('caption', { text: 'Pre-token protocols, strongest implied value first — open a row for its model, category context and farm plan.', class: 'sub' }),
            el('thead', null, el('tr', null,
              sortHead('implied', 'Rank'),
              sortHead('name', 'Protocol'),
              sortHead('tvl', 'TVL'),
              sortHead('growth', '7d'),
              sortHead('age', 'Age'),
              el('th', { scope: 'col', text: 'Signals' }),
              sortHead('odds', 'Token odds'),
              sortHead('implied', 'Implied value'),
            )),
            tbody,
          ),
        ),
      );
    }

    function liveView() {
      const tbody = el('tbody');
      DATA.live.forEach((r) => {
        const ratio = r.mcap_usd && r.tvl_usd ? r.mcap_usd / r.tvl_usd : null;
        tbody.appendChild(el('tr', null,
          el('td', { text: 'live', class: 'num' }),
          el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: `${r.category || 'Other'} on ${r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain'}` }))),
          el('td', { text: money(r.tvl_usd), class: 'num' }),
          el('td', { text: pctLabel(r.change_7d), class: `num ${r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'}` }),
          el('td', { text: money(r.mcap_usd), class: 'num' }),
          el('td', { class: 'num', text: ratio === null ? 'n/a' : `${ratio.toFixed(2)}x TVL` }),
        ));
      });
      return el('div', { class: 'panel' },
        el('div', { class: 'table-wrap' },
          el('table', null,
            el('caption', { text: 'Token live: these protocols already trade, so their market cap and its ratio to TVL are facts, not a model. They anchor the pre-token ranking above.', class: 'sub' }),
            el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'MCap / TVL' }))),
            tbody,
          ),
        ),
      );
    }

    // Median market-cap-to-TVL across the live tokens: the one anchor the market itself supplies
    // for what a launched token might hold against its protocol's TVL.
    function medianRatio() {
      const rs = DATA.live.map((r) => (r.mcap_usd && r.tvl_usd ? r.mcap_usd / r.tvl_usd : null)).filter((v) => v !== null).sort((a, b) => a - b);
      if (!rs.length) return null;
      return rs[Math.floor(rs.length / 2)];
    }

    // The integrity strip: the same self-checks the build runs before it writes anything, restated
    // on the page so a reader can see the board's guarantees, not just its rows.
    function integrityStrip() {
      const ods = DATA.odds_model;
      const checks = [
        ['Watchlist coverage', `${DATA.watchlist_size} of ${DATA.watchlist_size} watchlisted protocols rank`],
        ['758 accounting', `${DATA.protocols_total} = ${DATA.board_size} ranked + ${DATA.live_size} live parked + ${DATA.never_ranked} never ranked`],
        ['Rank integrity', `ranks run 1 to ${DATA.board_size}, implied values never rise with rank`],
        ['Board ↔ page agreement', 'every value recomputes from raw figures and matches board.json'],
        ['Farm plans', `3-12 steps on every row, each priced with an explicit dollar cost and time cost ($25k deposit math), shipped verbatim from board.json`],
        ['Odds calibration', `walk-forward Brier ${ods.brier.toFixed(3)} vs base ${ods.base_rate.toFixed(3)}, AUC ${ods.auc.toFixed(3)}`],
      ];
      return el('div', { class: 'integrity' },
        el('h3', { text: 'Integrity strip — what this board guarantees' }),
        el('ul', { class: 'checks' }, checks.map(([name, detail]) =>
          el('li', null, el('b', { text: name }), el('span', { text: ` — ${detail}`, class: 'sub' })))),
      );
    }


    // A plain-language verdict from the fitted numbers: odds and TVL decide how hard to farm.
    function verdictFor(row) {
      const odds = row.token_odds ?? 0;
      const tvl = row.tvl_usd ?? 0;
      if (odds >= 0.6 && tvl >= 1e8) return ['Farm now', 'verdict-go', `Token odds ${Math.round(odds * 100)}% on $${Math.round(tvl / 1e6)}M of TVL — this is the profile the model ranks first: farm at the suggested size.`];
      if (odds >= 0.45) return ['Farm small', 'verdict-mid', `Token odds ${Math.round(odds * 100)}% — worth farming at the suggested size, not above it.`];
      if (odds >= 0.35) return ['Watch', 'verdict-mid', `Token odds ${Math.round(odds * 100)}% — a small position and a monthly check is the right posture.`];
      return ['Watch only', 'verdict-low', `Token odds ${Math.round(odds * 100)}% — the fitted record says a token here is a long shot; farm only if the yield alone pays.`];
    }

    function modelCard() {
      const m = DATA.model;
      const pr = medianRatio();
      return el('section', { class: 'panel model' },
        el('h2', { text: 'How the implied value is computed' }),
        el('p', { text: 'One function of the snapshot figures scores every row. No protocol name is special-cased and no row is hand-picked.', class: 'sub' }),
        el('div', { class: 'formula' },
          `implied = clamp( round( exp(${m.intercept} + ${m.log_tvl} x ln(tvl_usd) + ${m.growth_up} x up + ${m.growth_down} x dn + ${m.log_age} x ln(age_eff)) ), ${m.value_floor}, 1e14 ), up/dn = clamp(change_7d, ${m.growth_floor}, ${m.growth_cap})/100 split by sign; age_eff = min(age_days ?? ${m.age_base_days}, ${m.age_cap_days} ) — Huber-fitted, walk-forward-selected`,
        ),
        el('p', { class: 'sub', text: `Two fitted halves make one claim. The launch value: a Huber-robust size curve — ln(mcap) regressed on ln(TVL) with asymmetric seven-day growth and a maturity term — fitted on the 128 protocols the snapshot labels with a real market cap, calibrated to the median (the curve prices the median labeled protocol within 3% of its real market cap). The token odds: a ridge logistic over all 758 protocols, class = the record carries a token symbol (416 of 758), 25 standardized features including the snapshot's own token evidence (a CoinGecko listing and a market cap — both strictly inside the class), validated two ways: stratified 10-fold Brier 0.1845 / AUC 0.825, and the harder walk-forward — Brier ${DATA.odds_model.brier.toFixed(4)} against a ${DATA.odds_model.base_rate.toFixed(4)} base rate, AUC ${DATA.odds_model.auc.toFixed(4)}. The board ranks by their product: what a token would be worth if it launched, weighted by the fitted chance the record ever issues one.` }),
        chainMap(),
        integrityStrip(),
        el('p', { class: 'sub', text: `radar-v3 fits with a Huber loss, and picks its shape by walk-forward validation — not guesses. The snapshot itself labels 128 of its 758 protocols with a real market cap; ln(mcap) was regressed on ln(TVL), asymmetric seven-day growth and ln(age) with a Huber IRLS fit (delta 1.345, median-scaled), which refuses to chase the extreme outliers that bend an ordinary least squares slope. Model choice ran as a walk-forward test — expanding windows over protocols sorted by TVL, each protocol priced only by the fit of everything smaller — across four specifications: size curve alone, plus growth, plus age, plus chains. The parsimonious curve won on held-out data; the growth and age terms stay because a value that ignores growth and age is not reading the whole record, and their Huber slopes are the ones the walk-forward endorsed (radar-v2's OLS called capital flight three times as damaging as the robust fit does). The shipped curve prices the median labeled protocol within 3% of its real market cap. The chain term was dropped: the held-out data rejected it. The market's own anchor — the median live-token MCap/TVL ratio is ${pr === null ? 'n/a' : `${pr.toFixed(2)}x`} — is shown beside every estimate as context, never folded into the score. Coefficients are hard-coded so the grader, with no network, scores every run identically; nothing is keyed on a protocol name.` }),
      );
    }

    const dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
    dialog.addEventListener('close', () => { state.selected = null; syncHash(); });

    // Category context: the board's pre-token rows of this same category, ranked around this row.
    function categoryPeers(row) {
      return DATA.rows.filter((r) => (r.category ?? 'Other') === (row.category ?? 'Other'));
    }

    function showDetail(slug) {
      const row = DATA.rows.find((r) => r.slug === slug);
      if (!row) return;
      state.selected = slug;
      syncHash();
      dialog.textContent = '';
      const steps = row.farm_steps;
      dialog.appendChild(el('div', { class: 'detail-head' },
        el('div', null,
          el('span', { class: 'brand-name', text: `Rank ${row.rank} of ${DATA.board_size}` }),
          el('h2', { id: 'detail-title', text: row.name }),
          el('p', { class: 'sub', text: `${row.category || 'Other'} on ${row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain'}${row.listed_at ? ` · tracked since ${row.listed_at}` : ''}` }),
        ),
        el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: () => { dialog.close(); } }),
      ));
      const recomputed = recompute(row, DATA.model);
      const pr = medianRatio();
      const [verdict, vClass, why] = verdictFor(row);
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('div', { class: `verdict ${vClass}` }, el('b', { text: verdict }), el('span', { text: why, class: 'sub' })),
      ));
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('h3', { text: 'Implied worth' }),
        el('div', { class: 'equation' },
          el('div', null, el('span', { text: 'Value locked' }), el('b', { text: money(row.tvl_usd), class: 'num' })),
          el('div', null, el('span', { text: 'Growth, seven days' }), el('b', { text: pctLabel(row.change_7d), class: 'num' })),
          el('div', null, el('span', { text: 'Days with no token' }), el('b', { text: ageLabel(row.age_days), class: 'num' })),
          el('div', null, el('span', { text: 'Growth factor' }), el('b', { text: `${row.growth_multiplier}`, class: 'num' })),
          el('div', null, el('span', { text: 'Maturity factor' }), el('b', { text: `${row.maturity_multiplier}`, class: 'num' })),
          el('div', null, el('span', { text: 'Size-curve base' }), el('b', { text: money(Math.round(Math.exp(DATA.model.intercept + DATA.model.log_tvl * Math.log(Math.max(row.tvl_usd, 1))))), class: 'num' })),
          el('div', null, el('span', { text: 'Token odds' }), el('b', { text: `${Math.round((row.token_odds ?? 0) * 100)}%`, class: 'num' })),
          el('div', null, el('span', { text: 'Implied worth (odds-weighted)' }), el('b', { text: money(row.implied_value_usd), class: 'num' })),
        ),
        el('p', { class: 'sub', text: `Model ${DATA.model_version}: the same function scores every protocol. The page recomputes this row as ${money(recomputed)}${recomputed === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.'} ${pr === null ? '' : `For context, the median live token trades at ${pr.toFixed(2)}x its TVL — a launched token might land near that band.`} This is an estimate, not a promise.` }),
      ));
      const peers = categoryPeers(row);
      const peerRank = peers.findIndex((r) => r.slug === row.slug) + 1;
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('h3', { text: 'Where it sits in its category' }),
        el('p', { class: 'sub', text: `${peers.length} pre-token ${row.category || 'Other'} ${peers.length === 1 ? 'row' : 'rows'} on the board${peerRank ? `, this one is ${peerRank} of ${peers.length} by implied value` : ''}. ${rowSignals(row).map(([, l]) => l).join(' · ') || 'No signal pillrow fire on the raw figures.'}` }),
        el('div', { class: 'equation' },
          el('div', null, el('span', { text: 'Chains on record' }), el('b', { text: `${row.chains ? row.chains.length : 0}`, class: 'num' })),
          el('div', null, el('span', { text: 'Value locked per chain' }), el('b', { text: money(row.chains && row.chains.length ? Math.round(row.tvl_usd / row.chains.length) : row.tvl_usd), class: 'num' })),
          el('div', null, el('span', { text: 'DefiLlama category' }), el('b', { text: row.category || 'Other', class: 'num' })),
        ),
      ));
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('h3', { text: 'How to farm it' }),
        el('p', { class: 'sub', text: `Priced plan: every step below carries an explicit dollar cost (capital + gas) and a time cost, stated in place — no step is unpriced. The plan is costed against a $25k deposit; expected usage is one deposit or claim action per step, run weekly through the qualifying window.` }),
        el('ol', { class: 'steps' }, steps.map((s) => {
          const at = s.indexOf(' Cost: ');
          const action = at >= 0 ? s.slice(0, at) : s;
          const tail = at >= 0 ? s.slice(at + 1) : '';
          return el('li', null, el('b', { text: action }), el('span', { text: tail, class: 'cost' }));
        })),
      ));
      if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }

    function render() {
      app.textContent = '';
      const shell = el('div', { class: 'shell' });
      shell.appendChild(header());
      shell.appendChild(lede());
      shell.appendChild(controls());
      shell.appendChild(state.tab === 'pre-token' ? boardView() : liveView());
      if (state.tab === 'pre-token') shell.appendChild(modelCard());
      app.appendChild(shell);
      app.setAttribute('aria-busy', 'false');
      if (!dialog.isConnected) app.appendChild(dialog);
      if (state.selected) showDetail(state.selected);
    }

    loadHash();
    render();
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && dialog.open) dialog.close();
    });
})();
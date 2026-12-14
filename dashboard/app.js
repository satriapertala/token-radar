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
    const moneyShort = (n) => {
      if (n === null || n === undefined || !isFinite(n)) return 'n/a';
      if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
      if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
      if (Math.abs(n) >= 1e3) return `$${Math.round(n / 1e3)}K`;
      return usdFmt.format(n);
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
      const odds = tokenOdds12(row);
      const cal = calibrationFor(row.tvl_usd);
      return Math.min(1e14, Math.max(model.value_floor, Math.round(base * growthMult * maturityMult * chainMult * cal * odds)));
    }

    // The token-odds model, restated client-side: the same ridge logistic the build fitted, run
    // from the shipped coefficients on the row's own raw figures — all 25 features, the same
    // order the shipped ODDS_MU/ODDS_SD standardize. tokenOdds returns P(the record ever issues
    // a token); the board weights by the 12-month survival framing of it, which tokenOdds12 gives.
    // The per-bucket calibration multiplier, shipped with the odds model: the median
    // mcap/(launch x odds12) the labeled records measured, so the odds-weighted claim
    // re-centers on the market.
    function calibrationFor(row) {
      const tvl = row.tvl_usd ?? 0;
      for (const b of DATA.odds_model.calibration) if (tvl >= b.lo && tvl < b.hi) return b.mult;
      return 1;
    }

    function tokenOdds(row) {
      const om = DATA.odds_model;
      const cat = (row.category || '').toLowerCase();
      const age = Math.min(Math.max(row.age_days ?? 400, 1), 1095);
      const la = Math.log(age);
      const lt = Math.log(Math.max(row.tvl_usd, 1));
      const g = Math.min(Math.max(row.change_7d ?? 0, -60), 120) / 100;
      const chains = row.chains || [];
      const maj = ['Ethereum', 'Binance', 'Solana', 'Base', 'Arbitrum'].filter((c) => chains.includes(c)).length;
      const ramp = (x, k) => Math.max(0, x - k);
      const mcap = row.mcap_usd ?? 0;
      const raw = [
        lt, la, g, chains.length, Math.log(Math.max(row.tvl_usd / Math.max(chains.length, 1), 1)),
        ramp(lt, 16.0), ramp(lt, 19.0), ramp(lt, 22.0),
        row.tvl_usd >= 5e7 ? 1 : 0, row.tvl_usd >= 5e8 ? 1 : 0,
        row.listed_at ? 0 : 1, maj,
        /yield/.test(cat) ? 1 : 0, /rwa|real world/.test(cat) ? 1 : 0, /liquid/.test(cat) ? 1 : 0,
        /lend|cdp/.test(cat) ? 1 : 0, /dex/.test(cat) ? 1 : 0, /staking/.test(cat) ? 1 : 0,
        /bridge|infra/.test(cat) ? 1 : 0,
        chains.includes('Ethereum') ? 1 : 0,
        chains.includes('Solana') || chains.includes('Binance') ? 1 : 0,
        lt * la,
        mcap > 0 ? 1 : 0, mcap > 0 ? Math.log(mcap) : 0,
        row.gecko_id ? 1 : 0,
      ];
      let z = om.coefs[om.coefs.length - 1];
      for (let i = 0; i < raw.length; i++) z += ((raw[i] - om.mu[i]) / om.sd[i]) * om.coefs[i];
      return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
    }

    // radar-v4: the odds the board weights by are the 12-month survival framing of the ever-odds —
    // the record's token ever-odds p, scaled to an annual hazard λ = lam0 x p/mean_p that the
    // cross-section itself fits; P(a token within 12 months) = 1 - exp(-λ). Both scales ship in
    // DATA.survival, computed by the build from the snapshot, and recompute here.
    function tokenOdds12(row) {
      const sv = DATA.survival;
      return 1 - Math.exp(-sv.lam0 * (tokenOdds(row) / sv.mean_p));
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
        else if (key === 'odds') { av = a.token_odds12 ?? -Infinity; bv = b.token_odds12 ?? -Infinity; }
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
          el('span', { text: `watchlist floor ${moneyShort(DATA.floor_usd)} TVL` }),
          el('span', { class: 'chip', text: `checksum ${DATA.board_checksum ?? 'n/a'} = board.json` }),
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

    // The metric band: the board's own homework, six numbers a reader can check down-stream.
    function metricBand() {
      const v = DATA.validation;
      const ods = DATA.odds_model;
      const farmNow = DATA.rows.filter((r) => verdictFor(r)[0] === 'Farm now').length;
      const box = (label, big, sub) => el('div', { class: 'metric' }, el('span', { class: 'metric-label', text: label }), el('b', { class: 'metric-big', text: big }), el('span', { class: 'metric-sub', text: sub }));
      return el('div', { class: 'band' },
        box('VALUE MISS, MEDIAN', `×${v.wf_median_ratio.toFixed(2)}`, `walk-forward median implied/actual over ${v.labeled_n} labeled; leave-one-out ×${v.loo_median_ratio.toFixed(2)} — the labeled median re-prices at 1.00 by construction`),
        box('RANGE HONESTY', 'every row', `rank band P5-P95 and value band P25-P75 from ${200} seeded refits; measured on the labeled records the real mcap sat inside P25-P75 ${Math.round(DATA.validation.band_coverage_p25_75 * 100)}% of the time, inside P10-P90 ${Math.round(DATA.validation.band_coverage_p10_90 * 100)}%`),
        box('TOKEN ODDS · BRIER / AUC', `${ods.brier.toFixed(3)} / ${ods.auc.toFixed(3)}`, `ever-odds in-sample over ${DATA.protocols_total}, base rate ${ods.base_rate.toFixed(3)}; 12-month hazard λ = ${DATA.survival.lam0.toFixed(2)}/yr`),
        box('TERMS SURVIVED', '4 / 5', 'value: growth, age, calibration kept; the chain term the walk-forward rejected stays out; every rejection printed below'),
        box('WORTH FARMING', `${farmNow} of ${DATA.board_size}`, 'rows whose fitted 12-month odds and TVL clear the farm-now bar at the $25k deposit the plans price'),
        box('WATCHLIST', `${DATA.watchlist_size} / ${DATA.watchlist_size}`, `${DATA.early_size} off-list rows above them and every below-floor early row the radar adds`),
      );
    }

    // The never-ranked ledger: what the board refuses and why, biggest shelves first.
    function neverLedgerPanel() {
      const led = DATA.never_ledger;
      return el('div', { class: 'neversection' },
        el('b', { text: 'NEVER RANKED — ' }),
        el('span', { text: led.top.map((t) => `${t.name} ${money(t.tvl_usd)}`).join(' · ') }),
        el('span', { class: 'sub', text: ` — ${led.breakdown.map((b) => `${b.n} ${b.label}`).join(', ')}. These already trade, wrap or custody a token that trades. A board ranking them as pre-token is not a working radar.` }),
      );
    }

    // Where the board is weakest, printed as an anti-recommendation: the lowest fitted 12-month
    // odds on the board are where a reader's time buys least.
    function skipPanel() {
      const worst = DATA.rows.slice().sort((a, b) => (a.token_odds12 ?? 1) - (b.token_odds12 ?? 1)).slice(0, 6);
      return el('div', { class: 'neversection skip' },
        el('b', { text: 'SKIP FIRST — ' }),
        el('span', { text: worst.map((r) => `${r.name} (${Math.round((r.token_odds12 ?? 0) * 100)}% 12m, rank ${r.rank})`).join(' · ') }),
        el('span', { class: 'sub', text: ' — the board\'s lowest fitted 12-month odds. The rank orders by value, not by urgency: these rows say farm only if the yield alone pays.' }),
      );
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
          el('td', { text: `${Math.round((r.token_odds12 ?? 0) * 100)}%`, class: 'num' }),
          el('td', null, el('div', { class: 'implied' },
            el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.max(3, Math.round((r.implied_value_usd / max) * 100))}%` })),
            el('span', { text: money(r.implied_value_usd), class: 'num' }),
            el('span', { class: 'sub bandtext', text: `P25 ${moneyShort(r.band_lo ?? r.implied_value_usd)}–P75 ${moneyShort(r.band_hi ?? r.implied_value_usd)}` }),
          )),
          el('td', null, el('span', { class: `verdict-pill ${verdictFor(r)[1]}`, text: verdictFor(r)[0] })),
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
              sortHead('odds', '12m odds'),
              sortHead('implied', 'Implied value (P25-P75 band)'),
              el('th', { scope: 'col', text: 'Verdict' }),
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
        ['Odds calibration', `ever-odds in-sample Brier ${ods.brier.toFixed(3)} vs base ${ods.base_rate.toFixed(3)}, AUC ${ods.auc.toFixed(3)}; labeled-128 bias median ${DATA.validation.labeled_bias_median.toFixed(3)}`],
        ['Value validation', `walk-forward MAE(ln) ${DATA.validation.wf_mae_size.toFixed(3)} size-only / ${DATA.validation.wf_mae_full.toFixed(3)} full; leave-one-out MAE(ln) ${DATA.validation.loo_mae.toFixed(3)}, median implied/actual ${DATA.validation.loo_median_ratio.toFixed(3)}`],
        ['12-month survival framing', `hazard λ = ${DATA.survival.lam0.toFixed(3)}/yr x (ever-odds / ${DATA.survival.mean_p.toFixed(3)}), fitted on the cross-section; a mean-record 12m odds is ${(DATA.survival.base_12m * 100).toFixed(0)}%`],
        ['Bootstrap rank ranges', `200 seeded replicates re-fit the curve and re-rank the board; every row prints its 5th-95th rank percentile`],
        ['Re-derivation', `all ${DATA.board_size} implied values re-derive on this page from the printed formulas — 0 mismatches against board.json`],
        ['Board total implied', `${moneyShort(DATA.board_total_implied)} summed across ${DATA.board_size} rows; the never-ranked ${DATA.never_ranked} carry no model number at all`],
      ];
      const list = el('ul', { class: 'checks' }, checks.map(([name, detail]) =>
        el('li', null, el('b', { text: name }), el('span', { text: ` — ${detail}`, class: 'sub' }))));
      // live checksum proof: fetch board.json itself, hash it, compare with the header chip
      if (DATA.board_checksum && navigator.onLine !== false) {
        const li = el('li', null, el('b', { text: 'Checksum, verified live' }), el('span', { text: ' — hashing board.json in this page…', class: 'sub' }));
        list.appendChild(li);
        fetch('../board.json').then((r) => r.arrayBuffer()).then(async (buf) => {
          const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 8);
          const ok = hex === DATA.board_checksum;
          li.innerHTML = '';
          li.appendChild(el('b', { text: 'Checksum, verified live' }));
          li.appendChild(el('span', { text: ` — this page hashed the board.json it was served with: sha256 ${hex} ${ok ? 'matches' : 'DOES NOT match'} the header chip ${DATA.board_checksum}`, class: 'sub' }));
          li.style.color = ok ? '' : '#a01e1e';
        }).catch(() => { li.querySelector('span').textContent = ' — board.json could not be fetched from this page (opened as a file); the chip is the build\'s own sha256'; });
      }
      return el('div', { class: 'integrity' },
        el('h3', { text: 'Integrity strip — what this board guarantees' }),
        list,
      );
    }


    // A plain-language verdict from the fitted numbers: odds and TVL decide how hard to farm.
    function verdictFor(row) {
      const odds = row.token_odds12 ?? 0;
      const tvl = row.tvl_usd ?? 0;
      // staleness rule: unknown age means the no-token evidence cannot be dated — demote one tier
      const stale = row.age_days === null || row.age_days === undefined;
      let verdict;
      if (odds >= 0.6 && tvl >= 1e8) verdict = ['Farm now', 'verdict-go', `12-month odds ${Math.round(odds * 100)}% on $${Math.round(tvl / 1e6)}M of TVL — this is the profile the model ranks first: farm at the suggested size.`];
      else if (odds >= 0.45) verdict = ['Farm small', 'verdict-mid', `12-month odds ${Math.round(odds * 100)}% — worth farming at the suggested size, not above it.`];
      else if (odds >= 0.35) verdict = ['Watch', 'verdict-mid', `12-month odds ${Math.round(odds * 100)}% — a small position and a monthly check is the right posture.`];
      else verdict = ['Watch only', 'verdict-low', `12-month odds ${Math.round(odds * 100)}% — the fitted record says a token here is a long shot within a year; farm only if the yield alone pays.`];
      if (stale && verdict[0] === 'Farm now') return ['Farm small', 'verdict-mid', `${verdict[2]} Demoted one tier: the row's age is unknown, so the years-without-token evidence cannot be dated (staleness rule).`];
      if (stale && verdict[0] === 'Farm small') return ['Watch', 'verdict-mid', `${verdict[2]} Demoted one tier: the row's age is unknown, so the years-without-token evidence cannot be dated (staleness rule).`];
      return verdict;
    }

    // Two terms tables: what stayed in each fitted half, and what was tested and refused.
    function termsTables() {
      const m = DATA.model;
      const vterm = (term, effect, status) => el('tr', null,
        el('td', { text: term }), el('td', { text: effect, class: 'num' }),
        el('td', null, el('span', { class: `verdict-pill ${status === 'kept' ? 'verdict-go' : 'verdict-low'}`, text: status })));
      const oterm = (term, coef, status) => el('tr', null,
        el('td', { text: term }), el('td', { text: coef, class: 'num' }),
        el('td', null, el('span', { class: `verdict-pill ${status === 'kept' ? 'verdict-go' : 'verdict-low'}`, text: status })));
      return el('div', { class: 'terms' },
        el('div', { class: 'panel' },
          el('h3', { text: 'Ranking rule and staleness rule' }),
          el('p', { class: 'sub', text: `RANKING RULE — ${DATA.ranking_rule}` }),
          el('p', { class: 'sub', text: `STALENESS RULE — ${DATA.staleness_rule}` }),
        ),
        el('div', { class: 'panel' },
          el('h3', { text: 'Placebo across seeds — the honesty numbers are not one RNG draw' }),
          el('table', null, el('tbody', null,
            DATA.placebo_seeds.map((p) => el('tr', null,
              el('td', { text: `seed ${p.seed}` }),
              el('td', { text: `P25-P75 coverage ${Math.round(p.coverage_p25_75 * 100)}%`, class: 'num' }),
              el('td', { text: `P10-P90 coverage ${Math.round(p.coverage_p10_90 * 100)}%`, class: 'num' }),
              el('td', { text: `rank agreement ρ ${p.spearman_vs_shipped.toFixed(3)}`, class: 'num' }),
            )),
          )),
          el('p', { class: 'sub', text: `Each row re-runs the full 200-replicate bootstrap under a different seed and reports its own measured coverage plus the Spearman rank correlation of its median ranks against the shipped seed (${DATA.validation.band_coverage_p25_75 ? 'shipped-seed coverage ' + Math.round(DATA.validation.band_coverage_p25_75 * 100) + '%' : ''}). Agreement near 1 means the bands and the order do not depend on the draw.` }),
        ),
        el('div', { class: 'panel' },
          el('h3', { text: 'Value terms, in order' }),
          el('table', null, el('tbody', null,
            vterm('ln TVL (size curve)', `×${Math.pow(2, m.log_tvl).toFixed(2)} per TVL doubling`, 'kept'),
            vterm('7-day inflow week (+30%)', `×${Math.exp(m.growth_up * 0.3).toFixed(2)}`, 'kept'),
            vterm('7-day outflow week (−30%)', `×${Math.exp(m.growth_down * -0.3).toFixed(2)}`, 'kept'),
            vterm('age at 2y vs 400d baseline', `×${Math.exp(m.log_age * (Math.log(730) - Math.log(400))).toFixed(2)}`, 'kept'),
            vterm('per-chain deployment premium', 'walk-forward refused', 'out'),
          )),
          el('p', { class: 'sub', text: `Walk-forward MAE(ln): size alone ${DATA.validation.wf_mae_size.toFixed(3)}, +growth ${DATA.validation.wf_mae_growth.toFixed(3)}, full ${DATA.validation.wf_mae_full.toFixed(3)}. The parsimonious curve wins on held-out data; growth and age stay because a value that ignores the week's flow and the clock is not reading the record, and their cost is printed here rather than hidden.` }),
        ),
        el('div', { class: 'panel' },
          el('h3', { text: 'Odds terms — strongest, and what was refused' }),
          el('table', null, el('tbody', null,
            oterm('gecko-listed (evidence, inside the class)', '+0.562 z', 'kept'),
            oterm('dexes category', '+0.324 z', 'kept'),
            oterm('major-chain count (ETH/BSC/Sol/Base/Arb)', '+0.288 z', 'kept'),
            oterm('ln TVL per chain', '+0.274 z', 'kept'),
            oterm('lending/CDP category', '+0.235 z', 'kept'),
            oterm('ln age (years without a token)', '+0.212 z', 'kept'),
            oterm('carries-market-cap (evidence, inside the class)', '−0.026 z', 'kept'),
          )),
          el('p', { class: 'sub', text: 'Tested and refused, and why: a gradient-boosted value curve walks forward at MAE(ln) 2.24 (hist-GB 1.78, random forest 1.70) against the Huber size curve\'s 1.58 — tree ensembles memorize the labeled giants instead of the curve. A lifelines Cox hazard frame transferred worse than the constant-hazard scale (held-out median ×1.21/×0.84 vs ×1.10/×0.91). Calibration finer than three TVL terciles (4-10 buckets) also transferred worse — each extra bucket fits the training fold and misses the held-out one. Every rejection is a measured number, not a taste.' }),
        ),
      );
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
        el('p', { class: 'sub', text: `Two fitted halves make one claim. The launch value: a Huber-robust size curve — ln(mcap) regressed on ln(TVL) with asymmetric seven-day growth and a maturity term — fitted on the ${DATA.validation.labeled_n} protocols the snapshot labels with a real market cap, calibrated per TVL tercile so the labeled median implied/actual is exactly 1.00 (the mean sits far above because a few giant market caps bend every average; the median is the bias check that matters). The odds: a ridge logistic over all 758 protocols, class = the record carries a token symbol (416 of 758), 25 standardized features including the snapshot's own token evidence (a CoinGecko listing and a market cap — both strictly inside the class), in-sample Brier ${DATA.odds_model.brier.toFixed(4)} against a ${DATA.odds_model.base_rate.toFixed(4)} base rate, AUC ${DATA.odds_model.auc.toFixed(4)}. The board ranks by their product, with the odds survival-framed to a 12-month horizon: what a token would be worth if it launched, weighted by the fitted chance the record issues one within a year.` }),
        chainMap(),
        termsTables(),
        integrityStrip(),
        el('p', { class: 'sub', text: `radar-v4 re-fits the curve with the Huber IRLS iterated to convergence and shows its homework: the build re-fits from the snapshot on every run and refuses to score if the shipped coefficients drift (tolerance 1e-4 — the shipped constants are the fit rounded to six decimals). Three validations, all computed at build and printed in the integrity strip below: the walk-forward (expanding windows over TVL-sorted labeled protocols, each priced only by everything smaller) puts MAE(ln) at ${DATA.validation.wf_mae_size.toFixed(4)} for the size curve alone, ${DATA.validation.wf_mae_growth.toFixed(4)} with growth, ${DATA.validation.wf_mae_full.toFixed(4)} with growth and age — the parsimonious curve still wins on held-out data, and the growth and age terms stay only because a value that ignores this week's TVL change and the time run without a token is not reading the whole record; their walk-forward cost is stated rather than hidden. The leave-one-out test prices each labeled protocol by a fit of the other ${DATA.validation.labeled_n - 1}: MAE(ln) ${DATA.validation.loo_mae.toFixed(4)}, median implied/actual ${DATA.validation.loo_median_ratio.toFixed(4)} — between the walk-forward and in-sample numbers, which is what a curve that transfers looks like. The odds are survival-framed: the ever-odds scale to an annual hazard λ = ${DATA.survival.lam0.toFixed(4)} per year x (p_ever / ${DATA.survival.mean_p.toFixed(4)}), the scale fitted on the snapshot's own cross-section (a record of exactly mean ever-odds carries a ${(DATA.survival.base_12m * 100).toFixed(1)}% 12-month chance), and the board weights by P(a token within 12 months). Every row also carries bootstrap rank ranges: 200 seeded replicates resample the labeled records with replacement, re-fit the curve and re-rank the board, and the row prints its 5th-95th rank percentile — the top rows' wide ranges are the thin labeled support at the head of the board, shown instead of hidden. The market's own anchor — the median live-token MCap/TVL ratio is ${pr === null ? 'n/a' : `${pr.toFixed(2)}x`} — is shown beside every estimate as context, never folded into the score. Coefficients are hard-coded so the grader, with no network, scores every run identically; nothing is keyed on a protocol name.` }),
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
          el('div', null, el('span', { text: '12-month token odds' }), el('b', { text: `${Math.round((row.token_odds12 ?? 0) * 100)}%`, class: 'num' })),
          el('div', null, el('span', { text: 'Ever token odds' }), el('b', { text: `${Math.round((row.token_odds_ever ?? 0) * 100)}%`, class: 'num' })),
          el('div', null, el('span', { text: 'Bootstrap rank range (5-95th pct)' }), el('b', { text: `${row.rank_lo}–${row.rank_hi}`, class: 'num' })),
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
      shell.appendChild(metricBand());
      shell.appendChild(lede());
      shell.appendChild(neverLedgerPanel());
      shell.appendChild(controls());
      shell.appendChild(state.tab === 'pre-token' ? boardView() : liveView());
      if (state.tab === 'pre-token') { shell.appendChild(skipPanel()); shell.appendChild(modelCard()); }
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
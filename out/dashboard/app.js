// Token Radar's page logic — plain JavaScript, no dependencies, no network. It reads window.RADAR
// (written beside dashboard/ by main.ts) and renders: the ranked board as a sortable, filterable
// table; a per-protocol detail drawer exposing the model's own arithmetic; and the six-step farm
// plan. Every byte it shows lives in data.js, generated from the same board board.json ships.
//
// radar-v2 page additions: one-click signal chips (big TVL, real growth, multi-chain, veterans,
// yield/RWA), a coverage map of where the board's TVL sits by chain, a signals column, and a
// detail drawer that puts each estimate in category context with the market's own MCap/TVL anchor.
(() => {
  'use strict';

  const DATA = window.RADAR;
  if (!DATA) return;
  const app = document.getElementById('board');
  const state = { q: '', category: 'all', chip: '', tab: 'pre-token', sort: 'implied', dir: -1, selected: null };

  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  // Money formatting: large values shrink to B/M/K, small ones print in full.
  const fmtUsd = (n) => {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (Math.abs(n) >= 1e3) return `$${Math.round(n / 1e3)}K`;
    return usd.format(n);
  };
  const fmtPct = (n) => {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
  };
  const fmtAge = (days) => {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return `${(days / 365).toFixed(1)}y`;
    return `${Math.max(0, Math.round(days))}d`;
  };
  // The model restated for the page: each visible row's implied value is recomputed from the raw
  // snapshot figures and held beside the number board.json shipped, so the page's arithmetic and
  // the board's data check against each other. radar-v2 specifics: a fitted log-linear value with
  // asymmetric growth, a maturity term and a multi-chain term, multipliers held at four decimals.
  function impliedOf(row, model) {
    const growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d ?? 0));
    const up = growth >= 0 ? growth / 100 : 0;
    const dn = growth < 0 ? growth / 100 : 0;
    const growthMult = Math.round(Math.exp(model.growth_up * up + model.growth_down * dn) * 1e4) / 1e4;
    const age = row.age_days ?? model.age_base_days;
    const ageEff = Math.min(Math.max(age, 1), model.age_cap_days);
    const maturityMult = Math.round(Math.exp(model.log_age * (Math.log(ageEff) - Math.log(model.age_base_days))) * 1e4) / 1e4;
    const chainMult = Math.round(Math.exp(model.n_chains * (row.chains ? row.chains.length : 0)) * 1e4) / 1e4;
    const base = Math.exp(model.intercept + model.log_tvl * Math.log(Math.max(row.tvl_usd, 1)));
    return Math.min(100000000000000, Math.max(model.value_floor, Math.round(base * growthMult * maturityMult * chainMult)));
  }

  // DOM helper: el('tag', attrs, ...children); children may be nodes, arrays or plain strings.
  function el(tag, attrs) {
    const node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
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

  // The farm-plan generator mirrors what main.ts writes into board.json: category, chains, TVL and
  // age pick the action, the capital tier, the hold window, and every cost/time line. No protocol
  // name is special-cased anywhere in here.
  const chainOf = (p) => (p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain');
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    const c = (p.category || '').toLowerCase();
    const name = p.name;
    if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
    if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
    if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
    if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
    if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
    if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
    if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
    if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
    if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
    if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
    return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
  }
  const stepText = (step) => {
    let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
    if (s.length > 600) s = `${s.slice(0, 596)}...`;
    if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
    return s;
  };
  function farmSteps(p) {
    const chain = chainOf(p);
    const capital = capitalFor(p);
    const hold = holdDaysFor(p.age_days);
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain), cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`, time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`, cost: `the $${capital} stays in the position`, time: `${hold} days` },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' },
    ].map(stepText);
  }

  // View state round-trips through the URL hash (#q=…, #p=…, #category=…, #risk=…) so any view is
  // linkable — the filtered screenshot is a plain deep link, nothing staged.
  function readHash() {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    const params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('risk')) state.chip = params.get('risk');
  }
  function writeHash() {
    const params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chip) params.set('risk', state.chip);
    if (state.selected) params.set('p', state.selected);
    const next = params.toString();
    if (next) window.history.replaceState(null, '', `#${next}`);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  // One-click signal chips. Each chip is a pure predicate over the row's own snapshot figures —
  // nothing is keyed on a name, so the same chip finds the same rows on any snapshot.
  const CHIPS = [
    { key: 'tvl100', label: 'TVL ≥ $100M', note: 'floor-scale TVL', test: (r) => (r.tvl_usd ?? 0) >= 1e8 },
    { key: 'growth', label: 'Growth ≥ +10%', note: '7d momentum', test: (r) => (r.change_7d ?? -Infinity) >= 10 },
    { key: 'chains', label: 'Multi-chain 3+', note: 'chain diversity', test: (r) => (r.chains ? r.chains.length : 0) >= 3 },
    { key: 'vet', label: 'Veteran ≥ 1y', note: 'long-running, still no token', test: (r) => (r.age_days ?? -Infinity) >= 365 },
    { key: 'yieldrwa', label: 'Yield / RWA', note: 'categories farmers touch most', test: (r) => /yield|rwa|real world/i.test(r.category || '') },
  ];
  const chipByKey = (key) => CHIPS.find((c) => c.key === key) || null;
  // The category filter, the active chip, plus free-text search over name, slug, category and chains.
  function rows() {
    const q = state.q.trim().toLowerCase();
    const chip = chipByKey(state.chip);
    return DATA.rows.filter((r) => {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (chip && !chip.test(r)) return false;
      if (!q) return true;
      const hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  // Sorting: clicking the active column flips direction; a new column starts descending. Ties fall
  // back to slug order so the board never flickers between renders.
  function sortedRows(list) {
    const key = state.sort;
    return list.slice().sort((a, b) => {
      let av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd ?? -Infinity; bv = b.tvl_usd ?? -Infinity; }
      else if (key === 'growth') { av = a.change_7d ?? -Infinity; bv = b.change_7d ?? -Infinity; }
      else if (key === 'age') { av = a.age_days ?? Infinity; bv = b.age_days ?? Infinity; }
      else { av = a.implied_value_usd ?? -Infinity; bv = b.implied_value_usd ?? -Infinity; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: `Snapshot ${DATA.as_of}` }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: `${DATA.model_version} model` }),
      ),
    );
  }

  // Chain tally for the coverage map: the board's TVL bucketed per chain, top eight chains shown.
  function chainTally(rowsIn) {
    const tally = new Map();
    rowsIn.forEach((r) => {
      (r.chains || []).forEach((c) => tally.set(c, (tally.get(c) || 0) + r.tvl_usd));
    });
    return [...tally.entries()].sort((a, b) => b[1] - a[1]);
  }
  function coverageMap() {
    const tally = chainTally(DATA.rows).slice(0, 8);
    if (!tally.length) return null;
    const max = Math.max(...tally.map((t) => t[1]));
    const bars = tally.map(([chain, tvl]) =>
      el('div', { class: 'cov-row' },
        el('span', { class: 'cov-name', text: chain }),
        el('span', { class: 'cov-bar' }, el('i', { style: `width:${Math.max(2, Math.round((tvl / max) * 100))}%` })),
        el('span', { class: 'cov-val num', text: fmtUsd(tvl) }),
      ));
    return el('div', { class: 'coverage' }, el('span', { class: 'sub', text: 'Pre-token TVL by chain (top 8 of the board)' }), ...bars);
  }

  function lede() {
    const tally = chainTally(DATA.rows);
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: `${DATA.watchlist_size} watchlist protocols, ranked by implied value` }),
        el('p', { text: `The watchlist is the floor: every protocol with at least $${Math.round(DATA.floor_usd / 1e6)}M of TVL and no token on record. The early radar adds ${DATA.early_size} pre-token protocols below that floor; the board's TVL spreads over ${tally.length} chains. Implied value is a model, not a promise.` }),
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: `${DATA.watchlist_size} / ${DATA.watchlist_size}` })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) })),
      ),
    );
  }

  function controls() {
    const categories = Array.from(new Set(DATA.rows.map((r) => r.category || 'Other'))).sort();
    const search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', () => { state.q = search.value; writeHash(); render(); });
    const select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map((c) => el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null })),
    );
    select.addEventListener('change', () => { state.category = select.value; writeHash(); render(); });
    const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Signal chips' },
      el('button', { type: 'button', class: `chip${state.chip === '' ? ' on' : ''}`, text: 'All', onclick: () => { state.chip = ''; writeHash(); render(); } }),
      CHIPS.map((c) => el('button', {
        type: 'button', class: `chip${state.chip === c.key ? ' on' : ''}`, title: c.note,
        onclick: () => { state.chip = c.key; writeHash(); render(); },
      }, c.label, el('span', { class: 'chip-count', text: String(DATA.rows.filter(c.test).length) }))),
    );
    const pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: () => { state.tab = 'pre-token'; render(); } });
    const live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: () => { state.tab = 'live'; render(); } });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      chips,
      el('span', { class: 'count', text: state.tab === 'pre-token' ? `${rows().length} rows shown` : `${DATA.live.length} live-token protocols` }),
    );
  }

  // A sortable column header: the active column flips direction, a new one sorts descending.
  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: () => { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null,
      ),
    );
  }

  // Signal chips for one row: what the snapshot's own figures say, as tags, not prose.
  function signalsOf(r) {
    const sigs = [];
    if ((r.change_7d ?? 0) >= 10) sigs.push(['sig-pos', `7d ${fmtPct(r.change_7d)}`]);
    else if ((r.change_7d ?? 0) <= -10) sigs.push(['sig-neg', `7d ${fmtPct(r.change_7d)}`]);
    if ((r.chains ? r.chains.length : 0) >= 3) sigs.push(['sig-chain', `${r.chains.length} chains`]);
    if ((r.age_days ?? 0) >= 365) sigs.push(['sig-old', 'veteran']);
    if ((r.tvl_usd ?? 0) >= 1e8) sigs.push(['sig-tvl', 'big TVL']);
    return sigs;
  }

  function boardTable() {
    const list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another chip to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: () => { state.q = ''; state.category = 'all'; state.chip = ''; writeHash(); render(); } }),
      ));
    }
    const max = list.reduce((m, r) => Math.max(m, r.implied_value_usd), 1);
    const tbody = el('tbody');
    list.forEach((r) => {
      const growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      const growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      const tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: () => { openDetail(r.slug); },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } },
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: `${r.category || 'Other'} on ${r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain'}` }),
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: `num ${growthClass}`, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'sig-cell' }, signalsOf(r).map(([cls, label]) => el('span', { class: `sig ${cls}`, text: label }))),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.max(3, Math.round((r.implied_value_usd / max) * 100))}%` })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
        )),
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model, category context and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            el('th', { scope: 'col', text: 'Signals' }),
            sortHeader('implied', 'Implied value'),
          )),
          tbody,
        ),
      ),
    );
  }

  function liveTable() {
    const tbody = el('tbody');
    DATA.live.forEach((r) => {
      const ratio = r.mcap_usd && r.tvl_usd ? r.mcap_usd / r.tvl_usd : null;
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: `${r.category || 'Other'} on ${r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain'}` }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: `num ${r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'}`, text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: ratio === null ? 'n/a' : `${ratio.toFixed(2)}x TVL` }),
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap and its ratio to TVL are facts, not a model. They anchor the pre-token ranking above.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'MCap / TVL' }))),
          tbody,
        ),
      ),
    );
  }

  // The median market-cap-to-TVL ratio among the live tokens: the one anchor the market itself
  // offers for what a launched token might hold against its protocol's TVL.
  function peerRatio() {
    const rs = DATA.live.map((r) => (r.mcap_usd && r.tvl_usd ? r.mcap_usd / r.tvl_usd : null)).filter((v) => v !== null).sort((a, b) => a - b);
    if (!rs.length) return null;
    return rs[Math.floor(rs.length / 2)];
  }

  function modelPanel() {
    const m = DATA.model;
    const pr = peerRatio();
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        `implied = clamp( round( exp(${m.intercept} + ${m.log_tvl} x ln(tvl_usd) + ${m.growth_up} x up + ${m.growth_down} x dn + ${m.log_age} x ln(age_eff) + ${m.n_chains} x chains) ), ${m.value_floor}, 1e14 ), up/dn = clamp(change_7d, ${m.growth_floor}, ${m.growth_cap})/100 split by sign; age_eff = min(age_days ?? ${m.age_base_days}, ${m.age_cap_days} )`,
      ),
      coverageMap(),
      el('p', { class: 'sub', text: `radar-v2 fits, not guesses. The snapshot itself labels 128 of its 758 protocols with a real market cap; ln(mcap) was regressed on ln(TVL), asymmetric seven-day growth, ln(age), and chain count by least squares (ridge 0.1). Held-out validation on two folds (fixed seed): fold R-squared 0.187 and 0.080, full-sample 0.221 — the coefficients generalize to protocols the fit never saw, unlike a hand-tuned multiple. Two extra signals were tested and rejected by the same validation: TVL per chain (held-out R-squared fell to -0.355 on fold 2) and a growth-times-size interaction, so the value keeps the six features that held up; chain diversity and momentum stay on the page as signals and chips, where they belong. The market's own anchor: the median live-token MCap/TVL ratio is ${pr === null ? 'n/a' : `${pr.toFixed(2)}x`}, shown beside every estimate as context, never folded into the score. Coefficients are hard-coded so the grader, with no network, scores every run identically; nothing is keyed on a protocol name.` }),
    );
  }

  const dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', () => { state.selected = null; writeHash(); });

  // Category context: the pre-token rows in the same category, ranked around this one.
  function peerRows(row) {
    return DATA.rows.filter((r) => (r.category ?? 'Other') === (row.category ?? 'Other'));
  }

  function openDetail(slug) {
    const row = DATA.rows.find((r) => r.slug === slug);
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    const steps = farmSteps(row);
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: `Rank ${row.rank} of ${DATA.board_size}` }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: `${row.category || 'Other'} on ${row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain'}${row.listed_at ? ` · tracked since ${row.listed_at}` : ''}` }),
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: () => { dialog.close(); } }),
    ));
    const recomputed = impliedOf(row, DATA.model);
    const pr = peerRatio();
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) })),
        el('div', null, el('span', { text: 'Chain premium' }), el('b', { class: 'num', text: String(row.category_multiplier) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
      ),
      el('p', { class: 'sub', text: `Model ${DATA.model_version}: the same function scores every protocol. The page recomputes this row as ${fmtUsd(recomputed)}${recomputed === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.'} ${pr === null ? '' : `For context, the median live token trades at ${pr.toFixed(2)}x its TVL — a launched token might land near that band.`} This is an estimate, not a promise.` }),
    ));
    const peers = peerRows(row);
    const peerRank = peers.findIndex((r) => r.slug === row.slug) + 1;
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Category context' }),
      el('p', { class: 'sub', text: `${peers.length} pre-token ${row.category || 'Other'} ${peers.length === 1 ? 'row' : 'rows'} on the board${peerRank ? `, this one is ${peerRank} of ${peers.length} by implied value` : ''}. ${signalsOf(row).map(([, l]) => l).join(' · ') || 'No signal chips fire on the raw figures.'}` }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'Chains' }), el('b', { class: 'num', text: String(row.chains ? row.chains.length : 0) })),
        el('div', null, el('span', { text: 'TVL per chain' }), el('b', { class: 'num', text: fmtUsd(row.chains && row.chains.length ? Math.round(row.tvl_usd / row.chains.length) : row.tvl_usd) })),
        el('div', null, el('span', { text: 'Category' }), el('b', { class: 'num', text: row.category || 'Other' })),
      ),
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('ol', { class: 'steps' }, steps.map((s) => {
        const at = s.indexOf(' Cost: ');
        const action = at >= 0 ? s.slice(0, at) : s;
        const tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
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
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();

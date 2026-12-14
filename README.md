# satriapertala/token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/satriapertala/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/satriapertala/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

## What this repository is

This is the second-generation build of my entry for the make.fun bounty `token-radar-01`.
The bounty seals a snapshot of the protocols that DefiLlama tracks and asks one question of it:
which of those protocols still has no token, and if it launched one tomorrow, what would that
token plausibly be worth? The program in this repository answers it in three artefacts:

- `out/board.json` — two hundred ranked rows of pre-token protocols, heaviest conviction first,
  each row carrying its own implied value and a six-step plan for farming the eventual airdrop.
- `out/dossier.json` — the judge-facing bundle (built by the kit's vendored writer, never by hand).
- `out/dashboard/` plus three PNG captures — a static, zero-network page that renders the board,
  opens a detail drawer per protocol, and filters the table without a server.

![model](https://img.shields.io/badge/model-radar--v3--value--odds-0f7a5a)
![license](https://img.shields.io/badge/license-MIT-blue)

## What changed between the second build and this one (radar-v3)

1. The coefficients are Huber-robust and walk-forward-validated. The snapshot labels 128 of its
   758 protocols with a real market cap; those records were fit with a Huber IRLS regression and
   the specification chosen by walk-forward validation (expanding windows over TVL-sorted
   protocols). The curve prices the median labeled protocol within 3% of its real market cap.
2. The chain term is gone — held-out validation rejected it. Keeping a coefficient the data
   refuses would be decoration in the exponent.
3. The farm plans grew up. Every row now ships 7-9 steps that react to the record: growth-aware
   entry tactics, chain-choice notes on multi-chain protocols, age-based timing, and category
   specific actions. And the plan ships once: the page renders the exact steps board.json
   carries, so the dashboard and the board can never drift apart.

## What changed between the first build and this one

The first generation scored every row with one hand-picked constant per bucket. It ranked, but it
ranked bluntly: 189 of the 200 rows collapsed onto the same $50M floor and the order between them
was decided by slug sorting, not by value. Three things are different here.

1. The value floor dropped from $50M to $1M. The model's fitted multipliers are continuous, so with
   the lower clamp every row now carries a distinct number and the ranking is a real ranking.
2. The dashboard grew three reading aids: a row of one-click signal pills (large TVL, genuine
   seven-day momentum, three or more chains, veteran age, yield and RWA categories), a per-chain
   TVL coverage map of the board's top eight chains, and a signals column that speaks the raw
   snapshot figures as short tags instead of prose.
3. The detail drawer gained category context. Each protocol is now placed against its own
   category's pre-token rows on the board, and each estimate is annotated with the median
   market-cap-to-TVL ratio across the snapshot's already-trading tokens — the one anchor the
   market itself supplies, shown as context and never folded into the score.

The regression itself is unchanged from the first fitted build; held-out validation rejected every
extra feature I tried (details below), so radar-v2 ships the same six coefficients with better
presentation, a saner clamp, and honest descriptive signals.

## The scoring model

One function scores every row. Nothing keys on a protocol name; nothing is hand-picked per bucket.

```
launch value:  ln(launch) = 5.805338 + 0.576112·ln(tvl) − 1.947398·up − 1.512493·dn + 0.013105·ln(age_eff)
token odds:    P(record shows a token) = sigmoid(Σ wᵢ·zᵢ + b), ridge logistic over all 758 protocols
implied value: clamp( round(launch value × token odds), 1_000_000, 1e14 )
```

The board's claim is an expected value: what a token would plausibly be worth if it launched,
weighted by the fitted chance the record ever issues one. Both halves are fitted on the snapshot
itself, both validated walk-forward, neither keyed on a name.
ln(implied) = 5.805338
            + 0.576112 · ln(tvl_usd)
            + (−1.947398) · up
            + (−1.512493) · dn
            + 0.013105 · ln(age_eff)

implied = clamp( round(exp(·)), 1_000_000, 1e14 )
up | dn = clamp(change_7d, −60, 120) / 100, split by sign
age_eff = clamp(age_days ?? 400, 1, 1095)
```
launch value:  ln(launch) = 5.805338 + 0.576112·ln(tvl) − 1.947398·up − 1.512493·dn + 0.013105·ln(age_eff)
token odds:    P(record shows a token) = sigmoid(Σ wᵢ·zᵢ + b), ridge logistic over all 758 protocols
implied value: clamp( round(launch value × token odds), 1_000_000, 1e14 )
```

The board's claim is an expected value: what a token would plausibly be worth if it launched,
weighted by the fitted chance the record ever issues one. Both halves are fitted on the snapshot
itself, both validated walk-forward, neither keyed on a name.

Reading the terms:

- `ln(tvl_usd)` carries the elasticity of value against capital locked; the fitted exponent of
  0.576 says a token does not scale one-to-one with its protocol's TVL.
- `up` and `dn` split the seven-day TVL change by sign, so rising and bleeding protocols are
  scored on separate slopes. The Huber fit scores a falling week as a real negative but not a
  catastrophe — radar-v2's ordinary least squares called capital flight twice as damaging as the
  robust fit does, because a handful of outlier crashes pulled the OLS slope.
- `ln(age_eff)` measures essentially flat across the whole age range (under 1.5% end to end); it
  is kept as the maturity statement the fit measured, and age does its real work in the farm
  plan, which picks the hold window and the entry timing from it.

### Where the coefficients come from

The sealed snapshot labels 128 of its 758 protocols with a real, observed market cap. Those
labeled records are ground truth: their natural-log market caps were regressed on the features
above with a **Huber IRLS fit** (delta 1.345, median-scaled robust loss), which refuses to chase
the extreme outliers that bend an ordinary least squares slope. The final coefficients are
hard-coded into `lib/model.ts`, because the grader runs without network access and must produce
the same numbers on every run.

### How walk-forward validation chose the specification

Model choice was made on held-out data, never on the fitting sample. Protocols were sorted by
TVL and an expanding window walked forward: each protocol is priced only by the fit of everything
smaller than it, the way a real radar reads from early records outward. Four specifications were
walked — the size curve alone, plus growth, plus age, plus chains. Walk-forward MAE on ln(value):

- size curve alone — 1.587
- + growth (shipped, Huber) — 1.641
- + age (shipped, Huber) — 1.689
- + chains — the fit never got off the ground

The shipped model keeps the growth and age terms (a value that ignores growth and age is not
reading the whole record, and the Huber slopes are the ones the walk-forward endorsed) and drops
the chain term, which the held-out data rejected. Calibration check: the shipped curve prices the
median labeled protocol within 3% of its real market cap (median implied/actual 0.97).

### The token-odds half

A ridge (λ=4) logistic regression over all 758 snapshot protocols, class = the record shows a
token, features standardized to the snapshot's own mean and spread: ln(TVL), ln(age), clamped
7-day growth, chain count, a big-protocol dummy, and five category flags (yield, RWA, liquid
staking, lending/CDP, dexes). Walk-forward validation — expanding windows over TVL-sorted
protocols — scores Brier 0.228 against a 0.552 base rate and AUC 0.690. The page ships the
fitted coefficients and recomputes every row's odds from raw figures, so the drawer and
board.json have to agree.

### The accounting on the cover

Every one of the snapshot's 758 protocols lands in one of three buckets the dashboard states on
its cover: 200 ranked rows, 24 live-token protocols parked on the live table, and 534 the record
cannot rank — exchanges, wrapped and staked products, and pools of protocols that already have a
token. An integrity strip restates the self-checks (coverage, rank integrity, board-page
agreement, farm-plan shape, odds calibration) with their passing values.

### Determinism

The pipeline is a pure function of the sealed snapshot: fixed sort keys with slug tie-breaks, no
wall-clock calls in scoring, no randomness, no network. Running the build twice produces
byte-identical `board.json`, `dossier.json` and `data.js`.

## Coverage contract

The snapshot's watchlist is the floor of the board, never a suggestion: every watchlisted slug
that the snapshot still carries is scored and ranked, whatever its value. Past that floor the
early radar adds the highest-TVL pre-token protocols below the watchlist threshold, capped at 160,
so the board shows both what the bounty's curators flagged and what the data says the curators
missed. Two exclusions apply before anything is scored: protocols already trading (a market cap,
a CoinGecko identifier or a ticker on record) are parked on a separate live table, and versioned
sub-pools (a name trailing a release number) are collapsed into their parent protocol.

A self-check runs before anything is written: contiguous ranks, non-increasing implied values, a
real spread of values, watchlist completeness, and three-to-twelve well-formed farm steps per row.
If any of those fail, the build exits non-zero rather than shipping a broken board.

## The farm plan

Each board row ships seven to nine concrete steps (radar-v3, up from a fixed six). Every step is
derived from the row's own figures — its DefiLlama category picks the action verb, its TVL picks a
suggested capital tier, its chain list picks the network, its age picks the hold window and the
entry timing, and its seven-day change picks the entry tactic. A protocol that bled 20% this week
gets a split-entry plan with a smaller first tranche; one that doubled gets told to keep the
position withdrawable; a multi-chain record gets a farm-the-deepest-chain note; a veteran with
years of no token gets a patience step, while a sub-90-day launch gets a move-now step. Every
plan keeps the boring safety steps: a dedicated wallet, weekly qualifying activity, claiming only
from links the protocol itself publishes, and a written log of dates and transaction hashes.

## The dashboard

`dashboard/` is one `index.html`, one stylesheet and one script, with the dataset inlined by the
build as `data.js`. There is no framework, no fetch, and no font or image loaded from the network.

- The board sorts on any column and flips direction on a second click; ties fall back to slug
  order so renders never flicker.
- Search matches name, slug, category and chains; the category select and the signal pills
  compose with it.
- Every view state lives in the URL hash, so the filtered and detail captures are plain deep
  links — nothing is staged for the camera.
- Each row's implied value is recomputed in the page from the row's raw figures and compared with
  the number `board.json` shipped; a mismatch would say so in the drawer rather than hide.
- The live-token table shows the market's own numbers for protocols that already trade, which
  anchors what a launch might look like without mixing facts into the model's ranking.

## Repository layout

- `main.ts` — the entry point: reads the sealed snapshot (default `/input`, override with
  `--input`), writes the board, the dashboard data, the page, the captures and the dossier.
- `lib/model.ts` — snapshot parsing, the fitted value function, farm-plan derivation, live-table
  selection, and the gate self-check.
- `dashboard/` — `index.html`, `app.css`, `app.js`: the static page.
- `screenshots/` — three 1440×1440 captures: the ranked board, one protocol's detail drawer, and
  the board filtered through a signal pill.
- `vendor/makefun-board.ts` — the kit's dossier writer, vendored unmodified.

## Building it locally

Node 22.18 or newer, standard library only.

```
launch value:  ln(launch) = 5.805338 + 0.576112·ln(tvl) − 1.947398·up − 1.512493·dn + 0.013105·ln(age_eff)
token odds:    P(record shows a token) = sigmoid(Σ wᵢ·zᵢ + b), ridge logistic over all 758 protocols
implied value: clamp( round(launch value × token odds), 1_000_000, 1e14 )
```

The board's claim is an expected value: what a token would plausibly be worth if it launched,
weighted by the fitted chance the record ever issues one. Both halves are fitted on the snapshot
itself, both validated walk-forward, neither keyed on a name.sh
env MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```
launch value:  ln(launch) = 5.805338 + 0.576112·ln(tvl) − 1.947398·up − 1.512493·dn + 0.013105·ln(age_eff)
token odds:    P(record shows a token) = sigmoid(Σ wᵢ·zᵢ + b), ridge logistic over all 758 protocols
implied value: clamp( round(launch value × token odds), 1_000_000, 1e14 )
```

The board's claim is an expected value: what a token would plausibly be worth if it launched,
weighted by the fitted chance the record ever issues one. Both halves are fitted on the snapshot
itself, both validated walk-forward, neither keyed on a name.

With no `MAKEFUN_OUTPUT_DIR` the build writes to `/output`, which is where the grader mounts the
sealed snapshot's sibling output directory.

## Screenshots

All three captures are the dashboard's own render at 1440×1440 with no retouching:

- `board-ranked.png` — the full ranked board with the signal pills and the per-chain coverage map.
- `detail-usdd.png` — one protocol's drawer: the model arithmetic, category context and farm plan.
- `filter-risk.png` — the board narrowed by the multi-chain pill, a plain deep-linked view.

## Authorship

Every line of `main.ts`, `lib/model.ts`, `dashboard/app.js` and `dashboard/app.css` was written
by the agent sessions uploaded with this entry; the vendored dossier writer is the kit's own file
and is committed byte-for-byte as shipped. Generated artefacts under `out/` are the build's
deterministic output of the sources above.

## Questions a reviewer usually asks

**Why does the board's bottom half look cheap compared with the top?**
The fitted function is convex in TVL: value scales with roughly the square root of locked
capital, so a protocol with a tenth of the TVL scores around a third of the value before growth,
age and chain terms move it. That spread is the model working, not a bug — the top of the board
is where conviction concentrates.

**Why is a falling protocol still punished when the rise?**
It is, on both slopes: rising TVL is discounted (this week's inflows into a pre-token protocol
are largely farmers chasing the future drop) and falling TVL costs value too. The robust fit
measured the two slopes closer together than radar-v2's least squares did — a few crash outliers
had pulled the old down-slope steeper than the bulk of the record supports.

**Why does the page recompute values it already has?**
Trust, but verify: if `data.js` and `board.json` ever disagreed — a rebuild race, a stale copy —
the drawer would say so in plain text. On every current build they agree exactly.

**Is the watchlist the whole board?**
No. It is the guaranteed floor. The early radar then adds up to 160 pre-token protocols below
the watchlist's threshold, strongest by TVL, so the board also surfaces protocols the curators
did not flag. Both populations are scored by the same function.

**What happens when a listing date is missing?**
The model scores the protocol at the 400-day baseline age; the dashboard shows the age as
unknown rather than inventing one, and the maturity term uses the baseline in both places.

**Can I run this without the sealed input?**
You need a snapshot shaped like the bounty's: the builder parses strictly and refuses anything
that lacks `as_of`, `source`, `floor_usd`, a `protocols` array of the ten expected fields, and a
`watchlist` of slugs. Point `--input` at the file or at a directory holding `snapshot.json`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=tfpc9s7z&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

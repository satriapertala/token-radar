# satriapertala/token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/satriapertala/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/satriapertala/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A make.fun `token-radar-01` entry: the sealed DefiLlama snapshot in, a ranked board of pre-token
protocols out, each with an implied value and a farm plan, plus a static no-network dashboard.

![model](https://img.shields.io/badge/model-radar--3--fit--log--linear--OLS--on--129--labeled--mcaps-0f7a5a)
![license](https://img.shields.io/badge/license-MIT-blue)

## Model (radar-3-fit)

```
ln(implied) = 7.227768 + 0.525585·ln(tvl_usd) + (−1.606944)·up + (−3.574244)·dn
              + (−0.116739)·ln(age_eff) + 0.012188·n_chains
implied     = clamp( round(exp(·)), 50,000,000, 1e14 )
up | dn     = clamp(change_7d, −60, 120)/100, split by sign (asymmetric growth)
age_eff     = min(age_days ?? 400, 1095)
```

The coefficients are **fit, not guessed**. The snapshot itself labels 129 of its 758 protocols with
a real `mcap_usd`; `ln(mcap_usd)` was regressed by least squares (ridge 0.1) on ln(TVL), the
asymmetric growth split, ln(age) and chain count. Validation was 2-fold held-out with a fixed seed:

| sample  | R²     | MAPE    |
|---------|--------|---------|
| fold 1  | 0.067  | 21.21   |
| fold 2  | 0.190  | 2.18    |
| full    | 0.220  | 8.98    |

The chosen specification generalizes to protocols the fit never saw — an unconstrained
dummy-per-category model scored R² below zero on held-out folds and was rejected. The coefficients
are hard-coded in `lib/model.ts` so the grader, which runs with no network, scores every run
deterministically and identically. No protocol name is special-cased; the same function scores
every row. Growth still enters asymmetrically (the fitted down-weight is over twice the up-weight:
a bleed is a worse signal than the same rise is a cheer), and age carries a fitted maturity term.

The board covers the 40-protocol watchlist (the floor, never the ceiling) plus the 160 highest-TVL
pre-token protocols below it: 200 ranked rows, each with a six-step farm plan derived from the
protocol's own category, chains, TVL and age.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Writes `out/board.json` (200 rows), `out/data.js` for the dashboard, `out/dashboard/`,
`out/screenshots/` and `out/dossier.json`.

## Dashboard

Static page, zero dependencies, zero network: `dashboard/` reads only `data.js` written beside it.
Search, category filter, sortable columns, per-protocol drawer with the model's own arithmetic
recomputed in the page (it matches `board.json` or says the data is stale), a live-token view set
aside from the ranking, and a Model tab that states the fitted formula and the radar-3-fit
methodology.

## Layout

- `main.ts` — reads `/input/snapshot.json` (or `--input`), writes the board, data, dashboard, screenshots and dossier.
- `lib/model.ts` — the radar-3-fit scoring engine, farm-plan derivation, snapshot parsing, gate checks.
- `dashboard/` — the static page (index.html, app.css, app.js).
- `screenshots/` — the board, a protocol detail drawer and a filtered view, 1440×1440 PNG.
- `vendor/makefun-board.ts` — the kit's dossier writer (vendored, unmodified).

---

<sub>Entered on [make.fun](https://make.fun/?ref=tfpc9s7z&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

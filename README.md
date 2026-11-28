# satriapertala/token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/satriapertala/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/satriapertala/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A make.fun `token-radar-01` entry: the sealed DefiLlama snapshot in, a ranked board of pre-token
protocols out, each with an implied value and a farm plan, plus a static no-network dashboard.

![model](https://img.shields.io/badge/model-radar--2--asymmetric--growth--%2B--category--premium-0f7a5a)
![license](https://img.shields.io/badge/license-MIT-blue)

## Model (radar-2)

```
implied = round( tvl_usd × 0.25
                 × (1 + clamp(change_7d, −60, 120)/100 × (up 0.6 | down 0.35))
                 × (0.55 + min(age_days, 1095)/1095 × 0.45)
                 × categoryMult(category) )
```

radar-2 differs from the baseline in two ways, stated on the dashboard's Model tab:

1. **Asymmetric growth** — TVL arriving counts 0.6 per point, a bleed only 0.35: losing users is a
   worse sign than the same rise is a good one, and neither dominates the TVL base.
2. **Category premium** — how much reward wealth a category historically pays: RWA 1.20, Lending and
   CDP 1.15, DEX and Derivatives 1.10, Liquid Staking/Restaking/Yield/Launchpad 1.05, the rest 1.0.
   No protocol name is special-cased; the same function scores every row.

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
aside from the ranking, and a Model tab that states the formula and the radar-2 reasoning.

## Layout

- `main.ts` — reads `/input/snapshot.json` (or `--input`), writes the board, data, dashboard, screenshots and dossier.
- `lib/model.ts` — the radar-2 scoring engine, farm-plan derivation, snapshot parsing, gate checks.
- `dashboard/` — the static page (index.html, app.css, app.js).
- `screenshots/` — the board, a protocol detail drawer and a filtered view, 1440×1440 PNG.
- `vendor/makefun-board.ts` — the kit's dossier writer (vendored, unmodified).

---

<sub>Entered on [make.fun](https://make.fun/?ref=tfpc9s7z&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

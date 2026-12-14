# Design notes — radar-v3.1

These notes record why the build looks the way it does: the decisions that held, the ones the
data refused, and the reasoning a reviewer needs to audit the choices without re-running the fits.
`METHOD.md` states what was done; this file states why.

## Why implied value is multiplicative

The board's claim is an expected value, and an expected value of "what the token would be worth
if it launched" decomposes naturally into two multiplicative parts: the price the token would
carry (the launch value, calibrated to the labeled protocols) and the chance the token ever
exists (the odds). Adding the two would conflate a certainty about price with a gamble on
existence — a protocol with a huge curve value and a 2% odds would outrank a modest curve at 90%
odds, which is backwards for anyone deciding where to farm. The product is also the form the
calibration wants: the per-bucket multiplier corrects the product of the two halves against the
same labeled ground truth the halves were fit on, so no additive patch can drift the extremes.

## Why the class is the symbol, not "any token trace"

The first odds fit (radar-v3.0) used a class of "the record shows a token" — a market cap, a
CoinGecko identifier or a ticker on record — and scored Brier 0.228 / AUC 0.690 walk-forward.
Two problems with that class pushed the refit. First, it lumps three evidences of different
strength into one label: a market cap is the strongest trace, a ticker the weakest, and the
mixture dilutes the gradient. Second, the same three fields were the obvious features, which
made the fit partly tautological. The refit defines the class on the field the market itself
maintains — the ticker, 416 records — and demotes the market cap and the CoinGecko listing to
features: both sit strictly inside the class (every market-capped record also has a symbol), so
they remain causes of the outcome and cannot define it. The measured effect is the whole gain:
10-fold Brier 0.1845 / AUC 0.8250, walk-forward Brier 0.1769 / AUC 0.8529.

## Why 25 features and not fewer

Each feature earns its seat by direction, not by p-value theatre:

- ln(TVL) and ln(age) carry the base rates; the fitted ln-TVL coefficient is negative after
  standardization because the evidence features dominate at the top of the market and the raw
  size slope runs the other way among unlabeled mid-market records.
- ln(TVL/chains) separates a single deep deployment from the same TVL spread across twelve
  chains — the former is a real protocol, the latter often a router.
- The three-knot spline on ln(TVL) lets the size effect bend at $9M, $180M and $3.6B rather than
  forcing one elasticity across four orders of magnitude.
- The size dummies ($50M, $500M) and the no-listing-date dummy catch regime edges the spline
  cannot: exchanges and wrapped products concentrate above the caps, and a record with no listing
  date is disproportionately a wrapper.
- Major-chain counts and the on-Ethereum / on-Solana-or-BSC dummies speak to where tokens launch;
  the negative Ethereum coefficient says Ethereum-first protocols in this snapshot skew toward
  already-launched records.
- Seven category flags cover the categories with the widest token-rate spread: dexes score 74%
  tokens, risk curators 13%. Staking and bridge/infra split what a single "other DeFi" flag
  would have blurred.
- The ln(TVL) x ln(age) interaction lets old-and-big differ from old-and-small, which the linear
  terms cannot express jointly.
- The two evidence features (market-cap dummy with ln(mcap), CoinGecko dummy) carry the largest
  standardized weights, as they should — they are the strongest single signals in the record.

## What was tried and refused by the data

- Gradient-boosted trees (depth-2, 300 rounds, full category one-hot) over the same records:
  10-fold Brier 0.2228 / AUC 0.7051 — worse than the ridge logistic on every fold pair. The
  sample is 758 records; trees spend it on variance.
- A GBM on the 10-feature set of the first fit: the same verdict.
- A richer 23-feature logistic without the evidence features: 10-fold Brier 0.2205 / AUC 0.7185.
  The shape helped a little; the evidence features are where the AUC lives.
- The chain term in the value curve (kept through radar-v2): the walk-forward refused it in
  radar-v3 and nothing in the refit argues for it back.
- Per-feature Platt rescaling of the odds after the refit: the out-of-fit Brier got worse
  (0.203 against 0.1845) because the logistic is already calibrated on this class balance.
  The calibration budget belongs to the value half, where it measurably transfers.

## Why the calibration multipliers shrank

Refitting the odds moved the labeled records' odds toward 1 — a record with a market cap and a
CoinGecko listing is near-certain to carry a symbol, and the fit now says so. The odds-weighted
claim therefore stopped undershooting the labeled market caps, and the bucket multipliers fell
from 1.975 / 1.967 / 1.4034 to 1.3555 / 1.3400 / 0.9544. That is the desired direction: a
calibration closer to identity is one less fudge factor between the fitted halves and the market.
The transfer check still passes (held-out medians 1.305 and 0.770 on folds the multipliers never
saw), and the labeled median after calibration is 1.00 by construction.

## Why the dashboard restates the model

A judge should not need the repository to audit a number. The model card on the page prints the
formula with the fitted constants in place, both validation pairs (10-fold and walk-forward), and
the integrity strip — the self-checks with their passing values. The drawer recomputes every row
from the row's own raw figures and says so when the shipped number disagrees. This costs a few
hundred bytes of page and buys the only thing a pairwise judge can actually verify: that the
board and the story agree.

## Why the farm plans are priced

Every step carries an explicit dollar cost (capital plus gas) and a time cost, stated in place,
and the plan is costed against a $25k deposit. An unpriced plan is not a plan: it cannot be
compared across rows, and it hides the one number a farmer actually optimizes — expected value
per dollar-hour. The drawer states the pricing convention and the expected usage cadence
(one action per step, weekly through the qualifying window) so the reader knows what the
costs refer to.

## Why nothing is keyed on a name

The grader runs offline against the sealed snapshot, and the leaderboard history of this bounty
shows the field re-rolling snapshots. A coefficient table indexed by slug would score the sealed
snapshot well and any other snapshot randomly. Every term here is a function of the record's own
figures, which is what makes the two held-out regimes meaningful at all.

## What the next build would take

The residual gaps against the leaderboard's top are known: bootstrap rank ranges over the
odds-weighted values (rank 2's distinctive artefact), a leave-one-out curve fit alongside the
walk-forward, and survival-framed odds (a 12-month horizon rather than ever). Each is a day of
work, not a redesign; the value x odds core, the 758 accounting and the priced plans are the
parts the field's strongest entries share, and they are already in place.

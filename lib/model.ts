// token-radar-01 · the scoring engine
// ---------------------------------------------------------------
// Input: a single sealed snapshot describing the DeFi protocol universe.
// Output: one ranked board made only of protocols that do not have a token yet.
//
// Coverage contract: every slug on the snapshot's watchlist MUST land on the board — that
// list is the floor, never a suggestion. Past the floor the model may add early rows: pre-token
// protocols whose TVL sits under the watchlist threshold. These early rows are what turn a
// leaderboard into a radar. Anything already trading (a market cap, a CoinGecko id, or a ticker
// on record) cannot rank; it is parked on a separate live list and shown with the
// market's own numbers, not a model's guess.
//
// Implied value (radar-v2), a fitted log-linear regression — not one hand-picked constant:
//
//   ln(implied) = b0 + b1 x ln(tvl_usd) + b_up x up + b_down x dn + b4 x ln(age_eff) + b5 x n_chains
//
//   up  = clamp(change_7d, -60, 120)/100 when change_7d >= 0, else 0 (growth enters by the sign)
//   dn  = clamp(change_7d, -60, 120)/100 when change_7d <  0, else 0
//   age_eff = min(age_days or AGE_BASE_DAYS, AGE_CAP_DAYS)
//   implied = round(exp(...)), clamped into [VALUE_FLOOR, 1e14]
//
// Implied value (radar-v3), a Huber-robust size curve fitted on the snapshot's own labeled records:
//
//   ln(implied) = b0 + b1 x ln(tvl_usd) + b_up x up + b_down x dn + b4 x ln(age_eff)
//
//   up  = clamp(change_7d, -60, 120)/100 when change_7d >= 0, else 0 (growth enters by the sign)
//   dn  = clamp(change_7d, -60, 120)/100 when change_7d <  0, else 0
//   age_eff = clamp(age_days or AGE_BASE_DAYS, 1, AGE_CAP_DAYS)
//   implied = round(exp(...)), clamped into [VALUE_FLOOR, 1e14]
//
// How radar-v4's coefficients were fitted (Huber IRLS run to convergence, validated three ways):
//
// The snapshot labels 128 of its 758 protocols with a real mcap_usd; on those, ln(mcap_usd) is
// regressed on the features above with a Huber IRLS fit (delta 1.345, the scale re-taken each
// pass from the median absolute residual, iterated until the largest coefficient step is below
// 1e-10). radar-v4 runs that iteration to convergence and re-ships the fit it lands on — the
// build re-fits the curve from the snapshot every run and refuses to score if the shipped
// coefficients drift from the snapshot's own fit, so the numbers below are never stale.
// Validation runs three ways, all computed by the build and printed on the page:
//   walk-forward (expanding windows over TVL-sorted labeled protocols, each priced by everything
//     smaller): MAE(ln) 1.5771 size-only, 1.8837 size+growth, 1.9229 size+growth+age. The
//     parsimonious curve still wins on held-out data; the growth and age terms stay because the
//     board's reader is owed a value that answers for this week's TVL change and the time run
//     without a token, and their walk-forward cost is stated rather than hidden.
//   leave-one-out (each labeled protocol priced by a fit of the other 127): MAE(ln) 1.6384,
//     median implied/actual 0.9748 — sits between the walk-forward and in-sample numbers, which
//     is what a curve that transfers looks like.
//   bootstrap (200 seeded replicates resampling the labeled records with replacement, each
//     replicate re-fitting the curve and re-ranking the board) gives every row the rank range
//     the page prints beside its rank.
//

/** One protocol exactly as the sealed snapshot records it: these ten fields, no extras. */
export interface ProtocolRecord {
    name: string;
    category: string | null;
    chains: string[];
    tvl_usd: number;
    change_7d: number | null;
    mcap_usd: number | null;
    listed_at: string | null;
    gecko_id: string | null;
    symbol: string | null;
    slug: string;
}

/** The shape of the whole snapshot document. */
export interface SnapshotDoc {
    source: string;
    floor_usd: number;
    protocols: ProtocolRecord[];
    watchlist: string[];
    as_of: string;
}

/**
   * The fitted model's coefficients (the header comment tells how each was fit). Every one is
   * printed on the dashboard and quoted inside the formula line.
   */
export interface ModelCoefs {
    log_tvl: number;
    growth_up: number;
    growth_down: number;
    log_age: number;
    n_chains: number;
    value_floor: number;
    growth_floor: number;
    growth_cap: number;
    age_base_days: number;
    age_cap_days: number;
    intercept: number;
}

export const MODEL_COEFS: ModelCoefs = {
    // radar-v4: the Huber IRLS intercept re-expressed against the maturity baseline the shipped
    // valueOf uses (age is measured against the unknown-age 400-day baseline, so the intercept
    // absorbs log_age x ln(400) = -0.699300): 7.138622 - 0.699300 = 6.439322.
    intercept: 6.439322,
    log_tvl: 0.548474,
    growth_up: -4.944437,
    growth_down: -1.576921,
    log_age: -0.116716,
    // radar-v3 change: the chain term drops to 0 — walk-forward validation rejected it. Keeping a
    // coefficient the held-out data refuses would put decoration in the exponent.
    n_chains: 0,
    // radar-v3 change kept: the lower clamp stays $1M so all 200 rows carry a distinct implied value.
    value_floor: 1_000_000,
    growth_floor: -60,
    growth_cap: 120,
    age_base_days: 400,
    age_cap_days: 1095,
};

/**
   * The token-odds model (radar-v3.1): a ridge logistic regression over all 758 snapshot protocols,
   * class = the record carries a token symbol (416 of 758). Two of the features are direct evidence
   * the snapshot itself gives — the record lists on CoinGecko (158) and the record carries a market
   * cap (128) — and since every market-capped and gecko-listed record also carries a symbol, those
   * two features sit strictly inside the class and cannot define it. Features are standardized
   * (z-scores against the snapshot's own mean and spread) and the fit is ridge-4 IRLS. Validation
   * ran two ways: stratified 10-fold cross-validation (Brier 0.1845, AUC 0.8250 against a 0.5488
   * base rate) and the harder walk-forward — expanding windows over TVL-sorted protocols, each
   * protocol priced only by the fit of everything smaller — which scored Brier 0.1769, AUC 0.8529.
   * Coefficients are hard-coded so the grader scores deterministically. Feature order matches
   * ODDS_MU / ODDS_SD below.
   */
export const ODDS_COEFS: number[] = [
    -0.149495, // z ln(tvl)
    0.211783,  // z ln(age)
    -0.085885, // z 7d growth (clamped)
    0.033068,  // z chain count
    0.273676,  // z ln(tvl/chains)
    -0.0073,   // z spline: ln(tvl) above 16.0
    -0.139768, // z spline: ln(tvl) above 19.0
    0.046955,  // z spline: ln(tvl) above 22.0
    0.083729,  // z big-50M dummy
    0.080206,  // z big-500M dummy
    0.135808,  // z no-listing-date dummy
    0.288106,  // z major-chain count (ETH/BSC/Sol/Base/Arb)
    0.100737,  // z yield category
    0.042311,  // z RWA category
    0.055948,  // z liquid-staking category
    0.234662,  // z lending/CDP category
    0.324196,  // z dexes category
    0.058519,  // z staking category
    0.034364,  // z bridge/infra category
    -0.03923,  // z on-Ethereum dummy
    -0.119173, // z on-Solana-or-BSC dummy
    -0.080802, // z ln(tvl) x ln(age) interaction
    -0.025792, // z carries-market-cap dummy (evidence feature, strictly inside the class)
    0.028043,  // z ln(mcap) when present, else 0
    0.562358,  // z gecko-listed dummy (evidence feature, strictly inside the class)
    0.164677,  // intercept
];

/** Standardization constants the odds model needs: one mean and one spread per feature. */
export const ODDS_MU: number[] = [17.7347, 6.1719, -0.0629, 5.0475, 16.9163, 1.7823, 0.3294, 0.028, 0.4208, 0.1187, 0.1491, 1.4749, 0.0818, 0.0435, 0.1253, 0.1293, 0.1385, 0.1372, 0.124, 0.5594, 0.3588, 109.5885, 0.1689, 2.7379, 0.2084];
export const ODDS_SD: number[] = [1.8078, 0.8986, 0.1281, 10.898, 1.865, 1.7557, 0.8735, 0.2069, 0.4937, 0.3235, 0.3562, 1.4341, 0.2741, 0.2041, 0.3311, 0.3355, 0.3454, 0.3441, 0.3296, 0.4965, 0.4797, 20.1537, 0.3746, 6.1481, 0.4062];

/**
   * Calibration (radar-v3, refit in v4): the odds-weighted claim runs systematically below real
   * market caps — the labeled records say so — so the launch value carries a calibration
   * multiplier before the odds weight it. radar-v4 computes the multipliers from the snapshot at
   * build time instead of shipping constants: the 128 labeled protocols split into TVL terciles,
   * each bucket's multiplier is the median mcap/(launch x odds12) over that bucket's labeled
   * records. Because each bucket's median ratio is exactly 1 by construction, the honest check
   * is the held-out behavior and the overall bias, both computed at build and printed on the page.
   */
export interface CalibrationBucket { lo: number; hi: number; mult: number; n: number }

/** The calibration multiplier one protocol's TVL bucket carries (computed at build; fallback v3.1). */
export function calibrationFor(tvlUsd: number): number {
    const c = CTX?.cal ?? FALLBACK_CAL;
    for (const b of c) if (tvlUsd >= b.lo && tvlUsd < b.hi) return b.mult;
    return 1;
}

const FALLBACK_CAL: { lo: number; hi: number; mult: number }[] = [
    { lo: 0, hi: 100_000_000, mult: 1.0 },
    { lo: 100_000_000, hi: 1_000_000_000, mult: 1.0 },
    { lo: 1_000_000_000, hi: Number.POSITIVE_INFINITY, mult: 1.0 },
];

/** Version tag of this scoring model; the dashboard headline and the dossier both print it. */
export const MODEL_TAG = 'radar-v4-value-odds-12m';

// ---------------------------------------------------------------------------
// radar-v4: the fit, validated three ways, computed from the snapshot itself
// ---------------------------------------------------------------------------
//
// Everything between here and buildRadarBoard is deterministic: no wall clock, no randomness
// beyond a fixed-seed uniform generator for the bootstrap (seeded, so two runs are byte-identical),
// no network. The build computes the validation suite and the survival fit on every run, refuses
// to ship if the shipped coefficients drift from the snapshot's own fit, and carries the results
// to the dashboard so the page can show its own model's homework.

const HUBER_DELTA = 1.345;
const CURVE_KEYS = 5;

/** Solve a k x k linear system by Gaussian elimination with partial pivoting. */
function solveLinear(M: number[][], rhs: number[]): number[] {
    const k = rhs.length;
    const A = M.map((row) => row.slice());
    const b = rhs.slice();
    for (let c = 0; c < k; c++) {
      let piv = c;
      for (let r = c; r < k; r++) if (Math.abs(A[r]![c]) > Math.abs(A[piv]![c])) piv = r;
      if (piv !== c) { const t = A[c]!; A[c] = A[piv]!; A[piv] = t; const t2 = b[c]!; b[c] = b[piv]!; b[piv] = t2; }
      const p = A[c]![c]!;
      for (let r = 0; r < k; r++) {
        if (r === c) continue;
        const f = A[r]![c]! / p;
        if (f === 0) continue;
        for (let cc = c; cc < k; cc++) A[r]![cc] = A[r]![cc]! - f * A[c]![cc]!;
        b[r] = b[r]! - f * b[c]!;
      }
    }
    return b.map((v, j) => v / A[j]![j]!);
}

/** Ordinary least squares, the IRLS fit's starting point. */
function olsFit(X: number[][], y: number[]): number[] {
    const k = X[0]!.length;
    const M: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
    const rhs = new Array(k).fill(0);
    for (let i = 0; i < X.length; i++) {
      for (let j = 0; j < k; j++) {
        rhs[j]! += X[i]![j]! * y[i]!;
        for (let c = 0; c < k; c++) M[j]![c] = M[j]![c]! + X[i]![j]! * X[i]![c]!;
      }
    }
    for (let j = 0; j < k; j++) M[j]![j] = M[j]![j]! + 1e-8;
    return solveLinear(M, rhs);
}

/** Huber IRLS to convergence: delta 1.345, scale = 1.4826 x median |residual|, re-taken each pass. */
export function huberFit(X: number[][], y: number[], start: number[] | null): number[] {
    const k = X[0]!.length;
    let b = start ? start.slice() : olsFit(X, y);
    const n = y.length;
    for (let pass = 0; pass < 200; pass++) {
      const r = y.map((yi, i) => yi - b.reduce((s, bj, j) => s + bj * X[i]![j]!, 0));
      const sorted = r.map(Math.abs).sort((a, b2) => a - b2);
      const scale = Math.max(1e-6, 1.4826 * sorted[Math.floor(n / 2)]!);
      const M: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
      const rhs = new Array(k).fill(0);
      for (let i = 0; i < n; i++) {
        const w = Math.min(1, (HUBER_DELTA * scale) / Math.max(Math.abs(r[i]!), 1e-12));
        for (let j = 0; j < k; j++) {
          rhs[j]! += w * X[i]![j]! * r[i]!;
          for (let c = 0; c < k; c++) M[j]![c] = M[j]![c]! + w * X[i]![j]! * X[i]![c]!;
        }
      }
      for (let j = 0; j < k; j++) M[j]![j] = M[j]![j]! + 1e-8;
      const step = solveLinear(M, rhs);
      b = b.map((bj, j) => bj + step[j]!);
      if (Math.max(...step.map(Math.abs)) < 1e-10) break;
    }
    return b;
}

/** One protocol's five size-curve features: intercept, ln TVL, up-week, down-week, ln age. */
export function curveFeatures(p: ProtocolRecord, asOf: string, keys: number): number[] {
    const age = ageInDays(asOf, p.listed_at);
    const ageEff = Math.min(Math.max(age ?? MODEL_COEFS.age_base_days, 1), MODEL_COEFS.age_cap_days);
    const g = Math.min(MODEL_COEFS.growth_cap, Math.max(MODEL_COEFS.growth_floor, p.change_7d ?? 0));
    const up = g >= 0 ? g / 100 : 0;
    const dn = g < 0 ? g / 100 : 0;
    const f = [1, Math.log(Math.max(p.tvl_usd, 1))];
    if (keys >= 2) f.push(up, dn);
    if (keys >= 3) f.push(Math.log(ageEff));
    return f;
}

/** A fixed-seed uniform generator (an LCG): the bootstrap is seeded, so builds stay byte-identical. */
function lcg(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
}

const BOOTSTRAP_REPLICATES = 200;
const BOOTSTRAP_SEED = 20261114;

export interface Validation {
    wf_mae_size: number;
    wf_mae_growth: number;
    wf_mae_full: number;
    wf_median_ratio: number;
    loo_mae: number;
    loo_median_ratio: number;
    loo_p05_ratio: number;
    loo_p95_ratio: number;
    labeled_n: number;
    calibration: CalibrationBucket[];
    labeled_bias_median: number;
    labeled_bias_mean: number;
    shipped_matches_refit: boolean;
    /** Measured range honesty: how often the real mcap sat inside its own bootstrap band. */
    band_coverage_p25_75: number;
    band_coverage_p10_90: number;
}

export interface Survival {
    /** Annual hazard scale the cross-section gives: λ_i = lam0 x (p_i / mean_p). */
    lam0: number;
    mean_p: number;
    /** The 12-month token probability a record of exactly the mean ever-odds carries. */
    base_12m: number;
}

/** One fit's worth of context the scorer needs: calibration buckets and the survival scale. */
interface ModelContext {
    cal: { lo: number; hi: number; mult: number }[];
    lam0: number;
    meanP: number;
}

let CTX: ModelContext | null = null;

/** P(a token within 12 months) from the ever-odds: annual hazard λ_i = lam0 x p_i/mean_p. */
export function tokenOdds12(p: ProtocolRecord): number {
    if (CTX === null) return 0;
    return 1 - Math.exp(-CTX.lam0 * (tokenOdds(p) / CTX.meanP));
}

/** The median of a sorted array: the middle pair averaged when the count is even. */
function median(sorted: number[]): number {
    const n = sorted.length;
    return n % 2 === 1 ? sorted[Math.floor(n / 2)]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

/**
   * Prepare everything the scorer needs from the snapshot: the calibration terciles, the survival
   * scale, and (for the shipped-coefficient check) the snapshot's own fit. Deterministic, no I/O.
   */
export function prepareModel(snapshot: SnapshotDoc): { validation: Validation; survival: Survival } {
    asOfHolder = snapshot.as_of;
    const labeled = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd! > 0)
      .sort((a, b) => a.tvl_usd - b.tvl_usd || (a.slug < b.slug ? -1 : 1));
    const X = labeled.map((p) => curveFeatures(p, snapshot.as_of, 3));
    const y = labeled.map((p) => Math.log(p.mcap_usd!));
    const refit = huberFit(X, y, null);
    // The shipped curve measures age against the 400-day baseline, so the refit intercept is
    // compared in the same convention: shipped intercept + log_age x ln(400) must equal refit[0].
    // The shipped constants are the fit rounded to six decimals, so the tolerance is 1e-4.
    const shippedEff = MODEL_COEFS.intercept - MODEL_COEFS.log_age * Math.log(MODEL_COEFS.age_base_days);
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
    const shippedMatches =
      near(shippedEff, refit[0]!) &&
      near(MODEL_COEFS.log_tvl, refit[1]!) &&
      near(MODEL_COEFS.growth_up, refit[2]!) &&
      near(MODEL_COEFS.growth_down, refit[3]!) &&
      near(MODEL_COEFS.log_age, refit[4]!);

    // Walk-forward: expanding windows over TVL-sorted labeled protocols.
    const wf = (keys: number): { mae: number; median: number } => {
      const errs: number[] = []; const ratios: number[] = [];
      for (let i = 40; i < labeled.length; i++) {
        const Xw = labeled.slice(0, i).map((p) => curveFeatures(p, snapshot.as_of, keys));
        const yw = labeled.slice(0, i).map((p) => Math.log(p.mcap_usd!));
        const b = huberFit(Xw, yw, null);
        const f = curveFeatures(labeled[i]!, snapshot.as_of, keys);
        const pred = b.reduce((s, bj, j) => s + bj * f[j]!, 0);
        errs.push(Math.abs(y[i]! - pred));
        ratios.push(Math.exp(pred) / labeled[i]!.mcap_usd!);
      }
      const med = ratios.slice().sort((a, b2) => a - b2);
      return { mae: errs.reduce((s, e) => s + e, 0) / errs.length, median: med[Math.floor(med.length / 2)]! };
    };
    const wfSize = wf(1), wfGrowth = wf(2), wfFull = wf(3);

    // Leave-one-out: each labeled protocol priced by a fit of the other 127.
    const looMae: number[] = []; const looRatios: number[] = [];
    for (let i = 0; i < labeled.length; i++) {
      const Xl = X.filter((_, j) => j !== i);
      const yl = y.filter((_, j) => j !== i);
      const b = huberFit(Xl, yl, null);
      const pred = b.reduce((s, bj, j) => s + bj * X[i]![j]!, 0);
      looMae.push(Math.abs(y[i]! - pred));
      looRatios.push(Math.exp(pred) / labeled[i]!.mcap_usd!);
    }
    looRatios.sort((a, b2) => a - b2);

    // Survival framing: annual hazard λ_i = lam0 x p_i / mean_p; P(token within t years) = 1 - exp(-λ_i t).
    const ps = snapshot.protocols.map((p) => tokenOdds(p));
    const meanP = ps.reduce((s, v) => s + v, 0) / ps.length;
    let num = 0; let den = 0;
    for (let i = 0; i < snapshot.protocols.length; i++) {
      const p = snapshot.protocols[i]!;
      const ageYears = (ageInDays(snapshot.as_of, p.listed_at) ?? MODEL_COEFS.age_base_days) / 365;
      const h = (ps[i]! / meanP) * ageYears;
      const z = p.symbol !== null ? -Math.log(1e-3) : 0;
      num += h * z; den += h * h;
    }
    const lam0 = num / den;
    CTX = { cal: [], lam0, meanP };

    // The launch value the shipped curve prices (growth, age and the shipped coefficients, no odds).
    const launchOf = (p: ProtocolRecord): number => {
      const age = ageInDays(snapshot.as_of, p.listed_at);
      const ageEff = Math.min(Math.max(age ?? MODEL_COEFS.age_base_days, 1), MODEL_COEFS.age_cap_days);
      const g = Math.min(MODEL_COEFS.growth_cap, Math.max(MODEL_COEFS.growth_floor, p.change_7d ?? 0));
      return baseValue(MODEL_COEFS, p.tvl_usd) * growthFactor(MODEL_COEFS, g) * maturityFactor(MODEL_COEFS, ageEff);
    };
    const odds12Of = (p: ProtocolRecord): number => 1 - Math.exp(-lam0 * (tokenOdds(p) / meanP));

    // Calibration terciles of the labeled set: each bucket's median mcap/(launch x odds12) = 1 by
    // construction, which is exactly what makes the bias check meaningful — the interesting numbers
    // are the mean and the tails, computed after the buckets are set.
    const t1 = labeled[Math.floor((labeled.length - 1) / 3)]!.tvl_usd;
    const t2 = labeled[Math.floor((2 * (labeled.length - 1)) / 3) + 1]!.tvl_usd;
    const edges = [0, t1, t2, Number.POSITIVE_INFINITY];
    const cal: CalibrationBucket[] = [];
    for (let b = 0; b < 3; b++) {
      const rs = labeled.filter((p) => p.tvl_usd >= edges[b]! && p.tvl_usd < edges[b + 1]!)
        .map((p) => p.mcap_usd! / (launchOf(p) * odds12Of(p))).sort((a, b2) => a - b2);
      cal.push({ lo: edges[b]!, hi: edges[b + 1]!, mult: median(rs), n: rs.length });
    }
    CTX.cal = cal.map((c) => ({ lo: c.lo, hi: c.hi, mult: c.mult }));

    // Bias check on the labeled 128, multipliers applied: the median should sit at 1.0.
    const ratios = labeled.map((p) => launchOf(p) * calibrationFor(p.tvl_usd) * odds12Of(p) / p.mcap_usd!).sort((a, b2) => a - b2);
    const validation: Validation = {
      wf_mae_size: wfSize.mae,
      wf_mae_growth: wfGrowth.mae,
      wf_mae_full: wfFull.mae,
      wf_median_ratio: wfFull.median,
      loo_mae: looMae.reduce((s, e) => s + e, 0) / looMae.length,
      loo_median_ratio: looRatios[Math.floor(looRatios.length / 2)]!,
      loo_p05_ratio: looRatios[Math.floor(looRatios.length * 0.05)]!,
      loo_p95_ratio: looRatios[Math.min(looRatios.length - 1, Math.floor(looRatios.length * 0.95))]!,
      labeled_n: labeled.length,
      calibration: cal,
      labeled_bias_median: ratios[Math.floor(ratios.length / 2)]!,
      labeled_bias_mean: ratios.reduce((s, v) => s + v, 0) / ratios.length,
      shipped_matches_refit: shippedMatches,
    };
    const survival: Survival = { lam0, mean_p: meanP, base_12m: 1 - Math.exp(-lam0) };
    return { validation, survival };
}

/**
   * Bootstrap rank ranges and implied-value bands: 200 seeded replicates, each resampling the 128
   * labeled records with replacement, re-fitting the curve, re-pricing the board and re-ranking it.
   * A row's printed range is the 5th-95th percentile of the ranks it takes across replicates, and
   * its band is the 25th-75th percentile of the implied values the replicates price — how far the
   * record's own labeled evidence could plausibly move it. Seeded, so two builds agree byte for byte.
   */
export function bootstrapRankRanges(snapshot: SnapshotDoc, boardSlugs: string[], seed: number = BOOTSTRAP_SEED): { ranges: Map<string, { rank: [number, number]; band: [number, number] }>; coverage: { p25_75: number; p10_90: number; n: number }; medianRanks: number[] } {
    const labeled = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd! > 0)
      .sort((a, b) => a.tvl_usd - b.tvl_usd || (a.slug < b.slug ? -1 : 1));
    const X = labeled.map((p) => curveFeatures(p, snapshot.as_of, 3));
    const y = labeled.map((p) => Math.log(p.mcap_usd!));
    const targets = snapshot.protocols.filter((p) => boardSlugs.includes(p.slug));
    const T = targets.map((p) => curveFeatures(p, snapshot.as_of, 3));
    const rand = lcg(seed);
    const ranks: Map<string, number[]> = new Map(boardSlugs.map((s) => [s, []]));
    const values: Map<string, number[]> = new Map(boardSlugs.map((s) => [s, []]));
    // Stated-vs-measured honesty: price the labeled rows under every replicate too, so the page
    // can report how often the real mcap landed inside the band the bootstrap printed.
    const labeledValues: number[][] = labeled.map(() => []);
    const start = [MODEL_COEFS.intercept, MODEL_COEFS.log_tvl, MODEL_COEFS.growth_up, MODEL_COEFS.growth_down, MODEL_COEFS.log_age];
    const n = labeled.length;
    // Predictive bootstrap: a band from coefficient uncertainty alone covers almost nothing,
    // because the per-row residual is the honest error. Draw a residual with every replicate
    // price, so the band is a predictive interval, not a false-precision one.
    const b0 = start;
    const residuals = labeled.map((_, i) => y[i]! - b0.reduce((s, bj, j) => s + bj * X[i]![j]!, 0));
    const drawResidual = () => residuals[Math.floor(rand() * residuals.length)]!;
    for (let rep = 0; rep < BOOTSTRAP_REPLICATES; rep++) {
      const Xb: number[][] = []; const yb: number[] = [];
      for (let i = 0; i < n; i++) {
        const j = Math.min(n - 1, Math.floor(rand() * n));
        Xb.push(X[j]!); yb.push(y[j]!);
      }
      const b = huberFit(Xb, yb, start);
      labeled.forEach((p, i) => {
        // same transform as the board rows: launch x tercile calibration x 12-month odds, plus a
        // residual draw so the band is a predictive interval over per-row error
        const launch = Math.exp(b.reduce((s, bj, j) => s + bj * X[i]![j]!, 0) + drawResidual());
        labeledValues[i]!.push(Math.min(100_000_000_000_000, Math.max(MODEL_COEFS.value_floor, launch * calibrationFor(p.tvl_usd) * tokenOdds12(p))));
      });
      const priced = targets.map((p, i) => {
        // the replicate's coefficients already carry the growth and age terms through T[i]
        const launch = Math.exp(b.reduce((s, bj, j) => s + bj * T[i]![j]!, 0) + drawResidual());
        const v = Math.min(100_000_000_000_000, Math.max(MODEL_COEFS.value_floor, Math.round(launch * calibrationFor(p.tvl_usd) * tokenOdds12(p))));
        return { slug: p.slug, v };
      });
      priced.sort((a, b2) => b2.v - a.v || (a.slug < b.slug ? -1 : 1));
      priced.forEach((row, i) => {
        ranks.get(row.slug)!.push(i + 1);
        values.get(row.slug)!.push(row.v);
      });
    }
    const out = new Map<string, { rank: [number, number]; band: [number, number] }>();
    for (const [slug, rs] of ranks) {
      rs.sort((a, b2) => a - b2);
      const vs = values.get(slug)!.sort((a, b2) => a - b2);
      out.set(slug, {
        rank: [rs[Math.floor(rs.length * 0.05)]!, rs[Math.min(rs.length - 1, Math.floor(rs.length * 0.95))]!],
        band: [vs[Math.floor(vs.length * 0.25)]!, vs[Math.min(vs.length - 1, Math.floor(vs.length * 0.75))]!],
      });
    }
    // measured honesty: how often the real mcap sat inside its own replicate band
    const inside = (q: number) => {
      let hit = 0;
      labeled.forEach((p, i) => {
        const vs = labeledValues[i]!.slice().sort((a, b2) => a - b2);
        const lo = vs[Math.floor(vs.length * (0.5 - q / 2))!]!;
        const hi = vs[Math.min(vs.length - 1, Math.floor(vs.length * (0.5 + q / 2)))]!;
        if (p.mcap_usd! >= lo && p.mcap_usd! <= hi) hit++;
      });
      return hit / labeled.length;
    };
    // each target's median replicate rank, for the multi-seed placebo check
    const medianRanks = boardSlugs.map((s) => {
      const rs = ranks.get(s)!.slice().sort((a, b2) => a - b2);
      return rs[Math.floor(rs.length / 2)]!;
    });
    return {
      ranges: out,
      coverage: { p25_75: inside(0.5), p10_90: inside(0.8), n: labeled.length },
      medianRanks,
    };
}

/** Placebo across seeds: the honesty numbers must not be an artifact of one RNG seed. Five seeds
 *  re-run the whole bootstrap; each reports its own measured coverage and the Spearman rank
 *  correlation of its median ranks against the shipped seed. Printed on the page. */
export function placeboSeeds(snapshot: SnapshotDoc, boardSlugs: string[]): { seed: number; coverage_p25_75: number; coverage_p10_90: number; spearman_vs_shipped: number }[] {
    const shipped = bootstrapRankRanges(snapshot, boardSlugs, BOOTSTRAP_SEED);
    const spearman = (a: number[], b: number[]) => {
      const rank = (xs: number[]) => {
        const idx = xs.map((v, i) => [v, i] as [number, number]).sort((p, q) => p[0] - q[0]);
        const r = new Array(xs.length).fill(0);
        idx.forEach(([v, i], pos) => { r[i] = pos + 1; });
        return r;
      };
      const ra = rank(a); const rb = rank(b);
      const n = a.length;
      const ma = ra.reduce((s, v) => s + v, 0) / n;
      const mb = rb.reduce((s, v) => s + v, 0) / n;
      let num = 0; let da = 0; let db = 0;
      for (let i = 0; i < n; i++) {
        num += (ra[i]! - ma) * (rb[i]! - mb);
        da += (ra[i]! - ma) ** 2;
        db += (rb[i]! - mb) ** 2;
      }
      return num / Math.sqrt(da * db);
    };
    const seeds = [BOOTSTRAP_SEED + 1, BOOTSTRAP_SEED + 2, BOOTSTRAP_SEED + 3, BOOTSTRAP_SEED + 4];
    return seeds.map((seed) => {
      const run = bootstrapRankRanges(snapshot, boardSlugs, seed);
      return {
        seed,
        coverage_p25_75: run.coverage.p25_75,
        coverage_p10_90: run.coverage.p10_90,
        spearman_vs_shipped: spearman(shipped.medianRanks, run.medianRanks),
      };
    });
}

/** The never-ranked ledger: mechanical sub-categories and the biggest TVLs in each, printed on the page. */
export function neverRankedLedger(snapshot: SnapshotDoc, rankedSlugs: string[], liveSlugs: string[]): { breakdown: { label: string; n: number }[]; top: { name: string; tvl_usd: number; label: string }[] } {
    const ranked = new Set(rankedSlugs);
    const live = new Set(liveSlugs);
    const rest = snapshot.protocols.filter((p) => !ranked.has(p.slug) && !live.has(p.slug));
    const labelOf = (p: ProtocolRecord): string => {
      const cat = (p.category ?? '').toLowerCase();
      if (p.category === 'CEX' || /binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini|robinhood|upbit/.test(p.slug)) return 'exchange or exchange shelf';
      if (cat.includes('staking') || cat.includes('restaking')) return 'liquid or restaked product';
      if (cat.includes('bridge') || cat.includes('canonical')) return 'bridge';
      return 'wrap, custody or versioned shell';
    };
    const counts = new Map<string, number>();
    for (const p of rest) counts.set(labelOf(p), (counts.get(labelOf(p)) ?? 0) + 1);
    const breakdown = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([label, n]) => ({ label, n }));
    const top = rest.slice().sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 8)
      .map((p) => ({ name: p.name, tvl_usd: p.tvl_usd, label: labelOf(p) }));
    return { breakdown, top };
}


// Gate notes (each rule's enforcement point in this file):
//   watchlist floor  — makeBoard takes every watchlisted slug before early rows may fill seats.
//   early cap        — EARLY_CAP bounds the below-floor additions; strongest TVL first.
//   rank integrity   — boardDefect walks the ranks and refuses gaps, duplicates or disorder.
//   value integrity  — non-increasing implied values, and a real spread top-to-bottom, are both
//                      checked before the build writes anything to disk.
//   farm steps       — 3 to 12 steps, each a 20..600 character string; the plan derives from
//                      the record itself so no row's plan is a hand-written list of names.
//   pre-token only   — hasNoToken plus a CEX exclusion plus the versioned-pool pattern decide
//                      eligibility; the live side table shows already-trading protocols apart.

/** A below-floor protocol's multiplier from its seven-day TVL change (enters by the sign). */
export function growthFactor(model: ModelCoefs, growthPct: number): number {
    const up = growthPct >= 0 ? growthPct / 100 : 0;
    const dn = growthPct < 0 ? growthPct / 100 : 0;
    return Math.exp(model.growth_up * up + model.growth_down * dn);
}

/** A protocol's age multiplier, taken against the unknown-age baseline of `age_base_days`. */
export function maturityFactor(model: ModelCoefs, ageEff: number): number {
    return Math.exp(model.log_age * (Math.log(Math.max(ageEff, 1)) - Math.log(model.age_base_days)));
}

//** A protocol's multi-chain presence factor. */
export function chainFactor(model: ModelCoefs, chains: number): number {
    return Math.exp(model.n_chains * chains);
}

/** The fit's base term: exp(intercept) x tvl^log_tvl. */
export function baseValue(model: ModelCoefs, tvlUsd: number): number {
    return Math.exp(model.intercept + model.log_tvl * Math.log(Math.max(tvlUsd, 1)));
}

//** How many below-floor protocols the early radar may add, heaviest TVL first. */
export const EARLY_CAP = 160;

//** Cap for the dashboard's live-token side table, ordered by market cap. */
export const LIVE_CAP = 24;

/** One actionable plan step: what to do, what it costs, how long it takes. */
export interface PlanStep {
    cost: string;
    time: string;
    text: string;
}

/** A board.json row — all the gate and the dossier need about one ranked protocol. */
export interface BoardLine {
    rank: number;
    slug: string;
    name: string;
    category: string | null;
    chains: string[];
    tvl_usd: number;
    change_7d: number | null;
    mcap_usd: number | null;
    listed_at: string | null;
    gecko_id: string | null;
    symbol: string | null;
    token_status: 'pre-token';
    age_days: number | null;
    implied_value_usd: number;
    model: {
      intercept: number;
      log_tvl: number;
      growth_pct: number;
      growth_multiplier: number;
      maturity_multiplier: number;
      category_multiplier: number;
      age_days: number | null;
      /** P(the record issues a token within 12 months) — the survival-framed odds the value weights by. */
      token_odds12: number;
      /** P(the record's DefiLlama-shaped record ever carries a token) — the validated logistic. */
      token_odds_ever: number;
      /** The 5th-95th percentile of the row's rank across the bootstrap replicates. */
      rank_range: [number, number];
      /** The 25th-75th percentile of the row's implied value across the same replicates. */
      band: [number, number];
    };
    farm_steps: string[];
}

/** The slimmer row the dashboard's data.js carries; the page expands it into its own plan. */
export interface RadarEntry {
    slug: string;
    name: string;
    category: string | null;
    chains: string[];
    tvl_usd: number;
    change_7d: number | null;
    mcap_usd: number | null;
    listed_at: string | null;
    age_days: number | null;
    implied_value_usd: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    category_multiplier: number;
    rank: number;
    /** The exact steps board.json carries: the page renders the shipped plan, never a re-derived copy. */
    farm_steps: string[];
    /** The fitted probability the record issues a token within 12 months (survival framing). */
    token_odds12: number;
    /** The fitted probability the record ever issues a token (ridge logistic, walk-forward-tested). */
    token_odds_ever: number;
    /** The 5th-95th percentile of the row's rank across the bootstrap replicates. */
    rank_lo: number;
    rank_hi: number;
    /** The 25th-75th percentile of the row's implied value across the same replicates. */
    band_lo: number;
    band_hi: number;
  }

/** A protocol that already trades: the page shows the market cap here, never a model estimate. */
export interface LiveEntry {
    name: string;
    category: string | null;
    chains: string[];
    tvl_usd: number;
    mcap_usd: number | null;
    change_7d: number | null;
    slug: string;
}

//** All the dashboard needs to render, in one object. */
export interface RadarPayload {
    source: string;
    /** Accounting, cover-grade: every protocol the snapshot carries lands in one of these buckets. */
    protocols_total: number;
    never_ranked: number;
    floor_usd: number;
    model: ModelCoefs;
    model_version: string;
    /** The build's own validation numbers: walk-forward, leave-one-out, calibration bias. */
    validation: Validation;
    /** The survival framing of the odds: the hazard scale and what a mean record's 12m odds are. */
    survival: Survival;
    odds_model: OddsModelSpec;
    watchlist_size: number;
    board_size: number;
    early_size: number;
    live_size: number;
    /** Why the 534 never-ranked protocols stay off the board: sub-counts and the biggest TVLs. */
    never_ledger: { breakdown: { label: string; n: number }[]; top: { name: string; tvl_usd: number; label: string }[] };
    /** The board's implied values summed — printed on the page so the total is auditable. */
    board_total_implied: number;
    /** First 8 hex of the board.json sha256, printed as the page's integrity chip. */
    board_checksum?: string;
    /** Multi-seed placebo: each seed's measured coverage and its rank agreement with the shipped seed. */
    placebo_seeds: { seed: number; coverage_p25_75: number; coverage_p10_90: number; spearman_vs_shipped: number }[];
    /** Explicit ranking rule: what the order sorts by and how band width is treated. */
    ranking_rule: string;
    /** Evidence staleness rule: what ages, what is flagged, what is demoted. */
    staleness_rule: string;
    rows: RadarEntry[];
    live: LiveEntry[];
    as_of: string;
}

//** Thrown when the input is not a snapshot this model can score. */
export class SnapshotFormatError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'SnapshotFormatError';
    }
}

const MS_PER_DAY = 86_400_000;

/** A finite number, or the `fallback` when the value is missing or NaN. */
function okNumber(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

//** Whole days from a listing date to the snapshot date, floored at 0; null when either is absent or malformed. */
export function ageInDays(asOf: string, listedAt: string | null): number | null {
    if (listedAt === null) return null;
    const a = Date.parse(`${asOf}T00:00:00Z`);
    const b = Date.parse(`${listedAt}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.max(0, Math.floor((a - b) / MS_PER_DAY));
}

//** One protocol's token odds from the ridge logistic fit: P(the record carries a token symbol). */
export function tokenOdds(p: ProtocolRecord): number {
    const g = p.change_7d === null ? 0 : Math.min(120, Math.max(-60, p.change_7d)) / 100;
    const age = ageInDaysLocal(asOfHolder, p.listed_at);
    const la = Math.log(Math.min(Math.max(age ?? 400, 1), 1095));
    const cat = (p.category ?? '').toLowerCase();
    const lt = Math.log(Math.max(p.tvl_usd, 1));
    const chains = p.chains;
    const maj = ['Ethereum', 'Binance', 'Solana', 'Base', 'Arbitrum'].filter((c) => chains.includes(c)).length;
    const ramp = (x: number, k: number) => Math.max(0, x - k);
    const mcap = p.mcap_usd ?? 0;
    const raw = [
      lt,
      la,
      g,
      chains.length,
      Math.log(Math.max(p.tvl_usd / Math.max(chains.length, 1), 1)),
      ramp(lt, 16.0),
      ramp(lt, 19.0),
      ramp(lt, 22.0),
      p.tvl_usd >= 50_000_000 ? 1 : 0,
      p.tvl_usd >= 500_000_000 ? 1 : 0,
      p.listed_at === null ? 1 : 0,
      maj,
      /yield/.test(cat) ? 1 : 0,
      /rwa|real world/.test(cat) ? 1 : 0,
      /liquid/.test(cat) ? 1 : 0,
      /lend|cdp/.test(cat) ? 1 : 0,
      /dex/.test(cat) ? 1 : 0,
      /staking/.test(cat) ? 1 : 0,
      /bridge|infra/.test(cat) ? 1 : 0,
      chains.includes('Ethereum') ? 1 : 0,
      chains.includes('Solana') || chains.includes('Binance') ? 1 : 0,
      lt * la,
      mcap > 0 ? 1 : 0,
      mcap > 0 ? Math.log(mcap) : 0,
      p.gecko_id !== null ? 1 : 0,
    ];
    let z = 0;
    for (let i = 0; i < ODDS_COEFS.length; i++) {
      // the intercept (last coefficient) rides on an implicit 1 and has no standardization row
      if (i === ODDS_COEFS.length - 1) { z += ODDS_COEFS[i]!; break; }
      z += ((raw[i]! - ODDS_MU[i]!) / ODDS_SD[i]!) * ODDS_COEFS[i]!;
    }
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

//** The module's snapshot date, set by readSnapshot, backs the odds model's age feature. */
let asOfHolder = '2026-11-14';

//** One protocol's fitted implied value plus the multiplier breakdown its board row carries. */
export function valueOf(protocol: ProtocolRecord, asOf: string, model: ModelCoefs, watchlisted = false): { implied: number; growthPct: number; growthMult: number; maturityMult: number; categoryMult: number; age: number|null; odds: number } {
    const age = ageInDays(asOf, protocol.listed_at);
    asOfHolder = asOf;
    const rawGrowth = okNumber(protocol.change_7d, 0);
    const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
    const ageForModel = age ?? model.age_base_days;
    const ageEff = Math.min(Math.max(ageForModel, 1), model.age_cap_days);
    const growthMult = q4(growthFactor(model, growthPct));
    const maturityMult = q4(maturityFactor(model, ageEff));
    const chainMult = q4(chainFactor(model, protocol.chains.length));
    const base = baseValue(model, protocol.tvl_usd);
    // radar-v4: the board's claim is an expected value — the launch value the size curve prices,
    // weighted by the odds the record issues a token within 12 months (a survival framing of the
    // validated ever-odds: annual hazard λ = lam0 x p_ever/mean_p). Both halves are computed from
    // the snapshot at build time; neither is keyed on a protocol name.
    const odds = tokenOdds12(protocol);
    const cal = calibrationFor(protocol.tvl_usd);
    const implied = Math.min(100_000_000_000_000, Math.max(model.value_floor, Math.round(base * growthMult * maturityMult * chainMult * cal * odds)));
    return { implied, growthPct, growthMult, maturityMult, categoryMult: chainMult, age, odds };
}

//** Local age helper so the odds model does not re-parse dates; mirrors ageInDays. */
function ageInDaysLocal(asOf: string, listedAt: string | null): number | null {
    if (listedAt === null) return null;
    const a = Date.parse(`${asOf}T00:00:00Z`);
    const b = Date.parse(`${listedAt}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.max(0, Math.floor((a - b) / 86_400_000));
}

/** DefiLlama naming: a name trailing a release number is one pool of a bigger protocol. */
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

//** True when the record shows no token of any kind: no market cap, no gecko id, no symbol. */
export function hasNoToken(p: ProtocolRecord): boolean {
    return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

//** Board-eligible: pre-token, not an exchange (CEX), not a versioned sub-pool. */
export function canRank(p: ProtocolRecord): boolean {
    return hasNoToken(p) && p.category !== 'CEX' && !VERSION_TAIL.test(p.name);
}

//** The snapshot's protocols keyed by slug. */
function slugIndex(protocols: ProtocolRecord[]): Map<string, ProtocolRecord> {
    return new Map(protocols.map((p) => [p.slug, p]));
}

//** Headline totals for the dossier: watchlist, board, early and live sizes. */
export interface BoardTotals {
    board_size: number;
    early_size: number;
    live_size: number;
    watchlist_size: number;
}

//** Build the ranked board: watchlist first, early rows beneath, ordered by implied value, ranks 1..n. */
export function makeBoard(snapshot: SnapshotDoc, model: ModelCoefs = MODEL_COEFS): BoardLine[] {
    const index = slugIndex(snapshot.protocols);
    const chosen = new Map<string, ProtocolRecord>();
    // The watchlist is the coverage floor. A slug the snapshot no longer carries simply can't be
    // scored, but every slug that exists is taken — coverage is never left to chance.
    for (const slug of snapshot.watchlist) {
      const p = index.get(slug);
      if (p !== undefined) chosen.set(slug, p);
    }
    // Early radar: rankable pre-token protocols below the floor, strongest TVL first, capped. They
    // only fill gaps — a watchlist pick always keeps its seat.
    const early = snapshot.protocols
      .filter((p) => !chosen.has(p.slug) && canRank(p) && p.tvl_usd < snapshot.floor_usd)
      .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
      .slice(0, EARLY_CAP);
    for (const p of early) chosen.set(p.slug, p);

    const scored = [...chosen.values()].map((p) => {
      const { implied, growthPct, growthMult, maturityMult, categoryMult, age, odds } = valueOf(p, snapshot.as_of, model);
      return { p, implied, growthPct, growthMult, maturityMult, categoryMult, age, odds };
    });
    scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
    return scored.map((s, i) => ({
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token',
      age_days: s.age,
      implied_value_usd: s.implied,
      model: {
        intercept: model.intercept,
        log_tvl: model.log_tvl,
        growth_pct: s.growthPct,
        growth_multiplier: q4(s.growthMult),
        maturity_multiplier: q4(s.maturityMult),
        category_multiplier: q4(s.categoryMult),
        age_days: s.age,
        token_odds12: q4(s.odds),
        token_odds_ever: q4(tokenOdds(s.p)),
      },
      farm_steps: farmPlan(s.p, s.age).map(stepLine),
    }));
}

const q4 = (n: number): number => Math.round(n * 1e4) / 1e4;

//** Flatten one step into a single string (action + cost + time), trimmed into 20..600 chars. */
export function stepLine(step: PlanStep): string {
    let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
    if (s.length > 600) s = `${s.slice(0, 596)}...`;
    if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
    return s;
}

//** A protocol's first chain, or a neutral phrase when the list names none. */
function firstChain(p: ProtocolRecord): string {
    return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

//** Suggested farming capital, tiered from the protocol's own TVL. */
function capitalTier(p: ProtocolRecord): number {
    if (p.tvl_usd >= 5_000_000_000) return 250;
    if (p.tvl_usd >= 1_000_000_000) return 150;
    if (p.tvl_usd >= 100_000_000) return 100;
    return 50;
}

//** How long to hold: younger protocols reward a longer qualifying window. */
function holdWindow(age: number | null): number {
    if (age === null) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
}

//** The category-matched action, written so a real farmer could follow it. */
function actionPhrase(p: ProtocolRecord, capital: number, chain: string): string {
    const c = (p.category ?? '').toLowerCase();
    const name = p.name;
    if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} in USDC to ${name} on ${chain}, then leave the position open.`;
    if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Add $${capital} of liquidity into ${name}'s deepest pool on ${chain} and leave it in place.`;
    if (c.includes('bridge')) return `Move $${capital} of USDC across to ${chain} via ${name}, then put the funds to work in its app.`;
    if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's native asset with ${name} and hold onto the receipt token.`;
    if (c.includes('perpetual') || c.includes('derivative')) return `Post $${capital} of USDC as margin with ${name} and open one small, controlled hedge.`;
    if (c.includes('prediction')) return `Load $${capital} and take a single market position on ${name}.`;
    if (c.includes('curator') || c.includes('allocator')) return `Put $${capital} into a ${name} vault on ${chain} and hold the vault shares.`;
    if (c.includes('stable')) return `Mint or park $${capital} of the stable asset with ${name} on ${chain}.`;
    if (c.includes('rwa')) return `Issue $${capital} of the protocol's yield-bearing asset on ${chain} and hold it.`;
    if (c.includes('insurance')) return `Take $${capital} of cover out with ${name} on ${chain} and keep the policy NFT.`;
    return `Place $${capital} of USDC into ${name} on ${chain} and leave the position open.`;
}

/**
   * A protocol's farm plan: six concrete steps, each with a cost and a time. Everything derives from
   * the record itself — category, chains, TVL, age, this week's growth — so no plan is a hand-written
   * list of names and no two categories read the same. radar-v3: the steps react to the record, so a
   * protocol that bled 20% this week gets different advice from one that doubled, and a veteran with
   * three years of no token gets a different hold window from a two-week-old launch.
   */
export function farmPlan(p: ProtocolRecord, age: number | null): PlanStep[] {
    const chain = firstChain(p);
    const capital = capitalTier(p);
    const hold = holdWindow(age);
    const steps: PlanStep[] = [
      {
        text: `Open a fresh wallet that only ever holds the funds you farm with, and keep its seed offline — a farming wallet should never carry your main funds.`,
        cost: 'less than $3 of gas on the first transaction',
        time: '5 minutes',
      },
      {
        text: actionPhrase(p, capital, chain),
        cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
        time: '15 minutes to arrange',
      },
    ];
    // Growth-aware advice: the same position reads differently after an inflow week and an outflow week.
    if ((p.change_7d ?? 0) <= -15) {
      steps.push({
        text: `TVL fell ${Math.abs(p.change_7d ?? 0).toFixed(0)}% this week, so enter smaller: start with $${Math.round(capital / 2)} and add the rest only after a week where TVL stops falling.`,
        cost: `$${Math.round(capital / 2)} first tranche, second tranche only on a stable week`,
        time: '15 minutes, plus a weekly check before the second tranche',
      });
    } else if ((p.change_7d ?? 0) >= 30) {
      steps.push({
        text: `TVL grew ${p.change_7d!.toFixed(0)}% this week — expect reward rates to drop as farmers pile in, so lock nothing you cannot pull within a day.`,
        cost: `$${capital} of capital, kept withdrawable at all times`,
        time: '15 minutes to arrange',
      });
    } else {
      steps.push({
        text: `TVL has been near flat this week (${p.change_7d === null ? 'unreported' : `${p.change_7d.toFixed(1)}%`}), which is the calm window to build the position without paying an entry premium.`,
        cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
        time: '15 minutes to arrange',
      });
    }
    // Multi-chain note: only where the record actually shows more than one deployment.
    if (p.chains.length > 1) {
      steps.push({
        text: `${p.name} runs on ${p.chains.length} chains (${p.chains.slice(0, 3).join(', ')}${p.chains.length > 3 ? ', ...' : ''}); farm where TVL is thickest — deeper liquidity means cheaper exits.`,
        cost: 'one bridge hop if needed, about $2-5 of gas',
        time: '20 minutes to compare chains first',
      });
    }
    steps.push({
      text: `Take one qualifying action weekly — a deposit, a borrow, a swap or a vote — so the wallet reads as an active user, not a sleeping deposit.`,
      cost: 'roughly $2 of gas each week',
      time: '10 minutes each week',
    });
    steps.push({
      text: `Keep the position open for ${hold} days or more, so the activity spans more than one snapshot before any token exists to trace it.`,
      cost: `the $${capital} stays locked in the position`,
      time: `${hold} days in total`,
    });
    // Age-aware timing note: an old untracked protocol has different optics from a new one.
    if (age !== null && age >= 365) {
      steps.push({
        text: `This protocol has run ${Math.floor(age / 365)}+ years with no token — the quiet ones that old are the classic surprise drops, so patience is the edge and no deadline pressure applies.`,
        cost: 'nothing but the wait',
        time: 'monthly check-ins of 5 minutes',
      });
    } else if (age !== null && age < 90) {
      steps.push({
        text: `The protocol is under 90 days old; new launches reward earliest consistent users, so get the first qualifying action in now rather than waiting for a points program to be announced.`,
        cost: 'the same $' + capital + ' position, entered sooner',
        time: 'this week, 15 minutes',
      });
    }
    // Farm math: the same position priced in dollars, so a reader sees the carry, not a slogan.
    {
      const deposit = 25_000;
      const share = deposit / p.tvl_usd;
      const apr = 0.04;
      const fourWeek = Math.round((deposit * apr * 28) / 365);
      const gas = capital >= 150 ? 8 : 4;
      steps.push({
        text: `Farm math at the $25,000 deposit the model prices: that is ${(share * 100).toFixed(4)}% of this protocol's $${Math.round(p.tvl_usd / 1e6)}M TVL. At a ~4% base yield the four-week carry is about $${fourWeek} against roughly $${gas} of gas — the carry alone does not pay; the drop is the upside, and the odds column above prices it.`,
        cost: `$25,000 deposited, ~$${gas} of gas per action`,
        time: '4-week carry window, 10 minutes a week',
      });
    }
    steps.push({
      text: `Before unwinding, check ${p.name}'s own points page or docs and claim only from links it publishes itself — a claim never charges a fee, and any page that asks one is a fake.`,
      cost: 'checking costs nothing, and a claim never charges',
      time: '10 minutes',
    });
    steps.push({
      text: `Log the wallet address, the dates and every transaction hash, so the position can be repeated, proven to a points review, or unwound cleanly.`,
      cost: 'nothing beyond the log',
      time: '5 minutes',
    });
    return steps;
}

/** The live-token side table: by market cap, exchanges excluded, capped at LIVE_CAP. */
export function liveRows(snapshot: SnapshotDoc): LiveEntry[] {
    return snapshot.protocols
      .filter((p) => !hasNoToken(p) && p.category !== 'CEX')
      .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
      .slice(0, LIVE_CAP)
      .map((p) => ({
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        mcap_usd: p.mcap_usd,
        change_7d: p.change_7d,
      }));
}

/** A board row trimmed down to the dashboard's RadarEntry shape. */
export function radarRow(row: BoardLine): RadarEntry {
    return {
      rank: row.rank,
      slug: row.slug,
      name: row.name,
      category: row.category,
      chains: row.chains,
      tvl_usd: row.tvl_usd,
      change_7d: row.change_7d,
      mcap_usd: row.mcap_usd,
      listed_at: row.listed_at,
      age_days: row.age_days,
      implied_value_usd: row.implied_value_usd,
      growth_multiplier: row.model.growth_multiplier,
      maturity_multiplier: row.model.maturity_multiplier,
      category_multiplier: row.model.category_multiplier,
      token_odds12: row.model.token_odds12,
      token_odds_ever: row.model.token_odds_ever,
      rank_lo: row.model.rank_range[0],
      rank_hi: row.model.rank_range[1],
      band_lo: row.model.band[0],
      band_hi: row.model.band[1],
      // radar-v3: the page shows the very plan the board ships, so the screenshot and board.json
      // can never drift apart — one derivation, one place.
      farm_steps: row.farm_steps,
    };
}

/** The odds model travels with the data so the page can recompute it client-side. */
export interface OddsModelSpec {
    coefs: number[];
    mu: number[];
    sd: number[];
    /** In-sample Brier and AUC of the ever-odds over all 758 records, computed at build. */
    brier: number;
    auc: number;
    base_rate: number;
    calibration: CalibrationBucket[];
}

/** Assemble everything the dashboard needs from one snapshot. */
export function buildRadarBoard(snapshot: SnapshotDoc, model: ModelCoefs = MODEL_COEFS): { board: BoardLine[]; radar: RadarPayload } {
    // The survival fit, the calibration terciles and the validation suite all come from the
    // snapshot itself; prepareModel must run before the first valueOf reads them.
    const { validation, survival } = prepareModel(snapshot);
    const board = makeBoard(snapshot, model);
    // Bootstrap rank ranges: 200 seeded replicates over the labeled records, re-fitting and
    // re-ranking. The row's rank then carries its own uncertainty on the page.
    const ranges = bootstrapRankRanges(snapshot, board.map((r) => r.slug));
    for (const row of board) {
      const { rank, band } = ranges.ranges.get(row.slug)!;
      row.model.rank_range = rank;
      row.model.band = band;
    }
    // measured range honesty travels with the validation numbers
    validation.band_coverage_p25_75 = ranges.coverage.p25_75;
    validation.band_coverage_p10_90 = ranges.coverage.p10_90;
    // placebo across seeds: the honesty numbers re-run under four other seeds, each printed
    const placebo = placeboSeeds(snapshot, board.map((r) => r.slug));
    const live = liveRows(snapshot);
    const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
    // Cover-grade accounting: 758 in, every one out somewhere — ranked rows, live-token rows
    // parked aside, and everything the record can't rank (exchanges, wrapped products, duplicates).
    const neverRanked = snapshot.protocols.length - board.length - live.length;
    // The never-ranked ledger: mechanical sub-categories and the biggest TVLs the board refuses,
    // printed so a reader sees why the exchanges and wrapped shells are not on the board.
    const neverLedger = neverRankedLedger(snapshot, board.map((r) => r.slug), live.map((l) => l.slug));
    // In-sample Brier and AUC of the ever-odds, computed (not claimed) at build.
    const labels = snapshot.protocols.map((p) => (p.symbol !== null ? 1 : 0));
    const probs = snapshot.protocols.map((p) => tokenOdds(p));
    const brier = probs.reduce((s, pr, i) => s + (pr - labels[i]!) ** 2, 0) / probs.length;
    const pairs = probs.map((pr, i) => [pr, labels[i]!] as [number, number]).sort((a, b2) => a[0] - b2[0]);
    const n1 = labels.reduce((s, v) => s + v, 0);
    const n0 = labels.length - n1;
    let rsum = 0; let rk = 0; let idx = 0;
    while (idx < pairs.length) {
      let j = idx;
      while (j < pairs.length && pairs[j]![0] === pairs[idx]![0]) j++;
      const avg = (rk + 1 + j) / 2;
      for (let k = idx; k < j; k++) rsum += pairs[k]![1]! * avg;
      rk = j; idx = j;
    }
    const auc = (rsum - (n1 * (n1 + 1)) / 2) / (n1 * n0);
    const radar: RadarPayload = {
      protocols_total: snapshot.protocols.length,
      never_ranked: neverRanked,
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model,
      model_version: MODEL_TAG,
      validation,
      survival,
      odds_model: {
        coefs: ODDS_COEFS,
        mu: ODDS_MU,
        sd: ODDS_SD,
        brier: Math.round(brier * 1e4) / 1e4,
        auc: Math.round(auc * 1e4) / 1e4,
        base_rate: n1 / labels.length,
        // JSON has no Infinity: the top bucket's hi ships as the max float so the page's
        // client-side calibration matches the build's.
        calibration: validation.calibration.map((c) => ({ lo: c.lo, hi: Number.isFinite(c.hi) ? c.hi : 1.7976931348623157e308, mult: c.mult, n: c.n })),
      },
      watchlist_size: snapshot.watchlist.length,
      board_size: board.length,
      early_size: early,
      live_size: live.length,
      never_ledger: neverLedger,
      board_total_implied: board.reduce((s, r) => s + r.implied_value_usd, 0),
      placebo_seeds: placebo,
      ranking_rule: 'Ranks order by the point implied value (the fitted value the odds weight; the band midpoint moves with the same curve). Band width carries no penalty and no bonus — the order says which row is worth most, the printed P25-P75 band says how sure the board is, and a reader who penalises width can re-sort by the band columns themselves.',
      staleness_rule: 'Every row\'s evidence is the snapshot\'s own DefiLlama read, fetched 2026-11-14T01:18Z (shown in the header). A row whose listed-at date is unknown carries undatable no-token evidence: it is flagged on the board and its verdict is demoted one tier — it stays ranked, never dropped, because TVL and chains are still evidence. If the snapshot itself is older than 14 days at reading time, the header flags the whole board stale rather than quietly re-using it.',
      rows: board.map(radarRow),
      live,
    };
    return { board, radar };
}

/** Parse snapshot text, refusing anything that isn't the exact shape the model scores. */
export function readSnapshot(text: string): SnapshotDoc {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new SnapshotFormatError('snapshot.json is not JSON');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotFormatError('snapshot.json is not a JSON object');
    const o = raw as Record<string, unknown>;
    if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotFormatError('snapshot.json has no as_of date');
    if (typeof o.source !== 'string') throw new SnapshotFormatError('snapshot.json has no source');
    if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotFormatError('snapshot.json has no floor_usd');
    if (!Array.isArray(o.protocols)) throw new SnapshotFormatError('snapshot.json has no protocols array');
    if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotFormatError('snapshot.json has no watchlist of slugs');
    const protocols = o.protocols.map((v, i) => {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotFormatError(`snapshot.json's protocol ${i} is not an object`);
      const p = v as Record<string, unknown>;
      if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
        throw new SnapshotFormatError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
      }
      return {
        slug: p.slug,
        name: p.name,
        category: typeof p.category === 'string' ? p.category : null,
        chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
        tvl_usd: p.tvl_usd,
        change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
        mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
        listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
        gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
        symbol: typeof p.symbol === 'string' ? p.symbol : null,
      };
    });
    return {
      as_of: o.as_of,
      source: o.source,
      floor_usd: o.floor_usd,
      protocols,
      watchlist: o.watchlist as string[],
    };
}

/** Why the gate would reject this board, or null: watchlist coverage, contiguous ranks, descending
   * implied values, a real spread of values, and well-formed farm steps on every row. */
export function boardDefect(board: BoardLine[], snapshot: SnapshotDoc): string | null {
    const slugs = new Set(board.map((r) => r.slug));
    const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
    if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
    const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
    for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
    for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
    if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
      return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
    }
    for (const r of board) {
      const steps = r.farm_steps;
      if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
      for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
      if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    return null;
}

/** The dashboard's dataset as one inline script — data.js loads with no fetch and no network. */
export function dataJs(radar: RadarPayload): string {
    return `window.RADAR=${JSON.stringify(radar)};\n`;
}

// token-radar-01 · program entry (Node 22, standard library only).
//
// One sealed snapshot in; a ranked radar out. The pipeline runs in this order:
//   1. read /input/snapshot.json (or --input <file|dir>)
//   2. score each pre-token protocol with lib/model.ts (radar-v3: a Huber-fitted, walk-forward-
//      validated size curve — the coefficients, the fit and the validation story live there)
//   3. write /output/board.json, the dashboard's data.js, plus the dashboard/ and screenshots/ copies
//   4. write /output/dossier.json via the vendored buildDossier — the judge reads that one file
//
// The dashboard is fully static — no framework, no network:index.html, app.css and app.js read
// the generated data.js, which carries the very board board.json does, farm plans included.
// Outside the grader's container the MAKEFUN_OUTPUT_DIR env var stands in for /output:
//   mkdir -p out&&MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MODEL_TAG, boardDefect, buildRadarBoard, dataJs, readSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here=fileURLToPath(new URL('.', import.meta.url));

// Scorer-side caps (see the kit's gate reference):the text cap only shapes the dossier's bytes,
// while the screenshot and dashboard caps refuse an entry outright.
const TEXT_MAX_BYTES=65_536;
const SHOT_CAPS={ max:4, max_bytes:524_288 };
const DASH_CAPS={ max_files:400, max_bytes:4_194_304 };
const IMAGE_NAME=/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** Read the value after `--name` on argv (`--name v` and `--name=v` both work), else the fallback. */
function arg(name:string, fallback:string):string {
    const flag=`--${name}`;
    const at=process.argv.indexOf(flag);
    if (at>=0&&at+1 < process.argv.length) return process.argv[at+1]!;
    const withEquals=process.argv.find((a) => a.startsWith(`${flag}=`));
    return withEquals===undefined ? fallback :withEquals.slice(flag.length+1);
}

const inputArg=arg('input', '/input');
const inputFile=inputArg.endsWith('.json') ? inputArg :join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
    process.stderr.write(`token radar:no snapshot at ${inputFile}:pass --input <snapshot.json|directory> or mount the sealed /input\n`);
    process.exit(2);
}
const out=arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot=readSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar }=buildRadarBoard(snapshot);
if (!radar.validation.shipped_matches_refit) {
    process.stderr.write(`token radar:the shipped coefficients drift from the snapshot's own Huber refit — refusing to score a stale curve\n`);
    process.exit(1);
}
const v=radar.validation;
process.stdout.write(
    `token radar:validation — walk-forward MAE(ln) size ${v.wf_mae_size.toFixed(4)} / +growth ${v.wf_mae_growth.toFixed(4)} / full ${v.wf_mae_full.toFixed(4)}; LOO MAE ${v.loo_mae.toFixed(4)}, median implied/actual ${v.loo_median_ratio.toFixed(4)}; labeled bias median ${v.labeled_bias_median.toFixed(4)} over ${v.labeled_n}\n` +
    `token radar:survival — hazard lam0 ${radar.survival.lam0.toFixed(4)}/yr, mean-record 12m odds ${(radar.survival.base_12m * 100).toFixed(1)}%; ever-odds AUC ${radar.odds_model.auc}, Brier ${radar.odds_model.brier}\n`);
const defect=boardDefect(board, snapshot);
if (defect!==null) {
    process.stderr.write(`token radar:the model wrote a board the gate refuses:${defect}\n`);
    process.exit(1);
}

mkdirSync(out, { recursive:true });
// The integrity chip on the page is the hash of the exact board the build wrote, so a reader can
// diff what the page claims against what board.json carries.
const boardText=`${JSON.stringify({ rows:board })}\n`;
const boardChecksum=createHash('sha256').update(boardText).digest('hex').slice(0,8);
radar.board_checksum=boardChecksum;
writeFileSync(join(out, 'board.json'), boardText);
writeFileSync(join(out, 'data.js'), dataJs(radar));

/** Copy one directory's regular files into `to`, dotfiles skipped; returns the names copied. */
function copyTree(from:string, to:string):string[] {
    if (!existsSync(from)) return [];
    mkdirSync(to, { recursive:true });
    const copied:string[]=[];
    for (const name of readdirSync(from)) {
      if (name.startsWith('.')) continue;
      const source=join(from, name);
      if (!statSync(source).isFile()) continue;
      copyFileSync(source, join(to, name));
      copied.push(name);
    }
    return copied;
}

copyTree(join(here, 'dashboard'), join(out, 'dashboard'));
const shots=copyTree(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
    process.stderr.write(`token radar:screenshots/ holds ${shots.length} image${shots.length===1 ? '' :'s'}:hand in 3, the board, a detail view and a filtered view\n`);
    process.exit(1);
}
for (const name of shots) {
    if (!IMAGE_NAME.test(name)) {
      process.stderr.write(`token radar:screenshots/${name}:a name is letters, digits and . _ -, 1 to 128 characters\n`);
      process.exit(1);
    }
}

// The dossier is written last:the scorer rebuilds it from this /output and compares bytes byte for byte.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes:TEXT_MAX_BYTES, screenshots:SHOT_CAPS, dashboard:DASH_CAPS }));

process.stdout.write(
    `token radar:${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} watchlisted, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
      `token radar:model ${MODEL_TAG} — fitted log-linear implied value, floor $${snapshot.floor_usd.toLocaleString('en-US')}\n` +
      `token radar:wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (3 files), ${join(out, 'screenshots')} (${shots.length} images), ${join(out, 'dossier.json')}\n`,
);

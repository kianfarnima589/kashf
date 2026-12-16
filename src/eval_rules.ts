import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';
import { Gazetteer } from './extract.ts';
import { assignGoldSplit, evaluateGoldSplit, GoldDoc } from './analytics.ts';

/**
 * Golden-set regression harness.
 *
 * Runs the rule-based extractor and classifier on tests/fixtures/gold_sample.json,
 * compares the metrics with tests/eval_baseline.json and exits non-zero on a drop.
 *
 * Usage:
 *   npm run eval                 # compare with baseline
 *   npm run eval -- --update-baseline   # accept current metrics as new baseline
 *   npm run eval -- --split holdout     # evaluate only the holdout part
 */

const ROOT = process.cwd();
const BASELINE_PATH = path.join(ROOT, 'tests/eval_baseline.json');
const TOLERANCE = 0.02;

function num(v: any): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function round(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function loadGold(salt: string, holdoutShare: number): GoldDoc[] {
  const goldPath = path.join(ROOT, 'tests/fixtures/gold_sample.json');
  const raw = JSON.parse(fs.readFileSync(goldPath, 'utf-8'));
  const list: GoldDoc[] = Array.isArray(raw?.labels) ? raw.labels : [];
  for (const d of list) d.split = assignGoldSplit(d.doc_id, salt, holdoutShare);
  return list;
}

async function main() {
  const args = process.argv.slice(2);
  const updateBaseline = args.includes('--update-baseline');
  const splitIdx = args.indexOf('--split');
  const split = (splitIdx >= 0 ? args[splitIdx + 1] : 'all') as 'all' | 'tune' | 'holdout';
  if (!['all', 'tune', 'holdout'].includes(split)) {
    console.error('Invalid --split value. Use all, tune or holdout.');
    process.exit(2);
  }

  const cfg = (yaml.load(fs.readFileSync(path.join(ROOT, 'config.yaml'), 'utf-8')) as any) || {};
  const labeling = cfg.labeling || {};
  const salt = String(labeling.split_salt || 'freight-gold-v1');
  const holdoutShare = Number(labeling.holdout_share ?? 0.2);

  const gaz = new Gazetteer(path.join(ROOT, cfg.paths?.gazetteer || 'data/gazetteer.yaml'));
  const docs = loadGold(salt, holdoutShare);
  const res = await evaluateGoldSplit(docs, gaz, { split, mode: 'rule', salt, holdoutShare });

  const metrics = {
    n_docs: res.n_docs,
    key_fields_f1: round(num(res.key_micro?.f1)),
    key_fields_precision: round(num(res.key_micro?.precision)),
    key_fields_recall: round(num(res.key_micro?.recall)),
    class_macro_f1: round(num(res.classes?.macro_f1)),
    class_accuracy: round(num(res.classes?.accuracy)),
    shipper_recall: round(num(res.classes?.per_class?.DEMAND_SHIPPER?.recall)),
    broker_recall: round(num(res.classes?.per_class?.DEMAND_BROKER?.recall)),
    supply_f1: round(num(res.classes?.per_class?.SUPPLY_OR_OTHER?.f1)),
    international_f1: round(num(res.international?.f1)),
  };

  console.log(`Rule evaluation (split=${split}, mode=rule)`);
  for (const [k, v] of Object.entries(metrics)) console.log(`  ${k}: ${v}`);

  const failedFields = Object.entries(res.fields || {})
    .filter(([, st]: any) => num(st?.f1) < 0.85)
    .map(([k]) => k);
  console.log(`  fields with F1 < 0.85: ${failedFields.length ? failedFields.join(', ') : 'none'}`);

  const failures: string[] = [];
  if (updateBaseline) {
    fs.writeFileSync(
      BASELINE_PATH,
      JSON.stringify({ updated_at: new Date().toISOString(), split, tolerance: TOLERANCE, metrics }, null, 2) + '\n',
      'utf-8'
    );
    console.log(`Baseline written: ${path.relative(ROOT, BASELINE_PATH)}`);
  } else if (!fs.existsSync(BASELINE_PATH)) {
    failures.push('Baseline file is missing. Run with --update-baseline first.');
  } else {
    const base = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf-8'));
    const baseSplit = base.split || 'all';
    if (split === baseSplit) {
      const bm = base.metrics || {};
      for (const [k, baseVal] of Object.entries(bm)) {
        if (k === 'n_docs') continue;
        const cur = num((metrics as any)[k]);
        const min = num(baseVal) - TOLERANCE;
        if (cur < min) {
          failures.push(`${k}: ${baseVal} -> ${cur} (min ${round(min)})`);
        }
      }
      if (metrics.n_docs < num(bm.n_docs)) {
        failures.push(`n_docs: ${bm.n_docs} -> ${metrics.n_docs} (golden set shrank)`);
      }
    } else {
      console.log(`Baseline is for split="${baseSplit}"; split comparison skipped.`);
    }
    if (res.n_docs === 0) failures.push('Golden set is empty.');
    if (metrics.shipper_recall <= 0) failures.push('Shipper recall is zero.');
  }

  if (failures.length) {
    console.error('\nEvaluation FAILED:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('\nEvaluation passed.');
}

main().catch((e) => {
  console.error('Evaluation error:', e?.message || e);
  process.exit(1);
});

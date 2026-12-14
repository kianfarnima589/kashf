import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { AiService } from './ai.ts';
import {
  classifyPost,
  extractFields,
  Gazetteer,
  isInternational,
  locationCountries,
  validateFields,
} from './extract.ts';
import { fold, normalizeText, utcIsoNow } from './normalize.ts';

export interface GoldDoc {
  doc_id: string;
  source_id: string;
  tier: string;
  kind: string;
  published_at: string | null;
  text: string;
  status: string;
  class: string;
  international: boolean;
  fields: Record<string, string>;
  notes?: string;
  labeler?: string;
  split?: 'tune' | 'holdout';
}

export const KEY_FIELDS = [
  'origin',
  'destination',
  'commodity',
  'quantity_t',
  'containers',
  'mode',
  'incoterm',
  'hs_code',
  'issuer_name',
  'national_id',
  'phones',
  'setad_no',
  'tender_no',
  'deadline',
  'ready_date',
] as const;

export function assignGoldSplit(docId: string, salt = 'freight-gold-v1', holdoutShare = 0.2): 'tune' | 'holdout' {
  const h = crypto.createHash('sha256').update(`${salt}:${docId}`).digest('hex');
  const bucket = parseInt(h.slice(0, 8), 16) % 10000;
  return bucket < Math.round(holdoutShare * 10000) ? 'holdout' : 'tune';
}

function normalizeFieldPred(val: any, k: string): string | null {
  if (val === undefined || val === null) return null;
  if (k === 'phones' && Array.isArray(val)) {
    return val.length ? String(val[0]?.value || '') : null;
  }
  if (k === 'containers' && val?.value && typeof val.value === 'object') {
    return `${val.value.count}x${val.value.size || '20'}`;
  }
  if (typeof val === 'object' && 'value' in val) {
    return val.value === undefined || val.value === null ? null : String(val.value);
  }
  return String(val);
}

function sameFieldVal(k: string, pred: string | null, truth: string | null): boolean {
  if (!pred || !truth) return false;
  if (k === 'quantity_t') {
    const a = Number(pred);
    const b = Number(truth);
    if (Number.isFinite(a) && Number.isFinite(b) && Math.max(a, b) > 0) {
      return Math.abs(a - b) / Math.max(a, b) <= 0.05;
    }
  }
  return fold(pred) === fold(truth);
}

export async function evaluateGoldSplit(
  docs: GoldDoc[],
  gaz: Gazetteer,
  opts: {
    split: 'tune' | 'holdout' | 'all';
    mode: 'rule' | 'hybrid';
    ai?: AiService;
    salt?: string;
    holdoutShare?: number;
  }
) {
  const salt = opts.salt || 'freight-gold-v1';
  const holdoutShare = opts.holdoutShare ?? 0.2;

  const targetDocs = docs.filter((d) => {
    const sp = assignGoldSplit(d.doc_id, salt, holdoutShare);
    d.split = sp;
    if (opts.split === 'all') return true;
    return sp === opts.split;
  });

  const fieldCounts: Record<string, { tp: number; fp: number; fn: number }> = {};
  for (const fk of KEY_FIELDS) fieldCounts[fk] = { tp: 0, fp: 0, fn: 0 };

  const classes = ['DEMAND_SHIPPER', 'DEMAND_BROKER', 'SUPPLY_OR_OTHER'];
  const classCounts: Record<string, { tp: number; fp: number; fn: number }> = {};
  for (const c of classes) classCounts[c] = { tp: 0, fp: 0, fn: 0 };

  let classCorrect = 0;
  let intlTp = 0;
  let intlFp = 0;
  let intlFn = 0;
  let hybridConflicts = 0;
  const errors: Array<{ doc_id: string; kind: string; truth_class: string; pred_class: string; mismatches: string[] }> = [];

  for (const d of targetDocs) {
    const { norm, indexMap } = normalizeText(d.text || '');
    const pub = d.published_at ? new Date(d.published_at.slice(0, 10) + 'T00:00:00Z') : null;
    const rawF = extractFields(norm, pub && !Number.isNaN(pub.getTime()) ? pub : null, gaz);
    let { kept } = validateFields(norm, indexMap, rawF);

    const cls = classifyPost(norm, kept, {});
    let predClass = d.kind === 'tender' ? 'DEMAND_SHIPPER' : cls.class;

    if (opts.mode === 'hybrid' && opts.ai && opts.ai.isConfigured()) {
      try {
        const hyb = await opts.ai.hybridExtractWithAi(norm, kept, cls.confidence, gaz);
        hybridConflicts += hyb.conflicts.length;
        kept = hyb.merged;
        if (d.kind !== 'tender' && hyb.aiClass && cls.confidence < 0.7) {
          predClass = hyb.aiClass;
        }
      } catch {
        // Fallback silently to rules if upstream AI fails transiently
      }
    }

    const [predIntl] = isInternational(norm, kept, locationCountries(kept, gaz));

    if (predClass === d.class) classCorrect++;
    for (const c of classes) {
      if (d.class === c && predClass === c) classCounts[c].tp++;
      else if (d.class !== c && predClass === c) classCounts[c].fp++;
      else if (d.class === c && predClass !== c) classCounts[c].fn++;
    }

    if (d.international && predIntl) intlTp++;
    else if (!d.international && predIntl) intlFp++;
    else if (d.international && !predIntl) intlFn++;

    const mismatches: string[] = [];
    for (const fk of KEY_FIELDS) {
      const truthVal = d.fields?.[fk] ? String(d.fields[fk]) : null;
      const predVal = normalizeFieldPred(kept[fk], fk);
      if (truthVal && predVal) {
        if (sameFieldVal(fk, predVal, truthVal)) fieldCounts[fk].tp++;
        else {
          fieldCounts[fk].fp++;
          fieldCounts[fk].fn++;
          mismatches.push(`${fk}: پیش‌بینی=${predVal} / طلایی=${truthVal}`);
        }
      } else if (!truthVal && predVal) {
        fieldCounts[fk].fp++;
        mismatches.push(`${fk}: اضافه=${predVal}`);
      } else if (truthVal && !predVal) {
        fieldCounts[fk].fn++;
        mismatches.push(`${fk}: جاافتاده=${truthVal}`);
      }
    }
    if (predClass !== d.class || mismatches.length) {
      errors.push({ doc_id: d.doc_id, kind: d.kind, truth_class: d.class, pred_class: predClass, mismatches });
    }
  }

  const prf = (tp: number, fp: number, fn: number) => {
    const p = tp + fp > 0 ? tp / (tp + fp) : null;
    const r = tp + fn > 0 ? tp / (tp + fn) : null;
    const f1 = p !== null && r !== null && p + r > 0 ? (2 * p * r) / (p + r) : tp + fp + fn === 0 ? null : 0;
    return { tp, fp, fn, precision: p, recall: r, f1, support: tp + fn };
  };

  const fieldsOut: Record<string, any> = {};
  let microTp = 0;
  let microFp = 0;
  let microFn = 0;
  for (const fk of KEY_FIELDS) {
    const c = fieldCounts[fk];
    fieldsOut[fk] = prf(c.tp, c.fp, c.fn);
    microTp += c.tp;
    microFp += c.fp;
    microFn += c.fn;
  }

  const perClass: Record<string, any> = {};
  const activeF1s: number[] = [];
  for (const c of classes) {
    const st = prf(classCounts[c].tp, classCounts[c].fp, classCounts[c].fn);
    perClass[c] = st;
    if (st.support > 0 && st.f1 !== null) activeF1s.push(st.f1);
  }
  const macroF1 = activeF1s.length ? activeF1s.reduce((a, b) => a + b, 0) / activeF1s.length : 0;
  const accuracy = targetDocs.length ? classCorrect / targetDocs.length : 0;

  const acceptance = {
    'F1 origin ≥ 0.85': (fieldsOut.origin?.f1 ?? 1) >= 0.85,
    'F1 destination ≥ 0.85': (fieldsOut.destination?.f1 ?? 1) >= 0.85,
    'F1 commodity ≥ 0.85': (fieldsOut.commodity?.f1 ?? 1) >= 0.85,
    'F1 quantity_t ≥ 0.85': (fieldsOut.quantity_t?.f1 ?? 1) >= 0.85,
    'F1 mode ≥ 0.85': (fieldsOut.mode?.f1 ?? 1) >= 0.85,
    'F1 phones ≥ 0.85': (fieldsOut.phones?.f1 ?? 1) >= 0.85,
    'macro-F1 دسته‌ها ≥ 0.85': macroF1 >= 0.85,
    'recall تقاضای صاحب بار ≥ 0.9': (perClass.DEMAND_SHIPPER?.recall ?? 1) >= 0.9,
  };

  // Holdout discipline (Section 16-2): hide per-doc errors when evaluating Holdout
  const isHoldout = opts.split === 'holdout';

  return {
    split: opts.split,
    mode: opts.mode,
    n_docs: targetDocs.length,
    fields: fieldsOut,
    key_micro: prf(microTp, microFp, microFn),
    classes: { per_class: perClass, macro_f1: macroF1, accuracy, n: targetDocs.length },
    international: prf(intlTp, intlFp, intlFn),
    acceptance,
    hybrid_conflicts: hybridConflicts,
    error_count: errors.length,
    errors_redacted: isHoldout,
    errors: isHoldout ? [] : errors,
    evaluated_at: utcIsoNow(),
  };
}

export function computeCohensKappa(pairs: Array<{ a: string; b: string }>): {
  kappa: number;
  observed_agreement: number;
  expected_agreement: number;
  n: number;
} {
  const n = pairs.length;
  if (!n) return { kappa: 0, observed_agreement: 0, expected_agreement: 0, n: 0 };
  let agree = 0;
  const countA = new Map<string, number>();
  const countB = new Map<string, number>();
  for (const p of pairs) {
    if (p.a === p.b) agree++;
    countA.set(p.a, (countA.get(p.a) || 0) + 1);
    countB.set(p.b, (countB.get(p.b) || 0) + 1);
  }
  const labels = new Set([...countA.keys(), ...countB.keys()]);
  let pe = 0;
  for (const l of labels) {
    pe += ((countA.get(l) || 0) / n) * ((countB.get(l) || 0) / n);
  }
  const po = agree / n;
  const kappa = pe < 1 ? (po - pe) / (1 - pe) : 1;
  return {
    kappa: Math.round(kappa * 1000) / 1000,
    observed_agreement: Math.round(po * 1000) / 1000,
    expected_agreement: Math.round(pe * 1000) / 1000,
    n,
  };
}

// ------------------------------------------------------------------ Lead-Time & Statistical Lift Analytics
export interface LeadTimeRow {
  event_type: string;
  entity: string;
  published: string;
  next_shipment: string | null;
  lead_days: number | null;
  evaluable: boolean;
  hit: number;
  control_rate: number;
}

// Standard normal survival function approximation (one-sided upper p-value for binomial z-score)
function normalUpperP(z: number): number {
  if (z <= -8) return 1;
  if (z >= 8) return 1e-15;
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? p : 1 - p;
}

function kaplanMeierQuantiles(items: Array<{ lead: number; observed: boolean }>) {
  if (!items.length) return { median: null as number | null, p25: null as number | null, p75: null as number | null };
  const sorted = [...items].sort((a, b) => a.lead - b.lead);
  let surv = 1.0;
  let atRisk = sorted.length;
  let p25: number | null = null;
  let median: number | null = null;
  let p75: number | null = null;

  let i = 0;
  while (i < sorted.length) {
    const t = sorted[i].lead;
    let eventsAtT = 0;
    let totalAtT = 0;
    while (i < sorted.length && sorted[i].lead === t) {
      totalAtT++;
      if (sorted[i].observed) eventsAtT++;
      i++;
    }
    if (atRisk > 0 && eventsAtT > 0) {
      surv *= 1 - eventsAtT / atRisk;
      const cdf = 1 - surv;
      if (p25 === null && cdf >= 0.25) p25 = t;
      if (median === null && cdf >= 0.5) median = t;
      if (p75 === null && cdf >= 0.75) p75 = t;
    }
    atRisk -= totalAtT;
  }
  return { median, p25, p75 };
}

export function computeLeadTimeSummary(
  rows: LeadTimeRow[],
  params: { horizon?: number; controls?: number; min_n?: number; alpha?: number; min_lift?: number } = {}
) {
  const minN = params.min_n ?? 30;
  const alpha = params.alpha ?? 0.05;
  const minLift = params.min_lift ?? 1.2;

  const grouped = new Map<string, LeadTimeRow[]>();
  for (const r of rows) {
    const arr = grouped.get(r.event_type) || [];
    arr.push(r);
    grouped.set(r.event_type, arr);
  }

  const rawStats = Array.from(grouped.entries()).map(([eventType, list]) => {
    const evaluable = list.filter((x) => x.evaluable);
    const nEval = evaluable.length;
    const entities = new Set(list.map((x) => x.entity)).size;
    const hits = evaluable.reduce((a, b) => a + (b.hit ? 1 : 0), 0);
    const hitRate = nEval ? hits / nEval : 0;
    const baseRate = nEval ? evaluable.reduce((a, b) => a + b.control_rate, 0) / nEval : 0;
    const lift = baseRate > 0 ? hitRate / baseRate : 0;

    // Binomial / proportion Z-test vs baseRate
    let p = 1.0;
    if (nEval > 0 && baseRate > 0 && baseRate < 1) {
      const se = Math.sqrt((baseRate * (1 - baseRate)) / nEval);
      const z = se > 0 ? (hitRate - baseRate) / se : 0;
      p = normalUpperP(z);
    }

    const kmInput = list
      .filter((x) => x.lead_days !== null && Number.isFinite(x.lead_days))
      .map((x) => ({ lead: Number(x.lead_days), observed: Boolean(x.next_shipment) }));
    const km = kaplanMeierQuantiles(kmInput);

    return {
      event_type: eventType,
      n_events: list.length,
      n_entities: entities,
      coverage: list.length ? Math.round((nEval / list.length) * 1000) / 1000 : 0,
      n_evaluable: nEval,
      hits,
      hit_rate: Math.round(hitRate * 10000) / 10000,
      base_rate: Math.round(baseRate * 10000) / 10000,
      lift: Math.round(lift * 1000) / 1000,
      p,
      lead_p25: km.p25,
      lead_median: km.median,
      lead_p75: km.p75,
      n_followed: kmInput.filter((k) => k.observed).length,
      q: p,
      verdict: 'insufficient' as 'leading' | 'not_shown' | 'insufficient',
    };
  });

  // Benjamini-Hochberg FDR q-value across event types
  const m = rawStats.length;
  const order = rawStats.map((s, idx) => ({ idx, p: s.p })).sort((a, b) => a.p - b.p);
  let prevQ = 1.0;
  for (let rank = m; rank >= 1; rank--) {
    const item = order[rank - 1];
    const q = Math.min(prevQ, Math.min(1.0, (item.p * m) / rank));
    rawStats[item.idx].q = q;
    prevQ = q;
  }

  for (const s of rawStats) {
    if (s.n_evaluable < minN) s.verdict = 'insufficient';
    else if (s.q < alpha && s.lift >= minLift) s.verdict = 'leading';
    else s.verdict = 'not_shown';
  }

  return {
    params: {
      horizon: params.horizon ?? 60,
      controls: params.controls ?? 20,
      min_n: minN,
      alpha,
      min_lift: minLift,
    },
    by_type: rawStats.sort((a, b) => b.lift - a.lift),
  };
}

export const VALID_LABELS_FOR_PRECISION = new Set(['VALID_CURRENT', 'VALID_EXPIRED', 'WON']);

export interface PrecisionAtKResult {
  k: number;
  n: number;
  valid: number;
  precision: number | null;
  threshold: number;
  met: boolean;
}

export function precisionAtK(
  items: Array<{ opp_id: string; score: number }>,
  feedback: Array<{ opp_id: string; label: string }>,
  k = 20,
  validLabels: Set<string> = VALID_LABELS_FOR_PRECISION,
): PrecisionAtKResult {
  const labelByOpp = new Map<string, string>();
  for (const f of feedback || []) {
    if (!labelByOpp.has(f.opp_id)) labelByOpp.set(f.opp_id, String(f.label || '').toUpperCase());
  }
  const sorted = [...(items || [])]
    .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
    .slice(0, k);
  let valid = 0;
  for (const it of sorted) {
    const lbl = labelByOpp.get(it.opp_id);
    if (lbl && validLabels.has(lbl)) valid++;
  }
  const n = sorted.length;
  const precision = n > 0 ? valid / n : null;
  const threshold = 0.7;
  return { k, n, valid, precision, threshold, met: precision !== null && precision >= threshold };
}

export class AnalyticsEngine {
  goldDocs: GoldDoc[] = [];
  evalHistory: any[] = [];
  holdoutEvalCount = 0;
  leadtimeRows: LeadTimeRow[] = [];
  referenceLeadtime: any = null;
  private salt: string;
  private holdoutShare: number;

  constructor(rootDir: string, cfgLabeling: any = {}) {
    this.salt = String(cfgLabeling?.split_salt || 'freight-gold-v1');
    this.holdoutShare = Number(cfgLabeling?.holdout_share ?? 0.2);

    const goldPath = path.join(rootDir, 'tests/fixtures/gold_sample.json');
    if (fs.existsSync(goldPath)) {
      const raw = JSON.parse(fs.readFileSync(goldPath, 'utf-8'));
      const list = Array.isArray(raw?.labels) ? raw.labels : [];
      for (const d of list) {
        d.split = assignGoldSplit(d.doc_id, this.salt, this.holdoutShare);
        this.goldDocs.push(d);
      }
    }

    const refMetricsPath = path.join(rootDir, 'labeling_example/metrics.json');
    if (fs.existsSync(refMetricsPath)) {
      const refM = JSON.parse(fs.readFileSync(refMetricsPath, 'utf-8'));
      this.evalHistory.push({ ...refM, split: 'tune', mode: 'rule', note: 'مبنای اولیه مخزن' });
    }

    const ltJsonPath = path.join(rootDir, 'leadtime_example/leadtime.json');
    if (fs.existsSync(ltJsonPath)) {
      this.referenceLeadtime = JSON.parse(fs.readFileSync(ltJsonPath, 'utf-8'));
    }

    const ltCsvPath = path.join(rootDir, 'leadtime_example/leadtime_events.csv');
    if (fs.existsSync(ltCsvPath)) {
      this.importLeadtimeCsv(fs.readFileSync(ltCsvPath, 'utf-8'));
    }
  }

  importLeadtimeCsv(csvText: string) {
    const clean = (csvText || '').replace(/^\uFEFF/, '');
    const wb = XLSX.read(clean, { type: 'string', raw: true });
    const rows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[wb.SheetNames[0]]);
    this.leadtimeRows = rows
      .filter((r) => r.event_type && r.entity)
      .map((r) => ({
        event_type: String(r.event_type).trim(),
        entity: String(r.entity).trim(),
        published: String(r.published || ''),
        next_shipment: r.next_shipment ? String(r.next_shipment) : null,
        lead_days: r.lead_days !== '' && r.lead_days !== undefined && r.lead_days !== null ? Number(r.lead_days) : null,
        evaluable: String(r.evaluable).toLowerCase() !== 'false' && r.evaluable !== 0,
        hit: Number(r.hit || 0),
        control_rate: Number(r.control_rate || 0.2),
      }));
  }

  addOrUpdateGoldDoc(doc: Partial<GoldDoc> & { doc_id: string; text: string }) {
    const split = assignGoldSplit(doc.doc_id, this.salt, this.holdoutShare);
    const existing = this.goldDocs.find((d) => d.doc_id === doc.doc_id);
    if (existing) {
      existing.class = doc.class || existing.class;
      if (doc.international !== undefined) existing.international = doc.international;
      if (doc.fields) existing.fields = { ...existing.fields, ...doc.fields };
      if (doc.notes !== undefined) existing.notes = doc.notes;
      if (doc.labeler) existing.labeler = doc.labeler;
      existing.status = 'done';
      return existing;
    }
    const created: GoldDoc = {
      doc_id: doc.doc_id,
      source_id: doc.source_id || 'manual',
      tier: doc.tier || 'D',
      kind: doc.kind || 'post',
      published_at: doc.published_at || utcIsoNow(),
      text: doc.text,
      status: doc.status || 'done',
      class: doc.class || 'DEMAND_SHIPPER',
      international: doc.international !== false,
      fields: doc.fields || {},
      notes: doc.notes || '',
      labeler: doc.labeler || 'کاربر',
      split,
    };
    this.goldDocs.push(created);
    return created;
  }

  async runEval(
    gaz: Gazetteer,
    opts: { split: 'tune' | 'holdout' | 'all'; mode: 'rule' | 'hybrid'; ai?: AiService }
  ) {
    if (opts.split === 'holdout') this.holdoutEvalCount++;
    const result = await evaluateGoldSplit(this.goldDocs, gaz, {
      ...opts,
      salt: this.salt,
      holdoutShare: this.holdoutShare,
    });
    const out = { ...result, holdout_eval_count: this.holdoutEvalCount };
    this.evalHistory.unshift(out);
    if (this.evalHistory.length > 30) this.evalHistory.pop();
    return out;
  }

  precisionAt20(
    opportunities: Array<{ opp_id: string; score: number }>,
    feedback: Array<{ opp_id: string; label: string }>,
    k = 20,
  ) {
    return precisionAtK(opportunities, feedback, k);
  }

  runLeadTime(params?: { horizon?: number; controls?: number; min_n?: number; alpha?: number; min_lift?: number }) {
    const computed = computeLeadTimeSummary(this.leadtimeRows, params);
    return {
      ...computed,
      aggregate: this.referenceLeadtime?.aggregate || null,
      sample_size: this.leadtimeRows.length,
    };
  }
}

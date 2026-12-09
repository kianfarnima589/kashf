import crypto from 'node:crypto';

export function textSha256(text: string): string {
  return crypto.createHash('sha256').update(text || '').digest('hex');
}

export function simhash64(text: string): bigint {
  const words = (text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  if (!words.length) return 0n;

  const v = new Int32Array(64);
  for (let i = 0; i < words.length; i++) {
    const token = i < words.length - 1 ? `${words[i]} ${words[i + 1]}` : words[i];
    const hBuf = crypto.createHash('sha256').update(token).digest();
    const hi = hBuf.readBigUInt64BE(0);
    for (let bit = 0; bit < 64; bit++) {
      if ((hi >> BigInt(bit)) & 1n) v[bit] += 1;
      else v[bit] -= 1;
    }
  }
  let out = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (v[bit] > 0) out |= 1n << BigInt(bit);
  }
  return out;
}

export function hammingDistance64(a: bigint, b: bigint): number {
  let x = a ^ b;
  let dist = 0;
  while (x !== 0n) {
    x &= x - 1n;
    dist++;
  }
  return dist;
}

export interface DedupCandidateInput {
  id: number | string;
  norm_text: string;
  published_at: string | null;
  fields: Record<string, any>;
}

export interface CandidatePair {
  a_id: number | string;
  b_id: number | string;
  similarity: number;
  reason: string;
}

export function weightedFieldSim(a: DedupCandidateInput, b: DedupCandidateInput): number {
  const fa = a.fields || {};
  const fb = b.fields || {};

  const oa = fa.origin?.value || '';
  const ob = fb.origin?.value || '';
  const da = fa.destination?.value || '';
  const db = fb.destination?.value || '';
  let route = 0;
  if (oa && ob && oa === ob && da && db && da === db) route = 1;
  else if ((oa && ob && oa === ob) || (da && db && da === db)) route = 0.5;

  const ca = fa.commodity?.value || '';
  const cb = fb.commodity?.value || '';
  const commodity = ca && cb && ca === cb ? 1 : 0;

  const qa = typeof fa.quantity_t?.value === 'number' ? fa.quantity_t.value : null;
  const qb = typeof fb.quantity_t?.value === 'number' ? fb.quantity_t.value : null;
  const quantity =
    qa !== null && qb !== null && Math.max(qa, qb) > 0 && Math.abs(qa - qb) / Math.max(qa, qb) <= 0.1 ? 1 : 0;

  let date = 0;
  if (a.published_at && b.published_at) {
    const ta = new Date(a.published_at.slice(0, 10) + 'T00:00:00Z').getTime();
    const tb = new Date(b.published_at.slice(0, 10) + 'T00:00:00Z').getTime();
    if (!Number.isNaN(ta) && !Number.isNaN(tb) && Math.abs(ta - tb) <= 3 * 86400_000) date = 1;
  }

  const pa = new Set<string>((fa.phones || []).map((p: any) => String(p.value)));
  const pb = new Set<string>((fb.phones || []).map((p: any) => String(p.value)));
  const contact = Array.from(pa).some((p) => pb.has(p)) ? 1 : 0;

  return 0.25 * route + 0.25 * commodity + 0.20 * quantity + 0.15 * date + 0.15 * contact;
}

export class UnionFind {
  private parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]];
      i = this.parent[i];
    }
    return i;
  }
  union(a: number, b: number) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[rb] = ra;
  }
}

export function clusterEvidence(
  items: DedupCandidateInput[],
  opts: { maxHamming?: number; mergeThreshold?: number; candidateThreshold?: number; windowDays?: number } = {}
): { clusters: number[][]; candidates: CandidatePair[] } {
  const maxHamming = opts.maxHamming ?? 3;
  const mergeThreshold = opts.mergeThreshold ?? 0.85;
  const candThreshold = opts.candidateThreshold ?? 0.6;
  const windowMs = (opts.windowDays ?? 30) * 86400_000;

  const n = items.length;
  const uf = new UnionFind(n);
  const hashes = items.map((x) => textSha256(x.norm_text));
  const simhashes = items.map((x) => simhash64(x.norm_text));
  const times = items.map((x) => (x.published_at ? new Date(x.published_at.slice(0, 10) + 'T00:00:00Z').getTime() : NaN));
  const candidates: CandidatePair[] = [];

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (!Number.isNaN(times[i]) && !Number.isNaN(times[j]) && Math.abs(times[i] - times[j]) > windowMs) {
        continue;
      }
      if (hashes[i] === hashes[j]) {
        uf.union(i, j);
        continue;
      }
      const hd = hammingDistance64(simhashes[i], simhashes[j]);
      if (hd <= maxHamming && items[i].norm_text.length >= 25 && items[j].norm_text.length >= 25) {
        uf.union(i, j);
        continue;
      }
      const sim = weightedFieldSim(items[i], items[j]);
      if (sim >= mergeThreshold) {
        uf.union(i, j);
      } else if (sim >= candThreshold) {
        candidates.push({
          a_id: items[i].id,
          b_id: items[j].id,
          similarity: Math.round(sim * 1000) / 1000,
          reason: 'شباهت فیلدی بین ۰٫۶۰ و ۰٫۸۵',
        });
      }
    }
  }

  const grouped = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = uf.find(i);
    const arr = grouped.get(r) || [];
    arr.push(i);
    grouped.set(r, arr);
  }

  return { clusters: Array.from(grouped.values()), candidates };
}

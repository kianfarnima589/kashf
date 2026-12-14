export const MODE_VOLUME_CAPS: Record<string, number> = {
  road: 24,
  rail: 130,
  air: 5,
  sea: 1000,
  multimodal: 100,
  default: 100,
};

const OVERSEAS_COUNTRIES = new Set(['CN', 'IN', 'AE', 'OM', 'QA', 'EU']);
const SEA_ONLY_COUNTRIES = new Set(['GB', 'UK', 'JP', 'AU', 'NZ', 'CY', 'IS', 'MT', 'LK', 'PH', 'ID', 'IE', 'TW', 'SG', 'MV', 'FJ', 'PG', 'CV', 'MU']);

export function checkConsistency(fields: Record<string, any>, publishedAt: string | null): {
  consistency: number;
  violations: string[];
} {
  let applicable = 0;
  const violations: string[] = [];

  const mode = fields.mode?.value || null;
  const qty = typeof fields.quantity_t?.value === 'number' ? fields.quantity_t.value : null;
  const cont = fields.containers?.value;
  const hs = fields.hs_code?.value ? String(fields.hs_code.value) : null;
  const comHs4 = fields.commodity?.hs4 ? String(fields.commodity.hs4) : null;
  const destCountry = fields.destination?.country || null;
  const origCountry = fields.origin?.country || null;
  const deadline = fields.deadline?.value ? String(fields.deadline.value) : null;

  // Rule 1: Air freight > 100t is anomalous
  if (mode === 'air' && qty !== null) {
    applicable++;
    if (qty > 100) violations.push(`حمل هوایی با وزن ${qty} تن نامتعارف است`);
  }

  // Rule 2: 20ft container > 28t per unit
  if (cont && cont.size === '20' && cont.count > 0 && qty !== null) {
    applicable++;
    if (qty / cont.count > 28) violations.push(`وزن ${Math.round(qty / cont.count)} تن در هر کانتینر ۲۰ فوت بیش از سقف مجاز است`);
  }

  // Rule 3: HS code prefix vs commodity hs4
  if (hs && hs.length >= 4 && comHs4) {
    applicable++;
    if (hs.slice(0, 4) !== comHs4) {
      violations.push(`کد تعرفه ${hs.slice(0, 4)} با گروه کالای استخراج‌شده (${comHs4}) هم‌خوانی ندارد`);
    }
  }

  // Rule 4: Deadline before publication
  if (deadline && publishedAt) {
    const dTime = new Date(deadline.slice(0, 10) + 'T00:00:00Z').getTime();
    const pTime = new Date(publishedAt.slice(0, 10) + 'T00:00:00Z').getTime();
    if (!Number.isNaN(dTime) && !Number.isNaN(pTime)) {
      applicable++;
      if (dTime < pTime) violations.push('مهلت ارسال قبل از تاریخ انتشار آگهی است');
    }
  }

  // Rule 5: Pure road transport across sea to overseas country
  if (mode === 'road' && origCountry === 'IR' && destCountry && OVERSEAS_COUNTRIES.has(destCountry)) {
    applicable++;
    violations.push(`حمل جاده‌ای مستقیم به مقصد دریایی (${destCountry}) ناسازگار است`);
  }

  // Rule 6: Road transport to a destination with no land path (island / sea-only)
  if (mode === 'road' && origCountry && destCountry && origCountry !== destCountry && (SEA_ONLY_COUNTRIES.has(destCountry) || SEA_ONLY_COUNTRIES.has(origCountry))) {
    applicable++;
    violations.push(`حمل جاده‌ای به مقصد بدون مسیر زمینی (${destCountry}) ناسازگار است`);
  }

  if (applicable === 0) return { consistency: 1.0, violations: [] };
  const consistency = Math.max(0, Math.round((1 - violations.length / applicable) * 1000) / 1000);
  return { consistency, violations };
}

export function computeModeValue(
  fields: Record<string, any>,
  vcfg: Record<string, any> = {},
  regimeMult = 1.0
): number {
  const mode = fields.mode?.value || 'default';
  let q = typeof fields.quantity_t?.value === 'number' ? fields.quantity_t.value : null;
  if (q === null) {
    const contCount = fields.containers?.value?.count;
    if (contCount) q = contCount * (vcfg.tons_per_container || 20);
  }
  const cap = MODE_VOLUME_CAPS[mode] ?? vcfg.volume_cap_tons ?? 100;
  const vol = q === null ? (vcfg.unknown_volume ?? 0.5) : Math.min(1.0, Math.log1p(q) / Math.log1p(cap));

  const origC = fields.origin?.country;
  const destC = fields.destination?.country;
  const routeKey = origC && destC ? `${origC}-${destC}` : '';
  const margin = vcfg.route_margin?.[routeKey] ?? vcfg.route_margin?.default ?? 0.7;
  const capFit = vcfg.capability_fit?.[mode] ?? vcfg.capability_fit?.default ?? 1.0;

  return Math.round(Math.min(1.0, vol * margin * capFit * regimeMult) * 1000) / 1000;
}

export function jaccardTokens(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

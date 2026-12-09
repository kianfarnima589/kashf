import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { fold, normalizeText, parseDateInput, parseNumber, utcIsoNow } from './normalize.ts';

// ------------------------------------------------------------------ SSRF Safe Public URL Check
const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^\[?::1\]?$/,
  /^\[?fe80:/i,
  /^\[?fc00:/i,
  /^\[?fd00:/i,
  /\.local$/i,
  /\.internal$/i,
];

export function assertSafePublicUrl(rawUrl: string): URL {
  let u: URL;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('آدرس URL نامعتبر است');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('تنها پروتکل‌های http و https مجاز هستند');
  }
  const host = u.hostname.toLowerCase();
  if (!host || PRIVATE_HOST_PATTERNS.some((rx) => rx.test(host))) {
    throw new Error(`دسترسی به میزبان محلی یا شبکه خصوصی مجاز نیست: ${host}`);
  }
  return u;
}

// ------------------------------------------------------------------ Immutable RawSnapshot Archive
export interface RawSnapshot {
  snapshot_id: number;
  source_id: string;
  fetched_at: string;
  sha256: string;
  url: string | null;
  http_status: number;
  etag: string | null;
  last_modified: string | null;
  size_bytes: number;
  raw_preview: string;
}

export function computeBytesSha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function createSnapshotRecord(
  snapshotId: number,
  sourceId: string,
  payload: Buffer | string,
  opts: { url?: string | null; http_status?: number; etag?: string | null; last_modified?: string | null } = {}
): RawSnapshot {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf-8') : payload;
  const textPreview =
    typeof payload === 'string' ? payload.slice(0, 500) : buf.toString('utf-8', 0, Math.min(buf.length, 400));
  return {
    snapshot_id: snapshotId,
    source_id: sourceId,
    fetched_at: utcIsoNow(),
    sha256: computeBytesSha256(buf),
    url: opts.url || null,
    http_status: opts.http_status ?? 200,
    etag: opts.etag || null,
    last_modified: opts.last_modified || null,
    size_bytes: buf.length,
    raw_preview: textPreview,
  };
}

// ------------------------------------------------------------------ Adaptive Crawling Scheduler (Cho & Garcia-Molina)
export interface AdaptiveSourceState {
  source_id: string;
  name: string;
  tier: string;
  adapter: string;
  alpha0: number;
  beta0: number;
  pos: number;
  neg: number;
  importance: number;
  n_visits: number;
  x_changed: number;
  avg_interval_h: number;
  lambda_hat: number;
  dt_hours: number;
  last_fetch_at: string | null;
  last_change_at: string | null;
  last_hash: string | null;
  etag: string | null;
  last_modified: string | null;
  online: boolean;
  url: string | null;
}

export function choGarciaLambdaHat(n: number, x: number, intervalHours: number): number {
  const safeN = Math.max(1, n);
  const safeX = Math.min(safeN, Math.max(0, x));
  const safeI = Math.max(0.25, intervalHours || 24);
  // Smoothed Cho & Garcia-Molina MLE: -ln((n - x + 0.5) / (n + 1)) / I
  const ratio = Math.max(0.01, (safeN - safeX + 0.5) / (safeN + 1));
  return Math.max(0.005, Math.min(4.0, -Math.log(ratio) / safeI));
}

export function ewmaLambda(prev: number, observed: number, alpha = 0.3): number {
  return Math.round((alpha * observed + (1 - alpha) * prev) * 10000) / 10000;
}

export function adaptiveIntervalHours(lambdaHat: number): number {
  const safeLam = Math.max(0.005, lambdaHat);
  const dt = 0.35 / safeLam;
  return Math.round(Math.max(1, Math.min(168, dt)) * 10) / 10;
}

export function crawlPriority(importance: number, lambdaHat: number, elapsedHours: number): number {
  const p = importance * (1 - Math.exp(-Math.max(0.001, lambdaHat) * Math.max(0, elapsedHours)));
  return Math.round(p * 10000) / 10000;
}

// ------------------------------------------------------------------ Unified Date Helper
function toIsoDateFlexible(raw?: string | null): string {
  if (!raw || !String(raw).trim()) return new Date().toISOString().slice(0, 10);
  const s = String(raw).trim();
  const datePart = s.split(/[T\s]/)[0];
  try {
    const d = parseDateInput(datePart);
    if (d && !Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  } catch {
    // Fallback below
  }
  const isoTry = new Date(s);
  if (!Number.isNaN(isoTry.getTime())) return isoTry.toISOString().slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

// ------------------------------------------------------------------ Propensity Event Type
export interface PropensityEvent {
  event_id: string;
  source_id: string;
  company: string;
  symbol?: string | null;
  commodity?: string | null;
  event_type: string;
  stratum: number; // 0: immediate, 1: capex/capital, 2: material_contract, 3: monthly/ime, 4: news
  published_at: string; // YYYY-MM-DD
  magnitude?: number;
  title: string;
  url?: string | null;
}

// ------------------------------------------------------------------ Source Adapters
export function parseCodalSearchJson(raw: any): {
  evidenceItems: any[];
  events: PropensityEvent[];
} {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const letters = Array.isArray(data?.Letters) ? data.Letters : Array.isArray(data) ? data : [];
  const evidenceItems: any[] = [];
  const events: PropensityEvent[] = [];

  for (const l of letters) {
    const tracing = String(l.TracingNo || l.tracingNo || Math.random().toString(36).slice(2, 10));
    const symbol = String(l.Symbol || '').trim();
    const company = String(l.CompanyName || symbol || 'ناشر کدال').trim();
    const title = String(l.Title || '').trim();
    const code = String(l.LetterCode || '').trim();
    const pubDate = toIsoDateFlexible(l.PublishDateTime);
    const url = l.Url ? (String(l.Url).startsWith('http') ? String(l.Url) : `https://www.codal.ir${l.Url}`) : null;

    const foldTitle = fold(title);
    let eventType = 'monthly_activity';
    let stratum = 3;
    if (/افزایش سرمایه|طرح توسعه/.test(foldTitle)) {
      eventType = 'capital_increase';
      stratum = 1;
    } else if (/قرارداد|تجهیزات|افشای اطلاعات بااهمیت/.test(foldTitle)) {
      eventType = 'material_contract';
      stratum = 2;
    } else if (/بهره برداری|افتتاح|راه اندازی/.test(foldTitle)) {
      eventType = 'commissioning';
      stratum = 1;
    } else if (/توقف تولید|تعمیرات اساسی/.test(foldTitle)) {
      eventType = 'production_halt';
      stratum = 3;
    }

    events.push({
      event_id: `codal:${tracing}`,
      source_id: 'codal',
      company,
      symbol: symbol || null,
      event_type: eventType,
      stratum,
      published_at: pubDate,
      magnitude: 1,
      title: `${company} (${symbol || code}): ${title}`,
      url,
    });

    evidenceItems.push({
      kind: 'codal_disclosure',
      external_id: `codal:${tracing}`,
      text: `اطلاعیه کدال شرکت ${company} (${symbol}) کد ${code}: ${title}`,
      published_at: `${pubDate}T09:00:00`,
      publisher: company,
      url,
    });
  }

  return { evidenceItems, events };
}

export function parseImeCsv(rawText: string): {
  evidenceItems: any[];
  events: PropensityEvent[];
} {
  const wb = XLSX.read(rawText, { type: 'string' });
  const rows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[wb.SheetNames[0]]);
  const evidenceItems: any[] = [];
  const events: PropensityEvent[] = [];

  rows.forEach((r, idx) => {
    const pubDate = toIsoDateFlexible(r.date || r.published_at);
    const comm = String(r.commodity || '').trim();
    const prod = String(r.producer || 'تولیدکننده بورس کالا').trim();
    const vol = Number(parseNumber(String(r.volume_t ?? '')) ?? 0);
    const hall = String(r.hall || '').trim();
    const market = String(r.market || '').trim();
    const place = String(r.delivery_place || '').trim();
    const delDate = r.delivery_date ? toIsoDateFlexible(r.delivery_date) : '';
    const kind = String(r.kind || 'supply').trim().toLowerCase();
    const isExport = /صادرات|export/i.test(`${hall} ${market} ${place} ${comm}`);

    const text = `بورس کالا (${hall} - ${market}): ${kind === 'trade' ? 'معامله' : 'عرضه'} ${vol} تن ${comm} توسط شرکت ${prod} تحویل ${place}${delDate ? ` سررسید ${delDate}` : ''}`;

    evidenceItems.push({
      kind: 'ime',
      external_id: `ime:${pubDate}:${idx + 1}`,
      text,
      published_at: `${pubDate}T10:00:00`,
      publisher: prod,
      url: null,
    });

    if (isExport) {
      events.push({
        event_id: `ime:${pubDate}:${idx + 1}`,
        source_id: 'ime',
        company: prod,
        commodity: comm || null,
        event_type: kind === 'trade' ? 'ime_export_trade' : 'ime_export_supply',
        stratum: 3,
        published_at: pubDate,
        magnitude: vol > 0 ? Math.min(2.0, 0.7 + Math.log10(1 + vol) * 0.25) : 1.0,
        title: `${kind === 'trade' ? 'معامله صادراتی' : 'عرضه صادراتی'} ${vol} تن ${comm} (${place || 'ایران'})`,
      });
    }
  });

  return { evidenceItems, events };
}

export function parseNewsCsv(rawText: string): {
  evidenceItems: any[];
  events: PropensityEvent[];
} {
  const wb = XLSX.read(rawText, { type: 'string' });
  const rows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[wb.SheetNames[0]]);
  const evidenceItems: any[] = [];
  const events: PropensityEvent[] = [];

  rows.forEach((r, idx) => {
    const extId = String(r.external_id || `news_${idx + 1}`).trim();
    const pubDate = toIsoDateFlexible(r.published_at);
    const publisher = String(r.publisher || 'اخبار رسمی').trim();
    const text = String(r.text || '').trim();
    const url = r.url ? String(r.url).trim() : null;
    if (!text) return;

    evidenceItems.push({
      kind: 'news',
      external_id: extId,
      text,
      published_at: `${pubDate}T08:00:00`,
      publisher,
      url,
    });

    const fText = fold(text);
    const isHalt = /ممنوعیت|تعلیق|توقف/.test(fText);
    const isFreightSignal = /صادرات|واردات|ثبت سفارش|بندر|گمرک|کشتی|ترانزیت|پالایش|پتروشیمی|فولاد/.test(fText);
    if (isFreightSignal) {
      events.push({
        event_id: `news:${extId}`,
        source_id: 'news',
        company: publisher,
        event_type: isHalt ? 'production_halt' : 'export_news',
        stratum: 4,
        published_at: pubDate,
        magnitude: 1.0,
        title: text.slice(0, 140),
        url,
      });
    }
  });

  return { evidenceItems, events };
}

export function parseTelegramDesktopJson(raw: any): {
  channelName: string;
  items: any[];
} {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const channelName = String(data?.name || data?.id || 'tg_export').trim();
  const msgs = Array.isArray(data?.messages) ? data.messages : [];
  const items: any[] = [];

  for (const m of msgs) {
    if (m.type && m.type !== 'message') continue;
    let txt = '';
    if (typeof m.text === 'string') {
      txt = m.text;
    } else if (Array.isArray(m.text)) {
      txt = m.text.map((seg: any) => (typeof seg === 'string' ? seg : seg?.text || '')).join('');
    }
    txt = txt.trim();
    if (!txt) continue;
    items.push({
      kind: 'post',
      external_id: `${channelName}:${m.id}`,
      text: txt,
      published_at: m.date ? String(m.date).slice(0, 19) : null,
      publisher: `tg:${channelName}`,
      forwarded_from: m.forwarded_from || null,
      url: null,
    });
  }

  return { channelName, items };
}

// ------------------------------------------------------------------ Codal Monthly Excel Inspector & Parser
function matchFirstRule(normStr: string, rules: Array<[string, string[]]>): string | null {
  for (const [tag, keywords] of rules || []) {
    for (const k of keywords || []) {
      const fk = fold(k);
      if (fk && normStr.includes(fk)) return tag;
    }
  }
  return null;
}

function classifyCodalTableType(textBlob: string, rules: Array<[string, any]>): string {
  const f = fold(textBlob);
  for (const [tType, spec] of rules || []) {
    if (spec?.any && spec.any.some((k: string) => f.includes(fold(k)))) return tType;
    if (spec?.all && spec.all.every((k: string) => f.includes(fold(k)))) return tType;
  }
  return 'unknown';
}

function unitFactorToTon(unitStr: string, unitsMap: Record<string, number>): number | null {
  const f = fold(unitStr);
  if (!f) return null;
  const entries = Object.entries(unitsMap || {}).sort((a, b) => b[0].length - a[0].length);
  for (const [k, factor] of entries) {
    if (f.includes(fold(k))) return Number(factor);
  }
  return null;
}

export interface CodalMonthlyReportSummary {
  filename: string;
  symbol: string;
  company: string;
  period_end: string;
  tables: Array<{
    sheet: string;
    table_type: string;
    rows_count: number;
    unmapped_headers: string[];
    headers: Array<{ index: number; raw: string; role: string | null; period: string | null; measure: string | null }>;
  }>;
  production_t: number;
  sales_t: number;
  export_sales_t: number;
  domestic_sales_t: number;
  rawmat_import_t: number;
  audit_warnings: string[];
  events: PropensityEvent[];
}

export function parseCodalMonthlyWorkbook(
  buffer: Buffer,
  filename: string,
  mappingCfg: any,
  codalCfg: any = {},
  meta: { symbol?: string; company?: string; period_end?: string; prior_exports_t?: number[] } = {}
): CodalMonthlyReportSummary {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const unitsMap: Record<string, number> = mappingCfg?.units_to_ton || { تن: 1, 'هزار تن': 1000, کیلوگرم: 0.001 };

  let inferredCompany = meta.company || '';
  let inferredSymbol = meta.symbol || '';
  let inferredPeriodEnd = meta.period_end ? toIsoDateFlexible(meta.period_end) : '';

  const tables: CodalMonthlyReportSummary['tables'] = [];
  const auditWarnings: string[] = [];

  let productionT = 0;
  let salesT = 0;
  let exportSalesT = 0;
  let domesticSalesT = 0;
  let rawmatImportT = 0;

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    const aoa = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
    if (!aoa.length) continue;

    // Scan top lines for symbol / company / period metadata if present
    for (let r = 0; r < Math.min(8, aoa.length); r++) {
      const line = aoa[r].map((c) => String(c || '')).join(' ');
      const { norm } = normalizeText(line);
      if (!inferredCompany) {
        const cm = /شرکت\s+([^(\n،]+)/.exec(norm);
        if (cm) inferredCompany = cm[0].trim();
      }
      if (!inferredSymbol) {
        const sm = /نماد[:\s]+(\S+)/.exec(norm);
        if (sm) inferredSymbol = sm[1].trim();
      }
      if (!inferredPeriodEnd) {
        const dm = /(1[34]\d{2}\/\d{1,2}\/\d{1,2})/.exec(norm);
        if (dm) inferredPeriodEnd = toIsoDateFlexible(dm[1]);
      }
    }

    // Locate header row: row with most role/measure keyword hits in first 15 rows
    let headerIdx = 0;
    let bestScore = -1;
    for (let r = 0; r < Math.min(15, aoa.length); r++) {
      const row = aoa[r];
      let hits = 0;
      for (const cell of row) {
        const fc = fold(String(cell || ''));
        if (!fc) continue;
        if (matchFirstRule(fc, mappingCfg.roles)) hits += 2;
        if (matchFirstRule(fc, mappingCfg.measures_sales)) hits += 2;
        if (matchFirstRule(fc, mappingCfg.measures_raw_materials)) hits += 2;
        if (matchFirstRule(fc, mappingCfg.periods)) hits += 1;
      }
      if (hits > bestScore) {
        bestScore = hits;
        headerIdx = r;
      }
    }

    const headerRow = aoa[headerIdx] || [];
    const parentRowRaw = headerIdx > 0 ? aoa[headerIdx - 1] || [] : [];
    // Forward-fill merged cells in parent header row (only across columns that don't start a role/new group)
    const parentRow: string[] = [];
    let lastParent = '';
    const maxCols = Math.max(headerRow.length, parentRowRaw.length);
    for (let c = 0; c < maxCols; c++) {
      const cellStr = String(parentRowRaw[c] || '').trim();
      if (cellStr) lastParent = cellStr;
      parentRow[c] = lastParent;
    }

    const preHeaderText = aoa
      .slice(0, headerIdx + 1)
      .flat()
      .map((c) => String(c || ''))
      .join(' ');
    const firstColText = aoa
      .slice(headerIdx + 1, headerIdx + 15)
      .map((r) => String(r[0] || ''))
      .join(' ');

    const tType = classifyCodalTableType(`${sheetName} ${preHeaderText} ${firstColText}`, mappingCfg.table_types);
    const measureRules = tType === 'raw_materials' ? mappingCfg.measures_raw_materials : mappingCfg.measures_sales;

    const unmappedHeaders: string[] = [];
    const headers = Array.from({ length: maxCols }, (_, index) => {
      const sub = String(headerRow[index] || '').trim();
      const sup = String(parentRowRaw[index] || '').trim();
      const inheritedSup = parentRow[index] || '';
      const raw = sub || sup;
      const fcSub = fold(sub);
      const fcOwn = fold(raw);
      const fcWithSup = fold(`${inheritedSup} ${sub}`);

      const role = matchFirstRule(fcOwn, mappingCfg.roles);
      const period = role ? null : matchFirstRule(fcWithSup, mappingCfg.periods) || (mappingCfg.default_period || 'month');
      const measure = role ? null : matchFirstRule(fcSub || fcOwn, measureRules);
      if (raw && !role && !measure) unmappedHeaders.push(raw);
      return { index, raw, role, period, measure };
    });

    const prodCol = headers.find((h) => h.role === 'product')?.index ?? 0;
    const unitCol = headers.find((h) => h.role === 'unit')?.index ?? -1;
    const saleTypeCol = headers.find((h) => h.role === 'sale_type')?.index ?? -1;

    const prodQtyCols = headers.filter((h) => h.measure === 'production_qty' && h.period === 'month').map((h) => h.index);
    const salesQtyCols = headers.filter((h) => h.measure === 'sales_qty' && h.period === 'month').map((h) => h.index);
    const purchQtyCols = headers.filter((h) => h.measure === 'purchase_qty' && h.period === 'month').map((h) => h.index);

    // Fallback if no explicit 'month' period measure found, pick non-cumulative columns
    if (!prodQtyCols.length) {
      const alt = headers.find((h) => h.measure === 'production_qty' && h.period !== 'cumulative' && h.period !== 'prior_year');
      if (alt) prodQtyCols.push(alt.index);
    }
    if (!salesQtyCols.length) {
      const alt = headers.find((h) => h.measure === 'sales_qty' && h.period !== 'cumulative' && h.period !== 'prior_year');
      if (alt) salesQtyCols.push(alt.index);
    }
    if (!purchQtyCols.length) {
      const alt = headers.find((h) => h.measure === 'purchase_qty' && h.period !== 'cumulative' && h.period !== 'prior_year');
      if (alt) purchQtyCols.push(alt.index);
    }

    let currentSection = 'unknown';
    let detailSalesSum = 0;
    let reportedSalesTotal = 0;
    let sheetDataRows = 0;

    for (let r = headerIdx + 1; r < aoa.length; r++) {
      const row = aoa[r];
      const nameRaw = String(row[prodCol] || '').trim();
      if (!nameRaw) continue;
      sheetDataRows++;
      const fName = fold(nameRaw);
      const secTag = matchFirstRule(fName, mappingCfg.sections);
      const isTotal = secTag === 'total' || fName.startsWith('جمع');

      const saleTypeVal = saleTypeCol >= 0 ? fold(String(row[saleTypeCol] || '')) : '';
      let rowSec = currentSection;
      if (secTag && secTag !== 'total') {
        currentSection = secTag;
        rowSec = secTag;
      } else if (saleTypeVal) {
        const st = matchFirstRule(saleTypeVal, mappingCfg.sections);
        if (st) rowSec = st;
      }

      const unitStr = unitCol >= 0 ? String(row[unitCol] || '') : 'تن';
      const toTon = unitFactorToTon(unitStr, unitsMap);
      if (toTon === null) continue; // Non-mass unit (دستگاه / متر / لیتر) tracked separately

      const sumCols = (cols: number[]) =>
        cols.reduce((acc, ci) => {
          const cellNorm = normalizeText(String(row[ci] ?? '')).norm.trim();
          const n = cellNorm ? parseNumber(cellNorm) : null;
          return acc + (n !== null ? n : 0);
        }, 0);

      const pVal = sumCols(prodQtyCols) * toTon;
      const sVal = sumCols(salesQtyCols) * toTon;
      const buyVal = sumCols(purchQtyCols) * toTon;

      if (isTotal) {
        if (sVal > 0) reportedSalesTotal += sVal;
        continue;
      }

      if (tType === 'raw_materials') {
        if (rowSec === 'imported' || fName.includes('وارد')) rawmatImportT += buyVal;
      } else {
        productionT += pVal;
        salesT += sVal;
        detailSalesSum += sVal;
        if (rowSec === 'export' || fName.includes('صادرات')) exportSalesT += sVal;
        else if (rowSec === 'domestic' || fName.includes('داخل')) domesticSalesT += sVal;
      }
    }

    if (reportedSalesTotal > 0 && Math.abs(detailSalesSum - reportedSalesTotal) / reportedSalesTotal > 0.01) {
      auditWarnings.push(
        `هشدار ممیزی شیت «${sheetName}»: جمع جزئیات فروش (${Math.round(detailSalesSum)} تن) با ردیف جمع گزارش‌شده (${Math.round(reportedSalesTotal)} تن) بیش از ۱٪ اختلاف دارد`
      );
    }

    tables.push({
      sheet: sheetName,
      table_type: tType,
      rows_count: sheetDataRows,
      unmapped_headers: unmappedHeaders,
      headers,
    });
  }

  const company = inferredCompany || meta.company || 'شرکت کدال';
  const symbol = inferredSymbol || meta.symbol || 'CODAL';
  const periodEnd = inferredPeriodEnd || new Date().toISOString().slice(0, 10);

  const minExportT = Number(codalCfg?.min_export_t ?? 500);
  const riseRatio = Number(codalCfg?.rise_ratio ?? 1.25);
  const dropRatio = Number(codalCfg?.drop_ratio ?? 0.6);
  const invShare = Number(codalCfg?.inventory_share ?? 0.15);

  const events: PropensityEvent[] = [];
  if (exportSalesT > 0) {
    events.push({
      event_id: `codal_m:${symbol}:${periodEnd}:export_vol`,
      source_id: 'codal',
      company,
      symbol,
      event_type: 'codal_export_volume',
      stratum: 3,
      published_at: periodEnd,
      magnitude: Math.min(2.0, 0.8 + Math.log10(1 + exportSalesT) * 0.2),
      title: `فروش صادراتی ماهانه ${Math.round(exportSalesT).toLocaleString('en-US')} تن`,
    });
  }

  const priors = (meta.prior_exports_t || []).filter((n) => Number.isFinite(n) && n > 0);
  if (priors.length && exportSalesT > 0) {
    const avg3 = priors.reduce((a, b) => a + b, 0) / priors.length;
    if (exportSalesT >= minExportT && exportSalesT / avg3 >= riseRatio) {
      events.push({
        event_id: `codal_m:${symbol}:${periodEnd}:export_rising`,
        source_id: 'codal',
        company,
        symbol,
        event_type: 'codal_export_rising',
        stratum: 3,
        published_at: periodEnd,
        magnitude: Math.min(2.0, exportSalesT / avg3),
        title: `جهش صادرات ماهانه (${Math.round(exportSalesT)} تن در برابر میانگین ${Math.round(avg3)} تن)`,
      });
    } else if (exportSalesT / avg3 <= dropRatio) {
      events.push({
        event_id: `codal_m:${symbol}:${periodEnd}:export_drop`,
        source_id: 'codal',
        company,
        symbol,
        event_type: 'codal_export_drop',
        stratum: 3,
        published_at: periodEnd,
        magnitude: 1.0,
        title: `افت صادرات ماهانه (${Math.round(exportSalesT)} تن در برابر میانگین ${Math.round(avg3)} تن)`,
      });
    }
  }

  if (productionT > 0 && exportSalesT >= minExportT && (productionT - salesT) / productionT >= invShare) {
    const buildT = Math.round(productionT - salesT);
    events.push({
      event_id: `codal_m:${symbol}:${periodEnd}:inv_build`,
      source_id: 'codal',
      company,
      symbol,
      event_type: 'codal_inventory_build',
      stratum: 3,
      published_at: periodEnd,
      magnitude: 1.1,
      title: `انباشت موجودی ${buildT} تن در شرکت صادرکننده (${Math.round(((productionT - salesT) / productionT) * 100)}٪ تولید)`,
    });
  }

  if (rawmatImportT > 0) {
    events.push({
      event_id: `codal_m:${symbol}:${periodEnd}:rawmat_import`,
      source_id: 'codal',
      company,
      symbol,
      event_type: rawmatImportT >= 1000 ? 'codal_rawmat_import_rising' : 'codal_rawmat_import',
      stratum: 3,
      published_at: periodEnd,
      magnitude: 1.0,
      title: `خرید مواد اولیه وارداتی: ${Math.round(rawmatImportT).toLocaleString('en-US')} تن`,
    });
  }

  return {
    filename,
    symbol,
    company,
    period_end: periodEnd,
    tables,
    production_t: Math.round(productionT * 100) / 100,
    sales_t: Math.round(salesT * 100) / 100,
    export_sales_t: Math.round(exportSalesT * 100) / 100,
    domestic_sales_t: Math.round(domesticSalesT * 100) / 100,
    rawmat_import_t: Math.round(rawmatImportT * 100) / 100,
    audit_warnings: auditWarnings,
    events,
  };
}

// ------------------------------------------------------------------ Operational Regimes & Tier-E Propensity Engine
export interface OperationalRegime {
  name: string;
  from: string;
  note?: string;
  value_multiplier?: Record<string, number>;
}

export function getActiveRegime(regimesCfg: any[] = [], refDate = new Date()): OperationalRegime {
  const isoToday = refDate.toISOString().slice(0, 10);
  const normalized: OperationalRegime[] = (regimesCfg || [])
    .map((r) => {
      const fromVal = r.from instanceof Date ? r.from.toISOString().slice(0, 10) : String(r.from || '2025-01-01').slice(0, 10);
      return {
        name: String(r.name || 'عادی'),
        from: fromVal,
        note: r.note ? String(r.note) : undefined,
        value_multiplier: r.value_multiplier && typeof r.value_multiplier === 'object' ? r.value_multiplier : undefined,
      };
    })
    .sort((a, b) => a.from.localeCompare(b.from));

  let active: OperationalRegime = { name: 'عادی', from: '2025-01-01' };
  for (const r of normalized) {
    if (r.from <= isoToday) active = r;
  }
  return active;
}

export interface CompanyForecast {
  company: string;
  symbol: string | null;
  propensity_30d: number;
  propensity_90d: number;
  raw_score: number;
  signal_count: number;
  latest_signal_at: string;
  tier: 'E';
  regime_name: string;
  signals: Array<{ event_type: string; title: string; published_at: string; age_days: number; contribution: number }>;
}

export function buildPropensityForecasts(
  events: PropensityEvent[],
  propensityCfg: any = {},
  activeRegime: OperationalRegime,
  refDate = new Date()
): CompanyForecast[] {
  const weights: Record<string, number> = propensityCfg?.event_weights || {};
  const taus: Record<string, number> = propensityCfg?.tau_days || { '0': 30, '1': 240, '2': 150, '3': 45, '4': 60 };
  const refMs = refDate.getTime();

  const grouped = new Map<string, { company: string; symbol: string | null; evs: PropensityEvent[] }>();
  for (const ev of events) {
    const key = fold(ev.company || ev.symbol || 'unknown');
    if (!key) continue;
    const g = grouped.get(key) || { company: ev.company, symbol: ev.symbol || null, evs: [] };
    if (ev.symbol && !g.symbol) g.symbol = ev.symbol;
    g.evs.push(ev);
    grouped.set(key, g);
  }

  const out: CompanyForecast[] = [];
  for (const g of grouped.values()) {
    let sum30 = 0;
    let sum90 = 0;
    const signals: CompanyForecast['signals'] = [];

    for (const ev of g.evs) {
      const evMs = new Date(ev.published_at.slice(0, 10) + 'T00:00:00Z').getTime();
      const ageDays = Number.isNaN(evMs) ? 0 : Math.max(0, Math.round((refMs - evMs) / 86400_000));
      const baseW = Number(weights[ev.event_type] ?? 0.3);
      const tau = Number(taus[String(ev.stratum)] ?? 60);
      const decay = Math.exp(-ageDays / Math.max(1, tau));
      const mag = Number(ev.magnitude ?? 1.0);
      const contrib = Math.round(baseW * decay * mag * 1000) / 1000;
      sum30 += contrib * Math.exp(-ageDays / 30);
      sum90 += contrib;
      signals.push({
        event_type: ev.event_type,
        title: ev.title,
        published_at: ev.published_at,
        age_days: ageDays,
        contribution: contrib,
      });
    }

    signals.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
    const sig = (x: number) => Math.round((1 / (1 + Math.exp(-(x - 0.6)))) * 1000) / 1000;
    const latest = [...g.evs].map((e) => e.published_at).sort().pop() || '';

    out.push({
      company: g.company,
      symbol: g.symbol,
      propensity_30d: sig(sum30),
      propensity_90d: sig(sum90),
      raw_score: Math.round(sum90 * 1000) / 1000,
      signal_count: g.evs.length,
      latest_signal_at: latest,
      tier: 'E',
      regime_name: activeRegime.name,
      signals: signals.slice(0, 6),
    });
  }

  return out.sort((a, b) => b.propensity_90d - a.propensity_90d);
}

import fs from 'node:fs';
import * as yaml from 'js-yaml';
import {
  escapeRegex,
  findDates,
  fold,
  kw,
  normalizeText,
  parseNumber,
  rawSpan,
  toTons,
} from './normalize.ts';

export const INCOTERMS = ['EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP'];
export const FOREIGN_CURRENCY = ['یورو', 'دلار', 'یوان', 'درهم', 'روبل', 'لیر', 'روپیه', 'usd', 'eur', 'cny', 'aed', 'rub', 'try'];

export type DetectedLang = 'fa' | 'ar' | 'ru' | 'tr' | 'en';

export const LANG_FA: Record<DetectedLang, string> = {
  fa: 'فارسی',
  ar: 'عربی',
  ru: 'روسی',
  tr: 'ترکی',
  en: 'انگلیسی',
};

export function detectLanguage(text: string): DetectedLang {
  const s = text || '';
  const cyrillic = (s.match(/[\u0400-\u04FF]/g) || []).length;
  const arabic = (s.match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (s.match(/[A-Za-zğüşöçıİĞÜŞÖÇ]/g) || []).length;
  const total = cyrillic + arabic + latin;
  if (total === 0) return 'fa';
  if (cyrillic / total >= 0.25) return 'ru';
  if (arabic / total >= 0.25) {
    // Distinguish Persian vs Arabic via Persian-specific chars & particles
    const faChars = (s.match(/[پچژگکی]/g) || []).length;
    const arMarkers = (s.match(/(?:\b(?:من|إلى|الى|شحن|حاوية|بضائع|نقل|مطلوب)\b|[أإآةى])/g) || []).length;
    const faMarkers = (s.match(/(?:\b(?:از|به|بار|حمل|تن|نیازمند|استعلام|تریلی|کامیون|ارسال)\b|[پچژگ])/g) || []).length;
    if (arMarkers > faMarkers + faChars) return 'ar';
    return 'fa';
  }
  const trChars = (s.match(/[ğüşöçıİĞÜŞÖÇ]/g) || []).length;
  const trWords = (s.match(/\b(?:yük|taşımacılık|nakliye|tır|kamyon|konteyner|liman|ihracat|ithalat)\b/gi) || []).length;
  if (trChars > 0 || trWords > 0) return 'tr';
  return 'en';
}

export const MODE_KEYWORDS: Record<string, string[]> = {
  sea: [
    'دریایی', 'کشتی', 'لنج', 'بارج', 'فله دریایی', 'کشتیرانی', 'چارتر',
    'بحري', 'سفينة', 'شحن بحري', 'باخرة',
    'море', 'морской', 'морская', 'судно', 'фрахт', 'порт',
    'deniz', 'deniz yolu', 'gemi', 'liman', 'navlun',
    'sea', 'ocean', 'vessel', 'charter', 'maritime', 'fcl', 'lcl', 'fob', 'cif', 'cfr',
  ],
  road: [
    'جاده ای', 'حمل زمینی', 'کامیون', 'تریلی', 'تریلر', 'کفی', 'چادری', 'یخچالی', 'بغلدار', 'TIR', 'CMR', 'تی آی آر',
    'بري', 'شاحنة', 'تريلا', 'نقل بري', 'براد',
    'авто', 'фура', 'тент', 'реф', 'рефрижератор', 'грузовик', 'автоперевозки', 'трал',
    'karayolu', 'tır', 'kamyon', 'frigo', 'tenteli', 'dorse',
    'road', 'truck', 'trailer', 'reefer', 'flatbed', 'ftl', 'ltl',
  ],
  rail: [
    'ریلی', 'واگن', 'قطار', 'راه آهن',
    'قطار', 'سكة حديد', 'شحن بالسكك',
    'жд', 'ж/д', 'вагон', 'вагоны', 'поезд', 'железнодорожн',
    'demiryolu', 'vagon', 'tren',
    'rail', 'railway', 'wagon', 'train',
  ],
  air: [
    'هوایی', 'ایرکارگو', 'air cargo', 'AWB', 'بار هوایی',
    'جوي', 'شحن جوي', 'طيران',
    'авиа', 'авиаперевозка', 'самолет',
    'havayolu', 'hava kargo', 'uçak',
    'air', 'airfreight', 'air cargo',
  ],
  multimodal: [
    'ترکیبی', 'چندوجهی', 'multimodal', 'мультимодальн', 'roro', 'ro-ro',
  ],
};

export const EQUIPMENT = [
  'تریلی کفی', 'کفی', 'چادری', 'یخچالی', 'بغلدار', 'تانکر', 'کمرشکن', 'لبه دار', 'فله بر',
  'کانتینر یخچالی', 'اوپن تاپ', 'فلت رک', 'open top', 'flat rack', 'reefer',
  'тент', 'рефрижератор', 'трал', 'цистерна', 'frigo', 'tenteli',
];

const ORG_HEADS = [
  'شرکت', 'سازمان', 'اداره کل', 'موسسه', 'گروه صنعتی', 'هلدینگ',
  'پتروشیمی', 'فولاد', 'مجتمع', 'کارخانه', 'بازرگانی', 'شركة', 'مؤسسة',
  'ooo', 'llc', 'ltd', 'co.', 'inc',
];

const ORG_STOP = new Set([
  'در', 'قصد', 'دارد', 'به', 'با', 'جهت', 'برای', 'نیاز', 'نیازمند', 'از', 'که', 'را', 'و', 'یک', 'تعداد',
  'حمل', 'مقدار', 'مناقصه', 'استعلام', 'فراخوان', 'اعلام', 'می', 'نماید', 'دعوت', 'شناسه', 'تماس',
  'تلفن', 'شماره', 'کد', 'آدرس', 'واقع', 'مستقر', 'ایمیل', 'همراه',
]);

const DEADLINE_CUES = ['مهلت', 'آخرین', 'تا تاریخ', 'حداکثر تا', 'تحویل پیشنهاد', 'ارسال پیشنهاد', 'بازگشایی', 'deadline', 'due'];
const READY_CUES = ['آماده بارگیری', 'بارگیری', 'آمادگی بار', 'زمان بارگیری', 'آماده حمل', 'ready', 'loading', 'погрузка', 'yükleme'];

export interface GazetteerEntry {
  id: string;
  names: string[];
  type?: string;
  country?: string;
  locode?: string;
  neighbor?: string;
  modes?: string[];
  hs4?: string;
}

export class Gazetteer {
  locations: GazetteerEntry[];
  commodities: GazetteerEntry[];
  private locRx: Array<{ rx: RegExp; entry: GazetteerEntry }>;
  private comRx: Array<{ rx: RegExp; entry: GazetteerEntry }>;

  constructor(filePath: string) {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const data = (yaml.load(raw) as any) || {};
    this.locations = data.locations || [];
    this.commodities = data.commodities || [];
    this.locRx = this.locations.map((e) => ({ rx: Gazetteer.buildRx(e.names || []), entry: e }));
    this.comRx = this.commodities.map((e) => ({ rx: Gazetteer.buildRx(e.names || []), entry: e }));
  }

  private static buildRx(names: string[]): RegExp {
    const parts = Array.from(new Set(names.map((n) => normalizeText(String(n)).norm)))
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const body = parts.map((p) => kw(escapeRegex(p).replace(/\\ /g, ' '))).join('|');
    return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`, 'giu');
  }

  findLocations(text: string) {
    return Gazetteer.find(text, this.locRx);
  }

  findCommodities(text: string) {
    return Gazetteer.find(text, this.comRx);
  }

  private static find(text: string, table: Array<{ rx: RegExp; entry: GazetteerEntry }>) {
    const hits: Array<{ entry: GazetteerEntry; span: [number, number]; text: string }> = [];
    for (const { rx, entry } of table) {
      rx.lastIndex = 0;
      for (const m of text.matchAll(rx)) {
        const idx = m.index ?? 0;
        hits.push({ entry, span: [idx, idx + m[0].length], text: m[0] });
      }
    }
    hits.sort((a, b) => a.span[0] - b.span[0] || (b.span[1] - b.span[0]) - (a.span[1] - a.span[0]));
    const out: typeof hits = [];
    let end = -1;
    for (const h of hits) {
      if (h.span[0] >= end) {
        out.push(h);
        end = h.span[1];
      }
    }
    return out;
  }
}

export interface ExtractedField {
  value: any;
  span: [number, number];
  raw_span?: [number, number];
  text: string;
  method: string;
  quote?: string;
  [k: string]: any;
}

function makeField(value: any, span: [number, number], text: string, method = 'rule'): ExtractedField {
  return { value, span, text: text.slice(span[0], span[1]), method };
}

const RX_SETAD = /(?<!\d)(20\d{14,17})(?!\d)/g;
const RX_TENDER_NO = new RegExp(
  `${kw('(?:شماره (?:مناقصه|فراخوان|استعلام|آگهی)|مناقصه (?:عمومی )?(?:به )?شماره)')}\\s*[:：]?\\s*([0-9A-Za-z\\u0600-\\u06FF][0-9A-Za-z\\u0600-\\u06FF\\-/.]{1,29})`
);
const RX_NID = new RegExp(`${kw('شناسه ملی')}\\s*[:：]?\\s*(\\d{11})(?!\\d)`);
const RX_MOBILE = /(?<![\d+])(?:\+98|0098|0)?\s?(9\d{2})[\s\-]?(\d{3})[\s\-]?(\d{4})(?!\d)/g;
const RX_LANDLINE = /(?<!\d)(0[1-8]\d)[\s\-]?(\d{8})(?!\d)/g;
const RX_INTL_PHONE = /(?<!\d)(\+(?:90|7|971|964|994|993|998|996|992|374|93|92|86|91|49|44)[\s\-]?\d[\d\s\-]{6,14}\d)(?!\d)/g;
const RX_EMAIL = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;
const RX_HS = new RegExp(
  `(?:${kw('کد (?:تعرفه|HS)')}|HS\\s*code|HS|ТН\\s*ВЭД|GTIP|${kw('تعرفه')})\\s*[:：]?\\s*(\\d{4}(?:[.\\s]?\\d{2}){0,3})(?!\\d)`,
  'i'
);
const RX_INCOTERM = new RegExp(`(?<![A-Za-z])(${INCOTERMS.join('|')})(?![A-Za-z])`, 'i');
const RX_MASS = /(?<![\d.])(\d+(?:[.,]\d+)?)\s*(تن|طن|ton(?:ne)?s?|MT|tons?|тонн[аы]?|т\b|ton\b|کیلوگرم|کیلو|kg|кг)(?:ی)?(?![A-Za-z])/gi;
const RX_VOLUME = new RegExp(`(?<![\\d.])(\\d+(?:[.,]\\d+)?)\\s*(${kw('متر مکعب')}|CBM|cbm|куб|м3|m3)`);
const RX_CONTAINER = new RegExp(
  `(?<!\\d)(\\d{1,3})\\s*(?:[x×]\\s*)?(?:${kw('دستگاه ')})?(?:${kw('کانتینر ')}|حاوية\\s*|контейнер(?:а|ов)?\\s*|konteyner\\s*|container\\s*)?(20|40|45)\\s*(?:${kw('فوت')}|فیت|ft|FT|فوت|'|фут)?\\s*(HC|hc|HQ|hq|${kw('های کیوب')})?`
);
const RX_CONTAINER_PLAIN = new RegExp(`(?<![\\d.])(\\d{1,3})\\s*(?:${kw('دستگاه ')})?(?:کانتینر|حاوية|контейнер(?:а|ов)?|konteyner|containers?)`, 'i');
const RX_VEHICLE = new RegExp(`(?<![\\d.])(\\d{1,3})\\s*(?:${kw('دستگاه ')})?(کامیون|تریلی|تریلر|واگن|شاحنة|شاحنات|фура|фуры|вагон|tır|kamyon|trucks?)`, 'i');
const RX_TEU = /(?<![\d.])(\d+(?:[.,]\d+)?)\s*TEU/i;

const ORIGIN_CUE = new RegExp(
  `(?:(?<![\\p{L}\\p{N}_])(?:از|من|из|от|from)|${kw('مبدا')}|${kw('مبدأ')}|${kw('بارگیری')}|${kw('بارگیری از')}|погрузка)\\s*[:：]?\\s*$`,
  'iu'
);
const DEST_CUE = new RegExp(
  `(?:(?<![\\p{L}\\p{N}_])(?:به|تا|الى|إلى|в|на|до|to)|${kw('مقصد')}|${kw('به مقصد')}|${kw('تخلیه')}|${kw('تحویل در')}|выгрузка)\\s*[:：]?\\s*$`,
  'iu'
);
const LINK_RX = /^\s*(?:به|تا|الى|إلى|в|до|to|-|–|—|←|→|>|\/)\s*$/iu;
const TR_ABL_SUFFIX = /^['’]?(?:dan|den|tan|ten)\b/i;
const TR_DAT_SUFFIX = /^['’]?(?:ye|ya|e|a)\b/i;

export function extractFields(text: string, published: Date | null, gaz: Gazetteer): Record<string, any> {
  const f: Record<string, any> = {};

  for (const m of text.matchAll(RX_SETAD)) {
    const idx = m.index ?? 0;
    const win = text.slice(Math.max(0, idx - 60), idx);
    if (win.includes('ستاد') || win.includes('سامانه')) {
      f.setad_no = makeField(m[1], [idx, idx + m[1].length], text);
      break;
    }
  }

  let m = RX_TENDER_NO.exec(text);
  if (m && m.index !== undefined) {
    const offset = m.index + m[0].indexOf(m[1]);
    f.tender_no = makeField(m[1].replace(/\.+$/, ''), [offset, offset + m[1].length], text);
  }

  m = RX_NID.exec(text);
  if (m && m.index !== undefined) {
    const offset = m.index + m[0].lastIndexOf(m[1]);
    f.national_id = makeField(m[1], [offset, offset + m[1].length], text);
  }

  const phones: ExtractedField[] = [];
  for (const pm of text.matchAll(RX_MOBILE)) {
    const idx = pm.index ?? 0;
    phones.push(makeField('0' + pm[1] + pm[2] + pm[3], [idx, idx + pm[0].length], text));
  }
  for (const pm of text.matchAll(RX_LANDLINE)) {
    const idx = pm.index ?? 0;
    if (!phones.some((p) => p.span[0] <= idx && idx < p.span[1])) {
      phones.push(makeField(pm[1] + '-' + pm[2], [idx, idx + pm[0].length], text));
    }
  }
  for (const pm of text.matchAll(RX_INTL_PHONE)) {
    const idx = pm.index ?? 0;
    if (!phones.some((p) => p.span[0] <= idx && idx < p.span[1])) {
      phones.push(makeField(pm[1].replace(/[\s\-]+/g, ''), [idx, idx + pm[0].length], text));
    }
  }
  if (phones.length) f.phones = phones;

  const emails: ExtractedField[] = [];
  for (const em of text.matchAll(RX_EMAIL)) {
    const idx = em.index ?? 0;
    emails.push(makeField(em[0].toLowerCase(), [idx, idx + em[0].length], text));
  }
  if (emails.length) f.emails = emails;

  m = RX_HS.exec(text);
  if (m && m.index !== undefined) {
    const offset = m.index + m[0].lastIndexOf(m[1]);
    f.hs_code = makeField(m[1].replace(/\D/g, ''), [offset, offset + m[1].length], text);
  }

  m = RX_INCOTERM.exec(text);
  if (m && m.index !== undefined) {
    f.incoterm = makeField(m[1].toUpperCase(), [m.index, m.index + m[1].length], text);
  }

  const cur = FOREIGN_CURRENCY.filter((c) => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(c)}(?![\\p{L}\\p{N}_])`, 'iu').test(text));
  if (cur.length) {
    const cm = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(cur[0])}(?![\\p{L}\\p{N}_])`, 'iu').exec(text);
    if (cm && cm.index !== undefined) {
      f.foreign_currency = makeField(cur, [cm.index, cm.index + cm[0].length], text);
    }
  }

  // Quantities
  for (const mm of text.matchAll(RX_MASS)) {
    const idx = mm.index ?? 0;
    const v = parseNumber(mm[1]);
    const unitNorm = mm[2].toLowerCase();
    const effectiveUnit =
      unitNorm === 'طن' || unitNorm.startsWith('тонн') || unitNorm === 'т'
        ? 'ton'
        : unitNorm === 'кг'
        ? 'kg'
        : mm[2];
    const t = v !== null ? toTons(v, effectiveUnit) : null;
    if (t) {
      f.quantity_t = makeField(Math.round(t * 1000) / 1000, [idx, idx + mm[0].length], text);
      break;
    }
  }
  m = RX_VOLUME.exec(text);
  if (m && m.index !== undefined) {
    f.volume_cbm = makeField(parseNumber(m[1]), [m.index, m.index + m[0].length], text);
  }
  m = RX_CONTAINER.exec(text);
  if (m && m.index !== undefined) {
    const size = m[2] + (m[3] ? 'HC' : '');
    f.containers = makeField({ count: Number(m[1]), size }, [m.index, m.index + m[0].length], text);
  } else {
    m = RX_CONTAINER_PLAIN.exec(text);
    if (m && m.index !== undefined) {
      f.containers = makeField({ count: Number(m[1]), size: null }, [m.index, m.index + m[0].length], text);
    }
  }
  m = RX_TEU.exec(text);
  if (m && m.index !== undefined) {
    f.teu = makeField(parseNumber(m[1]), [m.index, m.index + m[0].length], text);
  }
  m = RX_VEHICLE.exec(text);
  if (m && m.index !== undefined) {
    f.vehicles = makeField({ count: Number(m[1]), type: m[2] }, [m.index, m.index + m[0].length], text);
  }

  // Equipment and mode
  const eq: ExtractedField[] = [];
  for (const name of EQUIPMENT) {
    const erx = new RegExp(`(?<![\\p{L}\\p{N}_])${kw(escapeRegex(name).replace(/\\ /g, ' '))}(?![\\p{L}\\p{N}_])`, 'iu');
    const em = erx.exec(text);
    if (em && em.index !== undefined && !eq.some((e) => e.span[0] <= em.index! && em.index! < e.span[1])) {
      eq.push(makeField(name, [em.index, em.index + em[0].length], text));
    }
  }
  if (eq.length) f.equipment = eq;

  let bestMode: string | null = null;
  let bestCount = 0;
  let bestSpan: [number, number] | null = null;
  for (const [mode, words] of Object.entries(MODE_KEYWORDS)) {
    let count = 0;
    let firstSpan: [number, number] | null = null;
    for (const w of words) {
      const wrx = new RegExp(`(?<![\\p{L}\\p{N}_])${kw(escapeRegex(w).replace(/\\ /g, ' '))}(?![\\p{L}\\p{N}_])`, 'giu');
      for (const wm of text.matchAll(wrx)) {
        count++;
        const idx = wm.index ?? 0;
        if (!firstSpan || idx < firstSpan[0]) {
          firstSpan = [idx, idx + wm[0].length];
        }
      }
    }
    if (count > bestCount && firstSpan) {
      bestMode = mode;
      bestCount = count;
      bestSpan = firstSpan;
    }
  }
  if (bestMode && bestSpan) {
    f.mode = makeField(bestMode, bestSpan, text);
  } else if (f.containers || f.teu) {
    const sp = (f.containers || f.teu).span;
    f.mode = makeField('sea', sp, text, 'inferred');
  } else {
    for (const h of gaz.findLocations(text)) {
      const modes = h.entry.modes || [];
      if (modes.length === 1) {
        f.mode = makeField(modes[0], h.span, text, 'inferred');
        break;
      }
    }
  }

  // Multilingual Route Extraction (fa, ar, ru, tr, en)
  const locs = gaz.findLocations(text);
  if (locs.length) {
    f.locations = locs.map((h) => makeField(h.entry.id, h.span, text));
    let origin: (typeof locs)[0] | null = null;
    let dest: (typeof locs)[0] | null = null;
    for (const h of locs) {
      const before = text.slice(Math.max(0, h.span[0] - 18), h.span[0]);
      const after = text.slice(h.span[1], Math.min(text.length, h.span[1] + 8));
      if (!origin && (ORIGIN_CUE.test(before) || TR_ABL_SUFFIX.test(after))) {
        origin = h;
      } else if (!dest && (DEST_CUE.test(before) || TR_DAT_SUFFIX.test(after))) {
        dest = h;
      }
    }
    for (let i = 0; i < locs.length - 1; i++) {
      const a = locs[i];
      const b = locs[i + 1];
      const between = text.slice(a.span[1], b.span[0]).replace(/^['’]?(?:dan|den|tan|ten)\s*/i, '');
      if (LINK_RX.test(between)) {
        if (!origin && (!dest || dest === b)) {
          origin = a;
          dest = b;
          break;
        }
      }
    }
    if (origin && dest && origin === dest) dest = null;
    for (const [key, h] of [['origin', origin], ['destination', dest]] as const) {
      if (h) {
        const e = h.entry;
        f[key] = {
          ...makeField(e.id, h.span, text),
          country: e.country,
          type: e.type,
          locode: e.locode,
          neighbor: e.neighbor,
        };
      }
    }
  }

  // Commodity
  const coms = gaz.findCommodities(text);
  if (coms.length) {
    const c = coms[0];
    f.commodity = { ...makeField(c.entry.id, c.span, text), hs4: c.entry.hs4 };
  }

  // Issuer
  const issuerRx = new RegExp(`(?<![\\p{L}\\p{N}_])(${ORG_HEADS.map(kw).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  for (const im of text.matchAll(issuerRx)) {
    const start = im.index ?? 0;
    const afterStart = start + im[0].length;
    const seg = text.slice(afterStart, afterStart + 80).split(/[()،,.:؛;\[\]\n]/)[0] || '';
    let end = afterStart;
    let n = 0;
    for (const tm of seg.matchAll(/\S+/g)) {
      if (ORG_STOP.has(tm[0]) || n >= 5) break;
      end = afterStart + (tm.index ?? 0) + tm[0].length;
      n++;
    }
    const tail = new RegExp(`^\\s*\\((?:${kw('سهامی (?:خاص|عام)')})\\)`).exec(text.slice(end));
    if (tail) end += tail[0].length;
    if (n >= 1) {
      const name = text.slice(start, end);
      f.issuer_name = { value: fold(name), span: [start, end], text: name, method: 'rule' };
      break;
    }
  }

  // Dates
  for (const d of findDates(text, published)) {
    const before = text.slice(Math.max(0, d.span[0] - 30), d.span[0]);
    if (!f.deadline && DEADLINE_CUES.some((c) => new RegExp(kw(c), 'i').test(before))) {
      f.deadline = makeField(d.date.toISOString().slice(0, 10), d.span, text);
    } else if (!f.ready_date && READY_CUES.some((c) => new RegExp(kw(c), 'i').test(before))) {
      f.ready_date = makeField(d.date.toISOString().slice(0, 10), d.span, text);
    } else if (d.kind === 'relative' && !f.ready_date) {
      f.ready_date = makeField(d.date.toISOString().slice(0, 10), d.span, text, 'relative');
    }
  }

  return f;
}

export function validateFields(
  norm: string,
  indexMap: number[],
  fields: Record<string, any>
): { kept: Record<string, any>; dropped: string[] } {
  const kept: Record<string, any> = {};
  const dropped: string[] = [];

  for (const [k, v] of Object.entries(fields)) {
    const list = Array.isArray(v) ? v : [v];
    for (const item of list) {
      const [s, e] = item?.span || [0, 0];
      const ok = s >= 0 && s < e && e <= norm.length && norm.slice(s, e) === item?.text;
      if (!ok) {
        dropped.push(k);
        continue;
      }
      const next = { ...item, raw_span: rawSpan(indexMap, s, e) };
      if (Array.isArray(v)) {
        if (!kept[k]) kept[k] = [];
        kept[k].push(next);
      } else {
        kept[k] = next;
      }
    }
  }
  return { kept, dropped };
}

// ------------------------------------------------------------------ classification (5 languages)
const DEMAND: Array<[string, number]> = [
  // Persian
  ['نیازمند(?:یم)?', 2.0], ['نیاز به حمل', 2.0], ['استعلام (?:نرخ|قیمت|حمل)', 2.0],
  ['دعوت به (?:مناقصه|همکاری)', 2.0], ['مناقصه', 1.5], ['فراخوان', 1.5], ['درخواست حمل', 2.0],
  ['صاحب بار', 1.5], ['بار (?:داریم|موجود است|آماده است)', 1.0], ['حمل (?:می خواهیم|میخواهیم)', 2.0],
  ['قیمت پیشنهادی', 1.0], ['جهت حمل', 1.0], ['ارسال بار', 1.0],
  // Arabic
  ['مطلوب (?:شحن|نقل|تريلا|شاحنة)', 2.0], ['نحتاج (?:شحن|نقل)', 2.0], ['لدينا بضاعة', 1.5], ['طلب عرض سعر', 2.0], ['مناقصة', 1.5],
  // Russian
  ['нужна (?:перевозка|доставка|машина|фура)', 2.0], ['требуется (?:транспорт|перевозка|фура)', 2.0],
  ['ищем (?:перевозчика|транспорт|машину)', 2.0], ['готов к погрузке', 1.5], ['груз готов', 1.5], ['тендер', 1.5], ['запрос ставки', 2.0],
  // Turkish
  ['yük (?:var|hazır)', 1.5], ['nakliye (?:aranıyor|ihtiyacı|talebi)', 2.0], ['araç aranıyor', 2.0], ['fiyat teklifi', 1.5], ['ihale', 1.5],
  // English
  ['need (?:freight|transport|shipping|truck|vessel)', 2.0], ['cargo ready', 1.5], ['request for quotation', 2.0],
  ['rfq', 2.0], ['tender', 1.5], ['looking for carrier', 2.0], ['shipment inquiry', 2.0],
];

const SUPPLY: Array<[string, number]> = [
  // Persian
  ['پذیرش بار', 2.5], ['قبول بار', 2.5], ['ناوگان آماده', 2.0], ['کامیون خالی', 2.5],
  ['ظرفیت خالی', 2.0], ['بار برگشت', 1.5], ['اعلام آمادگی', 1.0], ['آماده حمل بار شما', 2.5],
  ['انجام کلیه امور', 1.5], ['خدمات (?:ترخیص|حمل|فورواردری)', 1.5], ['با بهترین نرخ', 1.5],
  ['همه مسیرها', 1.0], ['نمایندگی (?:حمل|کشتیرانی)', 1.0], ['رزرو (?:فضا|کانتینر) (?:برای|جهت) شما', 2.0],
  // Arabic
  ['شاحنة متاحة', 2.5], ['تريلا فارغة', 2.5], ['مستعدون لشحن', 2.0], ['خدمات (?:شحن|تخليص)', 1.5],
  // Russian
  ['свободная машина', 2.5], ['свободный транспорт', 2.5], ['свободная фура', 2.5], ['ищем груз', 2.5],
  ['возьму груз', 2.5], ['перевезу груз', 2.0], ['обратный груз', 1.5], ['услуги доставки', 1.5],
  // Turkish
  ['boş (?:tır|kamyon|araç)', 2.5], ['yük aranıyor', 2.5], ['dönüş yükü', 1.5], ['taşımacılık hizmeti', 1.5],
  // English
  ['truck available', 2.5], ['empty truck', 2.5], ['looking for cargo', 2.5], ['space available', 2.0],
  ['freight forwarding services', 1.5], ['we offer shipping', 2.0],
];

const BROKER: Array<[string, number]> = [
  // Persian
  ['کمیسیون', 2.0], ['واسطه', 1.5], ['دلال', 2.0], ['پورسانت', 2.0],
  ['پیش پرداخت', 2.0], ['پیشپرداخت', 2.0], ['واریز پیش پرداخت', 2.0], ['حق ثبت', 2.0],
  ['هزینه عضویت', 2.0], ['بیعانه', 1.5],
  // Arabic
  ['عمولة', 2.0], ['وسيط', 1.5], ['دلال', 2.0], ['دفعة مقدمة', 2.0], ['رسوم تسجيل', 2.0],
  // Russian
  ['диспетчер', 1.5], ['посредник', 1.5], ['комиссия', 2.0], ['предоплата', 2.0],
  // Turkish
  ['komisyon', 2.0], ['broker', 2.0], ['ön ödeme', 2.0], ['kayıt ücreti', 2.0],
  // English
  ['commission', 2.0], ['broker', 2.0], ['prepayment', 2.0], ['registration fee', 2.0], ['upfront fee', 2.0],
];

const VEHICLE_RX = /(?:کامیون|تریلی|تریلر|ناوگان|ماشین|کشنده|واگن|фура|машина|tır|truck)/iu;
const INTL_WORDS = [
  'بین المللی', 'ترانزیت', 'صادرات', 'صادراتی', 'واردات', 'وارداتی', 'ترخیص',
  'کانتینر', 'TIR', 'CMR', 'تی آی آر', 'خارج از کشور', 'گمرک',
  'تصدير', 'استيراد', 'ترانزيت', 'حاوية',
  'экспорт', 'импорт', 'транзит', 'таможня', 'международн',
  'ihracat', 'ithalat', 'transit', 'gümrük', 'uluslararası',
  'export', 'import', 'transit', 'customs', 'international',
];

function matchWord(text: string, word: string): RegExpExecArray | null {
  return new RegExp(`(?<![\\p{L}\\p{N}_])${kw(word)}(?![\\p{L}\\p{N}_])`, 'iu').exec(text);
}

function scorePatterns(text: string, table: Array<[string, number]>): { score: number; why: string[] } {
  let score = 0;
  const why: string[] = [];
  for (const [pat, w] of table) {
    if (matchWord(text, pat)) {
      score += w;
      why.push(pat);
    }
  }
  return { score, why };
}

export function classifyPost(
  text: string,
  fields: Record<string, any>,
  behaviour?: { ads_7d?: number; routes_7d?: number }
) {
  const d = scorePatterns(text, DEMAND);
  const s = scorePatterns(text, SUPPLY);
  const b = scorePatterns(text, BROKER);

  for (const m of text.matchAll(new RegExp(kw('آماده بارگیری'), 'g'))) {
    const idx = m.index ?? 0;
    const before = text.slice(Math.max(0, idx - 25), idx);
    if (VEHICLE_RX.test(before)) {
      s.score += 2.5;
      s.why.push('وسیله نقلیه آماده بارگیری');
    } else if (/(?<![\p{L}\p{N}_])بار(?![\p{L}\p{N}_])/u.test(before)) {
      d.score += 1.0;
      d.why.push('بار آماده بارگیری');
    }
  }

  if ((behaviour?.ads_7d || 0) >= 5 && (behaviour?.routes_7d || 0) >= 3) {
    b.score += 2.0;
    b.why.push(`${behaviour?.ads_7d} آگهی با ${behaviour?.routes_7d} مسیر از یک شماره در ۷ روز`);
  }

  let klass: string;
  let margin: number;
  if (s.score - d.score >= 1.0 || (d.score === 0 && s.score > 0)) {
    klass = 'SUPPLY_OR_OTHER';
    margin = s.score - d.score;
  } else if (d.score > 0) {
    klass = !fields.issuer_name && b.score >= 1.5 ? 'DEMAND_BROKER' : 'DEMAND_SHIPPER';
    margin = d.score - s.score;
  } else {
    klass = 'SUPPLY_OR_OTHER';
    margin = 0.5;
  }
  const conf = Math.round((1 / (1 + Math.exp(-1.2 * margin))) * 1000) / 1000;
  return {
    class: klass,
    confidence: conf,
    reasons: { demand: d.why, supply: s.why, broker: b.why },
  };
}

export function locationCountries(fields: Record<string, any>, gaz: Gazetteer): Set<string> {
  const out = new Set<string>();
  const byId = new Map(gaz.locations.map((e) => [e.id, e]));
  for (const loc of fields.locations || []) {
    const e = byId.get(loc.value);
    if (e) {
      if (e.country) out.add(e.country);
      if (e.type === 'border' && e.neighbor) out.add(e.neighbor);
    }
  }
  return out;
}

export function isInternational(text: string, fields: Record<string, any>, countries: Set<string>): [boolean, string] {
  const origC = fields.origin?.country;
  const destC = fields.destination?.country;
  if (origC && destC && origC !== destC) {
    return [true, `${origC} → ${destC}`];
  }
  for (const key of ['origin', 'destination']) {
    const c = fields[key]?.country;
    if (c && c !== 'IR') return [true, `${key} خارج از ایران`];
  }
  for (const c of countries) {
    if (c !== 'IR') return [true, 'مکان خارجی یا مرزی در متن'];
  }
  if (fields.incoterm) return [true, 'اینکوترمز'];
  for (const w of INTL_WORDS) {
    if (matchWord(text, w)) return [true, `کلیدواژه «${w}»`];
  }
  return [false, 'نشانه بین‌المللی پیدا نشد'];
}

export function isIranRelated(fields: Record<string, any>, countries: Set<string>, lang: DetectedLang): boolean {
  if (countries.has('IR')) return true;
  if (fields.origin?.country === 'IR' || fields.destination?.country === 'IR') return true;
  if (fields.origin?.neighbor && fields.origin?.country === 'IR') return true;
  if (lang === 'fa') return true;
  return false;
}

export function classifyTelegramPost(text: string, dateStr: string | null, gaz: Gazetteer) {
  if (!text || !text.trim()) {
    return { klass: null, class_conf: null, fields: null, fullFields: {}, lang: 'fa' as DetectedLang };
  }

  const lang = detectLanguage(text);
  const { norm, indexMap } = normalizeText(text);
  const pub = dateStr ? new Date(dateStr.slice(0, 10) + 'T00:00:00Z') : null;
  const rawFields = extractFields(norm, pub && !Number.isNaN(pub.getTime()) ? pub : null, gaz);
  const { kept } = validateFields(norm, indexMap, rawFields);
  const c = classifyPost(norm, kept, {});
  const countries = locationCountries(kept, gaz);
  const [intl] = isInternational(norm, kept, countries);
  const iranRel = isIranRelated(kept, countries, lang);

  const summary = {
    origin: kept.origin?.text || null,
    destination: kept.destination?.text || null,
    commodity: kept.commodity?.text || null,
    quantity_t: kept.quantity_t?.value ?? null,
    containers: kept.containers?.value?.count ?? null,
    mode: kept.mode?.value || null,
    phones: (kept.phones || []).map((p: any) => p.value),
    international: Boolean(intl),
    iran_related: iranRel,
    lang,
  };

  return {
    klass: c.class,
    class_conf: Math.round(c.confidence * 1000) / 1000,
    fields: summary,
    fullFields: kept,
    lang,
  };
}

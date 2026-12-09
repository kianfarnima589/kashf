const CHAR_MAP: Record<string, string> = {
  'ي': 'ی',
  'ى': 'ی',
  'ك': 'ک',
  'ة': 'ه',
  'ٱ': 'ا',
  '٫': '.',
  '٬': ',',
  '\u00a0': ' ',
  '\u2007': ' ',
  '\u202f': ' ',
  '\t': ' ',
  '\r': '\n',
};

for (let i = 0; i < 10; i++) {
  CHAR_MAP[String.fromCharCode(0x06f0 + i)] = String(i); // Persian digits
  CHAR_MAP[String.fromCharCode(0x0660 + i)] = String(i); // Arabic-Indic digits
}

const DROP_CHARS = new Set<string>([
  '\u0670', '\u0640', '\u200e', '\u200f', '\ufeff',
  '\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u200d',
]);
for (let c = 0x064b; c < 0x0660; c++) {
  DROP_CHARS.add(String.fromCharCode(c));
}

export const FA_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

export function normalizeText(raw: string): { norm: string; indexMap: number[] } {
  const out: string[] = [];
  const idx: number[] = [];
  let prevSpace = false;
  let prevNl = false;
  const src = raw || '';

  for (let i = 0; i < src.length; i++) {
    let ch = src[i];
    if (DROP_CHARS.has(ch)) continue;
    ch = CHAR_MAP[ch] ?? ch;
    if (ch === '\n') {
      if (prevNl) continue;
      if (out.length > 0 && out[out.length - 1] === ' ') {
        out.pop();
        idx.pop();
      }
      out.push('\n');
      idx.push(i);
      prevNl = true;
      prevSpace = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (prevSpace) continue;
      out.push(' ');
      idx.push(i);
      prevSpace = true;
      continue;
    }
    out.push(ch);
    idx.push(i);
    prevSpace = false;
    prevNl = false;
  }

  let s = 0;
  let e = out.length;
  while (s < e && (out[s] === ' ' || out[s] === '\n')) s++;
  while (e > s && (out[e - 1] === ' ' || out[e - 1] === '\n')) e--;

  return {
    norm: out.slice(s, e).join(''),
    indexMap: idx.slice(s, e),
  };
}

export function rawSpan(indexMap: number[], s: number, e: number): [number, number] {
  if (!indexMap.length || e <= s || s < 0 || e - 1 >= indexMap.length) {
    return [0, 0];
  }
  return [indexMap[s], indexMap[e - 1] + 1];
}

export function kw(pattern: string): string {
  return pattern.replace(/ /g, '[\\s\\u200c]*');
}

export function fold(text: string): string {
  const { norm } = normalizeText(text || '');
  return norm.replace(/\u200c/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function jalaliToGregorian(jy: number, jm: number, jd: number): Date {
  let y = jy + 1595;
  let days =
    -355668 +
    365 * y +
    Math.floor(y / 33) * 8 +
    Math.floor(((y % 33) + 3) / 4) +
    jd;
  days += jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186;
  let gy = 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    days -= 1;
    gy += 100 * Math.floor(days / 36524);
    days %= 36524;
    if (days >= 365) days += 1;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const leap = (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0;
  while (gm < 12 && gd > monthDays[gm]) {
    gd -= monthDays[gm];
    gm++;
  }
  return new Date(Date.UTC(gy, gm, gd));
}

export function gregorianToJalali(gy: number, gm: number, gd: number): [number, number, number] {
  const gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    355666 +
    365 * gy +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400) +
    gd +
    gdm[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  if (days < 186) {
    return [jy, 1 + Math.floor(days / 31), 1 + (days % 31)];
  }
  return [jy, 7 + Math.floor((days - 186) / 30), 1 + ((days - 186) % 30)];
}

export function tehranDate(utcStr?: string | null): Date | null {
  if (!utcStr) return null;
  const iso = utcStr.trim().replace(' ', 'T').slice(0, 19) + 'Z';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // Tehran is UTC+03:30 year-round since 2022
  return new Date(d.getTime() + 210 * 60 * 1000);
}

export function tehranJalaliStr(utcStr?: string | null, withTime = false): string {
  const t = tehranDate(utcStr);
  if (!t) return '';
  const [jy, jm, jd] = gregorianToJalali(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  const base = `${String(jy).padStart(4, '0')}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
  if (!withTime) return base;
  return `${base} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
}

export function tehranTimeStr(utcStr?: string | null): string {
  const t = tehranDate(utcStr);
  if (!t) return '';
  return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
}

export function parseDateInput(s?: string | null): Date | null {
  if (!s || !s.trim()) return null;
  const { norm } = normalizeText(s.trim());
  const m = norm.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  if (!m) {
    throw new Error(`تاریخ نامعتبر: ${s}`);
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1700) {
    return jalaliToGregorian(y, mo, d);
  }
  return new Date(Date.UTC(y, mo - 1, d));
}

export function utcNowStr(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export function utcIsoNow(): string {
  return new Date().toISOString().slice(0, 19);
}

export function toUtcStr(val?: string | Date | null): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

const DATE_NUM_RX = /(?<!\d)(1[34]\d{2}|20\d{2}|19\d{2})[/\-.](\d{1,2})[/\-.](\d{1,2})(?!\d)/g;
const DATE_WORD_RX = new RegExp(
  `(?<!\\d)(\\d{1,2})\\s*(${FA_MONTHS.join('|')})(?:\\s*(?:ماه)?\\s*(1[34]\\d{2}))?`,
  'g'
);
const RELATIVE_MAP: Record<string, number> = {
  'پس فردا': 2,
  'پسفردا': 2,
  'فردا': 1,
  'امروز': 0,
  'هفته آینده': 7,
  'هفته بعد': 7,
  'ماه آینده': 30,
};

function jalaliYearFor(ref: Date, month: number): number {
  const gy = ref.getUTCFullYear();
  const gm = ref.getUTCMonth() + 1;
  const gd = ref.getUTCDate();
  const jy = gm > 3 || (gm === 3 && gd >= 21) ? gy - 621 : gy - 622;
  const cand = jalaliToGregorian(jy, month, 1);
  return (ref.getTime() - cand.getTime()) / 86400000 > 200 ? jy + 1 : jy;
}

export interface FoundDate {
  date: Date;
  span: [number, number];
  kind: 'jalali' | 'gregorian' | 'relative';
}

export function findDates(text: string, ref?: Date | null): FoundDate[] {
  const reference = ref || new Date();
  const out: FoundDate[] = [];

  for (const m of text.matchAll(DATE_NUM_RX)) {
    const idx = m.index ?? 0;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y < 1700 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      out.push({ date: jalaliToGregorian(y, mo, d), span: [idx, idx + m[0].length], kind: 'jalali' });
    } else if (y >= 1900 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      out.push({ date: new Date(Date.UTC(y, mo - 1, d)), span: [idx, idx + m[0].length], kind: 'gregorian' });
    }
  }

  for (const m of text.matchAll(DATE_WORD_RX)) {
    const idx = m.index ?? 0;
    const d = Number(m[1]);
    const mo = FA_MONTHS.indexOf(m[2]) + 1;
    const y = m[3] ? Number(m[3]) : jalaliYearFor(reference, mo);
    if (mo >= 1 && d >= 1 && d <= 31) {
      out.push({ date: jalaliToGregorian(y, mo, d), span: [idx, idx + m[0].length], kind: 'jalali' });
    }
  }

  for (const [phrase, add] of Object.entries(RELATIVE_MAP)) {
    const rx = new RegExp(kw(phrase), 'g');
    for (const m of text.matchAll(rx)) {
      const idx = m.index ?? 0;
      const dt = new Date(reference.getTime() + add * 86400000);
      out.push({ date: dt, span: [idx, idx + m[0].length], kind: 'relative' });
    }
  }

  out.sort((a, b) => a.span[0] - b.span[0]);
  const filtered: FoundDate[] = [];
  let end = -1;
  for (const it of out) {
    if (it.span[0] >= end) {
      filtered.push(it);
      end = it.span[1];
    }
  }
  return filtered;
}

const MASS_TO_TON: Record<string, number> = {
  'تن': 1.0,
  ton: 1.0,
  tons: 1.0,
  tonne: 1.0,
  tonnes: 1.0,
  mt: 1.0,
  'کیلو': 0.001,
  'کیلوگرم': 0.001,
  kg: 0.001,
};

export function toTons(value: number, unit: string): number | null {
  const u = fold(unit);
  return u in MASS_TO_TON ? value * MASS_TO_TON[u] : null;
}

export function parseNumber(s: string): number | null {
  const cleaned = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(/,/g, '.');
  const v = Number(cleaned);
  return Number.isFinite(v) ? v : null;
}

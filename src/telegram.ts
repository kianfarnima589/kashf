import * as cheerio from 'cheerio';
import * as XLSX from 'xlsx';
import { fold, normalizeText, parseDateInput, tehranJalaliStr, tehranTimeStr, toUtcStr, utcNowStr } from './normalize.ts';
import { classifyTelegramPost, Gazetteer } from './extract.ts';

export const TG_METHODS = ['auto', 'web', 'api'] as const;

export const TG_STATUS_FA: Record<string, string> = {
  new: 'استخراج نشده',
  running: 'در حال استخراج',
  ok: 'موفق',
  partial: 'ناقص (ادامه دارد)',
  no_preview: 'بدون پیش‌نمایش وب',
  needs_api: 'نیاز به ورود تلگرام',
  needs_join: 'نیاز به عضویت',
  not_found: 'یافت نشد',
  skipped: 'قابل استخراج نیست',
  error: 'خطا',
  cancelled: 'لغو شد',
};

export const TG_KIND_FA: Record<string, string> = {
  public: 'عمومی',
  invite: 'لینک دعوت',
  bot: 'ربات',
  invalid: 'نامعتبر',
};

export const TG_CLASS_FA: Record<string, string> = {
  DEMAND_SHIPPER: 'تقاضای صاحب بار',
  DEMAND_BROKER: 'تقاضا از واسطه',
  SUPPLY_OR_OTHER: 'عرضه ناوگان / سایر',
  NON_FA: 'غیرفارسی',
};

export const TG_MODE_FA: Record<string, string> = {
  road: 'جاده‌ای',
  rail: 'ریلی',
  sea: 'دریایی',
  air: 'هوایی',
  multimodal: 'چندوجهی',
};

export interface TgSettings {
  method: string;
  delay_s: number;
  jitter_s: number;
  timeout_s: number;
  retries: number;
  max_posts_per_channel: number;
  max_pages_per_run: number;
  since_date: string;
  update_max_pages: number;
  update_first_pages: number;
  recheck_posts: number;
  proxy: string;
  user_agent: string;
  respect_robots: boolean;
  api_id: string;
  api_hash: string;
  session: string;
  join_invites: boolean;
  flood_max_wait_s: number;
  auto_update_min: number;
  auto_export: boolean;
  pipeline_ingest: boolean;
  ingest_days: number;
}

export const TG_DEFAULTS: TgSettings = {
  method: 'auto',
  delay_s: 2.0,
  jitter_s: 1.0,
  timeout_s: 30,
  retries: 4,
  max_posts_per_channel: 0,
  max_pages_per_run: 0,
  since_date: '',
  update_max_pages: 50,
  update_first_pages: 3,
  recheck_posts: 20,
  proxy: '',
  user_agent: '',
  respect_robots: true,
  api_id: '',
  api_hash: '',
  session: 'data/tg_session',
  join_invites: false,
  flood_max_wait_s: 900,
  auto_update_min: 0,
  auto_export: true,
  pipeline_ingest: true,
  ingest_days: 14,
};

const TG_HOSTS = new Set(['t.me', 'www.t.me', 'telegram.me', 'www.telegram.me', 'telegram.dog']);

export function parseTgLink(link?: string | null) {
  let s = (link || '').trim();
  if (!s) return { kind: 'invalid', key: null as string | null };
  if (s.startsWith('@')) {
    s = 'https://t.me/' + s.slice(1);
  } else if (!/^[a-z]+:\/\//i.test(s)) {
    s = s.includes('/') ? 'https://' + s : 'https://t.me/' + s;
  }
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { kind: 'invalid', key: null as string | null, link };
  }
  if (!TG_HOSTS.has(u.hostname.toLowerCase())) {
    return { kind: 'invalid', key: null as string | null, link };
  }
  const parts = decodeURIComponent(u.pathname).split('/').filter(Boolean);
  if (parts[0] === 's') parts.shift();
  if (!parts.length) {
    return { kind: 'invalid', key: null as string | null, link };
  }
  if (parts[0] === 'joinchat' && parts.length > 1) {
    const h = parts[1];
    return { kind: 'invite', invite_hash: h, key: 'invite:' + h, link: `https://t.me/joinchat/${h}` };
  }
  if (parts[0].startsWith('+') && parts[0].length > 1) {
    const h = parts[0].slice(1);
    return { kind: 'invite', invite_hash: h, key: 'invite:' + h, link: `https://t.me/+${h}` };
  }
  const name = parts[0];
  if (!/^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(name)) {
    return { kind: 'invalid', key: null as string | null, link };
  }
  const kind = name.toLowerCase().endsWith('bot') ? 'bot' : 'public';
  return { kind, username: name, key: name.toLowerCase(), link: `https://t.me/${name}` };
}

const TG_COLS: Array<[string, string[]]> = [
  ['link', ['یوزرنیم', 'لینک', 'link', 'username', 'url', 'آدرس']],
  ['row_no', ['ردیف', 'row', '#']],
  ['section', ['بخش', 'section']],
  ['name', ['نام', 'name', 'title', 'عنوان']],
  ['declared_type', ['نوع', 'type']],
  ['category', ['دسته', 'category']],
  ['language', ['زبان', 'language']],
  ['declared_members', ['اعضا', 'members', 'عضو']],
  ['discovery_source', ['منبع', 'source']],
  ['note', ['یادداشت', 'note', 'توضیح']],
];

function rowsFromTable(rows: any[][]): { rows: Record<string, string | null>[]; byHeader: boolean } {
  for (let hi = 0; hi < Math.min(15, rows.length); hi++) {
    const header = rows[hi] || [];
    const cols: Record<string, number> = {};
    for (let ci = 0; ci < header.length; ci++) {
      const hf = fold(String(header[ci] ?? ''));
      if (!hf) continue;
      for (const [field, words] of TG_COLS) {
        if (!(field in cols) && words.some((w) => hf.includes(fold(w)))) {
          cols[field] = ci;
          break;
        }
      }
    }
    if ('link' in cols) {
      const out: Record<string, string | null>[] = [];
      for (const r of rows.slice(hi + 1)) {
        if (!r || cols.link >= r.length || !r[cols.link]) continue;
        const rec: Record<string, string | null> = {};
        for (const [f, ci] of Object.entries(cols)) {
          const val = ci < r.length ? r[ci] : null;
          rec[f] = val !== null && val !== undefined && String(val).trim() !== '' ? String(val).trim() : null;
        }
        out.push(rec);
      }
      if (out.length) return { rows: out, byHeader: true };
    }
  }
  const loose: Record<string, string | null>[] = [];
  for (const r of rows) {
    for (const v of r || []) {
      if (typeof v === 'string' && /t\.me\/|telegram\.me\//.test(v)) {
        loose.push({ link: v.trim() });
      }
    }
  }
  return { rows: loose, byHeader: false };
}

export function readChannelFile(data: Buffer, filename: string): Record<string, string | null>[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm') || lower.endsWith('.xls')) {
    const wb = XLSX.read(data, { type: 'buffer' });
    const withHeader: Record<string, string | null>[] = [];
    const loose: Record<string, string | null>[] = [];
    for (const name of wb.SheetNames) {
      const ws = wb.Sheets[name];
      const sheet = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: null });
      const res = rowsFromTable(sheet);
      if (res.byHeader) withHeader.push(...res.rows);
      else loose.push(...res.rows);
    }
    return withHeader.length ? withHeader : loose;
  }

  const text = data.toString('utf-8').replace(/^\uFEFF/, '');
  if (lower.endsWith('.csv')) {
    const wb = XLSX.read(text, { type: 'string' });
    const first = wb.Sheets[wb.SheetNames[0]];
    if (first) {
      const sheet = XLSX.utils.sheet_to_json<any[]>(first, { header: 1, defval: null });
      const res = rowsFromTable(sheet);
      if (res.rows.length) return res.rows;
    }
  }

  const out: Record<string, string | null>[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /(https?:\/\/\S+|@[A-Za-z]\w{2,31}|t\.me\/\S+)/.exec(line);
    if (m) {
      const link = m[1].replace(/[,;]+$/, '');
      const name = line.replace(m[1], '').replace(/^[ ,;\-\t]+|[ ,;\-\t]+$/g, '') || null;
      out.push({ link, name });
    }
  }
  return out;
}

export function parseTgCount(s?: string | null): number | null {
  const clean = (s || '').replace(/\u00a0/g, ' ').trim();
  const m = /(\d[\d ,.]*\d|\d)\s*([KkMm])?(?![A-Za-z])/.exec(clean);
  if (!m) return null;
  const v = Number(m[1].replace(/[ ,]/g, ''));
  if (!Number.isFinite(v)) return null;
  const mult = m[2]?.toLowerCase() === 'k' ? 1e3 : m[2]?.toLowerCase() === 'm' ? 1e6 : 1;
  return Math.round(v * mult);
}

export function parseTgPreview(htmlText: string, username: string) {
  const $ = cheerio.load(htmlText);
  const info: Record<string, any> = {};
  const titleEl = $('.tgme_channel_info_header_title, .tgme_page_title').first();
  if (titleEl.length) info.title = titleEl.text().trim();
  const descEl = $('.tgme_channel_info_description, .tgme_page_description').first();
  if (descEl.length) info.description = descEl.text().trim();

  $('.tgme_channel_info_counter').each((_, el) => {
    const typ = $(el).find('.counter_type').text().trim().toLowerCase();
    const val = parseTgCount($(el).find('.counter_value').text());
    if (typ.startsWith('subscriber') || typ.startsWith('member')) {
      info.subscribers = val;
      info.is_group = typ.startsWith('member');
    }
  });
  const extra = $('.tgme_page_extra').first();
  if (extra.length && info.subscribers === undefined) {
    const et = extra.text().toLowerCase();
    info.subscribers = parseTgCount(et);
    info.is_group = et.includes('member');
  }

  const hasHistory = $('.tgme_channel_history, .tgme_widget_message').length > 0;
  const posts: any[] = [];

  $('.tgme_widget_message').each((_, el) => {
    const msg = $(el);
    const dp = msg.attr('data-post') || '';
    if (!dp.includes('/')) return;
    const mid = Number(dp.split('/').pop());
    if (!Number.isInteger(mid)) return;

    let text = '';
    const links: string[] = [];
    msg.find('.tgme_widget_message_text').each((_, tel) => {
      const tNode = $(tel);
      if (
        tNode.hasClass('js-message_reply_text') ||
        tNode.closest('.tgme_widget_message_reply, .tgme_widget_message_link_preview').length > 0
      ) {
        return;
      }
      const clone = tNode.clone();
      clone.find('br').replaceWith('\n');
      text = clone.text().replace(/[ \t\u00a0]+\n/g, '\n').trim();
      tNode.find('a').each((_, a) => {
        const href = $(a).attr('href');
        if (href && href.startsWith('http')) links.push(href);
      });
      return false;
    });

    const dtAttr = msg.find('.tgme_widget_message_date time, time').first().attr('datetime');
    const views = parseTgCount(msg.find('.tgme_widget_message_views').first().text());
    const metaText = msg.find('.tgme_widget_message_meta').first().text().toLowerCase();
    const edited = metaText.includes('edited') ? 1 : 0;
    const author = msg.find('.tgme_widget_message_from_author').first().text().trim() || null;
    const fwEl = msg.find('.tgme_widget_message_forwarded_from_name, .tgme_widget_message_forwarded_from').first();
    let forwarded_from: string | null = null;
    if (fwEl.length) {
      forwarded_from = fwEl.text().replace(/^Forwarded from\s*/i, '').trim();
      if (fwEl.attr('href')) forwarded_from += ` (${fwEl.attr('href')})`;
    }
    const rpHref = msg.find('.tgme_widget_message_reply').first().attr('href') || '';
    const rm = /\/(\d+)(?:\?|$)/.exec(rpHref);
    const reply_to = rm ? Number(rm[1]) : null;

    const media: string[] = [];
    const mtypes = new Set<string>();
    if (msg.hasClass('service_message')) mtypes.add('service');
    msg.find('.tgme_widget_message_photo_wrap').each((_, p) => {
      mtypes.add('photo');
      const st = $(p).attr('style') || '';
      const bg = /background-image:\s*url\(['"]?([^'")]+)/.exec(st);
      media.push(`photo: ${bg ? bg[1] : $(p).attr('href') || ''}`);
    });
    if (msg.find('.tgme_widget_message_video_player').length) {
      mtypes.add('video');
      media.push('video');
    }
    if (msg.find('.tgme_widget_message_document_wrap').length) {
      mtypes.add('document');
      media.push('document: ' + msg.find('.tgme_widget_message_document_title').first().text().trim());
    }

    const hashtags = Array.from(new Set(text.match(/#[\w\u0600-\u06FF]+/g) || [])).sort();
    posts.push({
      msg_id: mid,
      date: toUtcStr(dtAttr),
      text,
      media_type: mtypes.size ? Array.from(mtypes).sort().join(',') : 'text',
      media: media.join('\n'),
      links: links.join('\n'),
      hashtags: hashtags.join(' '),
      views,
      forwards: null,
      replies: null,
      author,
      sender_id: null,
      forwarded_from,
      reply_to,
      edited,
      edit_date: null,
      grouped_id: null,
      url: `https://t.me/${username}/${mid}`,
    });
  });

  let before: number | null = null;
  const more = $('.tme_messages_more').first().attr('data-before');
  if (more && /^\d+$/.test(more)) before = Number(more);

  return { info, posts, has_history: hasHistory, before };
}

export async function fetchTgPreviewPage(username: string, before: number | null, settings: TgSettings) {
  const url = `https://t.me/s/${encodeURIComponent(username)}` + (before ? `?before=${before}` : '');
  const ua =
    settings.user_agent ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 SmartFreightDiscovery/1.0';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(5, settings.timeout_s || 30) * 1000);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': ua, 'Accept-Language': 'en-US,en;q=0.8,fa;q=0.6' },
      signal: controller.signal,
    });
    const text = await resp.text();
    return { status: resp.status, text };
  } finally {
    clearTimeout(timeout);
  }
}

export function saveSettingsPatch(cur: TgSettings, patch: Record<string, any>): TgSettings {
  const next = { ...cur };
  for (const [k, rawVal] of Object.entries(patch || {})) {
    if (!(k in TG_DEFAULTS)) continue;
    const def = (TG_DEFAULTS as any)[k];
    if (k === 'api_hash' && typeof rawVal === 'string' && (!rawVal || /^[•*]+$/.test(rawVal))) {
      continue;
    }
    let val: any = rawVal;
    if (typeof def === 'boolean') {
      val = typeof rawVal === 'boolean' ? rawVal : ['1', 'true', 'on', 'yes', 'بله'].includes(String(rawVal).trim().toLowerCase());
    } else if (typeof def === 'number') {
      val = Number(rawVal || 0);
      if (Number.isInteger(def)) val = Math.trunc(val);
      if (!Number.isFinite(val) || val < 0) throw new Error(`${k} نمی‌تواند منفی باشد`);
    } else {
      val = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();
    }
    if (k === 'method' && !TG_METHODS.includes(val)) {
      throw new Error('روش باید auto، web یا api باشد');
    }
    if (k === 'since_date' && val) {
      parseDateInput(val);
    }
    if (k === 'proxy' && val && !/^(https?|socks5h?):\/\/[^\s/]+:\d+\/?$/.test(val)) {
      throw new Error('پراکسی باید به شکل http://host:port یا socks5://host:port باشد');
    }
    (next as any)[k] = val;
  }
  if (next.delay_s < 0.5) next.delay_s = 0.5;
  return next;
}

export function publicSettings(s: TgSettings) {
  return { ...s, api_hash: s.api_hash ? '••••••••' : '' };
}

export function sleepMs(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export function classifyPostHelper(text: string, date: string | null, gaz: Gazetteer) {
  const res = classifyTelegramPost(text, date, gaz);
  return {
    klass: res.klass,
    class_conf: res.class_conf,
    fields: res.fields ? JSON.stringify(res.fields) : null,
  };
}

// ------------------------------------------------------------------ Excel Export (SheetJS)
function xlClean(v: any): string {
  const s = (v === null || v === undefined ? '' : String(v)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');
  return s.length <= 32000 ? s : s.slice(0, 32000) + ' …[بریده شد]';
}

function xlSheetName(ch: any, used: Set<string>): string {
  const base = (ch.username || 'invite_' + String(ch.invite_hash || ch.ch_id).slice(0, 10)).replace(/[\[\]:*?/\\']/g, '_');
  const num = String(ch.row_no || ch.ch_id).padStart(3, '0');
  const baseName = `${num}_${base}`.slice(0, 31);
  let k = baseName;
  let n = 2;
  while (used.has(k.toLowerCase())) {
    k = `${baseName.slice(0, 27)}_${n}`;
    n++;
  }
  used.add(k.toLowerCase());
  return k;
}

export function buildExportWorkbook(opts: {
  channels: any[];
  posts: any[];
  lastRunId: number | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  freightOnly?: boolean;
  includeEmpty?: boolean;
  title?: string;
}) {
  const wb = XLSX.utils.book_new();
  if (!wb.Workbook) wb.Workbook = {};
  wb.Workbook.Views = [{ RTL: true }];

  const d1 = opts.dateFrom ? parseDateInput(opts.dateFrom) : null;
  const d2 = opts.dateTo ? parseDateInput(opts.dateTo) : null;
  const lo = d1 ? toUtcStr(new Date(d1.getTime() - 210 * 60000)) : null;
  const hi = d2 ? toUtcStr(new Date(d2.getTime() + 86400000 - 210 * 60000)) : null;

  const filteredPosts = opts.posts.filter((p) => {
    if (lo && (!p.date || p.date < lo)) return false;
    if (hi && (!p.date || p.date >= hi)) return false;
    if (opts.freightOnly && !(p.klass || '').startsWith('DEMAND')) return false;
    return true;
  });

  const chMap = new Map(opts.channels.map((c) => [c.ch_id, c]));
  const counts = new Map<number, number>();
  for (const p of filteredPosts) {
    if (chMap.has(p.ch_id)) counts.set(p.ch_id, (counts.get(p.ch_id) || 0) + 1);
  }

  // 1. راهنما
  const guideRows = [
    [opts.title || 'سامانه کشف بار هوشمند', ''],
    ['تاریخ ساخت فایل', tehranJalaliStr(utcNowStr(), true) + ' (تهران)'],
    ['تعداد کانال در فهرست', String(opts.channels.length)],
    ['کانال دارای پست', String(opts.channels.filter((c) => counts.get(c.ch_id)).length)],
    ['تعداد پست در این فایل', String(filteredPosts.length)],
    ['فیلتر تاریخ', `${opts.dateFrom || 'ابتدا'} تا ${opts.dateTo || 'امروز'}`],
    ['فقط آگهی‌های بار', opts.freightOnly ? 'بله' : 'خیر'],
  ];
  const wsGuide = XLSX.utils.aoa_to_sheet(guideRows);
  wsGuide['!views'] = [{ rightToLeft: true }];
  XLSX.utils.book_append_sheet(wb, wsGuide, 'راهنما');

  // 2. فهرست کانال‌ها
  const used = new Set(['راهنما', 'فهرست کانال‌ها', 'تازه‌ها', 'آگهی‌های بار']);
  const sheetNames = new Map<number, string>();
  for (const ch of opts.channels) {
    if (counts.get(ch.ch_id) || opts.includeEmpty) {
      sheetNames.set(ch.ch_id, xlSheetName(ch, used));
    }
  }

  const idxHeaders = [
    'ردیف', 'نام (فهرست)', 'عنوان در تلگرام', 'یوزرنیم / لینک', 'بخش', 'نوع (فهرست)',
    'نوع لینک', 'دسته محتوا', 'زبان / کشور', 'اعضا', 'فعال', 'وضعیت', 'روش',
    'پست ذخیره‌شده', 'آگهی بار', 'اولین پست', 'آخرین پست', 'آخرین به‌روزرسانی',
    'تازه در آخرین اجرا', 'تاریخچه کامل؟', 'توضیح / خطا', 'شیت',
  ];
  const idxRows = opts.channels.map((ch) => [
    ch.row_no ?? '',
    xlClean(ch.name),
    xlClean(ch.title),
    xlClean(ch.username || ch.link),
    xlClean(ch.section),
    xlClean(ch.declared_type),
    TG_KIND_FA[ch.kind] || ch.kind || '',
    xlClean(ch.category),
    xlClean(ch.language),
    ch.subscribers ?? '',
    ch.enabled ? 'بله' : 'خیر',
    TG_STATUS_FA[ch.status] || ch.status || '',
    ch.method || '',
    counts.get(ch.ch_id) || 0,
    ch.n_freight || 0,
    tehranJalaliStr(ch.first_post_at),
    tehranJalaliStr(ch.last_post_at, true),
    tehranJalaliStr(ch.last_update_at, true),
    ch.last_run_id === opts.lastRunId ? ch.last_new || 0 : 0,
    ch.backfill_done ? 'بله' : 'خیر',
    xlClean(ch.last_error),
    sheetNames.get(ch.ch_id) || '— (بدون پست)',
  ]);
  const wsIdx = XLSX.utils.aoa_to_sheet([idxHeaders, ...idxRows]);
  wsIdx['!views'] = [{ rightToLeft: true }];
  XLSX.utils.book_append_sheet(wb, wsIdx, 'فهرست کانال‌ها');

  const postHeaders = [
    'شناسه پست', 'تاریخ شمسی', 'ساعت تهران', 'تاریخ و ساعت UTC', 'متن پست', 'نوع محتوا',
    'رسانه / پیوست', 'بازدید', 'نویسنده', 'بازارسال از', 'ویرایش‌شده', 'هشتگ‌ها',
    'تلفن‌ها', 'کشف بار: دسته', 'اطمینان', 'زبان', 'مربوط به ایران', 'مبدأ', 'مقصد', 'کالا', 'وزن (تن)',
    'کانتینر', 'روش حمل', 'بین‌المللی', 'پیوند پست', 'روش دریافت', 'تازه در آخرین اجرا',
  ];

  const formatPostRow = (p: any, withChannel = false) => {
    const f = p.fields_obj || {};
    const ch = chMap.get(p.ch_id);
    const row = [
      p.msg_id,
      tehranJalaliStr(p.date),
      tehranTimeStr(p.date),
      p.date || '',
      xlClean(p.text),
      p.media_type || '',
      xlClean(p.media),
      p.views ?? '',
      xlClean(p.author),
      xlClean(p.forwarded_from),
      p.edited ? 'بله' : '',
      xlClean(p.hashtags),
      (f.phones || []).join('، '),
      TG_CLASS_FA[p.klass] || p.klass || '',
      p.class_conf ?? '',
      f.lang || '',
      Object.keys(f).length ? (f.iran_related ? 'بله' : 'خیر') : '',
      f.origin || '',
      f.destination || '',
      f.commodity || '',
      f.quantity_t ?? '',
      f.containers ?? '',
      TG_MODE_FA[f.mode] || f.mode || '',
      Object.keys(f).length ? (f.international ? 'بله' : 'خیر') : '',
      p.url || '',
      p.method || '',
      opts.lastRunId && p.run_id === opts.lastRunId ? 'بله' : '',
    ];
    if (withChannel) {
      return [xlClean(ch?.title || ch?.name || ''), ch?.username || ch?.key || '', ...row];
    }
    return row;
  };

  // 3. تازه‌ها
  const newPosts = opts.lastRunId
    ? filteredPosts.filter((p) => p.run_id === opts.lastRunId && chMap.has(p.ch_id))
    : [];
  const wsNew = XLSX.utils.aoa_to_sheet([
    ['کانال', 'یوزرنیم', ...postHeaders],
    ...(newPosts.length ? newPosts.map((p) => formatPostRow(p, true)) : [['در آخرین اجرا پست تازه‌ای اضافه نشد.']]),
  ]);
  wsNew['!views'] = [{ rightToLeft: true }];
  XLSX.utils.book_append_sheet(wb, wsNew, 'تازه‌ها');

  // 4. آگهی‌های بار
  const freightPosts = filteredPosts.filter((p) => (p.klass || '').startsWith('DEMAND') && chMap.has(p.ch_id));
  const wsFr = XLSX.utils.aoa_to_sheet([
    ['کانال', 'یوزرنیم', ...postHeaders],
    ...(freightPosts.length ? freightPosts.map((p) => formatPostRow(p, true)) : [['آگهی باری تشخیص داده نشد.']]),
  ]);
  wsFr['!views'] = [{ rightToLeft: true }];
  XLSX.utils.book_append_sheet(wb, wsFr, 'آگهی‌های بار');

  // 5. شیت هر کانال
  let sheetCount = 0;
  for (const ch of opts.channels) {
    const sname = sheetNames.get(ch.ch_id);
    if (!sname) continue;
    const chPosts = filteredPosts.filter((p) => p.ch_id === ch.ch_id).sort((a, b) => b.msg_id - a.msg_id);
    const wsCh = XLSX.utils.aoa_to_sheet([
      postHeaders,
      ...(chPosts.length ? chPosts.map((p) => formatPostRow(p, false)) : [['پستی ذخیره نشده است']]),
    ]);
    wsCh['!views'] = [{ rightToLeft: true }];
    XLSX.utils.book_append_sheet(wb, wsCh, sname);
    sheetCount++;
  }

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return {
    buffer,
    stats: {
      channels: opts.channels.length,
      sheets: sheetCount,
      posts: filteredPosts.length,
      new: newPosts.length,
      freight: freightPosts.length,
    },
  };
}

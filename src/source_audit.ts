import fs from 'node:fs';
import * as yaml from 'js-yaml';
import { utcIsoNow } from './normalize.ts';

export interface SourceAuditItem {
  id: string;
  name: string;
  tier: string;
  kind: string;
  url: string | null;
  access: string;
  status: 'accessible' | 'blocked' | 'http_error' | 'network_error' | 'no_url';
  http_status: number | null;
  latency_ms: number | null;
  checked_at: string;
  alert: boolean;
  detail: string;
}

export interface SourceAuditResult {
  last_run_at: string | null;
  items: SourceAuditItem[];
  alerts: string[];
  total: number;
  accessible: number;
  unreachable: number;
  warnings: number;
}

const REGISTRY_HEADER =
  '# data/source_registry_phase1.yaml — ثبت منابع فاز ۱ (رده A و B) با وضعیت دسترسی\n' +
  '# وضعیت دسترسی: accessible (قابل خزش)، subscription (نیازمند اشتراک/مجوز)، blocked (مسدود)، unverified (تأیید نشده)\n' +
  '# این فایل با ابزار بازبینی منابع به‌روز می‌شود؛ بخش last_check نتیجه آخرین بررسی خودکار است.\n\n';

function esc(x: any): string {
  return String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export function loadSourceRegistry(registryPath: string): any[] {
  if (!fs.existsSync(registryPath)) return [];
  const doc = (yaml.load(fs.readFileSync(registryPath, 'utf-8')) as any) || {};
  return Array.isArray(doc.sources) ? doc.sources : [];
}

function saveSourceRegistry(registryPath: string, sources: any[]): void {
  const body = yaml.dump({ sources }, { lineWidth: 220, noRefs: true });
  fs.writeFileSync(registryPath, REGISTRY_HEADER + body, 'utf-8');
}

function normalizeUrl(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s.replace(/^\/+/, '')}`;
}

/** Extract a domain hint from the source name, e.g. "کدال (codal.ir)" → "codal.ir". */
function guessUrl(src: any): string | null {
  const explicit = normalizeUrl(src.url);
  if (explicit) return explicit;
  const m = /\(([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\)/i.exec(String(src.name || ''));
  return m ? `https://${m[1]}/` : null;
}

const BLOCK_MARKERS = [
  'just a moment',
  'cf-challenge',
  'checking your browser',
  'attention required',
  'access denied',
  'enable javascript and cookies',
];

export async function auditSource(
  src: any,
  opts: { timeoutMs?: number; contact?: string } = {}
): Promise<SourceAuditItem> {
  const url = guessUrl(src);
  const base: SourceAuditItem = {
    id: String(src.id || ''),
    name: String(src.name || src.id || ''),
    tier: String(src.tier || ''),
    kind: String(src.kind || ''),
    url: url || null,
    access: String(src.access || 'unverified'),
    status: 'no_url',
    http_status: null,
    latency_ms: null,
    checked_at: utcIsoNow(),
    alert: false,
    detail: '',
  };
  if (!url) {
    base.detail = 'نشانی مشخصی ثبت نشده؛ بازبینی دستی لازم است';
    return base;
  }
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': `KashfBarSourceAudit/1.0 (+${opts.contact || 'ops@example.com'})`,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      },
    });
    base.http_status = res.status;
    base.latency_ms = Date.now() - started;
    let text = '';
    try {
      text = (await res.text()).slice(0, 100_000).toLowerCase();
    } catch {
      // Body read failure still gives us a usable HTTP status.
    }
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      base.status = 'blocked';
      base.alert = true;
      base.detail = res.status === 429 ? 'محدودیت نرخ (HTTP 429)' : 'دسترسی مسدود (HTTP ' + res.status + ')';
      return base;
    }
    if (res.status < 200 || res.status >= 300) {
      base.status = 'http_error';
      base.alert = true;
      base.detail = `پاسخ خطا از سرور (HTTP ${res.status})`;
      return base;
    }
    if (text && BLOCK_MARKERS.some((m) => text.includes(m))) {
      base.status = 'blocked';
      base.alert = true;
      base.detail = 'صفحه چالش یا مسدودسازی برگشت داده شد';
      return base;
    }
    const looksHtml = text.includes('<html') || text.includes('<!doctype') || text.includes('<body');
    const looksJson = text.trimStart().startsWith('{') || text.trimStart().startsWith('[');
    if (text && !looksHtml && !looksJson) {
      base.status = 'http_error';
      base.alert = true;
      base.detail = 'ساختار پاسخ مورد انتظار نیست (HTML یا JSON نبود)';
      return base;
    }
    base.status = 'accessible';
    base.detail = `پاسخ سالم (${looksJson ? 'JSON' : 'HTML'}) در ${base.latency_ms} میلی‌ثانیه`;
    return base;
  } catch (e: any) {
    // Network failure only means this server cannot reach the source.
    // It is not proof of blocking or a structure change, so do not raise an alert.
    base.latency_ms = Date.now() - started;
    base.status = 'network_error';
    base.alert = false;
    const msg = String(e?.name === 'TimeoutError' || e?.code === 'ABORT_ERR' ? 'پایان زمان انتظار' : e?.message || e);
    base.detail = `از این سرور قابل دسترسی نیست (خطای شبکه: ${msg})`;
    return base;
  }
}

/**
 * Check all sources in the registry, update data/source_registry_phase1.yaml
 * (access + last_check) and return a summary.
 */
export async function auditSources(
  registryPath: string,
  opts: { timeoutMs?: number; contact?: string; concurrency?: number } = {}
): Promise<SourceAuditResult> {
  const sources = loadSourceRegistry(registryPath);
  const concurrency = Math.max(1, Math.min(4, opts.concurrency ?? 3));
  const items: SourceAuditItem[] = new Array(sources.length);
  let cursor = 0;
  async function worker() {
    while (cursor < sources.length) {
      const i = cursor++;
      items[i] = await auditSource(sources[i], opts);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const byId = new Map(items.map((it) => [it.id, it]));
  for (const src of sources) {
    const it = byId.get(String(src.id || ''));
    if (!it) continue;
    src.last_check = {
      at: it.checked_at,
      status: it.status,
      http_status: it.http_status,
      detail: it.detail,
    };
    if (it.status === 'accessible') src.access = 'accessible';
    else if (it.status === 'blocked' || it.status === 'http_error') src.access = 'blocked';
    // network_error: keep the previous access value; this server may simply be unable to reach the source.
  }
  if (sources.length) saveSourceRegistry(registryPath, sources);

  const alerts = items.filter((it) => it.alert).map((it) => it.id);
  const warnings = alerts.length + items.filter((it) => it.status === 'no_url').length;
  return {
    last_run_at: utcIsoNow(),
    items,
    alerts,
    total: items.length,
    accessible: items.filter((it) => it.status === 'accessible').length,
    unreachable: items.filter((it) => it.status === 'network_error').length,
    warnings,
  };
}

export function renderSourceAuditPage(store: any): string {
  const res: SourceAuditResult =
    store.sourceAudit || ({ last_run_at: null, items: [], alerts: [], total: 0, accessible: 0, unreachable: 0, warnings: 0 } as SourceAuditResult);
  const registry = loadSourceRegistry(store.registryPath());
  const regById = new Map(registry.map((s: any) => [String(s.id), s]));
  const byId = new Map((res.items || []).map((it) => [it.id, it]));
  const rows = registry
    .map((s: any) => {
      const it = byId.get(String(s.id)) as SourceAuditItem | undefined;
      const status = it?.status || 'unverified';
      const label =
        status === 'accessible'
          ? 'دسترس‌پذیر'
          : status === 'blocked'
          ? 'مسدود / محدود'
          : status === 'http_error'
          ? 'خطای HTTP'
          : status === 'network_error'
          ? 'از این سرور در دسترس نیست'
          : status === 'no_url'
          ? 'بازبینی دستی'
          : 'بررسی‌نشده';
      const cls = status === 'accessible' ? 'ok' : it?.alert ? 'bad' : '';
      return `<tr><td><b>${esc(s.id)}</b><div class="small">${esc(s.name)}</div></td><td>${esc(s.tier)}</td><td>${esc(s.kind)}</td><td>${
        s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a>` : '—'
      }</td><td><span class="tag ${cls}">${esc(label)}</span></td><td class="small">${esc(it?.detail || s.last_check?.detail || s.note || '')}</td><td class="small tnum">${esc(
        it?.checked_at || s.last_check?.at || '—'
      )}</td></tr>`;
    })
    .join('');

  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>سلامت منابع — سامانه کشف بار هوشمند</title>
<link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}body{font-family:Vazirmatn,"Segoe UI",Tahoma,sans-serif;direction:rtl;margin:0;background:#F5F7FA;color:#0F172A;font-size:14px;line-height:1.7}
header{background:#fff;border-bottom:1px solid #DFE6EE;padding:12px 24px;display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap}
header a{color:#334155;text-decoration:none;font-weight:500;font-size:13px}header a:hover{color:#0F2942;text-decoration:underline}
main{max-width:1200px;margin:0 auto;padding:24px}
h1{font-size:20px;color:#0F2942;margin:0 0 8px}
.banner{background:#fff;border:1px solid #DFE6EE;border-radius:10px;padding:12px 16px;margin:14px 0 18px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;font-size:13px}
button{padding:8px 16px;border-radius:7px;border:1px solid #0F2942;background:#0F2942;color:#fff;font-family:inherit;font-size:13px;cursor:pointer}
button:disabled{opacity:.6;cursor:default}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #DFE6EE;border-radius:10px;overflow:hidden;font-size:13px}
th{background:#EFF3F8;text-align:right;padding:10px;border-bottom:1px solid #DFE6EE;white-space:nowrap}
td{padding:9px 10px;border-bottom:1px solid #EDF1F6;vertical-align:top}
.small{font-size:12px;color:#64748B}
.tag{display:inline-block;padding:2px 9px;border-radius:5px;font-size:12px;font-weight:600;background:#EFF3F8;color:#334155}
.tag.ok{background:#F0FDF4;color:#15803D}.tag.bad{background:#FEF2F2;color:#B91C1C}
.tnum{direction:ltr;unicode-bidi:embed}
.warn{background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;border-radius:8px;padding:10px 14px;margin-bottom:14px;font-size:13px}
</style></head><body>
<header><strong style="color:#0F2942;font-size:15px">سلامت منابع فاز ۱</strong>
<nav style="display:flex;gap:16px"><a href="/">داشبورد</a><a href="/review">صف بررسی</a><a href="/report">گزارش</a></nav></header>
<main>
<h1>بازبینی دسترسی و پایش سلامت منابع</h1>
<div class="small">هر منبع دوره‌ای بررسی می‌شود: وضعیت HTTP، پاسخ سالم، و مسدودسازی. نتیجه در فایل ثبت منابع ذخیره می‌شود.</div>
<div class="banner">
  <span>آخرین اجرا: <b class="tnum">${esc(res.last_run_at || 'هنوز اجرا نشده')}</b></span>
  <span>منابع: <b class="tnum">${registry.length}</b></span>
  <span>دسترس‌پذیر: <b class="tnum">${res.accessible}</b></span>
  <span>از این سرور در دسترس نیست: <b class="tnum">${res.unreachable ?? res.items.filter((it) => it.status === 'network_error').length}</b></span>
  <span>هشدار: <b class="tnum">${res.warnings}</b></span>
  <button id="runBtn" data-token="${esc(store.token)}" onclick="runAudit(this)">اجرای بازبینی</button>
  <span id="runMsg" class="small"></span>
</div>
${res.alerts?.length ? `<div class="warn">هشدار منابع: ${esc(res.alerts.join('، '))} — این منابع پاسخ ۴۰۳/۴۲۹، صفحه مسدودسازی یا خطای ساختار دادند.</div>` : ''}
<table><tr><th>منبع</th><th>رده</th><th>نوع</th><th>نشانی</th><th>وضعیت</th><th>توضیح</th><th>زمان بررسی</th></tr>${rows}</table>
<p class="small" style="margin-top:12px">توجه: «از این سرور در دسترس نیست» یعنی سرور فعلی نتوانست به منبع وصل شود. این وضعیت به معنی مسدود بودن منبع نیست و هشدار محسوب نمی‌شود. هشدار فقط برای پاسخ ۴۰۳/۴۲۹، صفحه مسدودسازی یا خطای HTTP/ساختار ثبت می‌شود.</p>
</main>
<script>
window.runAudit=function(btn){
  var tok=btn.getAttribute('data-token'); btn.disabled=true; var old=btn.textContent; btn.textContent='در حال بررسی...';
  document.getElementById('runMsg').textContent='بررسی منابع ممکن است چند ثانیه طول بکشد...';
  fetch('/api/source_audit/run',{method:'POST',headers:{'Content-Type':'application/json','X-Token':tok},body:'{}'})
   .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j;});})
   .then(function(){location.reload();})
   .catch(function(e){btn.disabled=false;btn.textContent=old;document.getElementById('runMsg').textContent='خطا: '+(e.message||e);});
};
</script></body></html>`;
}

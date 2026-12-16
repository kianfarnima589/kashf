import { AppStore, Opportunity, REVIEW_ROUTES, ROUTE_FA } from './store.ts';
import { AI_MODELS } from './ai.ts';

function esc(x: any): string {
  return String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function rvVal(merged: Record<string, any>, k: string): any {
  const v = merged[k]?.value;
  if (Array.isArray(v)) return v.map((i) => i?.value);
  return v && typeof v === 'object' ? v.value : null;
}

function rvHighlight(text: string, fields: Record<string, any>): string {
  const spans: Array<[number, number, string]> = [];
  for (const [k, v] of Object.entries(fields || {})) {
    const list = Array.isArray(v) ? v : [v];
    for (const item of list) {
      const sp = item?.span;
      if (Array.isArray(sp) && sp[0] >= 0 && sp[0] < sp[1] && sp[1] <= text.length) {
        spans.push([sp[0], sp[1], k]);
      }
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out: string[] = [];
  let pos = 0;
  for (const [s, e, k] of spans) {
    if (s < pos) continue;
    out.push(esc(text.slice(pos, s)));
    out.push(`<mark title="${esc(k)}">${esc(text.slice(s, e))}</mark>`);
    pos = e;
  }
  out.push(esc(text.slice(pos)));
  return out.join('');
}

const RV_LABELS: Array<[string, string, string]> = [
  ['VALID_CURRENT', 'معتبر و جاری', 'ok'],
  ['WON', 'قرارداد بسته شد', 'ok'],
  ['VALID_EXPIRED', 'معتبر ولی منقضی', 'mid'],
  ['BROKER', 'واسطه', 'mid'],
  ['UNREACHABLE', 'تماس ممکن نشد', 'neutral'],
  ['FAKE', 'جعلی', 'bad'],
];

const SHARED_FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Vazirmatn:wght@400;500;600;700&display=swap" rel="stylesheet">`;

const RV_CSS = `:root{--navy:#0F2942;--navy2:#1E3A5F;--accent:#D97706;--bg:#F5F7FA;--surface:#FFFFFF;--soft:#EFF3F8;--line:#DFE6EE;--line-soft:#EDF1F6;--ink:#0F172A;--ink2:#334155;--muted:#64748B;--ok:#15803D;--ok-bg:#F0FDF4;--ok-bd:#BBF7D0;--warn:#B45309;--warn-bg:#FFFBEB;--warn-bd:#FDE68A;--bad:#B91C1C;--bad-bg:#FEF2F2;--bad-bd:#FECACA;--info:#1D4ED8;--info-bg:#EFF6FF;--info-bd:#BFDBFE}
*{box-sizing:border-box}
body{font-family:Vazirmatn,"Segoe UI",Tahoma,sans-serif;direction:rtl;margin:0;background:var(--bg);color:var(--ink);font-size:14px;line-height:1.65}
a{color:var(--info);text-decoration:none}a:hover{text-decoration:underline}
.tnum,.mono{font-family:"IBM Plex Mono",Consolas,Vazirmatn,monospace;font-variant-numeric:tabular-nums;direction:ltr;unicode-bidi:embed}
header.topbar{background:var(--surface);border-bottom:1px solid var(--line);padding:12px 24px;display:flex;gap:20px;align-items:center;justify-content:space-between;position:sticky;top:0;z-index:10;flex-wrap:wrap}
.brand-row{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.brand-title{font-size:15px;font-weight:700;color:var(--navy);white-space:nowrap}
.nav-links{display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:13px}
.nav-links a{color:var(--ink2);font-weight:500;white-space:nowrap;padding:4px 0;border-bottom:2px solid transparent}
.nav-links a:hover{color:var(--navy);border-bottom-color:var(--navy);text-decoration:none}
.top-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.top-controls label{font-size:12px;color:var(--muted);display:flex;align-items:center;gap:6px;white-space:nowrap}
input,select,button{font-family:inherit;font-size:13px;border-radius:7px;transition:border-color .16s ease,background-color .16s ease}
input,select{padding:7px 10px;border:1px solid var(--line);background:var(--surface);color:var(--ink);min-height:36px}
input:focus-visible,select:focus-visible,button:focus-visible{outline:2px solid var(--navy);outline-offset:2px}
button{padding:7px 14px;border:1px solid var(--line);cursor:pointer;background:var(--surface);color:var(--ink);font-weight:500;white-space:nowrap;min-height:36px}
button:hover{border-color:var(--navy2);background:var(--soft)}
button.ok{background:var(--ok);color:#fff;border-color:var(--ok)}button.ok:hover{filter:brightness(.95)}
button.bad{background:var(--bad);color:#fff;border-color:var(--bad)}button.bad:hover{filter:brightness(.95)}
button.mid{background:var(--accent);color:#fff;border-color:var(--accent)}button.mid:hover{filter:brightness(.95)}
button.ai-btn{background:var(--navy);color:#fff;border-color:var(--navy)}button.ai-btn:hover{background:var(--navy2)}
main{padding:24px;max-width:1280px;margin:0 auto}
.msg{background:var(--ok-bg);border:1px solid var(--ok-bd);color:var(--ok);border-radius:8px;padding:10px 14px;margin-bottom:16px;font-size:13px}
.proto{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin-bottom:18px;font-size:13px;color:var(--ink2)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;margin-bottom:16px;padding:18px 20px}
.top{display:flex;gap:12px;align-items:baseline;flex-wrap:wrap;padding-bottom:12px;border-bottom:1px solid var(--line-soft)}
.score{font-size:20px;font-weight:700;color:var(--navy)}
.st-tag{display:inline-flex;align-items:center;padding:2px 9px;border-radius:5px;font-size:12px;font-weight:600;border:1px solid transparent}
.human_review{background:var(--warn-bg);color:var(--warn);border-color:var(--warn-bd)}
.legal_review{background:var(--info-bg);color:var(--info);border-color:var(--info-bd)}
.audit_sample{background:var(--soft);color:var(--ink2);border-color:var(--line)}
.meta-inline{font-size:12px;color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px 20px;margin:14px 0;font-size:13px}
@media(max-width:860px){.grid{grid-template-columns:1fr 1fr}}
@media(max-width:560px){.grid{grid-template-columns:1fr}}
.k{color:var(--muted)}
.flags{color:var(--bad);font-size:13px;margin:6px 0;font-weight:500}
.expl{font-size:13px;background:var(--soft);padding:9px 12px;border-radius:7px;color:var(--ink2)}
.call{background:var(--info-bg);border:1px solid var(--info-bd);color:var(--ink);padding:9px 12px;border-radius:7px;font-size:13px;margin-top:10px}
.ev{border-top:1px solid var(--line-soft);margin-top:12px;padding-top:10px}
.ev .t{white-space:pre-wrap;line-height:1.9;font-size:13.5px;margin-top:4px;color:var(--ink)}
mark{background:#FDE68A;color:var(--ink);padding:0 3px;border-radius:3px}
form.lab{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:14px;padding-top:12px;border-top:1px solid var(--line-soft)}
form.lab input[name=notes]{flex:1;min-width:220px}
.ai-box{margin-top:12px;padding:12px 14px;border-radius:8px;background:var(--soft);border:1px solid var(--line);font-size:13px;white-space:pre-wrap;line-height:1.85;display:none}
.empty{padding:40px;text-align:center;color:var(--muted);background:var(--surface);border:1px solid var(--line);border-radius:10px}`;

const RV_JS = `(function(){
 function getName(){try{return localStorage.getItem('freight_reviewer')||'';}catch(e){return '';}}
 function setName(v){try{localStorage.setItem('freight_reviewer',v);}catch(e){}}
 var rv=document.getElementById('rv'); if(!rv) return;
 rv.value=getName();
 rv.addEventListener('input',function(){setName(rv.value.trim());});
 var forms=document.querySelectorAll('form.post');
 for(var k=0;k<forms.length;k++){(function(f){f.addEventListener('submit',function(e){
  var name=rv.value.trim();
  if(!name&&f.classList.contains('lab')){e.preventDefault();var hint=document.getElementById('rvHint');if(hint){hint.textContent='ابتدا نام بررسی‌کننده را بالای صفحه وارد کنید.';hint.style.display='block';}rv.focus();return;}
  var h=f.querySelector('input[name=reviewer]'); if(h) h.value=name;});})(forms[k]);}
  var inbox=document.body.getAttribute('data-inbox')==='1';
 if(inbox){
  document.addEventListener('keydown',function(e){
   var t=e.target||{}; var tag=(t.tagName||'').toLowerCase();
   if(tag==='input'||tag==='textarea'||tag==='select') return;
   var f=document.querySelector('form.lab'); if(!f) return;
   var k=e.key;
   if(/^[1-6]$/.test(k)){var btns=f.querySelectorAll('button[name=label]');var b=btns[Number(k)-1];if(b){e.preventDefault();b.click();}}
   else if(k==='s'||k==='S'){var a=document.getElementById('skipLink');if(a){e.preventDefault();a.click();}}
  });
 }
 window.analyzeOpp=function(oppId,btn){
  var box=document.getElementById('ai_'+oppId), sel=document.getElementById('aiModel'), tok=btn.getAttribute('data-token');
  if(!box) return;
  btn.disabled=true; var old=btn.textContent; btn.textContent='در حال تحلیل...';
  box.style.display='block'; box.textContent='در حال دریافت تحلیل از مدل هوش مصنوعی...';
  fetch('/api/ai/analyze_opp',{method:'POST',headers:{'Content-Type':'application/json','X-Token':tok},body:JSON.stringify({opp_id:oppId,model:sel?sel.value:''})})
   .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j;});})
   .then(function(j){
    var meta='مدل: '+j.model+' ('+Math.round((j.latencyMs||0)/100)/10+'s'+(j.cached?' · کش':'')+')\n\n';
    box.textContent=meta+(j.content||'پاسخی دریافت نشد');
   })
   .catch(function(e){box.textContent='خطا: '+(e.message||String(e));})
   .finally(function(){btn.disabled=false;btn.textContent=old;});
 };
})();`;

function getQueueItems(store: AppStore, routes: readonly string[], includeLabeled: boolean) {
  const rank = new Map(REVIEW_ROUTES.map((r, i) => [r, i]));
  const rows = store.opportunities
    .filter((o) => o.status === 'open' && routes.includes(o.route))
    .sort((a, b) => (rank.get(a.route as any) ?? 9) - (rank.get(b.route as any) ?? 9) || b.score - a.score)
    .slice(0, 200);

  const out: Array<{ opp: Opportunity; evidence: any[]; org: any; last: any }> = [];
  for (const o of rows) {
    const fbs = store.feedback.filter((f) => f.opp_id === o.opp_id);
    const last = fbs.length ? fbs[fbs.length - 1] : null;
    if (last && !includeLabeled) continue;
    const evs = store.evidence.filter((e) => e.opp_id === o.opp_id).sort((a, b) => a.evidence_id - b.evidence_id);
    const nid = rvVal(o.fields_merged, 'national_id');
    const issuer = rvVal(o.fields_merged, 'issuer_name');
    const org = store.orgLookup(nid, issuer);
    out.push({ opp: o, evidence: evs, org, last });
  }
  return out;
}

export function renderReviewPage(store: AppStore, params: Record<string, string>, msg?: string): string {
  const route = params.route;
  const routes = (REVIEW_ROUTES as readonly string[]).includes(route) ? [route] : REVIEW_ROUTES;
  const include = params.labeled === '1';
  const inbox = params.inbox === '1' && !include;
  const allItems = getQueueItems(store, routes, include);
  const offset = inbox
    ? Math.max(0, Math.min(Math.max(0, allItems.length - 1), Math.trunc(Number(params.offset || 0)) || 0))
    : 0;
  const items = inbox ? allItems.slice(offset, offset + 1) : allItems;
  const counts: Record<string, number> = {};
  for (const r of REVIEW_ROUTES) counts[r] = getQueueItems(store, [r], false).length;
  const totalOpen = Object.values(counts).reduce((a, b) => a + b, 0);

  const backParts: string[] = [];
  if (route && (REVIEW_ROUTES as readonly string[]).includes(route)) backParts.push(`route=${encodeURIComponent(route)}`);
  if (include) backParts.push('labeled=1');
  if (inbox) backParts.push('inbox=1');
  if (inbox && offset > 0) backParts.push(`offset=${offset}`);
  const back = '/review' + (backParts.length ? '?' + backParts.join('&') : '');
  const skipParts = ['inbox=1', `offset=${offset + 1}`];
  if (route && (REVIEW_ROUTES as readonly string[]).includes(route)) skipParts.push(`route=${encodeURIComponent(route)}`);
  const skipHref = '/review?' + skipParts.join('&');
  const inboxBanner = inbox
    ? `<div class="proto">حالت بازبینی سریع: مورد <b class="tnum">${offset + 1}</b> از <b class="tnum">${allItems.length}</b> · فقط یک مورد نمایش داده می‌شود. کلیدهای <b>1</b> تا <b>6</b> برچسب را ثبت می‌کنند و کلید <b>S</b> مورد را رد می‌کند.${
        offset + 1 < allItems.length ? ` · <a id="skipLink" href="${skipHref}">رد کردن این مورد (S)</a>` : ''
      }</div>`
    : '';

  const nav = [
    `<a href="/">بازگشت به داشبورد</a>`,
    `<a href="/review">همه (${totalOpen})</a>`,
    `<a href="/review?inbox=1">بازبینی سریع</a>`,
    ...REVIEW_ROUTES.map((r) => `<a href="/review?route=${r}">${esc(ROUTE_FA[r])} (${counts[r]})</a>`),
    `<a href="/review?labeled=1">برچسب‌خورده‌ها</a>`,
    `<a href="/source-audit">سلامت منابع</a>`,
  ].join('');

  const cards = items.map((it) => {
    const o = it.opp;
    const m = o.fields_merged;
    const qty = rvVal(m, 'quantity_t');
    const cont = rvVal(m, 'containers');
    const amount =
      typeof qty === 'number'
        ? `${qty} تن`
        : cont && typeof cont === 'object'
        ? `${cont.count} کانتینر ${cont.size || ''}`
        : '—';
    const phones: string[] = rvVal(m, 'phones') || [];
    const official = String(it.org?.official_phones || '')
      .split(';')
      .filter(Boolean);

    const evHtml = it.evidence
      .map((e) => {
        const link =
          e.url && (e.url.startsWith('http://') || e.url.startsWith('https://'))
            ? ` · <a href="${esc(e.url)}" target="_blank" rel="noopener">مشاهده منبع</a>`
            : '';
        return `<div class="ev"><div class="meta-inline">شاهد <span class="tnum">${e.evidence_id}</span> · ${esc(e.source_id)} · رده ${esc(e.tier)} · <span class="tnum">${esc((e.published_at || '').slice(0, 16))}</span>${link}</div><div class="t">${rvHighlight(e.norm_text || '', e.fields)}</div></div>`;
      })
      .join('');

    const btns = RV_LABELS.map(([lab, fa, c], i) => `<button class="${c}" name="label" value="${lab}" title="کلید ${i + 1}">${inbox ? `${i + 1}. ` : ''}${fa}</button>`).join('');

    return `<div class="card" id="${esc(o.opp_id)}">
      <div class="top">
        <span class="score tnum">${o.score.toFixed(3)}</span>
        <span class="st-tag ${esc(o.route)}">${esc(ROUTE_FA[o.route] || o.route)}</span>
        <span class="meta-inline mono">${esc(o.opp_id)}</span>
        <span class="meta-inline">اعتبار <span class="tnum">${o.p_valid.toFixed(2)}</span> · تازگی <span class="tnum">${o.freshness.toFixed(2)}</span> · ارزش <span class="tnum">${o.value.toFixed(2)}</span> · انسجام <span class="tnum">${o.consistency.toFixed(2)}</span> · ${o.n_independent} شاهد مستقل از ${o.n_evidence} · رده ${esc(o.best_tier)} · زبان ${esc(o.lang || 'fa')}${o.iran_related ? '' : ' · غیرایرانی'}</span>
      </div>
      <div class="grid">
        <div><span class="k">مسیر: </span><b>${esc(rvVal(m, 'origin') || '؟')} ← ${esc(rvVal(m, 'destination') || '؟')}</b></div>
        <div><span class="k">کالا و مقدار: </span>${esc(rvVal(m, 'commodity') || '—')} · <span class="tnum">${esc(amount)}</span></div>
        <div><span class="k">روش حمل: </span>${esc(rvVal(m, 'mode') || '—')}</div>
        <div><span class="k">صاحب بار: </span>${esc(rvVal(m, 'issuer_name') || 'نامشخص')}${rvVal(m, 'national_id') ? ` · شناسه ملی <span class="mono">${esc(rvVal(m, 'national_id'))}</span>` : ''}</div>
        <div><span class="k">مهلت: </span><span class="tnum">${esc(rvVal(m, 'deadline') || '—')}</span></div>
        <div><span class="k">انطباق: </span>${esc(o.compliance)}${o.compliance_hits.length ? ' — ' + esc(o.compliance_hits.join('، ')) : ''}</div>
      </div>
      ${o.risk_flags.length ? `<div class="flags">هشدار ریسک: ${esc(o.risk_flags.join('، '))}</div>` : ''}
      <div class="expl">${esc(o.explanation)}</div>
      <div class="call"><b>مسیر تماس:</b> ${
        official.length
          ? `شماره رسمی ${esc(it.org?.name)}: <span class="mono">${esc(official.join('، '))}</span> (اولویت تماس با شماره رسمی است)`
          : 'شماره رسمی در ثبت سازمان‌ها ثبت نشده؛ از سایت یا روزنامه رسمی استعلام بگیرید'
      }${phones.length ? ` · شماره درج‌شده در آگهی: <span class="mono">${esc(phones.join('، '))}</span>` : ''}</div>
      ${evHtml}
      ${it.last ? `<div class="meta-inline" style="margin-top:8px">آخرین برچسب: ${esc(it.last.label)} توسط ${esc(it.last.reviewer)} · <span class="tnum">${esc(it.last.created_at)}</span></div>` : ''}
      <div class="ai-box" id="ai_${esc(o.opp_id)}"></div>
      <form class="lab post" method="post" action="/review/label">
        <input type="hidden" name="token" value="${esc(store.token)}">
        <input type="hidden" name="opp_id" value="${esc(o.opp_id)}">
        <input type="hidden" name="reviewer" value="">
        <input type="hidden" name="back" value="${esc(back)}">
        <input name="notes" placeholder="یادداشت نتیجه تماس یا شماره رسمی...">
        ${btns}
        <button type="button" class="ai-btn" data-token="${esc(store.token)}" onclick="analyzeOpp('${esc(o.opp_id)}',this)">تحلیل هوشمند</button>
      </form>
    </div>`;
  });

  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>صف بررسی — سامانه کشف بار هوشمند</title>${SHARED_FONTS}<style>${RV_CSS}</style></head><body data-inbox="${inbox ? '1' : '0'}">
  <header class="topbar">
    <div class="brand-row">
      <span class="brand-title">صف بررسی انسانی کشف بار</span>
      <nav class="nav-links">${nav}</nav>
    </div>
    <div class="top-controls">
      <label>بررسی‌کننده <input id="rv" size="13" placeholder="نام شما"></label>
      <label>مدل <select id="aiModel">${AI_MODELS.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</select></label>
      <form class="post" method="post" action="/review/rescore" style="margin:0">
        <input type="hidden" name="token" value="${esc(store.token)}">
        <input type="hidden" name="reviewer" value="">
        <input type="hidden" name="back" value="${esc(back)}">
        <button>امتیازدهی دوباره</button>
      </form>
    </div>
  </header>
  <main>
    ${msg ? `<div class="msg">${esc(msg)}</div>` : ''}
    <div id="rvHint" class="msg" style="display:none;background:var(--bad-bg);border-color:var(--bad-bd);color:var(--bad)"></div>
    <div class="proto">پروتکل عملیات: پیش از تأیید نهایی با شماره رسمی شرکت تماس بگیرید. برچسب «معتبر و جاری» فرصت‌های رده D را پس از امتیازدهی دوباره به نمایش مستقیم منتقل می‌کند.</div>
    ${inboxBanner}
    ${cards.length ? cards.join('') : '<div class="empty">صف بررسی خالی است.</div>'}
  </main>
  <script>${RV_JS}</script></body></html>`;
}

export function renderReportPage(store: AppStore): string {
  const CSS = `:root{--navy:#0F2942;--accent:#D97706;--bg:#F5F7FA;--surface:#FFFFFF;--soft:#EFF3F8;--line:#DFE6EE;--ink:#0F172A;--ink2:#334155;--muted:#64748B;--ok:#15803D;--ok-bg:#F0FDF4;--ok-bd:#BBF7D0;--warn:#B45309;--warn-bg:#FFFBEB;--warn-bd:#FDE68A;--bad:#B91C1C;--bad-bg:#FEF2F2;--bad-bd:#FECACA;--info:#1D4ED8;--info-bg:#EFF6FF;--info-bd:#BFDBFE}
*{box-sizing:border-box}
body{font-family:Vazirmatn,"Segoe UI",Tahoma,sans-serif;direction:rtl;margin:0;color:var(--ink);background:var(--bg);font-size:14px;line-height:1.6}
header.topbar{background:var(--surface);border-bottom:1px solid var(--line);padding:12px 24px;display:flex;align-items:center;justify-content:space-between;gap:16px;position:sticky;top:0;z-index:10}
header.topbar a{color:var(--ink2);text-decoration:none;font-weight:500;font-size:13px}
header.topbar a:hover{color:var(--navy);text-decoration:underline}
main{max-width:1360px;margin:0 auto;padding:24px}
h1{color:var(--navy);margin:0 0 6px;font-size:22px;text-wrap:balance}
h2{color:var(--navy);font-size:16px;margin:24px 0 10px;padding-bottom:8px;border-bottom:1px solid var(--line)}
.summary-line{color:var(--muted);font-size:13px;margin-bottom:14px}
.banner{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:18px;font-size:13px;color:var(--ink2)}
.tbl-wrap{background:var(--surface);border:1px solid var(--line);border-radius:10px;overflow:auto}
table{border-collapse:collapse;width:100%;font-size:13px}
th{background:var(--soft);color:var(--navy);padding:10px 10px;text-align:right;font-weight:600;border-bottom:1px solid var(--line);white-space:nowrap}
td{border-bottom:1px solid #EDF1F6;padding:9px 10px;vertical-align:top}
tr:hover td{background:#F8FAFC}
.st-tag{display:inline-block;padding:2px 8px;border-radius:5px;font-size:11.5px;font-weight:600;border:1px solid transparent;white-space:nowrap}
.direct{background:var(--ok-bg);color:var(--ok);border-color:var(--ok-bd)}
.human_review{background:var(--warn-bg);color:var(--warn);border-color:var(--warn-bd)}
.legal_review{background:var(--info-bg);color:var(--info);border-color:var(--info-bd)}
.audit_sample,.archive{background:var(--soft);color:var(--ink2);border-color:var(--line)}
.blocked{background:var(--bad-bg);color:var(--bad);border-color:var(--bad-bd)}
.small{font-size:12px;color:var(--muted)}.tnum,.mono{font-family:"IBM Plex Mono",Consolas,Vazirmatn,monospace;font-variant-numeric:tabular-nums;direction:ltr;unicode-bidi:embed}`;

  const opps = store.opportunities.filter((o) => o.status === 'open').sort((a, b) => b.score - a.score);
  const counts: Record<string, number> = {};
  for (const o of opps) counts[o.route] = (counts[o.route] || 0) + 1;
  const audit = store.verifyAudit();
  const head = store.auditLog.length ? store.auditLog[store.auditLog.length - 1].hash : '';
  const today = new Date().toISOString().slice(0, 10);

  const oppRows = opps
    .map((o) => {
      const m = o.fields_merged;
      const route = `${esc(rvVal(m, 'origin') || '؟')} ← ${esc(rvVal(m, 'destination') || '؟')}`;
      const qty = rvVal(m, 'quantity_t');
      const cont = rvVal(m, 'containers');
      const amount = qty ? `${qty} تن` : cont ? `${cont.count} کانتینر ${cont.size || ''}` : '';
      const evs = store.evidence.filter((e) => e.opp_id === o.opp_id).slice(0, 4);
      const prov = evs
        .map(
          (e) =>
            `<span class="small">${esc(e.source_id)} · <span class="tnum">${esc((e.published_at || '').slice(0, 10))}</span>${e.url ? ` · <a href="${esc(e.url)}" target="_blank" rel="noopener">پیوند</a>` : ''}</span>`
        )
        .join('<br>');
      return `<tr><td><b class="tnum">${o.score.toFixed(3)}</b><div class="small mono">${esc(o.opp_id)}</div></td><td><b>${route}</b></td><td>${esc(rvVal(m, 'commodity') || '')} <span class="tnum">${esc(amount)}</span></td><td>${esc(rvVal(m, 'mode') || '')}</td><td class="tnum">${o.p_valid.toFixed(2)}</td><td class="tnum">${o.freshness.toFixed(2)}</td><td class="tnum">${o.value.toFixed(2)}</td><td class="tnum">${o.n_independent} / ${o.n_evidence}</td><td><span class="st-tag ${esc(o.route)}">${esc(ROUTE_FA[o.route] || o.route)}</span></td><td class="small">${esc(o.explanation)}</td><td>${prov}</td></tr>`;
    })
    .join('');

  const srcRows = Array.from(store.sources.values())
    .map((s) => {
      const mean = (s.alpha0 + s.pos) / (s.alpha0 + s.beta0 + s.pos + s.neg);
      return `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.tier)}</td><td class="tnum">${s.alpha0}/${s.beta0}</td><td class="tnum">${s.pos.toFixed(1)} / ${s.neg.toFixed(1)}</td><td class="tnum"><b>${mean.toFixed(2)}</b></td></tr>`;
    })
    .join('');

  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>گزارش تحلیلی — سامانه کشف بار هوشمند</title>${SHARED_FONTS}<style>${CSS}</style></head><body>
  <header class="topbar">
    <strong style="color:var(--navy);font-size:15px">گزارش تحلیلی کشف بار</strong>
    <nav style="display:flex;gap:16px"><a href="/">بازگشت به داشبورد</a><a href="/review">صف بررسی انسانی</a></nav>
  </header>
  <main>
    <h1>گزارش جامع فرصت‌های حمل بین‌المللی و اعتبار منابع</h1>
    <div class="summary-line">تاریخ گزارش: <span class="tnum">${today}</span> · موتور امتیازدهی: چندمنبعی قاعده‌محور · زنجیره ممیزی: ${audit.ok ? 'سالم' : 'نیاز به بررسی'} (<span class="tnum">${audit.count}</span> رکورد)</div>
    <div class="banner">${Object.entries(counts).map(([k, v]) => `${esc(ROUTE_FA[k] || k)}: <b class="tnum">${v}</b>`).join(' · ')}</div>
    <h2>فرصت‌های باز و آماده اقدام</h2>
    <div class="tbl-wrap"><table><tr><th>امتیاز</th><th>مسیر</th><th>کالا / مقدار</th><th>روش</th><th>اعتبار</th><th>تازگی</th><th>ارزش</th><th>شواهد</th><th>وضعیت</th><th>دلیل امتیاز</th><th>منشأ</th></tr>${oppRows}</table></div>
    <h2>اعتبار منابع استخراج بار</h2>
    <div class="tbl-wrap"><table><tr><th>منبع</th><th>رده</th><th>α/β اولیه</th><th>تأیید / جعلی</th><th>اعتبار فعلی</th></tr>${srcRows}</table></div>
    <p class="small" style="margin-top:14px">آخرین هش زنجیره ممیزی: <span class="mono">${esc(head)}</span></p>
  </main>
  </body></html>`;
}

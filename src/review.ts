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

const RV_CSS = `body{font-family:Vazirmatn,Tahoma,sans-serif;direction:rtl;margin:0;background:#f7f9fb;color:#1b2733}
header{background:#1F3A5F;color:#fff;padding:10px 18px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;position:sticky;top:0;z-index:2}
header a{color:#fff}header input{font-family:inherit;padding:4px}
main{padding:14px 18px;max-width:1200px}.msg{background:#e8f5e9;border-right:5px solid #2e7d32;padding:8px 12px;margin-bottom:12px}
.card{background:#fff;border:1px solid #d9e1ea;border-radius:6px;margin-bottom:16px;padding:12px 14px}
.top{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.score{font-size:20px;font-weight:bold;color:#1F3A5F}
.tag{display:inline-block;padding:1px 9px;border-radius:10px;font-size:12px;color:#fff}
.human_review{background:#E07A1F}.legal_review{background:#8e24aa}.audit_sample{background:#607d8b}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 18px;margin:8px 0;font-size:13px}
.k{color:#5b6b7b}.small{font-size:12px;color:#5b6b7b}.mono{font-family:Consolas,monospace;direction:ltr;unicode-bidi:embed}
.flags{color:#c62828;font-size:13px}.expl{font-size:12px;background:#f5f7fa;padding:6px 8px;border-radius:4px}
.ev{border-top:1px dashed #d9e1ea;margin-top:8px;padding-top:6px}.ev .t{white-space:pre-wrap;line-height:2;font-size:14px}
mark{background:#FDE3C8;border-radius:3px}.call{background:#EAF0F7;padding:6px 8px;border-radius:4px;font-size:13px;margin-top:6px}
form.lab{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:10px}
form.lab input[name=notes]{flex:1;min-width:200px;padding:5px;font-family:inherit}
button{font-family:inherit;font-size:13px;padding:6px 12px;border-radius:4px;border:1px solid #c9d3df;cursor:pointer;background:#fff}
button.ok{background:#2e7d32;color:#fff;border-color:#2e7d32}button.bad{background:#c62828;color:#fff;border-color:#c62828}
button.mid{background:#E07A1F;color:#fff;border-color:#E07A1F}.empty{padding:30px;text-align:center;color:#5b6b7b}
.ai-box{margin-top:8px;padding:8px 10px;border-radius:4px;background:#EEF5FF;border-right:4px solid #1F3A5F;font-size:13px;white-space:pre-wrap;line-height:1.9;display:none}
button.ai-btn{background:#1F3A5F;color:#fff;border-color:#1F3A5F}`;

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
  const items = getQueueItems(store, routes, include);
  const counts: Record<string, number> = {};
  for (const r of REVIEW_ROUTES) counts[r] = getQueueItems(store, [r], false).length;
  const totalOpen = Object.values(counts).reduce((a, b) => a + b, 0);

  const backParts: string[] = [];
  if (route && (REVIEW_ROUTES as readonly string[]).includes(route)) backParts.push(`route=${encodeURIComponent(route)}`);
  if (include) backParts.push('labeled=1');
  const back = '/review' + (backParts.length ? '?' + backParts.join('&') : '');

  const nav = [
    `<a href="/">← بازگشت به داشبورد</a>`,
    `<a href="/review">همه (${totalOpen})</a>`,
    ...REVIEW_ROUTES.map((r) => `<a href="/review?route=${r}">${esc(ROUTE_FA[r])} (${counts[r]})</a>`),
    `<a href="/review?labeled=1">با برچسب‌شده‌ها</a>`,
  ].join(' · ');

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
            ? ` · <a href="${esc(e.url)}" target="_blank" rel="noopener">منبع</a>`
            : '';
        return `<div class="ev"><div class="small">شاهد ${e.evidence_id} · ${esc(e.source_id)} (رده ${esc(e.tier)}) · ${esc((e.published_at || '').slice(0, 16))}${link}</div><div class="t">${rvHighlight(e.norm_text || '', e.fields)}</div></div>`;
      })
      .join('');

    const btns = RV_LABELS.map(([lab, fa, c]) => `<button class="${c}" name="label" value="${lab}">${fa}</button>`).join('');

    return `<div class="card" id="${esc(o.opp_id)}">
      <div class="top">
        <span class="score">${o.score.toFixed(3)}</span>
        <span class="tag ${esc(o.route)}">${esc(ROUTE_FA[o.route] || o.route)}</span>
        <span class="small mono">${esc(o.opp_id)}</span>
        <span class="small">احتمال اعتبار ${o.p_valid.toFixed(2)} · تازگی ${o.freshness.toFixed(2)} · ارزش ${o.value.toFixed(2)} · منطقی بودن ${o.consistency.toFixed(2)} · ${o.n_independent} شاهد مستقل از ${o.n_evidence} · بهترین رده ${esc(o.best_tier)} · زبان ${esc(o.lang || 'fa')}${o.iran_related ? '' : ' · غیرایرانی'}</span>
      </div>
      <div class="grid">
        <div><span class="k">مسیر: </span>${esc(rvVal(m, 'origin') || '؟')} ← ${esc(rvVal(m, 'destination') || '؟')}</div>
        <div><span class="k">کالا و مقدار: </span>${esc(rvVal(m, 'commodity') || '—')} · ${esc(amount)}</div>
        <div><span class="k">روش حمل: </span>${esc(rvVal(m, 'mode') || '—')}</div>
        <div><span class="k">صاحب بار: </span>${esc(rvVal(m, 'issuer_name') || 'نامشخص')}${rvVal(m, 'national_id') ? ` · شناسه ملی <span class="mono">${esc(rvVal(m, 'national_id'))}</span>` : ''}</div>
        <div><span class="k">مهلت: </span>${esc(rvVal(m, 'deadline') || '—')}</div>
        <div><span class="k">انطباق: </span>${esc(o.compliance)}${o.compliance_hits.length ? ' — ' + esc(o.compliance_hits.join('، ')) : ''}</div>
      </div>
      ${o.risk_flags.length ? `<div class="flags">پرچم خطر: ${esc(o.risk_flags.join('، '))}</div>` : ''}
      <div class="expl">${esc(o.explanation)}</div>
      <div class="call"><b>تماس:</b> ${
        official.length
          ? `شماره رسمی ${esc(it.org?.name)}: <span class="mono">${esc(official.join('، '))}</span> (اول با این شماره تماس بگیرید)`
          : 'شماره رسمی در ثبت سازمان‌ها نیست؛ از روزنامه رسمی یا سایت رسمی شرکت پیدا کنید'
      }${phones.length ? ` · شماره آگهی: <span class="mono">${esc(phones.join('، '))}</span>` : ''}</div>
      ${evHtml}
      ${it.last ? `<div class="small" style="margin-top:6px">آخرین برچسب: ${esc(it.last.label)} توسط ${esc(it.last.reviewer)} · ${esc(it.last.created_at)}</div>` : ''}
      <div class="ai-box" id="ai_${esc(o.opp_id)}"></div>
      <form class="lab post" method="post" action="/review/label">
        <input type="hidden" name="token" value="${esc(store.token)}">
        <input type="hidden" name="opp_id" value="${esc(o.opp_id)}">
        <input type="hidden" name="reviewer" value="">
        <input type="hidden" name="back" value="${esc(back)}">
        <input name="notes" placeholder="یادداشت: نتیجه تماس، شماره استفاده‌شده...">
        ${btns}
        <button type="button" class="ai-btn" data-token="${esc(store.token)}" onclick="analyzeOpp('${esc(o.opp_id)}',this)">🤖 تحلیل AI</button>
      </form>
    </div>`;
  });

  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>صف بررسی — سامانه کشف بار هوشمند</title><style>${RV_CSS}</style></head><body>
  <header><b>سامانه کشف بار هوشمند · صف بررسی</b><span>${nav}</span>
    <label>بررسی‌کننده: <input id="rv" size="14" placeholder="نام شما"></label>
    <label>مدل AI: <select id="aiModel">${AI_MODELS.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</select></label>
    <form class="post" method="post" action="/review/rescore" style="margin:0">
      <input type="hidden" name="token" value="${esc(store.token)}">
      <input type="hidden" name="reviewer" value="">
      <input type="hidden" name="back" value="${esc(back)}">
      <button>امتیازدهی دوباره</button>
    </form>
  </header>
  <main>
    ${msg ? `<div class="msg">${esc(msg)}</div>` : ''}
    <div id="rvHint" class="msg" style="display:none;background:#ffebee;border-right-color:#c62828"></div>
    <p class="small">پروتکل: با شماره رسمی شرکت تماس بگیرید، نه فقط شماره آگهی. برچسب «معتبر و جاری» فرصت‌های رده D را بعد از امتیازدهی دوباره به نمایش مستقیم می‌برد. نمونه‌های تصادفی کنترل کیفیت را هم مثل بقیه بررسی کنید؛ برای سنجش خطای سامانه لازم‌اند.</p>
    ${cards.length ? cards.join('') : '<div class="empty">صف خالی است.</div>'}
  </main>
  <script>${RV_JS}</script></body></html>`;
}

export function renderReportPage(store: AppStore): string {
  const CSS = `body{font-family:Vazirmatn,Tahoma,sans-serif;direction:rtl;margin:24px;color:#1b2733;background:#f7f9fb}
h1{color:#1F3A5F;margin:0 0 4px}h2{color:#1F3A5F;border-bottom:2px solid #E07A1F;padding-bottom:4px;margin-top:32px}
.banner{background:#FDF1E6;border-right:5px solid #E07A1F;padding:10px 14px;margin:12px 0}
table{border-collapse:collapse;width:100%;background:#fff;font-size:13px}th{background:#1F3A5F;color:#fff;padding:6px}
td{border:1px solid #d9e1ea;padding:6px;vertical-align:top}tr:nth-child(even) td{background:#f5f7fa}
.tag{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;color:#fff}
.direct{background:#2e7d32}.human_review{background:#E07A1F}.legal_review{background:#8e24aa}
.audit_sample{background:#607d8b}.archive{background:#9e9e9e}.blocked{background:#c62828}
.small{font-size:11px;color:#5b6b7b}.mono{font-family:Consolas,monospace;direction:ltr;unicode-bidi:embed}`;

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
            `<span class="small">${esc(e.source_id)} · ${esc((e.published_at || '').slice(0, 10))}${e.url ? ` · <a href="${esc(e.url)}" target="_blank">پیوند</a>` : ''}</span>`
        )
        .join('<br>');
      return `<tr><td><b>${o.score.toFixed(3)}</b><div class="small mono">${esc(o.opp_id)}</div></td><td>${route}</td><td>${esc(rvVal(m, 'commodity') || '')} ${esc(amount)}</td><td>${esc(rvVal(m, 'mode') || '')}</td><td>${o.p_valid.toFixed(2)}</td><td>${o.freshness.toFixed(2)}</td><td>${o.value.toFixed(2)}</td><td>${o.n_independent} مستقل / ${o.n_evidence}</td><td><span class="tag ${esc(o.route)}">${esc(ROUTE_FA[o.route] || o.route)}</span></td><td class="small">${esc(o.explanation)}</td><td>${prov}</td></tr>`;
    })
    .join('');

  const srcRows = Array.from(store.sources.values())
    .map((s) => {
      const mean = (s.alpha0 + s.pos) / (s.alpha0 + s.beta0 + s.pos + s.neg);
      return `<tr><td>${esc(s.name)}</td><td>${esc(s.tier)}</td><td>${s.alpha0}/${s.beta0}</td><td>${s.pos.toFixed(1)} / ${s.neg.toFixed(1)}</td><td>${mean.toFixed(2)}</td></tr>`;
    })
    .join('');

  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>گزارش تحلیلی — سامانه کشف بار هوشمند</title><style>${CSS}</style></head><body>
  <div style="margin-bottom:12px"><a href="/">← بازگشت به داشبورد</a> · <a href="/review">صف بررسی انسانی</a></div>
  <h1>سامانه کشف بار هوشمند — پایش و اعتبارسنجی درخواست‌های حمل بین‌المللی</h1>
  <div class="small">تاریخ گزارش: ${today} — مدل: rules-0.1 (فاز ۱، قاعده‌محور)</div>
  <div class="banner">${Object.entries(counts).map(([k, v]) => `${esc(ROUTE_FA[k] || k)}: ${v}`).join(' · ')} · زنجیره ممیزی: ${audit.ok ? 'سالم' : 'شکسته'} (${audit.count} رکورد)</div>
  <h2>فرصت‌ها (درخواست‌های قطعی)</h2>
  <table><tr><th>امتیاز</th><th>مسیر</th><th>کالا / مقدار</th><th>روش</th><th>P اعتبار</th><th>تازگی</th><th>ارزش</th><th>شواهد</th><th>اقدام</th><th>دلیل امتیاز</th><th>منشأ</th></tr>${oppRows}</table>
  <h2>اعتبار منابع (به‌روزشونده با بازخورد)</h2>
  <table><tr><th>منبع</th><th>رده</th><th>α/β اولیه</th><th>تأیید / جعلی</th><th>اعتبار فعلی</th></tr>${srcRows}</table>
  <p class="small">آخرین هش زنجیره ممیزی: <span class="mono">${esc(head)}</span></p>
  </body></html>`;
}

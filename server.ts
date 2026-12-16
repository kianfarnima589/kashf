import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Request, Response, NextFunction } from 'express';
import { renderReportPage, renderReviewPage } from './src/review.ts';
import { renderSourceAuditPage } from './src/source_audit.ts';
import { APP_TITLE, APP_VERSION, AppStore } from './src/store.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const store = new AppStore(ROOT);
const uiTemplatePath = path.join(ROOT, 'public', 'app_ui.html');

function safeBackUrl(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (s.startsWith('/review')) return s;
  return '/review';
}

function appendMsg(urlStr: string, msg: string): string {
  const sep = urlStr.includes('?') ? '&' : '?';
  return `${urlStr}${sep}msg=${encodeURIComponent(msg)}`;
}

function queryToRecord(q: Request['query']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(q || {})) {
    if (typeof v === 'string') out[k] = v;
    else if (Array.isArray(v) && typeof v[0] === 'string') out[k] = v[0];
  }
  return out;
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ extended: false }));

app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err && err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'بدنه JSON نامعتبر است' });
    return;
  }
  next(err);
});

app.get(['/', '/index.html'], (_req: Request, res: Response) => {
  const rawHtml = fs.readFileSync(uiTemplatePath, 'utf-8');
  const html = rawHtml
    .replaceAll('__TOKEN__', store.token)
    .replaceAll('__TITLE__', APP_TITLE)
    .replaceAll('__VERSION__', APP_VERSION)
    .replaceAll('__REVIEW__', '/review');

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

app.get('/download', (req: Request, res: Response) => {
  const tok = typeof req.query.t === 'string' ? req.query.t : '';
  if (tok !== store.token) {
    res.status(403).type('text/plain; charset=utf-8').send('توکن نامعتبر است');
    return;
  }
  const name = typeof req.query.f === 'string' ? req.query.f : '';
  if (!/^[\w\-.]+\.xlsx$/.test(name)) {
    res.status(400).type('text/plain; charset=utf-8').send('نام فایل نامعتبر است');
    return;
  }
  const item = store.exports.get(name);
  if (!item) {
    res.status(404).type('text/plain; charset=utf-8').send('فایل پیدا نشد');
    return;
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(item.buffer);
});

app.get('/review', (req: Request, res: Response) => {
  const params = queryToRecord(req.query);
  const msg = params.msg || undefined;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(renderReviewPage(store, params, msg));
});

app.post('/review/label', (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, string>;
  if (body.token !== store.token) {
    res.status(403).type('text/plain; charset=utf-8').send('توکن نامعتبر است');
    return;
  }
  const back = safeBackUrl(body.back);
  const reviewer = (body.reviewer || '').trim();
  if (!reviewer) {
    res.redirect(303, appendMsg(back, 'ابتدا نام بررسی‌کننده را وارد کنید.'));
    return;
  }
  try {
    store.labelOpportunity(String(body.opp_id || ''), String(body.label || ''), reviewer, String(body.notes || ''));
    res.redirect(303, appendMsg(back, `برچسب «${body.label}» ثبت شد.`));
  } catch (e: any) {
    res.redirect(303, appendMsg(back, e?.message || 'خطا در ثبت برچسب'));
  }
});

app.post('/review/rescore', (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, string>;
  if (body.token !== store.token) {
    res.status(403).type('text/plain; charset=utf-8').send('توکن نامعتبر است');
    return;
  }
  const back = safeBackUrl(body.back);
  store.buildOpportunities();
  const count = store.scoreOpportunities();
  res.redirect(303, appendMsg(back, `امتیازدهی دوباره انجام شد (${count} فرصت).`));
});

app.get('/report', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(renderReportPage(store));
});

app.get('/source-audit', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(renderSourceAuditPage(store));
});

function isValidWorkerKey(provided: string): boolean {
  const expected = (process.env.WORKER_INGEST_KEY || '').trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

app.use('/api', async (req: Request, res: Response) => {
  const fullPath = `${req.baseUrl}${req.path === '/' ? '' : req.path}`;
  const tok = req.header('X-Token') || '';
  const workerKey = req.header('X-Worker-Key') || '';
  const isWorkerPush = req.method === 'POST' && fullPath === '/api/worker/push';
  if (tok !== store.token && !(isWorkerPush && isValidWorkerKey(workerKey))) {
    res.status(403).json({ error: 'توکن نشست نامعتبر است؛ صفحه را بازخوانی کنید' });
    return;
  }
  const query = queryToRecord(req.query);
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, any>;
  const result = await store.handleApi(req.method, fullPath, query, body);
  res.setHeader('Cache-Control', 'no-store');
  res.status(result.status).json(result.data);
});

// Optional periodic auto-update scheduler, Codal/TSETMC sync & 5-minute alerts dispatcher
let lastAutoRunMs = Date.now();
let lastAlertTickMs = 0;
let lastCodalSyncMs = 0;
let lastSourceAuditMs = Date.now();
setInterval(() => {
  const now = Date.now();
  const mins = Number(store.settings.auto_update_min || 0);
  if (mins > 0 && !store.jobRunning && now - lastAutoRunMs >= mins * 60_000) {
    lastAutoRunMs = now;
    try {
      store.startJob('update');
    } catch {
      // Ignore if job already running
    }
  }
  if (
    store.codalMcp.config.auto_sync_enabled &&
    !store.codalMcp.syncRunning &&
    now - lastCodalSyncMs >= Math.max(30, store.codalMcp.config.auto_sync_interval_s) * 1000
  ) {
    lastCodalSyncMs = now;
    void store.syncCodalMcpRealtime().catch(() => {});
  }
  if (store.alerts.settings.enabled && now - lastAlertTickMs >= 5 * 60_000) {
    lastAlertTickMs = now;
    void store.alerts.dispatchAlerts(store.opportunities).catch(() => {});
  }
  const srcAuditCfg = (store.cfg && store.cfg.source_audit) || {};
  const auditEveryMs = Math.max(0.25, Number(srcAuditCfg.interval_hours || 6)) * 3600_000;
  if (srcAuditCfg.enabled && now - lastSourceAuditMs >= auditEveryMs) {
    lastSourceAuditMs = now;
    void store.runSourceAudit('system').catch(() => {});
  }
}, 15_000).unref();

// Save state on shutdown so no label, crawl result or audit entry is lost.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    store.flushState();
    process.exit(0);
  });
}
process.on('exit', () => {
  try {
    store.flushState();
  } catch {
    // Ignore errors during process exit.
  }
});

app.listen(PORT, HOST, () => {
  console.log(`${APP_TITLE} (v${APP_VERSION}) listening on http://${HOST}:${PORT}`);
});

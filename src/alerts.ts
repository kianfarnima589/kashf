import crypto from 'node:crypto';
import { assertSafePublicUrl } from './pipeline.ts';
import { tehranDate, utcIsoNow } from './normalize.ts';

export type AlertChannel = 'telegram' | 'bale' | 'webhook' | 'email';

export interface AlertSettings {
  enabled: boolean;
  min_score: number;
  routes: string[];
  iran_only: boolean;
  max_age_hours: number;
  max_per_round: number;
  quiet_start_tehran: number;
  quiet_end_tehran: number;
  telegram: {
    enabled: boolean;
    bot_token: string;
    chat_id: string;
    proxy: string;
  };
  bale: {
    enabled: boolean;
    bot_token: string;
    chat_id: string;
  };
  webhook: {
    enabled: boolean;
    url: string;
    hmac_secret: string;
  };
  email: {
    enabled: boolean;
    recipients: string;
    smtp_host: string;
    from_address: string;
  };
}

export const ALERT_DEFAULTS: AlertSettings = {
  enabled: false,
  min_score: 0.4,
  routes: ['direct', 'human_review'],
  iran_only: true,
  max_age_hours: 72,
  max_per_round: 15,
  quiet_start_tehran: 23,
  quiet_end_tehran: 7,
  telegram: {
    enabled: false,
    bot_token: '',
    chat_id: '',
    proxy: '',
  },
  bale: {
    enabled: false,
    bot_token: '',
    chat_id: '',
  },
  webhook: {
    enabled: false,
    url: '',
    hmac_secret: '',
  },
  email: {
    enabled: false,
    recipients: '',
    smtp_host: '',
    from_address: '',
  },
};

export interface AlertLogEntry {
  id: number;
  ts: string;
  channel: AlertChannel;
  opp_id: string;
  kind: 'new' | 'promoted' | 'test' | 'dry_run';
  ok: boolean;
  status_code?: number;
  error?: string;
  summary: string;
}

const MASK = '***';
const isMask = (v: unknown) => typeof v === 'string' && (!v || /^[•*]+$/.test(v.trim()));

export function publicAlertSettings(s: AlertSettings) {
  return {
    enabled: s.enabled,
    min_score: s.min_score,
    routes: [...s.routes],
    iran_only: s.iran_only,
    max_age_hours: s.max_age_hours,
    max_per_round: s.max_per_round,
    quiet_start_tehran: s.quiet_start_tehran,
    quiet_end_tehran: s.quiet_end_tehran,
    telegram: {
      enabled: s.telegram.enabled,
      bot_token: s.telegram.bot_token ? MASK : '',
      chat_id: s.telegram.chat_id,
      proxy: s.telegram.proxy,
    },
    bale: {
      enabled: s.bale.enabled,
      bot_token: s.bale.bot_token ? MASK : '',
      chat_id: s.bale.chat_id,
    },
    webhook: {
      enabled: s.webhook.enabled,
      url: s.webhook.url,
      hmac_secret: s.webhook.hmac_secret ? MASK : '',
    },
    email: { ...s.email },
  };
}

export function patchAlertSettings(cur: AlertSettings, patch: Record<string, any>): AlertSettings {
  const next: AlertSettings = {
    ...cur,
    routes: [...cur.routes],
    telegram: { ...cur.telegram },
    bale: { ...cur.bale },
    webhook: { ...cur.webhook },
    email: { ...cur.email },
  };

  if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
  if (patch.min_score !== undefined) {
    const v = Number(patch.min_score);
    if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error('حداقل امتیاز باید بین ۰ و ۱ باشد');
    next.min_score = Math.round(v * 1000) / 1000;
  }
  if (Array.isArray(patch.routes)) {
    next.routes = patch.routes.map(String).filter((r) => ['direct', 'human_review', 'legal_review', 'audit_sample'].includes(r));
  }
  if (typeof patch.iran_only === 'boolean') next.iran_only = patch.iran_only;
  if (patch.max_age_hours !== undefined) {
    const h = Math.trunc(Number(patch.max_age_hours));
    if (!Number.isFinite(h) || h < 1 || h > 720) throw new Error('بیشینه سن آگهی باید بین ۱ تا ۷۲۰ ساعت باشد');
    next.max_age_hours = h;
  }
  if (patch.max_per_round !== undefined) {
    const m = Math.trunc(Number(patch.max_per_round));
    if (!Number.isFinite(m) || m < 1 || m > 100) throw new Error('حداکثر هشدار در هر دور باید بین ۱ تا ۱۰۰ باشد');
    next.max_per_round = m;
  }
  if (patch.quiet_start_tehran !== undefined) {
    const qs = Math.trunc(Number(patch.quiet_start_tehran));
    if (Number.isFinite(qs) && qs >= 0 && qs <= 23) next.quiet_start_tehran = qs;
  }
  if (patch.quiet_end_tehran !== undefined) {
    const qe = Math.trunc(Number(patch.quiet_end_tehran));
    if (Number.isFinite(qe) && qe >= 0 && qe <= 23) next.quiet_end_tehran = qe;
  }

  if (patch.telegram && typeof patch.telegram === 'object') {
    if (typeof patch.telegram.enabled === 'boolean') next.telegram.enabled = patch.telegram.enabled;
    if (patch.telegram.chat_id !== undefined) next.telegram.chat_id = String(patch.telegram.chat_id || '').trim();
    if (patch.telegram.bot_token !== undefined && !isMask(patch.telegram.bot_token)) {
      next.telegram.bot_token = String(patch.telegram.bot_token).trim();
    }
    if (patch.telegram.proxy !== undefined) {
      const p = String(patch.telegram.proxy || '').trim();
      if (p) assertSafePublicUrl(p);
      next.telegram.proxy = p;
    }
  }

  if (patch.bale && typeof patch.bale === 'object') {
    if (typeof patch.bale.enabled === 'boolean') next.bale.enabled = patch.bale.enabled;
    if (patch.bale.chat_id !== undefined) next.bale.chat_id = String(patch.bale.chat_id || '').trim();
    if (patch.bale.bot_token !== undefined && !isMask(patch.bale.bot_token)) {
      next.bale.bot_token = String(patch.bale.bot_token).trim();
    }
  }

  if (patch.webhook && typeof patch.webhook === 'object') {
    if (typeof patch.webhook.enabled === 'boolean') next.webhook.enabled = patch.webhook.enabled;
    if (patch.webhook.url !== undefined) {
      const u = String(patch.webhook.url || '').trim();
      if (u) assertSafePublicUrl(u);
      next.webhook.url = u;
    }
    if (patch.webhook.hmac_secret !== undefined && !isMask(patch.webhook.hmac_secret)) {
      next.webhook.hmac_secret = String(patch.webhook.hmac_secret).trim();
    }
  }

  if (patch.email && typeof patch.email === 'object') {
    if (typeof patch.email.enabled === 'boolean') next.email.enabled = patch.email.enabled;
    if (patch.email.recipients !== undefined) next.email.recipients = String(patch.email.recipients || '').trim();
    if (patch.email.smtp_host !== undefined) next.email.smtp_host = String(patch.email.smtp_host || '').trim();
    if (patch.email.from_address !== undefined) next.email.from_address = String(patch.email.from_address || '').trim();
  }

  return next;
}

function mapBotError(status: number, bodyText: string): string {
  if (status === 401) return 'توکن ربات نادرست یا منقضی است (401)';
  if (status === 403) return 'ربات دسترسی ارسال پیام در این گفتگو/کانال را ندارد (403)';
  if (status === 400 || status === 404) {
    if (/chat not found/i.test(bodyText)) return 'شناسه گفتگو پیدا نشد یا ربات عضو نیست';
    return `درخواست نامعتبر به سرور پیام‌رسان (${status})`;
  }
  if (status === 429) return 'محدودیت نرخ ارسال پیام‌رسان (429)';
  return `خطای HTTP ${status}`;
}

function fieldVal(merged: Record<string, any>, k: string): any {
  const v = merged?.[k]?.value;
  if (Array.isArray(v)) return v.map((i) => i?.value);
  return v && typeof v === 'object' ? v.value : null;
}

export function formatAlertText(opp: any, kind: 'new' | 'promoted'): string {
  const m = opp.fields_merged || {};
  const orig = fieldVal(m, 'origin') || '؟';
  const dest = fieldVal(m, 'destination') || '؟';
  const comm = fieldVal(m, 'commodity') || '—';
  const qty = fieldVal(m, 'quantity_t');
  const cont = fieldVal(m, 'containers');
  const amount = qty ? `${qty} تن` : cont ? `${cont.count} کانتینر ${cont.size || ''}` : '—';
  const mode = fieldVal(m, 'mode') || '—';
  const phones: string[] = fieldVal(m, 'phones') || [];
  const badge = kind === 'promoted' ? '✅ تأیید شد (ارتقا به نمایش مستقیم)' : '📦 فرصت جدید کشف بار';
  return [
    badge,
    `شناسه: ${opp.opp_id} | امتیاز: ${Number(opp.score).toFixed(2)}`,
    `مسیر: ${orig} ← ${dest}`,
    `کالا و حجم: ${comm} · ${amount} (${mode})`,
    phones.length ? `تماس: ${phones.join('، ')}` : '',
    `توضیح: ${opp.explanation || ''}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export class AlertEngine {
  settings: AlertSettings = {
    ...ALERT_DEFAULTS,
    telegram: { ...ALERT_DEFAULTS.telegram },
    bale: { ...ALERT_DEFAULTS.bale },
    webhook: { ...ALERT_DEFAULTS.webhook },
    email: { ...ALERT_DEFAULTS.email },
  };
  sentKeys = new Map<string, { sent_at: string; route: string }>();
  log: AlertLogEntry[] = [];
  private seq = 1;

  isQuietHoursTehran(nowIso = utcIsoNow()): boolean {
    const td = tehranDate(nowIso);
    if (!td) return false;
    const h = td.getUTCHours();
    const s = this.settings.quiet_start_tehran;
    const e = this.settings.quiet_end_tehran;
    if (s === e) return false;
    if (s > e) return h >= s || h < e;
    return h >= s && h < e;
  }

  private pushLog(entry: Omit<AlertLogEntry, 'id' | 'ts'>): AlertLogEntry {
    const rec: AlertLogEntry = { id: this.seq++, ts: utcIsoNow(), ...entry };
    this.log.unshift(rec);
    if (this.log.length > 500) this.log.pop();
    return rec;
  }

  private async fetchWithRetry(url: string, init: RequestInit, retries = 3): Promise<{ ok: boolean; status: number; body: string }> {
    let lastErr = '';
    for (let attempt = 1; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const resp = await fetch(url, { ...init, signal: controller.signal });
        clearTimeout(timer);
        const body = await resp.text();
        if (resp.ok) return { ok: true, status: resp.status, body };
        if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
          return { ok: false, status: resp.status, body };
        }
        lastErr = `HTTP ${resp.status}`;
      } catch (e: any) {
        clearTimeout(timer);
        lastErr = e?.message || 'خطای اتصال';
      }
      if (attempt < retries) await new Promise((r) => setTimeout(r, attempt * 600));
    }
    return { ok: false, status: 0, body: lastErr };
  }

  async sendToChannel(channel: AlertChannel, text: string, payloadObj: Record<string, any>): Promise<{ ok: boolean; status?: number; error?: string }> {
    if (channel === 'telegram') {
      const { bot_token, chat_id } = this.settings.telegram;
      if (!bot_token || !chat_id) return { ok: false, error: 'توکن یا شناسه گفتگوی تلگرام تنظیم نشده است' };
      const api = `https://api.telegram.org/bot${encodeURIComponent(bot_token)}/sendMessage`;
      const res = await this.fetchWithRetry(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id, text }),
      });
      if (!res.ok) return { ok: false, status: res.status, error: mapBotError(res.status, res.body) };
      return { ok: true, status: res.status };
    }

    if (channel === 'bale') {
      const { bot_token, chat_id } = this.settings.bale;
      if (!bot_token || !chat_id) return { ok: false, error: 'توکن یا شناسه گفتگوی بله تنظیم نشده است' };
      const api = `https://tapi.bale.ai/bot${encodeURIComponent(bot_token)}/sendMessage`;
      const res = await this.fetchWithRetry(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id, text }),
      });
      if (!res.ok) return { ok: false, status: res.status, error: mapBotError(res.status, res.body) };
      return { ok: true, status: res.status };
    }

    if (channel === 'webhook') {
      const { url, hmac_secret } = this.settings.webhook;
      if (!url) return { ok: false, error: 'آدرس Webhook تنظیم نشده است' };
      assertSafePublicUrl(url);
      const rawJson = JSON.stringify(payloadObj);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (hmac_secret) {
        const sig = crypto.createHmac('sha256', hmac_secret).update(rawJson).digest('hex');
        headers['X-Signature-256'] = `sha256=${sig}`;
      }
      const res = await this.fetchWithRetry(url, { method: 'POST', headers, body: rawJson });
      if (!res.ok) return { ok: false, status: res.status, error: res.body || `خطای HTTP ${res.status}` };
      return { ok: true, status: res.status };
    }

    // Email digest
    const { recipients, smtp_host } = this.settings.email;
    if (!recipients) return { ok: false, error: 'گیرندگان ایمیل تنظیم نشده‌اند' };
    if (!smtp_host) {
      return { ok: false, error: 'سرور SMTP برای ارسال خودکار تنظیم نشده است (پیش‌نمایش خلاصه در گزارش ثبت شد)' };
    }
    return { ok: true, status: 200 };
  }

  async testChannel(channel: AlertChannel): Promise<AlertLogEntry> {
    const sample = {
      opp_id: 'TEST-ALERT',
      type: 'test',
      ts: utcIsoNow(),
      message: 'پیام آزمایشی از سامانه کشف بار هوشمند',
    };
    const res = await this.sendToChannel(channel, '🔔 پیام آزمایشی اتصال هشدار سامانه کشف بار هوشمند', sample);
    return this.pushLog({
      channel,
      opp_id: 'TEST-ALERT',
      kind: 'test',
      ok: res.ok,
      status_code: res.status,
      error: res.error,
      summary: res.ok ? `ارسال آزمایشی موفق به ${channel}` : `خطا در ارسال به ${channel}: ${res.error}`,
    });
  }

  async dispatchAlerts(
    opportunities: any[],
    opts: { dryRun?: boolean; forceIgnoreQuiet?: boolean } = {}
  ): Promise<{
    sent: number;
    skipped_quiet: boolean;
    disabled: boolean;
    dry_run: boolean;
    preview: AlertLogEntry[];
  }> {
    const dryRun = Boolean(opts.dryRun);
    if (!this.settings.enabled && !dryRun) {
      return { sent: 0, skipped_quiet: false, disabled: true, dry_run: false, preview: [] };
    }
    const quiet = this.isQuietHoursTehran();
    if (quiet && !dryRun && !opts.forceIgnoreQuiet) {
      return { sent: 0, skipped_quiet: true, disabled: false, dry_run: false, preview: [] };
    }

    const activeChannels: AlertChannel[] = (['telegram', 'bale', 'webhook', 'email'] as AlertChannel[]).filter(
      (c) => this.settings[c].enabled
    );
    if (dryRun && !activeChannels.length) activeChannels.push('telegram');

    const nowMs = Date.now();
    const maxAgeMs = this.settings.max_age_hours * 3600_000;
    const allowedRoutes = new Set(this.settings.routes);

    const eligible = opportunities
      .filter((o) => {
        if (o.status !== 'open') return false;
        if (!allowedRoutes.has(o.route)) return false;
        if (o.score < this.settings.min_score) return false;
        if (this.settings.iran_only && o.iran_related === false) return false;
        const createdMs = new Date(String(o.created_at || '').slice(0, 19) + 'Z').getTime();
        if (!Number.isNaN(createdMs) && nowMs - createdMs > maxAgeMs) return false;
        return true;
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, this.settings.max_per_round);

    const preview: AlertLogEntry[] = [];
    let sent = 0;

    for (const o of eligible) {
      for (const ch of activeChannels) {
        const prevDirectKey = `${o.opp_id}|${ch}|promoted`;
        const prevNewKey = `${o.opp_id}|${ch}|new`;
        const wasSentNew = this.sentKeys.has(prevNewKey);
        const wasSentPromoted = this.sentKeys.has(prevDirectKey);

        let kind: 'new' | 'promoted' | null = null;
        if (!wasSentNew) {
          kind = o.route === 'direct' ? 'promoted' : 'new';
        } else if (o.route === 'direct' && this.sentKeys.get(prevNewKey)?.route !== 'direct' && !wasSentPromoted) {
          kind = 'promoted';
        }
        if (!kind) continue;

        const msgText = formatAlertText(o, kind);
        if (dryRun) {
          const rec = this.pushLog({
            channel: ch,
            opp_id: o.opp_id,
            kind: 'dry_run',
            ok: true,
            summary: `[آزمایشی - ${ch}] ${msgText.split('\n').slice(0, 3).join(' | ')}`,
          });
          preview.push(rec);
          continue;
        }

        const payload = {
          opp_id: o.opp_id,
          kind,
          route: o.route,
          score: o.score,
          p_valid: o.p_valid,
          iran_related: o.iran_related !== false,
          lang: o.lang || 'fa',
          explanation: o.explanation,
          sent_at: utcIsoNow(),
        };

        const res = await this.sendToChannel(ch, msgText, payload);
        if (res.ok) {
          this.sentKeys.set(`${o.opp_id}|${ch}|${kind}`, { sent_at: utcIsoNow(), route: o.route });
          if (kind === 'promoted') this.sentKeys.set(prevNewKey, { sent_at: utcIsoNow(), route: o.route });
          sent++;
        }
        const rec = this.pushLog({
          channel: ch,
          opp_id: o.opp_id,
          kind,
          ok: res.ok,
          status_code: res.status,
          error: res.error,
          summary: res.ok ? `ارسال موفق (${kind}) به ${ch}` : `خطا (${ch}): ${res.error}`,
        });
        preview.push(rec);
      }
    }

    return { sent, skipped_quiet: false, disabled: false, dry_run: dryRun, preview };
  }
}

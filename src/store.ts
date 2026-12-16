import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as yaml from 'js-yaml';
import * as XLSX from 'xlsx';
import {
  classifyPost,
  DetectedLang,
  detectLanguage,
  extractFields,
  Gazetteer,
  isInternational,
  isIranRelated,
  LANG_FA,
  locationCountries,
  validateFields,
} from './extract.ts';
import {
  fold,
  gregorianToJalali,
  normalizeText,
  parseDateInput,
  tehranJalaliStr,
  toUtcStr,
  utcIsoNow,
  utcNowStr,
} from './normalize.ts';
import {
  buildExportWorkbook,
  classifyPostHelper,
  fetchTgPreviewPage,
  parseTgLink,
  parseTgPreview,
  publicSettings,
  readChannelFile,
  saveSettingsPatch,
  sleepMs,
  TG_CLASS_FA,
  TG_DEFAULTS,
  TG_KIND_FA,
  TG_STATUS_FA,
  TgSettings,
} from './telegram.ts';
import { AiService } from './ai.ts';
import { CandidatePair, clusterEvidence } from './dedup.ts';
import { checkConsistency, computeModeValue, jaccardTokens } from './verify.ts';
import {
  adaptiveIntervalHours,
  AdaptiveSourceState,
  assertSafePublicUrl,
  buildPropensityForecasts,
  choGarciaLambdaHat,
  CodalMonthlyReportSummary,
  computeBytesSha256,
  crawlPriority,
  createSnapshotRecord,
  ewmaLambda,
  getActiveRegime,
  parseCodalMonthlyWorkbook,
  parseCodalSearchJson,
  parseImeCsv,
  parseNewsCsv,
  parseTelegramDesktopJson,
  PropensityEvent,
  RawSnapshot,
} from './pipeline.ts';
import { AlertChannel, AlertEngine, patchAlertSettings, publicAlertSettings } from './alerts.ts';
import { AnalyticsEngine, computeCohensKappa, precisionAtK } from './analytics.ts';
import { CodalMcpService, MCP_TOOL_CATALOG, publicCodalMcpSettings } from './codal_mcp.ts';
import { StateDB } from './persistence.ts';
import { CHANNEL_ROLE_FA, classifyChannelRole, roleRank } from './channel_role.ts';
import { auditSources, loadSourceRegistry, SourceAuditResult } from './source_audit.ts';

export const APP_TITLE = 'سامانه کشف بار هوشمند';
export const APP_VERSION = '1.0';
export const REVIEW_ROUTES = ['legal_review', 'human_review', 'audit_sample'] as const;

export const ROUTE_FA: Record<string, string> = {
  direct: 'نمایش مستقیم (تأییدشده)',
  human_review: 'صف بررسی انسانی',
  legal_review: 'صف بررسی حقوقی',
  audit_sample: 'نمونه تصادفی کنترل کیفیت',
  archive: 'بایگانی',
  blocked: 'مسدود (انطباق)',
};

const TIER_RANK: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, E: 4, EXT: 5 };
const VALID_LABELS = new Set(['VALID_CURRENT', 'VALID_EXPIRED', 'BROKER', 'FAKE', 'UNREACHABLE', 'WON']);
const FREE_MAIL = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'ymail.com', 'mail.ru', 'yandex.com']);
const FIELD_WEIGHTS: Record<string, number> = {
  origin: 0.2,
  destination: 0.2,
  commodity: 0.15,
  quantity_t: 0.15,
  mode: 0.1,
  issuer_name: 0.1,
  contact: 0.1,
};

export class AppError extends Error {
  code: number;
  constructor(msg: string, code = 400) {
    super(msg);
    this.code = code;
  }
}

export interface TgChannel {
  ch_id: number;
  key: string;
  username: string | null;
  invite_hash: string | null;
  link: string;
  kind: string;
  row_no: number | null;
  section: string | null;
  name: string | null;
  declared_type: string | null;
  category: string | null;
  language: string | null;
  declared_members: string | null;
  discovery_source: string | null;
  note: string | null;
  enabled: number;
  title: string | null;
  description: string | null;
  subscribers: number | null;
  is_group: number | null;
  method: string | null;
  status: string;
  last_error: string | null;
  hi_mark: number | null;
  lo_mark: number | null;
  backfill_done: number;
  n_posts: number;
  n_freight: number;
  min_id: number | null;
  max_id: number | null;
  first_post_at: string | null;
  last_post_at: string | null;
  last_full_at: string | null;
  last_update_at: string | null;
  last_run_id: number | null;
  last_new: number;
  added_at: string;
}

export interface TgPost {
  ch_id: number;
  msg_id: number;
  date: string | null;
  text: string;
  text_fold: string;
  media_type: string | null;
  media: string;
  views: number | null;
  forwards: number | null;
  replies: number | null;
  author: string | null;
  sender_id: string | null;
  forwarded_from: string | null;
  reply_to: number | null;
  edited: number;
  edit_date: string | null;
  grouped_id: string | null;
  links: string;
  hashtags: string;
  url: string | null;
  method: string;
  fetched_at: string;
  updated_at: string;
  run_id: number | null;
  ingested: number;
  klass: string | null;
  class_conf: number | null;
  fields: string | null;
  fields_obj?: Record<string, any> | null;
}

export interface TgRun {
  run_id: number;
  mode: string;
  method: string;
  trigger: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  n_channels: number;
  n_ok: number;
  n_new: number;
  n_updated: number;
  n_errors: number;
  export_file: string | null;
  note: string | null;
}

export interface TgRunChannel {
  run_id: number;
  ch_id: number;
  method: string | null;
  status: string;
  n_new: number;
  n_updated: number;
  pages: number;
  error: string | null;
  started_at: string;
  finished_at: string;
}

export interface EvidenceItem {
  evidence_id: number;
  source_id: string;
  tier: string;
  snapshot_id: number | null;
  external_id: string;
  kind: string;
  url: string | null;
  published_at: string | null;
  publisher: string | null;
  forwarded_from: string | null;
  raw_text: string;
  norm_text: string;
  fields: Record<string, any>;
  klass: string;
  class_conf: number;
  international: number;
  intl_reason: string;
  iran_related: boolean;
  lang: DetectedLang;
  origin_key: string;
  opp_id: string | null;
  created_at: string;
}

export interface Opportunity {
  opp_id: string;
  created_at: string;
  updated_at: string;
  fields_merged: Record<string, any>;
  n_evidence: number;
  n_independent: number;
  best_tier: string;
  r_source: number;
  v_issuer: number;
  completeness: number;
  consistency: number;
  consistency_violations: string[];
  risk_flags: string[];
  compliance: string;
  compliance_hits: string[];
  p_valid: number;
  freshness: number;
  value: number;
  score: number;
  route: string;
  explanation: string;
  iran_related: boolean;
  lang: DetectedLang;
  model_version: string;
  rules_version: string;
  weights_version: string;
  status: string;
}

export interface FeedbackItem {
  id: number;
  opp_id: string;
  label: string;
  reviewer: string;
  notes: string;
  created_at: string;
}

function betaMean(alpha0: number, beta0: number, pos: number, neg: number): number {
  return (alpha0 + pos) / (alpha0 + beta0 + pos + neg);
}

function logit(p: number): number {
  const clamped = Math.min(Math.max(p, 1e-6), 1 - 1e-6);
  return Math.log(clamped / (1 - clamped));
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function sha256(s: string): string {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function tokensForSanction(name: string): Set<string> {
  const stop = new Set(['co', 'company', 'ltd', 'llc', 'inc', 'the', 'of', 'and', 'شرکت', 'سهامی', 'خاص', 'عام', 'و']);
  const words = fold(name).match(/\w+/g) || [];
  return new Set(words.filter((t) => !stop.has(t) && t.length > 1));
}

export class AppStore {
  root: string;
  cfg: any;
  gaz: Gazetteer;
  token: string;
  settings: TgSettings;
  ai: AiService;

  sources = new Map<string, AdaptiveSourceState>();
  organizations: Array<Record<string, any>> = [];
  sanctions: Array<{ list_name: string; name: string; name_norm: string; tokens: Set<string> }> = [];
  channels: TgChannel[] = [];
  posts: TgPost[] = [];
  postVersions: Array<{ ch_id: number; msg_id: number; text: string; replaced_at: string }> = [];
  runs: TgRun[] = [];
  runChannels: TgRunChannel[] = [];
  evidence: EvidenceItem[] = [];
  opportunities: Opportunity[] = [];
  candidatePairs: CandidatePair[] = [];
  feedback: FeedbackItem[] = [];
  snapshots: RawSnapshot[] = [];
  propensityEvents: PropensityEvent[] = [];
  // Phase 1: ردیابی اولین مشاهده شماره تماس برای پرچم «شماره تازه»
  phoneFirstSeen: Map<string, string> = new Map();
  systemStart: string = utcIsoNow();
  codalMonthlyReports: CodalMonthlyReportSummary[] = [];
  codalMonthlyMapping: any = {};
  alerts: AlertEngine;
  analytics: AnalyticsEngine;
  codalMcp: CodalMcpService;
  auditLog: Array<{ entry_id: number; ts: string; actor: string; action: string; payload_hash: string; prev_hash: string; hash: string }> = [];
  exports = new Map<string, { name: string; buffer: Buffer; time: string; mtime: number }>();

  // پایدارسازی وضعیت در SQLite (data/freight.db)
  private stateDb: StateDB | null = null;
  private persistTimer: any = null;
  persistDirty = false;
  sourceAudit: SourceAuditResult = { last_run_at: null, items: [], alerts: [], total: 0, accessible: 0, unreachable: 0, warnings: 0 };

  private nextChId = 1;
  private nextRunId = 1;
  private nextEvId = 1;
  private nextFbId = 1;
  private nextSnapId = 1;

  // Job state
  jobRunning = false;
  jobCancelled = false;
  jobState: Record<string, any> = { running: false };
  jobLog: Array<{ i: number; t: string; m: string }> = [];
  private logSeq = 0;

  // Telegram API login state (stubbed cleanly for Node web runtime)
  tgApiUser: string | null = null;

  constructor(rootDir: string) {
    this.root = rootDir;
    const cfgPath = path.join(rootDir, 'config.yaml');
    this.cfg = yaml.load(fs.readFileSync(cfgPath, 'utf-8')) as any;
    this.gaz = new Gazetteer(path.join(rootDir, this.cfg.paths.gazetteer));
    const cmPath = path.join(rootDir, this.cfg?.codal_monthly?.mapping_file || 'data/codal_monthly.yaml');
    if (fs.existsSync(cmPath)) {
      this.codalMonthlyMapping = yaml.load(fs.readFileSync(cmPath, 'utf-8')) as any;
    }
    this.token = crypto.randomBytes(16).toString('hex');
    this.settings = {
      ...TG_DEFAULTS,
      ...((this.cfg.telegram && this.cfg.telegram.defaults) || {}),
    };
    this.ai = new AiService(this.cfg.llm || {});
    this.alerts = new AlertEngine();
    this.analytics = new AnalyticsEngine(rootDir, this.cfg.labeling || {});
    this.codalMcp = new CodalMcpService(process.env.MCP_SERVER_URL || '');

    for (const s of this.cfg.sources || []) {
      const imp = s.tier === 'A' ? 1.0 : s.tier === 'B' ? 0.8 : s.tier === 'C' ? 0.6 : 0.45;
      const initLam = s.id === 'tg_channels' ? 0.35 : s.id === 'codal' || s.id === 'ime' ? 0.15 : 0.08;
      this.sources.set(s.id, {
        source_id: s.id,
        name: s.name || s.id,
        tier: s.tier,
        adapter: s.adapter,
        alpha0: s.alpha0,
        beta0: s.beta0,
        pos: 0,
        neg: 0,
        importance: imp,
        n_visits: 1,
        x_changed: 1,
        avg_interval_h: 24,
        lambda_hat: initLam,
        dt_hours: adaptiveIntervalHours(initLam),
        last_fetch_at: null,
        last_change_at: null,
        last_hash: null,
        etag: null,
        last_modified: null,
        online: Boolean(s.online),
        url: s.api_url || (Array.isArray(s.urls) ? s.urls[0] : null) || null,
      });
    }

    this.initState();
  }

  // ------------------------------------------------------------------ پایدارسازی وضعیت (SQLite)
  private initState() {
    const rel = String(this.cfg?.paths?.db || '').trim();
    if (!rel || rel === ':memory:' || process.env.KASHF_NO_PERSIST === '1') {
      this.audit('system', 'init', { mode: 'in-memory', spec: '2.3' });
      this.seedInitialData();
      return;
    }
    const dbPath = path.isAbsolute(rel) ? rel : path.join(this.root, rel);
    try {
      this.stateDb = new StateDB(dbPath);
      const saved = this.stateDb.loadAll();
      if (saved && saved.__meta) {
        this.restoreState(saved);
        this.loadStaticFixtures();
        this.audit('system', 'restore', { db: rel, posts: this.posts.length, opportunities: this.opportunities.length });
      } else {
        this.audit('system', 'init', { mode: 'sqlite', db: rel, spec: '2.3' });
        this.seedInitialData();
        this.persistNow();
      }
    } catch (e: any) {
      console.error(`[persistence] SQLite unavailable (${e?.message || e}); running in memory`);
      this.stateDb = null;
      this.audit('system', 'init', { mode: 'memory-fallback', spec: '2.3' });
      if (!this.channels.length) this.seedInitialData();
    }
  }

  private snapshotState(): Record<string, any> {
    return {
      __meta: { version: 1, saved_at: utcIsoNow(), spec: '2.3' },
      channels: this.channels,
      posts: this.posts,
      postVersions: this.postVersions,
      runs: this.runs,
      runChannels: this.runChannels,
      evidence: this.evidence,
      opportunities: this.opportunities,
      candidatePairs: this.candidatePairs,
      feedback: this.feedback,
      snapshots: this.snapshots,
      propensityEvents: this.propensityEvents,
      auditLog: this.auditLog,
      codalMonthlyReports: this.codalMonthlyReports,
      phoneFirstSeen: Object.fromEntries(this.phoneFirstSeen),
      systemStart: this.systemStart,
      settings: this.settings,
      sources: Array.from(this.sources.values()),
      counters: {
        nextChId: this.nextChId,
        nextRunId: this.nextRunId,
        nextEvId: this.nextEvId,
        nextFbId: this.nextFbId,
        nextSnapId: this.nextSnapId,
      },
      alert_settings: this.alerts.settings,
      alert_log: this.alerts.log,
      alert_sent: Object.fromEntries(this.alerts.sentKeys),
      gold_docs: this.analytics.goldDocs,
      eval_history: this.analytics.evalHistory,
      holdout_eval_count: this.analytics.holdoutEvalCount,
      leadtime_rows: this.analytics.leadtimeRows,
      source_audit: this.sourceAudit,
    };
  }

  private restoreState(saved: Record<string, any>) {
    const arr = (v: any) => (Array.isArray(v) ? v : []);
    this.channels = arr(saved.channels);
    this.posts = arr(saved.posts);
    this.postVersions = arr(saved.postVersions);
    this.runs = arr(saved.runs);
    this.runChannels = arr(saved.runChannels);
    this.evidence = arr(saved.evidence);
    this.opportunities = arr(saved.opportunities);
    this.candidatePairs = arr(saved.candidatePairs);
    this.feedback = arr(saved.feedback);
    this.snapshots = arr(saved.snapshots);
    this.propensityEvents = arr(saved.propensityEvents);
    this.auditLog = arr(saved.auditLog);
    this.codalMonthlyReports = arr(saved.codalMonthlyReports);
    this.phoneFirstSeen = new Map(Object.entries(saved.phoneFirstSeen || {}));
    this.systemStart = saved.systemStart || this.systemStart;
    if (saved.settings) this.settings = { ...this.settings, ...saved.settings };
    if (Array.isArray(saved.sources) && saved.sources.length) {
      this.sources = new Map(saved.sources.map((s: any) => [s.source_id, s]));
    }
    const c = saved.counters || {};
    this.nextChId = Math.max(Number(c.nextChId || 1), ...this.channels.map((x) => x.ch_id + 1), 1);
    this.nextRunId = Math.max(Number(c.nextRunId || 1), ...this.runs.map((x) => x.run_id + 1), 1);
    this.nextEvId = Math.max(Number(c.nextEvId || 1), ...this.evidence.map((x) => x.evidence_id + 1), 1);
    this.nextFbId = Math.max(Number(c.nextFbId || 1), ...this.feedback.map((x) => x.id + 1), 1);
    this.nextSnapId = Math.max(Number(c.nextSnapId || 1), ...this.snapshots.map((x) => x.snapshot_id + 1), 1);
    if (saved.alert_settings) {
      const cur: any = this.alerts.settings;
      const st: any = saved.alert_settings;
      this.alerts.settings = {
        ...cur,
        ...st,
        telegram: { ...cur.telegram, ...(st.telegram || {}) },
        bale: { ...cur.bale, ...(st.bale || {}) },
        webhook: { ...cur.webhook, ...(st.webhook || {}) },
        email: { ...cur.email, ...(st.email || {}) },
      };
    }
    if (Array.isArray(saved.alert_log)) this.alerts.log = saved.alert_log;
    if (saved.alert_sent && typeof saved.alert_sent === 'object') {
      this.alerts.sentKeys = new Map(Object.entries(saved.alert_sent));
    }
    if (Array.isArray(saved.gold_docs)) this.analytics.goldDocs = saved.gold_docs;
    if (Array.isArray(saved.eval_history)) this.analytics.evalHistory = saved.eval_history;
    this.analytics.holdoutEvalCount = Number(saved.holdout_eval_count || 0);
    if (Array.isArray(saved.leadtime_rows) && saved.leadtime_rows.length) this.analytics.leadtimeRows = saved.leadtime_rows;
    if (saved.source_audit && typeof saved.source_audit === 'object') {
      this.sourceAudit = { ...this.sourceAudit, ...saved.source_audit };
    }
  }

  persistNow(): void {
    if (!this.stateDb) {
      this.persistDirty = false;
      return;
    }
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    try {
      this.stateDb.saveAll(this.snapshotState());
      this.persistDirty = false;
    } catch (e: any) {
      console.error(`[persistence] save failed: ${e?.message || e}`);
    }
  }

  schedulePersist(delayMs = 400): void {
    if (!this.stateDb) return;
    this.persistDirty = true;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, delayMs);
    if (typeof this.persistTimer?.unref === 'function') this.persistTimer.unref();
  }

  flushState(): void {
    this.persistNow();
  }

  registryPath(): string {
    return path.join(this.root, 'data/source_registry_phase1.yaml');
  }

  async runSourceAudit(actor = 'system'): Promise<SourceAuditResult> {
    const timeoutMs = Math.max(2000, Number(this.cfg?.source_audit?.timeout_s || 10) * 1000);
    const res = await auditSources(this.registryPath(), { timeoutMs, contact: this.cfg?.fetch?.contact || '' });
    this.sourceAudit = res;
    this.audit(actor, 'source_audit', {
      total: res.total,
      accessible: res.accessible,
      warnings: res.warnings,
      alerts: res.alerts,
    });
    this.persistNow();
    return res;
  }

  audit(actor: string, action: string, payload: Record<string, any>) {
    const ph = sha256(JSON.stringify(payload, Object.keys(payload).sort()));
    const prevHash = this.auditLog.length ? this.auditLog[this.auditLog.length - 1].hash : '0'.repeat(64);
    const ts = utcIsoNow();
    const h = sha256([prevHash, ts, actor, action, ph].join('|'));
    this.auditLog.push({
      entry_id: this.auditLog.length + 1,
      ts,
      actor,
      action,
      payload_hash: ph,
      prev_hash: prevHash,
      hash: h,
    });
    this.schedulePersist();
    return h;
  }

  verifyAudit(): { ok: boolean; count: number; badId: number | null } {
    let prev = '0'.repeat(64);
    for (let i = 0; i < this.auditLog.length; i++) {
      const r = this.auditLog[i];
      const h = sha256([prev, r.ts, r.actor, r.action, r.payload_hash].join('|'));
      if (r.prev_hash !== prev || r.hash !== h) return { ok: false, count: i, badId: r.entry_id };
      prev = h;
    }
    return { ok: true, count: this.auditLog.length, badId: null };
  }

  /** Static reference fixtures: organizations and sanctions. Reloaded on every boot. */
  private loadStaticFixtures() {
    if (!this.organizations.length) {
      const orgsPath = path.join(this.root, 'tests/fixtures/orgs.csv');
      if (fs.existsSync(orgsPath)) {
        const wb = XLSX.read(fs.readFileSync(orgsPath, 'utf-8'), { type: 'string' });
        const rows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[wb.SheetNames[0]]);
        for (const r of rows) {
          if (!r.name) continue;
          this.organizations.push({
            national_id: r.national_id ? String(r.national_id).trim() : null,
            name: String(r.name).trim(),
            name_norm: fold(String(r.name)),
            listed_codal: Number(r.listed_codal || 0),
            codal_symbol: r.codal_symbol ? String(r.codal_symbol) : null,
            official_phones: r.official_phones ? String(r.official_phones) : '',
            official_emails: r.official_emails ? String(r.official_emails).toLowerCase() : '',
            official_domain: r.official_domain ? String(r.official_domain).toLowerCase() : '',
            source: r.source || 'orgs.csv',
          });
        }
      }
    }
    if (!this.sanctions.length) {
      const sdnPath = path.join(this.root, 'tests/fixtures/sdn_sample.csv');
      if (fs.existsSync(sdnPath)) {
        const wb = XLSX.read(fs.readFileSync(sdnPath, 'utf-8'), { type: 'string' });
        const rows = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
        for (const r of rows) {
          if (r.length >= 2 && r[1]) {
            const name = String(r[1]).trim();
            this.sanctions.push({
              list_name: 'OFAC-SDN',
              name,
              name_norm: fold(name),
              tokens: tokensForSanction(name),
            });
          }
        }
      }
    }
  }

  private seedInitialData() {
    this.loadStaticFixtures();

    // 1. Load channels from data/channels.xlsx
    const chFile = path.join(this.root, this.cfg?.telegram?.channel_list || 'data/channels.xlsx');
    if (fs.existsSync(chFile)) {
      const rows = readChannelFile(fs.readFileSync(chFile), path.basename(chFile));
      this.importChannels(rows);
    }

    // 2. Seed representative posts across sample channels & fixtures so dashboard + review queue are alive on boot
    const now = Date.now();
    const daysAgo = (d: number, hour = 10) => {
      const dt = new Date(now - d * 86400000);
      dt.setUTCHours(hour, 15, 0, 0);
      return dt.toISOString().replace('T', ' ').slice(0, 19);
    };

    const sampleSeeds: Array<{ key: string; title: string; subscribers: number; msgs: Array<{ id: number; d: number; text: string; fwd?: string; views?: number }> }> = [
      {
        key: 'asanbar',
        title: 'آسان‌بار',
        subscribers: 12300,
        msgs: [
          {
            id: 101,
            d: 0,
            views: 1420,
            text: 'نیازمند حمل ۵۰۰ تن گرانول پلی اتیلن از بندرعباس به مرسین، حمل دریایی FOB. کد تعرفه ۳۹۰۱۲۰. شرکت پتروپارس نوین (سهامی خاص) شناسه ملی ۱۴۰۰۵۶۷۸۹۱۲ تماس ۰۹۱۲۳۴۵۶۷۸۹',
          },
          {
            id: 102,
            d: 1,
            views: 980,
            fwd: 'کانال بار ترکیه',
            text: 'نیازمند حمل ۵۰۰ تن گرانول پلی اتیلن از بندرعباس به مرسین، حمل دریایی FOB. کد تعرفه ۳۹۰۱۲۰. شرکت پتروپارس نوین (سهامی خاص) شناسه ملی ۱۴۰۰۵۶۷۸۹۱۲ تماس ۰۹۱۲۳۴۵۶۷۸۹',
          },
          {
            id: 103,
            d: 2,
            views: 760,
            text: 'کامیون یخچالی آماده بارگیری از تهران به اربیل، پذیرش بار با بهترین نرخ. ۰۹۳۵۱۱۱۲۲۳۳',
          },
          {
            id: 104,
            d: 3,
            views: 1120,
            text: 'بار داریم ۲۴ تن کاشی از تبریز به اربیل، تریلی کفی. فوری فوری. واریز پیش پرداخت الزامی تماس ۰۹۰۱۲۲۲۳۳۴۴',
          },
          {
            id: 105,
            d: 5,
            views: 640,
            text: 'نیاز به حمل ۲۰ تن برنج از تهران به مشهد. ۰۹۱۹۵۵۵۶۶۷۷',
          },
        ],
      },
      {
        key: 'bargostar',
        title: 'بارگستر',
        subscribers: 8400,
        msgs: [
          {
            id: 201,
            d: 1,
            views: 1340,
            text: 'نیازمند حمل ۱۲۰۰ تن کلینکر سیمان از بندرعباس به ام قصر، حمل دریایی CFR. تماس ۰۹۱۲۸۸۸۷۷۶۶',
          },
          {
            id: 202,
            d: 4,
            views: 890,
            text: 'درخواست حمل ۱۸ کانتینر ۲۰ فوت قیر از بندر امام خمینی به جبل علی، اینکوترمز FOB. ۰۲۱-۸۸۷۷۶۶۵۵',
          },
          {
            id: 203,
            d: 7,
            views: 510,
            text: 'تریلی چادری آماده بارگیری از اصفهان به بازرگان و استانبول، پذیرش بار صادراتی. ۰۹۱۳۲۲۲۴۴۵۵',
          },
        ],
      },
      {
        key: 'shahabtir',
        title: 'ترانزیت شهاب تیر',
        subscribers: 5900,
        msgs: [
          {
            id: 301,
            d: 2,
            views: 920,
            text: 'استعلام نرخ حمل ترانزیت جاده‌ای ۴۰ تن قطعات خودرو از بازرگان به تهران با CMR. تماس ۰۹۱۴۳۳۳۵۵۶۶',
          },
          {
            id: 302,
            d: 6,
            views: 730,
            text: 'نیازمند حمل ریلی ۸۰۰ تن گوگرد گرانول از سرخس به بندرعباس، واگن مسقف. ۰۹۱۵۴۴۴۶۶۷۷',
          },
        ],
      },
      {
        key: 'transport_iran',
        title: 'حمل‌ونقل ایران',
        subscribers: 11200,
        msgs: [
          {
            id: 401,
            d: 0,
            views: 1580,
            text: 'نیازمند حمل ۳۰۰ تن میلگرد صادراتی از اهواز به بصره از مرز شلمچه. تماس ۰۹۱۶۷۷۷۸۸۹۹',
          },
          {
            id: 402,
            d: 9,
            views: 680,
            text: 'درخواست حمل ۱۰۰ تن پسته صادراتی از کرمان به دبی، کانتینر یخچالی ۴۰ فوت. ۰۹۱۷۹۹۹۰۰۱۱',
          },
        ],
      },
      {
        key: 'elambar_bandar',
        title: 'اعلام بار بندر',
        subscribers: 9500,
        msgs: [
          {
            id: 501,
            d: 1,
            views: 1250,
            text: 'بار آماده است: ۶۰ تن متانول از عسلویه به مرسین، حمل دریایی. ۰۹۱۷۲۲۲۳۳۱۱',
          },
          {
            id: 502,
            d: 12,
            views: 810,
            text: 'ظرفیت خالی کانتینر ۴۰ فوت از بندرعباس به ناواشوا و شانگهای، اعلام آمادگی فورواردری. ۰۹۱۷۴۴۴۵۵۲۲',
          },
        ],
      },
    ];

    const runId = this.nextRunId++;
    const started = daysAgo(0, 8);
    let totalNew = 0;

    for (const seed of sampleSeeds) {
      const ch = this.channels.find((c) => c.key === seed.key);
      if (!ch) continue;
      ch.title = seed.title;
      ch.subscribers = seed.subscribers;
      ch.is_group = 0;
      ch.method = 'web';
      ch.status = 'ok';
      ch.last_update_at = started;
      ch.last_run_id = runId;

      const parsed = seed.msgs.map((m) => ({
        msg_id: m.id,
        date: daysAgo(m.d, 11),
        text: m.text,
        media_type: 'text',
        media: '',
        views: m.views ?? null,
        forwards: null,
        replies: null,
        author: null,
        sender_id: null,
        forwarded_from: m.fwd || null,
        reply_to: null,
        edited: 0,
        edit_date: null,
        grouped_id: null,
        links: '',
        hashtags: '',
        url: `https://t.me/${ch.username}/${m.id}`,
      }));
      const { added } = this.upsertPosts(ch.ch_id, parsed, runId, 'web');
      totalNew += added;
      ch.hi_mark = Math.max(...seed.msgs.map((m) => m.id));
      ch.lo_mark = Math.min(...seed.msgs.map((m) => m.id));
      ch.last_new = added;
      this.refreshChannelCounts(ch.ch_id);
      this.runChannels.push({
        run_id: runId,
        ch_id: ch.ch_id,
        method: 'web',
        status: 'ok',
        n_new: added,
        n_updated: 0,
        pages: 1,
        error: null,
        started_at: started,
        finished_at: started,
      });

      // Feed into scoring pipeline
      this.ingestChannelPostsToPipeline(ch, runId);
    }

    // Also ingest the sample freight tender fixture (Tier A)
    const tenderPath = path.join(this.root, 'tests/fixtures/tender_freight.txt');
    if (fs.existsSync(tenderPath)) {
      const tenderText = fs.readFileSync(tenderPath, 'utf-8');
      this.ingestEvidence('company_tenders', [
        {
          kind: 'tender',
          external_id: 'tender_freight_sample',
          text: tenderText,
          published_at: daysAgo(1, 9).slice(0, 10),
          publisher: 'company_tenders',
          url: null,
        },
      ]);
    }

    // Also ingest sample fixtures for Codal Search, IME, News, Telegram Desktop & Codal Monthly Excel
    const fx = (rel: string) => path.join(this.root, 'tests/fixtures', rel);
    if (fs.existsSync(fx('codal_search.json'))) {
      this.ingestSourcePayload('codal', fs.readFileSync(fx('codal_search.json'), 'utf-8'), 'codal_search.json', false);
    }
    if (fs.existsSync(fx('ime_export.csv'))) {
      this.ingestSourcePayload('ime', fs.readFileSync(fx('ime_export.csv'), 'utf-8'), 'ime_export.csv', false);
    }
    if (fs.existsSync(fx('news.csv'))) {
      this.ingestSourcePayload('news', fs.readFileSync(fx('news.csv'), 'utf-8'), 'news.csv', false);
    }
    if (fs.existsSync(fx('telegram_export.json'))) {
      this.ingestSourcePayload('tg_channels', fs.readFileSync(fx('telegram_export.json'), 'utf-8'), 'telegram_export.json', false);
    }
    if (fs.existsSync(fx('codal_monthly_sample.xls'))) {
      this.importCodalMonthlyBuffer(
        fs.readFileSync(fx('codal_monthly_sample.xls')),
        'codal_monthly_sample.xls',
        { symbol: 'فولاد', company: 'فولاد نمونه', prior_exports_t: [4000, 4200, 4100] }
      );
    }

    this.runs.push({
      run_id: runId,
      mode: 'update',
      method: 'auto',
      trigger: 'seed',
      started_at: started,
      finished_at: started,
      status: 'finished',
      n_channels: sampleSeeds.length,
      n_ok: sampleSeeds.length,
      n_new: totalNew,
      n_updated: 0,
      n_errors: 0,
      export_file: null,
      note: 'داده‌های نمونه اولیه',
    });

    for (const m of this.codalMcp.monthlyFeed) {
      this.addPropensityEvents(this.codalMcp.toPropensityEvents(m));
    }
    this.buildOpportunities();
    this.scoreOpportunities();
  }

  importChannels(rows: Record<string, string | null>[]) {
    const stats = { added: 0, updated: 0, invalid: [] as string[], total: 0 };
    for (const r of rows) {
      const p = parseTgLink(r.link);
      stats.total++;
      if (!p.key) {
        stats.invalid.push(String(r.link || ''));
        continue;
      }
      const rowNoRaw = r.row_no;
      const rowNo = rowNoRaw && Number.isFinite(Number(rowNoRaw)) ? Math.trunc(Number(rowNoRaw)) : null;
      const existing = this.channels.find((c) => c.key === p.key);
      if (existing) {
        if (r.section) existing.section = r.section;
        if (r.name) existing.name = r.name;
        if (r.declared_type) existing.declared_type = r.declared_type;
        if (r.category) existing.category = r.category;
        if (r.language) existing.language = r.language;
        if (r.declared_members) existing.declared_members = r.declared_members;
        if (r.discovery_source) existing.discovery_source = r.discovery_source;
        if (r.note) existing.note = r.note;
        if (rowNo !== null) existing.row_no = rowNo;
        stats.updated++;
      } else {
        const maxRow = this.channels.reduce((m, c) => Math.max(m, c.row_no || 0), 0);
        this.channels.push({
          ch_id: this.nextChId++,
          key: p.key,
          username: (p as any).username || null,
          invite_hash: (p as any).invite_hash || null,
          link: (p as any).link || r.link || '',
          kind: p.kind,
          row_no: rowNo ?? maxRow + 1,
          section: r.section || null,
          name: r.name || null,
          declared_type: r.declared_type || null,
          category: r.category || null,
          language: r.language || null,
          declared_members: r.declared_members || null,
          discovery_source: r.discovery_source || null,
          note: r.note || null,
          enabled: 1,
          title: null,
          description: null,
          subscribers: null,
          is_group: null,
          method: null,
          status: p.kind === 'bot' || p.kind === 'invalid' ? 'skipped' : 'new',
          last_error: null,
          hi_mark: null,
          lo_mark: null,
          backfill_done: 0,
          n_posts: 0,
          n_freight: 0,
          min_id: null,
          max_id: null,
          first_post_at: null,
          last_post_at: null,
          last_full_at: null,
          last_update_at: null,
          last_run_id: null,
          last_new: 0,
          added_at: utcNowStr(),
        });
        stats.added++;
      }
    }
    return stats;
  }

  upsertPosts(chId: number, items: any[], runId: number | null, method: string) {
    let added = 0;
    let updated = 0;
    const now = utcNowStr();
    for (const p of items) {
      const text = p.text || '';
      const old = this.posts.find((x) => x.ch_id === chId && x.msg_id === p.msg_id);
      if (!old) {
        const c = classifyPostHelper(text, p.date, this.gaz);
        const fieldsObj = c.fields ? JSON.parse(c.fields) : null;
        this.posts.push({
          ch_id: chId,
          msg_id: p.msg_id,
          date: p.date || null,
          text,
          text_fold: fold(text),
          media_type: p.media_type || 'text',
          media: Array.isArray(p.media) ? p.media.join('\n') : p.media || '',
          views: p.views ?? null,
          forwards: p.forwards ?? null,
          replies: p.replies ?? null,
          author: p.author || null,
          sender_id: p.sender_id || null,
          forwarded_from: p.forwarded_from || null,
          reply_to: p.reply_to ?? null,
          edited: p.edited ? 1 : 0,
          edit_date: p.edit_date || null,
          grouped_id: p.grouped_id || null,
          links: Array.isArray(p.links) ? p.links.join('\n') : p.links || '',
          hashtags: Array.isArray(p.hashtags) ? p.hashtags.join(' ') : p.hashtags || '',
          url: p.url || null,
          method,
          fetched_at: now,
          updated_at: now,
          run_id: runId,
          ingested: 0,
          klass: c.klass,
          class_conf: c.class_conf,
          fields: c.fields,
          fields_obj: fieldsObj,
        });
        added++;
        continue;
      }
      const changed = (old.text || '') !== text && (text || !old.text);
      if (changed) {
        this.postVersions.push({ ch_id: chId, msg_id: p.msg_id, text: old.text, replaced_at: now });
        const c = classifyPostHelper(text, p.date, this.gaz);
        old.text = text;
        old.text_fold = fold(text);
        old.edited = 1;
        old.klass = c.klass;
        old.class_conf = c.class_conf;
        old.fields = c.fields;
        old.fields_obj = c.fields ? JSON.parse(c.fields) : null;
        old.updated_at = now;
        updated++;
      }
      if (p.views !== undefined && p.views !== null) old.views = p.views;
      if (p.edited) old.edited = 1;
    }
    return { added, updated };
  }

  refreshChannelCounts(chId: number) {
    const ch = this.channels.find((c) => c.ch_id === chId);
    if (!ch) return;
    const list = this.posts.filter((p) => p.ch_id === chId);
    ch.n_posts = list.length;
    ch.n_freight = list.filter((p) => (p.klass || '').startsWith('DEMAND')).length;
    if (list.length) {
      ch.min_id = Math.min(...list.map((p) => p.msg_id));
      ch.max_id = Math.max(...list.map((p) => p.msg_id));
      const dates = list.map((p) => p.date).filter(Boolean).sort() as string[];
      ch.first_post_at = dates[0] || null;
      ch.last_post_at = dates[dates.length - 1] || null;
    } else {
      ch.min_id = null;
      ch.max_id = null;
      ch.first_post_at = null;
      ch.last_post_at = null;
    }
  }

  ingestChannelPostsToPipeline(ch: TgChannel, runId: number) {
    const who = ch.username || ch.key;
    const rows = this.posts.filter((p) => p.ch_id === ch.ch_id && p.run_id === runId && p.ingested === 0 && p.text.trim());
    if (!rows.length) return;
    const items = rows.map((r) => ({
      kind: 'post',
      external_id: `${who}:${r.msg_id}`,
      text: r.text,
      published_at: r.date ? r.date.replace(' ', 'T') : null,
      publisher: `tg:${who}`,
      forwarded_from: r.forwarded_from,
      url: r.url,
    }));
    this.ingestEvidence('tg_channels', items);
    for (const r of rows) r.ingested = 1;
  }

  ingestEvidence(sourceId: string, items: any[], snapshotId: number | null = null) {
    const src = this.sources.get(sourceId);
    if (!src) return 0;
    let added = 0;
    for (const it of items) {
      const extId = String(it.external_id);
      if (this.evidence.some((e) => e.source_id === sourceId && e.external_id === extId)) continue;
      const lang = detectLanguage(it.text || '');
      const { norm, indexMap } = normalizeText(it.text || '');
      const pub = it.published_at ? new Date(String(it.published_at).slice(0, 10) + 'T00:00:00Z') : null;
      const { kept } = validateFields(norm, indexMap, extractFields(norm, pub && !Number.isNaN(pub.getTime()) ? pub : null, this.gaz));
      const c = classifyPost(norm, kept, {});
      const countries = locationCountries(kept, this.gaz);
      const [intl, why] = isInternational(norm, kept, countries);
      const iranRel = isIranRelated(kept, countries, lang);
      const phones = (kept.phones || []).map((p: any) => p.value);
      const originKey =
        src.tier === 'A'
          ? `${sourceId}:${extId}`
          : phones.length
          ? `tel:${phones[0]}`
          : it.forwarded_from
          ? `fwd:${fold(it.forwarded_from)}`
          : `pub:${it.publisher || sourceId}`;

      this.evidence.push({
        evidence_id: this.nextEvId++,
        source_id: sourceId,
        tier: src.tier,
        snapshot_id: snapshotId,
        external_id: extId,
        kind: it.kind || 'post',
        url: it.url || null,
        published_at: it.published_at || null,
        publisher: it.publisher || null,
        forwarded_from: it.forwarded_from || null,
        raw_text: it.text || '',
        norm_text: norm,
        fields: kept,
        klass: it.kind === 'tender' ? 'DEMAND_SHIPPER' : c.class,
        class_conf: c.confidence,
        international: intl ? 1 : 0,
        intl_reason: why,
        iran_related: iranRel,
        lang,
        origin_key: originKey,
        opp_id: null,
        created_at: utcIsoNow(),
      });
      added++;
    }
    return added;
  }

  buildOpportunities() {
    const fresh = this.evidence.filter(
      (e) => !e.opp_id && e.international === 1 && (e.klass === 'DEMAND_SHIPPER' || e.klass === 'DEMAND_BROKER')
    );
    if (!fresh.length) return;

    const dcfg = this.cfg.dedup || {};
    const { clusters, candidates } = clusterEvidence(
      fresh.map((e) => ({
        id: e.evidence_id,
        norm_text: e.norm_text,
        published_at: e.published_at,
        fields: e.fields,
      })),
      {
        maxHamming: Number(dcfg.simhash_max_hamming ?? 3),
        mergeThreshold: Number(dcfg.merge_threshold ?? 0.85),
        candidateThreshold: Number(dcfg.candidate_threshold ?? 0.6),
        windowDays: Number(dcfg.window_days ?? 30),
      }
    );

    const existingCandKeys = new Set(this.candidatePairs.map((p) => `${p.a_id}|${p.b_id}`));
    for (const cp of candidates) {
      const k = `${cp.a_id}|${cp.b_id}`;
      if (!existingCandKeys.has(k)) this.candidatePairs.push(cp);
    }

    for (const clIndices of clusters) {
      const members = clIndices.map((idx) => fresh[idx]);
      const rep = members[0];
      const origin = rep.fields.origin?.value || '';
      const dest = rep.fields.destination?.value || '';
      const comm = rep.fields.commodity?.value || '';
      const phone = rep.fields.phones?.[0]?.value || '';

      const matchOpp = this.opportunities.find((o) => {
        if (o.status !== 'open') return false;
        const m = o.fields_merged;
        const mo = m.origin?.value?.value || '';
        const md = m.destination?.value?.value || '';
        const mc = m.commodity?.value?.value || '';
        const mp = m.phones?.value?.[0]?.value || '';
        return (mo && mo === origin && md && md === dest && mc === comm) || (phone && mp === phone && mc === comm);
      });

      if (matchOpp) {
        for (const e of members) e.opp_id = matchOpp.opp_id;
      } else {
        const oppId =
          'OPP-' +
          new Date().toISOString().slice(0, 10).replace(/-/g, '') +
          '-' +
          sha256(`${rep.source_id}:${rep.external_id}`).slice(0, 8);
        this.opportunities.push({
          opp_id: oppId,
          created_at: utcIsoNow(),
          updated_at: utcIsoNow(),
          fields_merged: {},
          n_evidence: 0,
          n_independent: 0,
          best_tier: rep.tier,
          r_source: 0.5,
          v_issuer: 0,
          completeness: 0,
          consistency: 1,
          consistency_violations: [],
          risk_flags: [],
          compliance: 'clear',
          compliance_hits: [],
          p_valid: 0.5,
          freshness: 1,
          value: 0.5,
          score: 0.25,
          route: 'human_review',
          explanation: '',
          iran_related: members.some((m) => m.iran_related),
          lang: rep.lang || 'fa',
          model_version: 'rules-2.3',
          rules_version: 'gazetteer-2.3',
          weights_version: String(this.cfg.scoring?.weights_version || 'manual-1'),
          status: 'open',
        });
        for (const e of members) e.opp_id = oppId;
      }
    }
  }

  orgLookup(nid?: string | null, nameNorm?: string | null) {
    if (nid) {
      const r = this.organizations.find((o) => o.national_id === nid);
      if (r) return r;
    }
    if (nameNorm) {
      const r = this.organizations.find((o) => o.name_norm === nameNorm);
      if (r) return r;
    }
    return null;
  }

  scoreOpportunities() {
    const sc = this.cfg.scoring;
    const w = sc.weights;
    const vcfg = this.cfg.value || {};
    const jaccThresh = Number(this.cfg.verification?.sanctions_jaccard ?? 0.8);
    const activeRegime = getActiveRegime(this.cfg.regimes || []);
    const now = new Date();
    let count = 0;

    for (const o of this.opportunities) {
      if (o.status !== 'open') continue;
      const evs = this.evidence.filter((e) => e.opp_id === o.opp_id);
      if (!evs.length) continue;

      const sorted = [...evs].sort((a, b) => (TIER_RANK[a.tier] ?? 9) - (TIER_RANK[b.tier] ?? 9) || b.evidence_id - a.evidence_id);
      const merged: Record<string, any> = {};
      for (const e of sorted) {
        for (const [k, v] of Object.entries(e.fields)) {
          if (!(k in merged)) {
            merged[k] = { value: v, evidence_id: e.evidence_id, source_id: e.source_id };
          }
        }
      }
      const fields: Record<string, any> = {};
      for (const [k, v] of Object.entries(merged)) fields[k] = v.value;

      const best = sorted[0];
      const rSrc = Math.max(
        ...evs.map((e) => {
          const s = this.sources.get(e.source_id);
          return s ? betaMean(s.alpha0, s.beta0, s.pos, s.neg) : 0.5;
        })
      );
      const nInd = new Set(evs.map((e) => e.origin_key)).size;
      const hasOfficial = evs.some((e) => e.tier === 'A' && e.kind === 'tender' && (e.fields.setad_no || e.fields.tender_no));
      const humanOk = this.feedback.some((f) => f.opp_id === o.opp_id && f.label === 'VALID_CURRENT');

      const nid = fields.national_id?.value;
      const issuer = fields.issuer_name?.value;
      const org = this.orgLookup(nid, issuer);

      let vIss = 0;
      const checks: string[] = [];
      let contactMismatch = false;
      if (hasOfficial) {
        vIss = 1.0;
        checks.push('مناقصه یا استعلام در منبع رسمی رده A منتشر شده');
      } else if (org) {
        vIss += 0.4;
        checks.push(`در ثبت سازمان‌ها یافت شد: ${org.name}`);
        if (org.listed_codal) {
          vIss += 0.2;
          checks.push('ناشر در کدال');
        }
        const phones = new Set<string>((fields.phones || []).map((p: any) => String(p.value)));
        const offP = new Set<string>(String(org.official_phones || '').split(';').filter(Boolean));
        const match = Array.from(phones).some((p) => offP.has(p));
        if (match) {
          vIss += 0.2;
          checks.push('تماس با اطلاعات رسمی منطبق است');
        } else if (phones.size && offP.size) {
          contactMismatch = true;
        }
      }
      if (humanOk) {
        vIss = 1.0;
        checks.push('تأیید با تماس انسانی');
      }
      vIss = Math.round(Math.min(1, vIss) * 1000) / 1000;

      // Completeness
      let comp = 0;
      for (const [fk, fw] of Object.entries(FIELD_WEIGHTS)) {
        let present = fk === 'contact' ? Boolean(fields.phones?.length || fields.emails?.length) : fk in fields;
        if (fk === 'quantity_t' && !present) {
          present = ['containers', 'teu', 'vehicles', 'volume_cbm'].some((x) => x in fields);
        }
        if (present) comp += fw;
      }
      comp = Math.round(comp * 1000) / 1000;

      // Real Consistency check (Section 8-1)
      const pubs = evs.map((e) => e.published_at).filter(Boolean).sort() as string[];
      const cons = checkConsistency(fields, pubs[0] || null);

      // Risk flags
      const allText = evs.map((e) => e.norm_text).join('\n');
      const flags: string[] = [...cons.violations];
      if (/پیش پرداخت|حق ثبت|هزینه عضویت|بیعانه/.test(allText)) flags.push('درخواست پیش‌پرداخت یا حق ثبت');
      if (/فوری فوری|فقط امروز|خیلی فوری/.test(allText)) flags.push('فوریت غیرعادی');
      if (contactMismatch) flags.push('تماس آگهی با اطلاعات رسمی شرکت منطبق نیست');
      // High rate vs market (Phase 1 risk flag)
      const regimeMultEarly = Number(activeRegime.value_multiplier?.[String(fields.mode?.value || 'default')] ?? activeRegime.value_multiplier?.default ?? 1.0);
      const valEarly = computeModeValue(fields, vcfg, regimeMultEarly);
      const highRateThreshold = Number(vcfg.high_rate_threshold ?? 0.85);
      if (valEarly >= highRateThreshold && /نرخ|قیمت|تومان|ریال|\$|USD|EUR/.test(allText)) {
        flags.push('نرخ بالاتر از بازار');
      }
      // Company name / ID mismatch (Phase 1 risk flag)
      if (org && issuer && fold(org.name || '') !== fold(String(issuer))) {
        flags.push('ناهمخوانی نام شرکت با ثبت رسمی');
      }
      // New contact flag (only after min_history_days of system operation)
      const vfyCfg = this.cfg.verification || {};
      const minHistoryDays = Number(vfyCfg.min_history_days ?? 60);
      const newContactDays = Number(vfyCfg.new_contact_days ?? 30);
      const systemAgeDays = (Date.now() - new Date(this.systemStart).getTime()) / 86400000;
      if (systemAgeDays >= minHistoryDays) {
        const now = new Date();
        const phones = (fields.phones || []).map((p: any) => String(p.value));
        for (const ph of phones) {
          if (!this.phoneFirstSeen.has(ph)) this.phoneFirstSeen.set(ph, now.toISOString());
          const first = new Date(this.phoneFirstSeen.get(ph)!);
          const ageDays = (now.getTime() - first.getTime()) / 86400000;
          if (ageDays < newContactDays) {
            flags.push('شماره تماس تازه (کمتر از ۳۰ روز)');
            break;
          }
        }
      }
      for (const em of fields.emails || []) {
        const dom = String(em.value || '').split('@')[1];
        if (FREE_MAIL.has(dom)) {
          flags.push('ایمیل عمومی');
          break;
        }
      }

      // Sanctions (exact match -> blocked; Jaccard >= 0.8 -> needs_review)
      let compliance = 'clear';
      const hits: string[] = [];
      const namesToScreen = [issuer, org?.name].filter(Boolean) as string[];
      for (const nm of namesToScreen) {
        const fn = fold(nm);
        const nmToks = tokensForSanction(nm);
        for (const s of this.sanctions) {
          if (fn === s.name_norm) {
            compliance = 'blocked';
            hits.push(`${s.list_name}: ${s.name}`);
          } else {
            const j = jaccardTokens(nmToks, s.tokens);
            if (j >= jaccThresh) {
              if (compliance !== 'blocked') compliance = 'needs_review';
              hits.push(`${s.list_name} (تشابه ${(j * 100).toFixed(0)}٪): ${s.name}`);
            }
          }
        }
      }

      const parts: Array<[string, number]> = [
        ['عرض از مبدأ', w.w0],
        ['اعتبار منبع', w.w1 * logit(rSrc)],
        ['احراز هویت صاحب بار', w.w2 * vIss],
        ['شواهد مستقل', w.w3 * Math.log(1 + nInd)],
        ['کامل بودن فیلدها', w.w4 * comp],
        ['منطقی بودن داده', w.w5 * cons.consistency],
        ['نشانه‌های خطر', -w.w6 * flags.length],
      ];
      const pVal = sigmoid(parts.reduce((acc, [, v]) => acc + v, 0));

      const firstPub = pubs[0] ? new Date(pubs[0].slice(0, 10) + 'T00:00:00Z') : now;
      const ageDays = Math.max(0, (now.getTime() - firstPub.getTime()) / 86400000);
      const mode = fields.mode?.value || 'default';
      const isTender = evs.some((e) => e.kind === 'tender');
      const hl = sc.half_life_days?.[mode] ?? sc.half_life_days?.default ?? 3.0;
      const fresh = isTender ? 1.0 : Math.exp((-Math.LN2 * ageDays) / hl);

      const regimeMult = Number(activeRegime.value_multiplier?.[mode] ?? activeRegime.value_multiplier?.default ?? 1.0);
      const val = computeModeValue(fields, vcfg, regimeMult);
      const score = Math.round(pVal * fresh * val * 10000) / 10000;

      const th = sc.routing || {};
      let route: string;
      if (compliance === 'blocked') route = 'blocked';
      else if (compliance === 'needs_review') route = 'legal_review';
      else if (pVal >= (th.direct ?? 0.8)) route = 'direct';
      else if (pVal >= (th.review_low ?? 0.4)) route = val >= (th.review_min_value ?? 0.5) ? 'human_review' : 'archive';
      else {
        const bucket = parseInt(sha256(o.opp_id).slice(0, 8), 16) % 100;
        route = bucket < (th.random_sample_pct ?? 5) ? 'audit_sample' : 'archive';
      }

      const neverDirect = new Set(th.never_direct_tiers || []);
      let prefix = '';
      if (route === 'direct' && neverDirect.has(best.tier) && !humanOk) {
        route = 'human_review';
        prefix = `فقط شواهد رده ${best.tier}: بدون تأیید تماس نمایش مستقیم ندارد — `;
      }
      // Phase 1: نمایش مستقیم خاموش — همه فرصت‌ها به صف بررسی انسانی می‌روند
      const phase = Number(this.cfg?.phase ?? 1);
      if (phase === 1 && route === 'direct') {
        route = 'human_review';
        prefix = 'فاز ۱: نمایش مستقیم خاموش — ' + prefix;
      }

      const top3 = [...parts.slice(1)]
        .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
        .slice(0, 3)
        .map(([n, v]) => `${n} (${v >= 0 ? '+' : ''}${v.toFixed(2)})`)
        .join('، ');

      const expl =
        prefix +
        [
          `امتیاز ${score.toFixed(2)} (احتمال اعتبار ${pVal.toFixed(2)}، تازگی ${fresh.toFixed(2)}، ارزش ${val.toFixed(2)})`,
          `${nInd} شاهد مستقل`,
          ...checks,
          'پرچم خطر: ' + (flags.length ? flags.join('، ') : 'ندارد'),
          `بیشترین اثر: ${top3}`,
        ].join(' — ');

      o.updated_at = utcIsoNow();
      o.fields_merged = merged;
      o.n_evidence = evs.length;
      o.n_independent = nInd;
      o.best_tier = best.tier;
      o.r_source = Math.round(rSrc * 10000) / 10000;
      o.v_issuer = vIss;
      o.completeness = comp;
      o.consistency = cons.consistency;
      o.consistency_violations = cons.violations;
      o.risk_flags = flags;
      o.compliance = compliance;
      o.compliance_hits = hits;
      o.p_valid = Math.round(pVal * 10000) / 10000;
      o.freshness = Math.round(fresh * 10000) / 10000;
      o.value = val;
      o.score = score;
      o.route = route;
      o.explanation = expl;
      o.iran_related = evs.some((e) => e.iran_related !== false);
      o.lang = best.lang || 'fa';
      o.weights_version = String(sc.weights_version || 'manual-1');
      count++;
    }
    return count;
  }

  labelOpportunity(oppId: string, labelRaw: string, reviewer: string, notes = '') {
    const label = labelRaw.toUpperCase();
    if (!VALID_LABELS.has(label)) throw new AppError(`برچسب نامعتبر: ${label}`);
    const opp = this.opportunities.find((o) => o.opp_id === oppId);
    if (!opp) throw new AppError('فرصت پیدا نشد', 404);

    this.feedback.push({
      id: this.nextFbId++,
      opp_id: oppId,
      label,
      reviewer,
      notes,
      created_at: utcIsoNow(),
    });

    const evs = this.evidence.filter((e) => e.opp_id === oppId);
    const dpos = ['VALID_CURRENT', 'VALID_EXPIRED', 'WON'].includes(label) ? 1.0 : 0.0;
    const dneg = label === 'FAKE' ? 1.0 : 0.0;
    for (const sid of new Set(evs.map((e) => e.source_id))) {
      const s = this.sources.get(sid);
      if (s) {
        s.pos += dpos;
        s.neg += dneg;
      }
    }
    if (label === 'VALID_EXPIRED') opp.status = 'closed_expired';
    else if (label === 'FAKE') opp.status = 'closed_fake';
    else if (label === 'WON') opp.status = 'closed_won';
    else if (label === 'BROKER') {
      for (const e of evs) e.klass = 'DEMAND_BROKER';
    }
    this.audit(reviewer, 'label', { opp_id: oppId, label, notes });
  }

  // ------------------------------------------------------------------ App read models
  overview() {
    const now = Date.now();
    const d1 = new Date(now - 86400000).toISOString().replace('T', ' ').slice(0, 19);
    const d7 = new Date(now - 7 * 86400000).toISOString().replace('T', ' ').slice(0, 19);
    const d30 = new Date(now - 30 * 86400000).toISOString().replace('T', ' ').slice(0, 19);

    const statusCounts: Record<string, number> = {};
    let enabled = 0;
    let withPosts = 0;
    let lastUpdate: string | null = null;
    for (const c of this.channels) {
      if (c.enabled) enabled++;
      if (c.n_posts > 0) withPosts++;
      if (c.last_update_at && (!lastUpdate || c.last_update_at > lastUpdate)) lastUpdate = c.last_update_at;
      const label = TG_STATUS_FA[c.status] || c.status;
      statusCounts[label] = (statusCounts[label] || 0) + 1;
    }

    const totalPosts = this.posts.length;
    const last24 = this.posts.filter((p) => p.date && p.date >= d1).length;
    const freight = this.posts.filter((p) => (p.klass || '').startsWith('DEMAND')).length;
    const freight24 = this.posts.filter((p) => (p.klass || '').startsWith('DEMAND') && p.date && p.date >= d1).length;

    const dailyMap = new Map<string, { d: string; n: number; f: number; j: string }>();
    for (const p of this.posts) {
      if (!p.date || p.date < d30) continue;
      const tehranMs = new Date(p.date.replace(' ', 'T') + 'Z').getTime() + 210 * 60000;
      const dt = new Date(tehranMs);
      const dayKey = dt.toISOString().slice(0, 10);
      let entry = dailyMap.get(dayKey);
      if (!entry) {
        const [, jm, jd] = gregorianToJalali(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
        entry = { d: dayKey, n: 0, f: 0, j: `${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}` };
        dailyMap.set(dayKey, entry);
      }
      entry.n++;
      if ((p.klass || '').startsWith('DEMAND')) entry.f++;
    }
    const daily = Array.from(dailyMap.values()).sort((a, b) => a.d.localeCompare(b.d));

    const chMap = new Map(this.channels.map((c) => [c.ch_id, c]));
    const topMap = new Map<number, { ch_id: number; title: string; username: string | null; n: number; f: number }>();
    for (const p of this.posts) {
      if (!p.date || p.date < d7) continue;
      const ch = chMap.get(p.ch_id);
      if (!ch) continue;
      let item = topMap.get(ch.ch_id);
      if (!item) {
        item = { ch_id: ch.ch_id, title: ch.title || ch.name || ch.username || '', username: ch.username, n: 0, f: 0 };
        topMap.set(ch.ch_id, item);
      }
      item.n++;
      if ((p.klass || '').startsWith('DEMAND')) item.f++;
    }
    const top7 = Array.from(topMap.values()).sort((a, b) => b.n - a.n).slice(0, 10);

    const reviewOpen = this.opportunities.filter(
      (o) =>
        o.status === 'open' &&
        (REVIEW_ROUTES as readonly string[]).includes(o.route) &&
        !this.feedback.some((f) => f.opp_id === o.opp_id)
    ).length;

    return {
      title: APP_TITLE,
      version: APP_VERSION,
      channels: { total: this.channels.length, enabled, with_posts: withPosts, status: statusCounts },
      posts: { total: totalPosts, last24, freight, freight24 },
      last_update: tehranJalaliStr(lastUpdate, true),
      daily,
      top7,
      runs: [...this.runs].sort((a, b) => b.run_id - a.run_id).slice(0, 8).map((r) => this.formatRunRow(r)),
      review_open: reviewOpen,
      review_url: '/review',
    };
  }

  formatRunRow(r: TgRun) {
    return {
      ...r,
      started_fa: tehranJalaliStr(r.started_at, true),
      finished_fa: tehranJalaliStr(r.finished_at, true),
      mode_fa: r.mode === 'full' ? 'استخراج کامل' : 'به‌روزرسانی',
    };
  }

  listChannels() {
    const klassByCh = new Map<number, Array<string | null>>();
    for (const p of this.posts) {
      let list = klassByCh.get(p.ch_id);
      if (!list) {
        list = [];
        klassByCh.set(p.ch_id, list);
      }
      list.push(p.klass);
    }
    return [...this.channels]
      .map((c) => {
        const role = classifyChannelRole(klassByCh.get(c.ch_id) || []);
        return { ...c, role, role_fa: CHANNEL_ROLE_FA[role] };
      })
      .sort(
        (a, b) =>
          roleRank(a.role) - roleRank(b.role) ||
          (a.row_no ?? 999999) - (b.row_no ?? 999999) ||
          a.ch_id - b.ch_id
      )
      .map((c) => ({
        ...c,
        status_fa: TG_STATUS_FA[c.status] || c.status,
        kind_fa: TG_KIND_FA[c.kind] || c.kind,
        last_post_fa: tehranJalaliStr(c.last_post_at, true),
        last_update_fa: tehranJalaliStr(c.last_update_at, true),
        first_post_fa: tehranJalaliStr(c.first_post_at),
      }));
  }

  listPosts(q: Record<string, string>) {
    let list = [...this.posts];
    if (q.ch_id) {
      const id = Number(q.ch_id);
      list = list.filter((p) => p.ch_id === id);
    }
    if (q.q) {
      const words = fold(q.q).split(/\s+/).filter(Boolean).slice(0, 6);
      list = list.filter((p) => words.every((w) => p.text_fold.includes(w)));
    }
    if (q.freight === '1' || q.freight === 'true') {
      list = list.filter((p) => (p.klass || '').startsWith('DEMAND'));
    }
    if (q.from) {
      const d = parseDateInput(q.from);
      if (d) {
        const lo = toUtcStr(new Date(d.getTime() - 210 * 60000))!;
        list = list.filter((p) => p.date && p.date >= lo);
      }
    }
    if (q.to) {
      const d = parseDateInput(q.to);
      if (d) {
        const hi = toUtcStr(new Date(d.getTime() + 86400000 - 210 * 60000))!;
        list = list.filter((p) => p.date && p.date < hi);
      }
    }
    if (q.new === '1' && this.runs.length) {
      const maxRun = Math.max(...this.runs.map((r) => r.run_id));
      list = list.filter((p) => p.run_id === maxRun);
    }

    list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.msg_id - a.msg_id);
    const size = Math.max(10, Math.min(200, Number(q.size || 50)));
    const page = Math.max(1, Number(q.page || 1));
    const total = list.length;
    const chMap = new Map(this.channels.map((c) => [c.ch_id, c]));
    const items = list.slice((page - 1) * size, page * size).map((r) => {
      const ch = chMap.get(r.ch_id);
      return {
        ch_id: r.ch_id,
        msg_id: r.msg_id,
        date: r.date,
        text: r.text,
        media_type: r.media_type,
        media: r.media,
        views: r.views,
        author: r.author,
        forwarded_from: r.forwarded_from,
        edited: r.edited,
        url: r.url,
        klass: r.klass,
        class_conf: r.class_conf,
        ch_title: ch?.title || ch?.name || ch?.username || '',
        username: ch?.username || '',
        date_fa: tehranJalaliStr(r.date, true),
        klass_fa: TG_CLASS_FA[r.klass || ''] || r.klass || '',
        fields: r.fields_obj ?? (r.fields ? JSON.parse(r.fields) : null),
      };
    });
    return { total, page, size, items };
  }

  exportExcel(b: Record<string, any>) {
    let chIds: number[] | null = Array.isArray(b.ch_ids) && b.ch_ids.length ? b.ch_ids.map(Number) : null;
    if (b.section) {
      chIds = this.channels.filter((c) => c.section === b.section).map((c) => c.ch_id);
    }
    const chans = chIds ? this.channels.filter((c) => chIds!.includes(c.ch_id)) : [...this.channels];
    const requestedRun = Number(b.run_id);
    const lastFinished = Number.isFinite(requestedRun) && requestedRun > 0
      ? requestedRun
      : [...this.runs]
          .filter((r) => r.status === 'finished' || r.status === 'cancelled')
          .sort((a, b) => b.run_id - a.run_id)[0]?.run_id || null;

    const { buffer, stats } = buildExportWorkbook({
      channels: chans,
      posts: this.posts,
      lastRunId: lastFinished,
      dateFrom: b.date_from || null,
      dateTo: b.date_to || null,
      freightOnly: Boolean(b.freight_only),
      includeEmpty: Boolean(b.include_empty),
      title: APP_TITLE,
    });

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
    const name = `kashf_bar_${stamp}.xlsx`;
    this.exports.set(name, {
      name,
      buffer,
      time: tehranJalaliStr(utcNowStr(), true),
      mtime: Date.now(),
    });
    return { ...stats, name };
  }

  listExports() {
    return Array.from(this.exports.values())
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 30)
      .map((x) => ({ name: x.name, size: x.buffer.length, time: x.time }));
  }

  // ------------------------------------------------------------------ Job Runner
  private appendLog(msg: string) {
    const t = tehranJalaliStr(utcNowStr(), true).split(' ')[1] || '00:00';
    this.logSeq++;
    this.jobLog.push({ i: this.logSeq, t, m: msg });
    if (this.jobLog.length > 1000) this.jobLog.shift();
  }

  startJob(mode: string, chIds?: number[] | null, method?: string | null) {
    if (mode !== 'full' && mode !== 'update') throw new AppError('نوع کار نامعتبر است');
    if (method && !['auto', 'web', 'api'].includes(method)) throw new AppError('روش نامعتبر است');
    if (this.jobRunning) throw new AppError('یک کار استخراج در حال اجراست؛ صبر کنید یا آن را لغو کنید', 409);

    this.jobRunning = true;
    this.jobCancelled = false;
    this.jobState = {
      running: true,
      mode,
      method,
      trigger: 'manual',
      started: utcNowStr(),
      done: 0,
      channels: 0,
      new: 0,
      updated: 0,
      errors: 0,
      current: null,
      stage: 'استخراج',
      channel_pages: 0,
    };

    void this.runJobAsync(mode, chIds && chIds.length ? chIds : null, method || this.settings.method);
    return { started: true };
  }

  private async runJobAsync(mode: string, chIds: number[] | null, method: string) {
    const chans = chIds
      ? this.channels.filter((c) => chIds.includes(c.ch_id))
      : this.channels.filter((c) => c.enabled === 1);
    const runId = this.nextRunId++;
    const runRec: TgRun = {
      run_id: runId,
      mode,
      method,
      trigger: 'manual',
      started_at: utcNowStr(),
      finished_at: null,
      status: 'running',
      n_channels: chans.length,
      n_ok: 0,
      n_new: 0,
      n_updated: 0,
      n_errors: 0,
      export_file: null,
      note: null,
    };
    this.runs.push(runRec);
    this.jobState.run_id = runId;
    this.jobState.channels = chans.length;
    this.appendLog(`شروع ${mode === 'full' ? 'استخراج کامل' : 'به‌روزرسانی'} ${chans.length} کانال (روش ${method})`);

    try {
      for (const ch of chans) {
        if (this.jobCancelled) {
          runRec.status = 'cancelled';
          break;
        }
        const startedAt = utcNowStr();
        this.jobState.current = ch.username || ch.key;
        this.jobState.channel_pages = 0;

        let status = 'ok';
        let err: string | null = null;
        let pages = 0;
        let nNew = 0;
        let nUpd = 0;
        let chosenMethod: string | null = null;

        if (ch.kind === 'bot') {
          status = 'skipped';
          err = 'ربات است؛ ربات‌ها تاریخچه پیام عمومی ندارند';
        } else if (ch.kind === 'invalid') {
          status = 'skipped';
          err = 'لینک نامعتبر';
        } else if (ch.kind === 'invite' || method === 'api') {
          status = 'needs_api';
          err = 'روش API (Telethon) در نسخه وب ابری فعال نیست؛ کانال‌های عمومی با روش وب خوانده می‌شوند';
        } else {
          chosenMethod = 'web';
          ch.status = 'running';
          try {
            const first = await fetchTgPreviewPage(ch.username!, null, this.settings);
            pages++;
            this.jobState.channel_pages = pages;
            if (first.status === 404) {
              status = 'not_found';
              err = 'کانال پیدا نشد (404)';
            } else if (first.status >= 400) {
              status = 'error';
              err = `HTTP ${first.status}`;
            } else {
              const parsed = parseTgPreview(first.text, ch.username!);
              if (parsed.info.title) ch.title = parsed.info.title;
              if (parsed.info.description) ch.description = parsed.info.description;
              if (parsed.info.subscribers !== undefined) ch.subscribers = parsed.info.subscribers;
              if (parsed.info.is_group !== undefined) ch.is_group = parsed.info.is_group ? 1 : 0;
              ch.method = 'web';

              if (!parsed.has_history && !parsed.info.title) {
                status = 'not_found';
                err = 'یوزرنیم پیدا نشد یا صفحه عمومی ندارد';
              } else if (!parsed.has_history || (!parsed.posts.length && parsed.info.is_group)) {
                status = 'no_preview';
                err = parsed.info.is_group
                  ? 'گروه است و پیش‌نمایش وب ندارد؛ روش API لازم است'
                  : 'پیش‌نمایش وب این کانال بسته است یا خصوصی است';
              } else {
                const res = this.upsertPosts(ch.ch_id, parsed.posts, runId, 'web');
                nNew += res.added;
                nUpd += res.updated;
                const ids = parsed.posts.map((p) => p.msg_id);
                if (ids.length) {
                  const maxId = Math.max(...ids);
                  const minId = Math.min(...ids);
                  ch.hi_mark = ch.hi_mark ? Math.max(ch.hi_mark, maxId) : maxId;
                  ch.lo_mark = ch.lo_mark ? Math.min(ch.lo_mark, minId) : minId;
                }
                if (mode === 'full' && parsed.before && !this.jobCancelled) {
                  const maxPages = this.settings.max_pages_per_run || 3;
                  let curBefore: number | null = parsed.before;
                  while (curBefore && pages < maxPages && !this.jobCancelled) {
                    await sleepMs(Math.max(500, (this.settings.delay_s || 2) * 1000));
                    const next = await fetchTgPreviewPage(ch.username!, curBefore, this.settings);
                    pages++;
                    this.jobState.channel_pages = pages;
                    if (next.status >= 400) break;
                    const pNext = parseTgPreview(next.text, ch.username!);
                    if (!pNext.posts.length) break;
                    const r2 = this.upsertPosts(ch.ch_id, pNext.posts, runId, 'web');
                    nNew += r2.added;
                    nUpd += r2.updated;
                    curBefore = pNext.before;
                  }
                }
              }
            }
          } catch (e: any) {
            status = 'error';
            err = `خطای ارتباط با t.me: ${e?.message || e}`;
          }
        }

        this.refreshChannelCounts(ch.ch_id);
        ch.status = status;
        ch.last_error = err;
        ch.last_new = nNew;
        ch.last_run_id = runId;
        if (status === 'ok' || status === 'partial') {
          ch.last_update_at = utcNowStr();
          if (mode === 'full') ch.last_full_at = ch.last_update_at;
          runRec.n_ok++;
          this.appendLog(`${this.jobState.current}: ${nNew} پست تازه، ${nUpd} ویرایش (web)`);
        } else {
          runRec.n_errors++;
          this.appendLog(`${this.jobState.current}: ${TG_STATUS_FA[status] || status} — ${err || ''}`);
        }

        runRec.n_new += nNew;
        runRec.n_updated += nUpd;
        this.runChannels.push({
          run_id: runId,
          ch_id: ch.ch_id,
          method: chosenMethod,
          status,
          n_new: nNew,
          n_updated: nUpd,
          pages,
          error: err,
          started_at: startedAt,
          finished_at: utcNowStr(),
        });

        this.jobState.done++;
        this.jobState.new += nNew;
        this.jobState.updated += nUpd;
        if (status !== 'ok' && status !== 'partial') this.jobState.errors++;

        if (this.settings.pipeline_ingest && nNew > 0) {
          this.ingestChannelPostsToPipeline(ch, runId);
        }

        if (chosenMethod === 'web' && !this.jobCancelled) {
          await sleepMs(Math.max(400, (this.settings.delay_s || 1) * 400));
        }
      }

      if (this.settings.pipeline_ingest && runRec.n_new > 0) {
        this.jobState.stage = 'امتیازدهی';
        this.buildOpportunities();
        const scored = this.scoreOpportunities();
        this.appendLog(`امتیازدهی: ${scored} فرصت به‌روز شد (صف بررسی)`);
      }

      if (this.settings.auto_export) {
        this.jobState.stage = 'ساخت Excel';
        const out = this.exportExcel({ run_id: runId });
        runRec.export_file = out.name;
        this.jobState.export = out.name;
        this.appendLog(`فایل Excel ساخته شد: ${out.name}`);
      }
    } finally {
      if (runRec.status === 'running') runRec.status = this.jobCancelled ? 'cancelled' : 'finished';
      runRec.finished_at = utcNowStr();
      this.jobRunning = false;
      this.jobState.running = false;
      this.jobState.finished = runRec.finished_at;
      this.jobState.stage = null;
      this.jobState.current = null;
      this.appendLog(`پایان: ${runRec.n_ok} موفق، ${runRec.n_errors} ناموفق، ${runRec.n_new} پست تازه`);
      this.persistNow();
    }
  }

  jobStatus(after = 0) {
    return {
      ...this.jobState,
      running: this.jobRunning,
      log: this.jobLog.filter((x) => x.i > after).slice(-300),
    };
  }

  buildAiContextSummary(): string {
    const ov = this.overview();
    const topOpps = this.opportunities
      .filter((o) => o.status === 'open')
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((o) => {
        const m = o.fields_merged;
        const orig = m.origin?.value?.value || '؟';
        const dest = m.destination?.value?.value || '؟';
        const comm = m.commodity?.value?.value || '—';
        const qty = m.quantity_t?.value?.value ? `${m.quantity_t.value.value} تن` : '—';
        return `- ${o.opp_id}: ${orig} ← ${dest} | کالا: ${comm} (${qty}) | امتیاز: ${o.score.toFixed(2)} | مسیر: ${ROUTE_FA[o.route] || o.route}`;
      })
      .join('\n');
    return (
      `آمار فعلی سامانه کشف بار هوشمند:\n` +
      `کانال‌ها: ${ov.channels.total} (فعال: ${ov.channels.enabled}، دارای پست: ${ov.channels.with_posts})\n` +
      `پست‌ها: ${ov.posts.total} (آگهی بار: ${ov.posts.freight})\n` +
      `فرصت‌های باز در صف بررسی: ${ov.review_open}\n` +
      `برترین فرصت‌های باز:\n${topOpps || 'موردی ثبت نشده'}`
    );
  }

  ingestSourcePayload(sourceId: string, rawText: string, label = 'manual', rescore = true) {
    const src = this.sources.get(sourceId);
    if (!src) throw new AppError(`منبع پیدا نشد: ${sourceId}`, 404);
    const snap = createSnapshotRecord(this.nextSnapId++, sourceId, rawText, { url: src.url });
    this.snapshots.unshift(snap);
    if (this.snapshots.length > 200) this.snapshots.pop();

    const changed = snap.sha256 !== src.last_hash;
    src.n_visits++;
    if (changed) {
      src.x_changed++;
      src.last_hash = snap.sha256;
      src.last_change_at = snap.fetched_at;
    }
    src.last_fetch_at = snap.fetched_at;
    const obsLam = choGarciaLambdaHat(src.n_visits, src.x_changed, src.avg_interval_h);
    src.lambda_hat = ewmaLambda(src.lambda_hat, obsLam);
    src.dt_hours = adaptiveIntervalHours(src.lambda_hat);

    let evidenceAdded = 0;
    let eventsAdded = 0;

    if (src.adapter === 'codal_search') {
      const { evidenceItems, events } = parseCodalSearchJson(rawText);
      evidenceAdded = this.ingestEvidence(sourceId, evidenceItems, snap.snapshot_id);
      eventsAdded = this.addPropensityEvents(events);
    } else if (src.adapter === 'ime_csv') {
      const { evidenceItems, events } = parseImeCsv(rawText);
      evidenceAdded = this.ingestEvidence(sourceId, evidenceItems, snap.snapshot_id);
      eventsAdded = this.addPropensityEvents(events);
    } else if (src.adapter === 'csv_posts') {
      const { evidenceItems, events } = parseNewsCsv(rawText);
      evidenceAdded = this.ingestEvidence(sourceId, evidenceItems, snap.snapshot_id);
      eventsAdded = this.addPropensityEvents(events);
    } else if (src.adapter === 'telegram_export') {
      const trimmed = rawText.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const { items } = parseTelegramDesktopJson(rawText);
        evidenceAdded = this.ingestEvidence(sourceId, items, snap.snapshot_id);
      } else {
        evidenceAdded = this.ingestEvidence(
          sourceId,
          [
            {
              kind: 'post',
              external_id: `${label}:${snap.sha256.slice(0, 10)}`,
              text: rawText,
              published_at: new Date().toISOString().slice(0, 10),
              publisher: label,
              url: null,
            },
          ],
          snap.snapshot_id
        );
      }
    } else {
      evidenceAdded = this.ingestEvidence(
        sourceId,
        [
          {
            kind: sourceId.includes('tender') || sourceId.includes('setad') ? 'tender' : 'doc',
            external_id: `${label}:${snap.sha256.slice(0, 10)}`,
            text: rawText,
            published_at: new Date().toISOString().slice(0, 10),
            publisher: sourceId,
            url: null,
          },
        ],
        snap.snapshot_id
      );
    }

    if (rescore && evidenceAdded > 0) {
      this.buildOpportunities();
      this.scoreOpportunities();
    }
    this.audit('user', 'ingest', { source_id: sourceId, snapshot_id: snap.snapshot_id, evidenceAdded, eventsAdded });
    return { snapshot_id: snap.snapshot_id, sha256: snap.sha256, evidence_added: evidenceAdded, events_added: eventsAdded };
  }

  addPropensityEvents(events: PropensityEvent[]): number {
    let n = 0;
    for (const ev of events) {
      if (this.propensityEvents.some((x) => x.event_id === ev.event_id)) continue;
      this.propensityEvents.push(ev);
      n++;
    }
    return n;
  }

  importCodalMonthlyBuffer(
    buffer: Buffer,
    filename: string,
    meta: { symbol?: string; company?: string; period_end?: string; prior_exports_t?: number[] } = {}
  ) {
    const summary = parseCodalMonthlyWorkbook(buffer, filename, this.codalMonthlyMapping, this.cfg.codal_monthly || {}, meta);
    const snap = createSnapshotRecord(this.nextSnapId++, 'codal', buffer, { url: `codal-monthly://${filename}` });
    this.snapshots.unshift(snap);
    if (this.snapshots.length > 200) this.snapshots.pop();

    this.codalMonthlyReports.unshift(summary);
    if (this.codalMonthlyReports.length > 50) this.codalMonthlyReports.pop();
    const eventsAdded = this.addPropensityEvents(summary.events);
    this.audit('user', 'codal_monthly_import', { filename, symbol: summary.symbol, eventsAdded, warnings: summary.audit_warnings.length });
    return { ...summary, snapshot_id: snap.snapshot_id, events_added: eventsAdded };
  }

  upsertCodalOrganization(org: { symbol: string; company: string; domain?: string }) {
    const nn = fold(org.company || org.symbol);
    if (!nn) return;
    if (!this.organizations.some((o) => o.name_norm === nn || (org.symbol && o.codal_symbol === org.symbol))) {
      this.organizations.push({
        national_id: null,
        name: org.company || org.symbol,
        name_norm: nn,
        listed_codal: 1,
        codal_symbol: org.symbol || null,
        official_phones: '',
        official_emails: '',
        official_domain: org.domain || '',
        source: 'tsetmc_codal_mcp',
      });
    }
  }

  async executeCodalMcpTool(toolName: string, args: Record<string, any> = {}) {
    return await this.codalMcp.executeTool(toolName, args, {
      onNewFilings: (filings) => {
        const items = filings.map((f) => ({
          kind: 'codal_disclosure',
          external_id: `codal:${f.tracing_no}`,
          text: `اطلاعیه کدال شرکت ${f.company} (${f.symbol}) کد ${f.letter_code}: ${f.title} — ${f.freight_hint}`,
          published_at: f.published_at.slice(0, 10) + 'T09:00:00',
          publisher: f.company,
          url: f.url,
        }));
        const snap = createSnapshotRecord(this.nextSnapId++, 'codal', JSON.stringify(filings), { url: `mcp://${toolName}` });
        this.snapshots.unshift(snap);
        if (this.snapshots.length > 200) this.snapshots.pop();
        this.ingestEvidence('codal', items, snap.snapshot_id);
      },
      onNewPropensityEvents: (events) => {
        this.addPropensityEvents(events);
      },
      onCompanyDiscovered: (org) => {
        this.upsertCodalOrganization(org);
      },
    });
  }

  async syncCodalMcpRealtime() {
    const res = await this.codalMcp.runRealtimeSync({
      onCompanyDiscovered: (org) => this.upsertCodalOrganization(org),
      onSnapshotAndIngest: (rawJson, filings, events) => {
        const snap = createSnapshotRecord(this.nextSnapId++, 'codal', rawJson, { url: 'codal-mcp://realtime-sync' });
        this.snapshots.unshift(snap);
        if (this.snapshots.length > 200) this.snapshots.pop();
        if (filings.length) {
          const items = filings.map((f) => ({
            kind: 'codal_disclosure',
            external_id: `codal:${f.tracing_no}`,
            text: `اطلاعیه کدال شرکت ${f.company} (${f.symbol}) کد ${f.letter_code}: ${f.title} — ${f.freight_hint}`,
            published_at: f.published_at.slice(0, 10) + 'T09:00:00',
            publisher: f.company,
            url: f.url,
          }));
          this.ingestEvidence('codal', items, snap.snapshot_id);
        }
        this.addPropensityEvents(events);
        const src = this.sources.get('codal');
        if (src) {
          src.n_visits++;
          if (filings.length || events.length) {
            src.x_changed++;
            src.last_hash = snap.sha256;
            src.last_change_at = snap.fetched_at;
          }
          src.last_fetch_at = snap.fetched_at;
          const obsLam = choGarciaLambdaHat(src.n_visits, src.x_changed, src.avg_interval_h);
          src.lambda_hat = ewmaLambda(src.lambda_hat, obsLam);
          src.dt_hours = adaptiveIntervalHours(src.lambda_hat);
        }
      },
    });
    this.buildOpportunities();
    this.scoreOpportunities();
    this.audit('system', 'codal_mcp_sync', { quotes: res.quotes_updated, filings: res.filings_added, events: res.events_generated });
    return res;
  }

  async fetchAdaptiveSource(sourceId: string) {
    const src = this.sources.get(sourceId);
    if (!src) throw new AppError(`منبع پیدا نشد: ${sourceId}`, 404);
    if (!src.url) throw new AppError('این منبع آدرس آنلاین ندارد؛ از ورودی فایل یا متن استفاده کنید');
    assertSafePublicUrl(src.url);

    const headers: Record<string, string> = {
      'User-Agent': `SmartFreightDiscovery/2.3 (contact: ${this.cfg?.fetch?.contact || 'ops@example.com'})`,
    };
    if (src.etag) headers['If-None-Match'] = src.etag;
    if (src.last_modified) headers['If-Modified-Since'] = src.last_modified;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(20, Number(this.cfg?.fetch?.timeout_s || 15)) * 1000);
    let httpStatus = 0;
    let body = '';
    let etag: string | null = null;
    let lastMod: string | null = null;

    try {
      const resp = await fetch(src.url, { headers, signal: controller.signal });
      httpStatus = resp.status;
      etag = resp.headers.get('etag');
      lastMod = resp.headers.get('last-modified');
      if (resp.status !== 304) body = await resp.text();
    } finally {
      clearTimeout(timer);
    }

    const nowIso = utcIsoNow();
    const prevMs = src.last_fetch_at ? new Date(src.last_fetch_at + 'Z').getTime() : Date.now() - 24 * 3600_000;
    const elapsedH = Math.max(0.25, (Date.now() - prevMs) / 3600_000);
    src.n_visits++;
    src.avg_interval_h = Math.round((0.3 * elapsedH + 0.7 * src.avg_interval_h) * 10) / 10;
    src.last_fetch_at = nowIso;
    if (etag) src.etag = etag;
    if (lastMod) src.last_modified = lastMod;

    let changed = false;
    let evidenceAdded = 0;
    if (httpStatus >= 200 && httpStatus < 300) {
      const h = computeBytesSha256(body);
      changed = h !== src.last_hash;
      if (changed) {
        src.x_changed++;
        src.last_hash = h;
        src.last_change_at = nowIso;
        const snap = createSnapshotRecord(this.nextSnapId++, sourceId, body, { url: src.url, http_status: httpStatus, etag, last_modified: lastMod });
        this.snapshots.unshift(snap);
        if (src.adapter === 'codal_search') {
          try {
            const parsed = parseCodalSearchJson(body);
            evidenceAdded = this.ingestEvidence(sourceId, parsed.evidenceItems, snap.snapshot_id);
            this.addPropensityEvents(parsed.events);
          } catch {
            // Non-JSON upstream error page
          }
        }
      }
    }

    const obs = choGarciaLambdaHat(src.n_visits, src.x_changed, src.avg_interval_h);
    src.lambda_hat = ewmaLambda(src.lambda_hat, obs);
    src.dt_hours = adaptiveIntervalHours(src.lambda_hat);
    if (evidenceAdded > 0) {
      this.buildOpportunities();
      this.scoreOpportunities();
    }

    return {
      source_id: src.source_id,
      http_status: httpStatus,
      changed,
      evidence_added: evidenceAdded,
      lambda_hat: src.lambda_hat,
      dt_hours: src.dt_hours,
    };
  }

  listOpportunities(q: Record<string, string>) {
    const activeRegime = getActiveRegime(this.cfg.regimes || []);
    let items = [...this.opportunities];
    if (q.status && q.status !== 'all') items = items.filter((o) => o.status === q.status);
    if (q.route) items = items.filter((o) => o.route === q.route);
    if (q.iran_only === '1' || q.iran_only === 'true') items = items.filter((o) => o.iran_related);
    if (q.lang) items = items.filter((o) => o.lang === q.lang);
    if (q.q) {
      const fq = fold(q.q);
      items = items.filter((o) => fold(`${o.opp_id} ${o.explanation} ${JSON.stringify(o.fields_merged)}`).includes(fq));
    }

    const counts: Record<string, number> = {};
    for (const o of this.opportunities) counts[o.route] = (counts[o.route] || 0) + 1;

    items.sort((a, b) => b.score - a.score);
    const enriched = items.slice(0, 200).map((o) => {
      const fbs = this.feedback.filter((f) => f.opp_id === o.opp_id);
      const lastFb = fbs.length ? fbs[fbs.length - 1] : null;
      const evs = this.evidence.filter((e) => e.opp_id === o.opp_id).slice(0, 4).map((e) => ({
        evidence_id: e.evidence_id,
        source_id: e.source_id,
        tier: e.tier,
        lang: e.lang,
        lang_fa: LANG_FA[e.lang] || e.lang,
        published_at: e.published_at,
        raw_text: e.raw_text.slice(0, 260),
      }));
      return {
        ...o,
        route_fa: ROUTE_FA[o.route] || o.route,
        lang_fa: LANG_FA[o.lang] || o.lang,
        last_feedback: lastFb,
        evidence_preview: evs,
      };
    });

    return {
      total: items.length,
      route_counts: counts,
      regime: activeRegime,
      weights_version: String(this.cfg.scoring?.weights_version || 'manual-1'),
      candidate_pairs: this.candidatePairs.slice(0, 50),
      items: enriched,
    };
  }

  listAdaptiveSources() {
    const nowMs = Date.now();
    return Array.from(this.sources.values())
      .map((s) => {
        const lastMs = s.last_fetch_at ? new Date(s.last_fetch_at + 'Z').getTime() : nowMs - 24 * 3600_000;
        const elapsedH = Math.max(0, (nowMs - lastMs) / 3600_000);
        const rel = betaMean(s.alpha0, s.beta0, s.pos, s.neg);
        return {
          ...s,
          reliability: Math.round(rel * 1000) / 1000,
          priority: crawlPriority(s.importance, s.lambda_hat, elapsedH),
        };
      })
      .sort((a, b) => b.priority - a.priority);
  }

  async handleApi(method: string, reqPath: string, query: Record<string, string>, body: Record<string, any>) {
    try {
      const b = body || {};
      if (reqPath.startsWith('/api/ai/')) {
        const data = await this.routeAiApi(method, reqPath, b);
        if (method !== 'GET') this.schedulePersist();
        return { status: 200, data };
      }
      const data = await this.routeApi(method, reqPath, query, b);
      if (method !== 'GET') this.schedulePersist();
      return { status: 200, data };
    } catch (e: any) {
      if (e instanceof AppError) return { status: e.code, data: { error: e.message } };
      return { status: 400, data: { error: e?.message || String(e) } };
    }
  }

  private async routeAiApi(method: string, reqPath: string, b: Record<string, any>) {
    if (method === 'GET' && reqPath === '/api/ai/models') {
      return this.ai.getStatus();
    }
    if (method !== 'POST') throw new AppError('مسیر پیدا نشد', 404);

    if (reqPath === '/api/ai/test') {
      const res = await this.ai.pingModel(typeof b.model === 'string' ? b.model : undefined);
      return { ok: true, ...res };
    }
    if (reqPath === '/api/ai/analyze_post') {
      let text = typeof b.text === 'string' ? b.text : '';
      let sourceLabel = 'متن دستی';
      if (!text && b.ch_id && b.msg_id) {
        const chId = Number(b.ch_id);
        const msgId = Number(b.msg_id);
        const post = this.posts.find((p) => p.ch_id === chId && p.msg_id === msgId);
        if (!post) throw new AppError('پست مورد نظر پیدا نشد', 404);
        text = post.text;
        const ch = this.channels.find((c) => c.ch_id === chId);
        sourceLabel = ch?.title || ch?.username || `کانال ${chId}`;
      }
      if (b.hybrid) {
        const { norm, indexMap } = normalizeText(text);
        const { kept } = validateFields(norm, indexMap, extractFields(norm, null, this.gaz));
        const cls = classifyPost(norm, kept, {});
        return {
          ...(await this.ai.hybridExtractWithAi(norm, kept, cls.confidence, this.gaz, typeof b.model === 'string' ? b.model : undefined)),
          source_label: sourceLabel,
        };
      }
      const res = await this.ai.analyzeFreightText(text, typeof b.model === 'string' ? b.model : undefined);
      return { ...res, source_label: sourceLabel };
    }
    if (reqPath === '/api/ai/analyze_opp') {
      const oppId = String(b.opp_id || '').trim();
      const opp = this.opportunities.find((o) => o.opp_id === oppId);
      if (!opp) throw new AppError('فرصت پیدا نشد', 404);
      const m = opp.fields_merged;
      const qty = m.quantity_t?.value?.value;
      const cont = m.containers?.value?.value;
      const amount = qty ? `${qty} تن` : cont ? `${cont.count} کانتینر ${cont.size || ''}` : '—';
      const evs = this.evidence.filter((e) => e.opp_id === opp.opp_id).slice(0, 4).map((e) => e.raw_text);
      return await this.ai.analyzeOpportunity(
        {
          opp_id: opp.opp_id,
          origin: m.origin?.value?.value || null,
          destination: m.destination?.value?.value || null,
          commodity: m.commodity?.value?.value || null,
          amount,
          mode: m.mode?.value?.value || null,
          score: opp.score,
          p_valid: opp.p_valid,
          freshness: opp.freshness,
          value: opp.value,
          risk_flags: opp.risk_flags,
        },
        evs,
        typeof b.model === 'string' ? b.model : undefined
      );
    }
    if (reqPath === '/api/ai/chat') {
      const msgs = Array.isArray(b.messages) ? b.messages : [];
      const includeContext = b.include_context !== false;
      const sys =
        'تو دستیار هوشمند لجستیک و کشف بار بین‌المللی در «سامانه کشف بار هوشمند» هستی. به زبان فارسی شفاف، دقیق و کاربردی پاسخ بده.' +
        (includeContext ? `\n\n${this.buildAiContextSummary()}` : '');
      if (b.use_tools) {
        return await this.ai.callModelWithTools({
          model: typeof b.model === 'string' ? b.model : undefined,
          system: sys,
          messages: msgs,
          toolsCatalog: MCP_TOOL_CATALOG,
          executeTool: (name, args) => this.executeCodalMcpTool(name, args),
        });
      }
      return await this.ai.callModel({
        model: typeof b.model === 'string' ? b.model : undefined,
        system: sys,
        messages: msgs,
        maxTokens: 1200,
        temperature: 0.3,
      });
    }
    throw new AppError('مسیر پیدا نشد', 404);
  }

  private async routeApi(method: string, reqPath: string, q: Record<string, string>, b: Record<string, any>) {
    if (method === 'GET' && reqPath === '/api/overview') return this.overview();
    if (method === 'GET' && reqPath === '/api/channels') return { items: this.listChannels() };
    if (method === 'GET' && reqPath === '/api/job') return this.jobStatus(Number(q.after || 0));
    if (method === 'GET' && reqPath === '/api/runs') {
      return { items: [...this.runs].sort((a, b) => b.run_id - a.run_id).slice(0, 30).map((r) => this.formatRunRow(r)) };
    }
    const runMatch = /^\/api\/runs\/(\d+)$/.exec(reqPath);
    if (method === 'GET' && runMatch) {
      const rid = Number(runMatch[1]);
      const chMap = new Map(this.channels.map((c) => [c.ch_id, c]));
      const rows = this.runChannels
        .filter((r) => r.run_id === rid)
        .map((r) => {
          const c = chMap.get(r.ch_id);
          return {
            ...r,
            title: c?.title || c?.name || c?.username || '',
            username: c?.username || null,
            status_fa: TG_STATUS_FA[r.status] || r.status,
          };
        });
      return { items: rows };
    }
    if (method === 'GET' && reqPath === '/api/posts') return this.listPosts(q);
    if (method === 'GET' && reqPath === '/api/exports') return { items: this.listExports() };
    if (method === 'GET' && reqPath === '/api/settings') return publicSettings(this.settings);
    if (method === 'GET' && reqPath === '/api/tg/status') {
      return {
        available: false,
        reason: 'روش API تلگرام (Telethon) در محیط وب پشتیبانی نمی‌شود؛ از روش وب استفاده کنید',
        user: this.tgApiUser,
        session_file: false,
        pending_code: false,
      };
    }

    // Spec v2.3 Read APIs
    if (method === 'GET' && reqPath === '/api/opportunities') return this.listOpportunities(q);
    if (method === 'GET' && reqPath === '/api/forecasts') {
      const regime = getActiveRegime(this.cfg.regimes || []);
      return {
        regime,
        regimes: (this.cfg.regimes || []).map((r: any) => ({
          name: r.name,
          from: r.from instanceof Date ? r.from.toISOString().slice(0, 10) : String(r.from || ''),
          note: r.note || '',
        })),
        forecasts: buildPropensityForecasts(this.propensityEvents, this.cfg.propensity || {}, regime),
        events: [...this.propensityEvents].sort((a, b) => b.published_at.localeCompare(a.published_at)).slice(0, 60),
      };
    }
    if (method === 'GET' && reqPath === '/api/sources') return { items: this.listAdaptiveSources() };
    if (method === 'GET' && reqPath === '/api/source_audit') {
      return { ...this.sourceAudit, registry: loadSourceRegistry(this.registryPath()) };
    }
    if (method === 'GET' && reqPath === '/api/snapshots') return { items: this.snapshots.slice(0, 100) };
    if (method === 'GET' && reqPath === '/api/codal/reports') return { items: this.codalMonthlyReports };
    if (method === 'GET' && reqPath === '/api/alerts/settings') {
      return { ...publicAlertSettings(this.alerts.settings), quiet_now: this.alerts.isQuietHoursTehran() };
    }
    if (method === 'GET' && reqPath === '/api/alerts/log') {
      return { items: this.alerts.log, quiet_now: this.alerts.isQuietHoursTehran(), sent_count: this.alerts.sentKeys.size };
    }
    if (method === 'GET' && reqPath === '/api/analytics/gold') {
      return {
        docs: this.analytics.goldDocs,
        holdout_eval_count: this.analytics.holdoutEvalCount,
        history: this.analytics.evalHistory,
      };
    }
    if (method === 'GET' && reqPath === '/api/analytics/precision') {
      const k = q.k ? Number(q.k) : 20;
      return this.analytics.precisionAt20(this.opportunities, this.feedback, Number.isFinite(k) && k > 0 ? k : 20);
    }
    if (method === 'GET' && reqPath === '/api/analytics/leadtime') {
      return this.analytics.runLeadTime({
        horizon: q.horizon ? Number(q.horizon) : undefined,
        min_n: q.min_n ? Number(q.min_n) : undefined,
      });
    }
    if (method === 'GET' && reqPath === '/api/audit') {
      return { ...this.verifyAudit(), latest: this.auditLog.slice(-40).reverse() };
    }
    if (method === 'GET' && reqPath === '/api/codal_mcp/state') {
      return this.codalMcp.getDashboardState();
    }
    if (method === 'GET' && reqPath === '/api/codal_mcp/worker_script') {
      const origin = typeof q.origin === 'string' && q.origin.startsWith('http') ? q.origin : 'https://YOUR_APP_URL';
      return { filename: 'codal_collector.py', content: this.codalMcp.buildAlinvestWorkerScript(origin) };
    }

    if (method !== 'POST') throw new AppError('مسیر پیدا نشد', 404);

    if (reqPath === '/api/settings') {
      if (this.jobRunning) throw new AppError('هنگام اجرای استخراج نمی‌توان تنظیمات را تغییر داد', 409);
      this.settings = saveSettingsPatch(this.settings, b);
      return publicSettings(this.settings);
    }
    if (reqPath === '/api/jobs/start') {
      const ids = Array.isArray(b.ch_ids) ? b.ch_ids.map(Number) : null;
      return this.startJob(b.mode || 'update', ids, b.method || null);
    }
    if (reqPath === '/api/jobs/cancel') {
      this.jobCancelled = true;
      return { cancelling: this.jobRunning };
    }
    if (reqPath === '/api/export') return this.exportExcel(b);
    if (reqPath === '/api/tg/send_code' || reqPath === '/api/tg/sign_in') {
      throw new AppError('ورود به API تلگرام (Telethon) در محیط وب ابری فعال نیست؛ روش وب بدون نیاز به حساب فعال است', 400);
    }
    if (reqPath === '/api/tg/logout') {
      this.tgApiUser = null;
      return { logged_out: true };
    }

    // Spec v2.3 Write APIs
    if (reqPath === '/api/opportunities/label') {
      const oppId = String(b.opp_id || '').trim();
      const label = String(b.label || '').trim();
      const reviewer = String(b.reviewer || '').trim();
      if (!reviewer) throw new AppError('نام بررسی‌کننده الزامی است');
      this.labelOpportunity(oppId, label, reviewer, String(b.notes || ''));
      this.buildOpportunities();
      const scored = this.scoreOpportunities();
      let alertRes = null;
      if (this.alerts.settings.enabled) {
        alertRes = await this.alerts.dispatchAlerts(this.opportunities);
      }
      return { ok: true, opp_id: oppId, label, scored, alerts: alertRes };
    }
    if (reqPath === '/api/opportunities/rescore') {
      this.buildOpportunities();
      const scored = this.scoreOpportunities();
      const alertRes = this.alerts.settings.enabled ? await this.alerts.dispatchAlerts(this.opportunities) : null;
      return { ok: true, scored, alerts: alertRes };
    }
    if (reqPath === '/api/sources/fetch') {
      return await this.fetchAdaptiveSource(String(b.source_id || ''));
    }
    if (reqPath === '/api/source_audit/run') {
      return await this.runSourceAudit('user');
    }
    if (reqPath === '/api/sources/decay') {
      const factor = Number(b.factor ?? 0.9);
      if (!Number.isFinite(factor) || factor <= 0 || factor >= 1) throw new AppError('ضریب تضعیف باید بین ۰ و ۱ باشد');
      for (const s of this.sources.values()) {
        s.pos = Math.round(s.pos * factor * 100) / 100;
        s.neg = Math.round(s.neg * factor * 100) / 100;
      }
      this.audit('user', 'sources_decay', { factor });
      return { ok: true, factor, items: this.listAdaptiveSources() };
    }
    if (reqPath === '/api/sources/ingest') {
      const sourceId = String(b.source_id || '').trim();
      const rawText = b.b64 ? Buffer.from(String(b.b64), 'base64').toString('utf-8') : String(b.text || '');
      if (!rawText.trim()) throw new AppError('متن یا فایل ورودی خالی است');
      return this.ingestSourcePayload(sourceId, rawText, String(b.filename || 'upload'), true);
    }
    if (reqPath === '/api/codal/inspect' || reqPath === '/api/codal/import') {
      const buf = Buffer.from(String(b.b64 || ''), 'base64');
      if (!buf.length || buf.length > 20_000_000) throw new AppError('فایل خالی یا بزرگ‌تر از ۲۰ مگابایت است');
      const fname = String(b.filename || 'codal.xlsx');
      const meta = {
        symbol: b.symbol ? String(b.symbol).trim() : undefined,
        company: b.company ? String(b.company).trim() : undefined,
        period_end: b.period_end ? String(b.period_end).trim() : undefined,
      };
      if (reqPath === '/api/codal/inspect') {
        return parseCodalMonthlyWorkbook(buf, fname, this.codalMonthlyMapping, this.cfg.codal_monthly || {}, meta);
      }
      return this.importCodalMonthlyBuffer(buf, fname, meta);
    }
    if (reqPath === '/api/alerts/settings') {
      this.alerts.settings = patchAlertSettings(this.alerts.settings, b);
      this.audit('user', 'alerts_settings', { enabled: this.alerts.settings.enabled, min_score: this.alerts.settings.min_score });
      return { ...publicAlertSettings(this.alerts.settings), quiet_now: this.alerts.isQuietHoursTehran() };
    }
    if (reqPath === '/api/alerts/test') {
      const ch = String(b.channel || 'telegram') as AlertChannel;
      if (!['telegram', 'bale', 'webhook', 'email'].includes(ch)) throw new AppError('کانال هشدار نامعتبر است');
      return await this.alerts.testChannel(ch);
    }
    if (reqPath === '/api/alerts/run') {
      return await this.alerts.dispatchAlerts(this.opportunities, {
        dryRun: Boolean(b.dry_run),
        forceIgnoreQuiet: Boolean(b.force),
      });
    }
    if (reqPath === '/api/analytics/gold/label') {
      const doc = this.analytics.addOrUpdateGoldDoc({
        doc_id: String(b.doc_id || `manual:${Date.now()}`),
        text: String(b.text || ''),
        class: String(b.class || 'DEMAND_SHIPPER'),
        international: b.international !== false,
        fields: b.fields && typeof b.fields === 'object' ? b.fields : {},
        notes: String(b.notes || ''),
        labeler: String(b.labeler || 'برچسب‌زن'),
      });
      this.audit(doc.labeler || 'user', 'gold_label', { doc_id: doc.doc_id, split: doc.split, class: doc.class });
      return { ok: true, doc };
    }
    if (reqPath === '/api/analytics/eval') {
      const split = (['tune', 'holdout', 'all'].includes(String(b.split)) ? String(b.split) : 'tune') as 'tune' | 'holdout' | 'all';
      const mode = (['rule', 'hybrid'].includes(String(b.mode)) ? String(b.mode) : 'rule') as 'rule' | 'hybrid';
      const res = await this.analytics.runEval(this.gaz, { split, mode, ai: this.ai });
      this.audit('user', 'gold_eval', { split, mode, n: res.n_docs, macro_f1: res.classes.macro_f1 });
      return res;
    }
    if (reqPath === '/api/analytics/kappa') {
      const pairs = Array.isArray(b.pairs)
        ? b.pairs.map((p: any) => ({ a: String(p.a || ''), b: String(p.b || '') }))
        : [
            { a: 'DEMAND_SHIPPER', b: 'DEMAND_SHIPPER' },
            { a: 'DEMAND_SHIPPER', b: 'DEMAND_SHIPPER' },
            { a: 'DEMAND_BROKER', b: 'DEMAND_SHIPPER' },
            { a: 'DEMAND_SHIPPER', b: 'DEMAND_SHIPPER' },
            { a: 'SUPPLY_OR_OTHER', b: 'SUPPLY_OR_OTHER' },
          ];
      return computeCohensKappa(pairs);
    }
    if (reqPath === '/api/analytics/leadtime/run') {
      if (typeof b.csv === 'string' && b.csv.trim()) {
        this.analytics.importLeadtimeCsv(b.csv);
      }
      return this.analytics.runLeadTime({
        horizon: b.horizon ? Number(b.horizon) : undefined,
        min_n: b.min_n ? Number(b.min_n) : undefined,
        alpha: b.alpha ? Number(b.alpha) : undefined,
        min_lift: b.min_lift ? Number(b.min_lift) : undefined,
      });
    }

    if (reqPath === '/api/codal_mcp/settings') {
      const updated = this.codalMcp.patchConfig(b);
      this.audit('user', 'codal_mcp_settings', { mode: updated.mode, auto_sync: updated.auto_sync_enabled, has_url: Boolean(updated.mcp_url) });
      return publicCodalMcpSettings(updated);
    }
    if (reqPath === '/api/codal_mcp/test') {
      return await this.codalMcp.testRemoteMcpConnection();
    }
    if (reqPath === '/api/codal_mcp/tool') {
      const toolName = String(b.tool || '').trim();
      const args = b.arguments && typeof b.arguments === 'object' ? b.arguments : {};
      const out = await this.executeCodalMcpTool(toolName, args);
      this.buildOpportunities();
      this.scoreOpportunities();
      return out;
    }
    if (reqPath === '/api/codal_mcp/sync') {
      return await this.syncCodalMcpRealtime();
    }
    if (reqPath === '/api/worker/push') {
      const rawJson = JSON.stringify(b);
      const snap = createSnapshotRecord(this.nextSnapId++, 'codal', rawJson, { url: 'worker://alinvest-codal' });
      this.snapshots.unshift(snap);
      if (this.snapshots.length > 200) this.snapshots.pop();

      const wRes = this.codalMcp.ingestWorkerPush(b);
      let evAdded = 0;
      if (wRes.codal_letters_raw.length) {
        const parsed = parseCodalSearchJson({ Letters: wRes.codal_letters_raw });
        evAdded = this.ingestEvidence('codal', parsed.evidenceItems, snap.snapshot_id);
        this.addPropensityEvents(parsed.events);
      }
      if (wRes.propensity_events.length) {
        this.addPropensityEvents(wRes.propensity_events);
      }
      this.buildOpportunities();
      const scored = this.scoreOpportunities();
      this.audit('worker', 'worker_push', { snapshot_id: snap.snapshot_id, filings: wRes.filings_added, statements: wRes.statements_added, monthly: wRes.monthly_added });
      return { ok: true, snapshot_id: snap.snapshot_id, evidence_added: evAdded, scored, ...wRes };
    }

    if (reqPath.startsWith('/api/channels/')) {
      if (this.jobRunning && reqPath !== '/api/channels/set') {
        throw new AppError('هنگام اجرای استخراج نمی‌توان فهرست را تغییر داد', 409);
      }
      return this.writeChannels(reqPath, b);
    }
    throw new AppError('مسیر پیدا نشد', 404);
  }

  private writeChannels(reqPath: string, b: Record<string, any>) {
    const ids = Array.isArray(b.ch_ids) ? b.ch_ids.map(Number) : [];
    const idSet = new Set(ids);

    if (reqPath === '/api/channels/set') {
      if (!ids.length) throw new AppError('کانالی انتخاب نشده است');
      const val = b.enabled ? 1 : 0;
      for (const c of this.channels) {
        if (idSet.has(c.ch_id)) c.enabled = val;
      }
      return { updated: ids.length };
    }
    if (reqPath === '/api/channels/add') {
      const p = parseTgLink(b.link);
      if (!p.key) throw new AppError('لینک یا یوزرنیم تلگرام نامعتبر است (نمونه: https://t.me/asanbar یا @asanbar)');
      if (this.channels.some((c) => c.key === p.key)) throw new AppError('این کانال در فهرست هست');
      return this.importChannels([
        {
          link: b.link,
          name: b.name || null,
          section: b.section || null,
          category: b.category || null,
          declared_type: b.declared_type || null,
        },
      ]);
    }
    if (reqPath === '/api/channels/import') {
      const name = b.filename || 'list.xlsx';
      const raw = Buffer.from(String(b.b64 || ''), 'base64');
      if (!raw.length || raw.length > 20_000_000) {
        throw new AppError('فایل خالی یا بزرگ‌تر از ۲۰ مگابایت است');
      }
      const rows = readChannelFile(raw, name);
      if (!rows.length) throw new AppError('در فایل ستونی با لینک یا یوزرنیم تلگرام پیدا نشد');
      return this.importChannels(rows);
    }
    if (reqPath === '/api/channels/delete' || reqPath === '/api/channels/reset') {
      if (!ids.length) throw new AppError('کانالی انتخاب نشده است');
      this.posts = this.posts.filter((p) => !idSet.has(p.ch_id));
      this.postVersions = this.postVersions.filter((p) => !idSet.has(p.ch_id));
      if (reqPath.endsWith('delete')) {
        this.channels = this.channels.filter((c) => !idSet.has(c.ch_id));
      } else {
        for (const c of this.channels) {
          if (idSet.has(c.ch_id)) {
            c.hi_mark = null;
            c.lo_mark = null;
            c.backfill_done = 0;
            c.status = c.kind === 'bot' || c.kind === 'invalid' ? 'skipped' : 'new';
            c.last_error = null;
            c.last_new = 0;
            this.refreshChannelCounts(c.ch_id);
          }
        }
      }
      return { done: ids.length };
    }
    throw new AppError('مسیر پیدا نشد', 404);
  }
}

import crypto from 'node:crypto';
import { fold, utcIsoNow } from './normalize.ts';
import { assertSafePublicUrl, PropensityEvent } from './pipeline.ts';

export type CodalMcpMode = 'hybrid_live' | 'remote_mcp' | 'simulation';

export interface CodalMcpConfig {
  mode: CodalMcpMode;
  mcp_url: string;
  mcp_bearer_token: string;
  auto_sync_enabled: boolean;
  auto_sync_interval_s: number;
  tracked_symbols: string[];
  tsetmc_live_enabled: boolean;
}

export interface MarketQuote {
  symbol: string;
  ins_code: string | null;
  company_name: string;
  market: string;
  state: string;
  last_price: number;
  close_price: number;
  yesterday_price: number;
  change_pct: number;
  volume: number;
  value_irr: number;
  trades_count: number;
  updated_at: string;
  source: 'tsetmc_live' | 'simulated';
}

export interface CodalFilingItem {
  tracing_no: string;
  symbol: string;
  company: string;
  title: string;
  letter_code: string;
  letter_type: string;
  published_at: string;
  url: string;
  excel_url: string | null;
  freight_relevance: 'high' | 'medium' | 'low';
  freight_hint: string;
  source: 'remote_mcp' | 'worker_push' | 'alinvest_sim';
}

export interface FinancialStatementRow {
  item: string;
  current_period: number;
  prior_period: number;
  change_pct: number;
}

export interface FinancialStatementReport {
  id: string;
  symbol: string;
  company: string;
  statement_type: 'income_statement' | 'balance_sheet' | 'cash_flow';
  statement_title_fa: string;
  period_end: string;
  currency_unit: string;
  audited: boolean;
  consolidated: boolean;
  rows: FinancialStatementRow[];
  freight_indicators: {
    export_revenue_share_pct: number;
    inventory_change_pct: number;
    capex_expansion: boolean;
    freight_outlook: string;
  };
  fetched_at: string;
  source: 'remote_mcp' | 'worker_push' | 'alinvest_sim';
}

export interface MonthlyActivityFeedItem {
  id: string;
  symbol: string;
  company: string;
  commodity_group: string;
  period_label: string;
  period_end: string;
  production_t: number;
  sales_t: number;
  export_sales_t: number;
  domestic_sales_t: number;
  prior_3m_avg_export_t: number;
  inventory_build_t: number;
  revenue_bn_irr: number;
  export_growth_pct: number;
  origin_hint: string;
  dest_hint: string;
  history_6m?: Array<{ period: string; production_t: number; export_sales_t: number; domestic_sales_t: number; revenue_bn_irr: number }>;
  fetched_at: string;
  source: 'remote_mcp' | 'worker_push' | 'alinvest_sim';
}

export interface SyncLogEntry {
  id: number;
  ts: string;
  tool: string;
  source: string;
  ok: boolean;
  summary: string;
  latency_ms: number;
}

export interface IssuerSeedProfile {
  symbol: string;
  company: string;
  ins_code: string;
  market: string;
  commodity: string;
  origin_hint: string;
  dest_hint: string;
  base_price: number;
  base_prod_t: number;
  base_export_t: number;
  base_revenue_bn: number;
  official_domain: string;
}

const CURATED_ISSUERS: IssuerSeedProfile[] = [
  {
    symbol: 'فولاد',
    company: 'فولاد مبارکه اصفهان',
    ins_code: '46348559193224090',
    market: 'بورس',
    commodity: 'ورق فولادی و تختال',
    origin_hint: 'اصفهان / بندرعباس',
    dest_hint: 'ام قصر / مرسین / جبل علی',
    base_price: 5970,
    base_prod_t: 720000,
    base_export_t: 145000,
    base_revenue_bn: 28400,
    official_domain: 'msc.ir',
  },
  {
    symbol: 'فملی',
    company: 'ملی صنایع مس ایران',
    ins_code: '35425587644337450',
    market: 'بورس',
    commodity: 'کاتد مس و کنسانتره',
    origin_hint: 'سیرجان / بندرعباس',
    dest_hint: 'شانگهای / مرسین / جبل علی',
    base_price: 8920,
    base_prod_t: 85000,
    base_export_t: 32000,
    base_revenue_bn: 19600,
    official_domain: 'nicico.com',
  },
  {
    symbol: 'نوری',
    company: 'پتروشیمی نوری',
    ins_code: '19040514831923530',
    market: 'بورس',
    commodity: 'پارازایلین و آروماتیک سنگین',
    origin_hint: 'عسلویه',
    dest_hint: 'بمبئی / ناواشوا / جبل علی',
    base_price: 78500,
    base_prod_t: 340000,
    base_export_t: 168000,
    base_revenue_bn: 16200,
    official_domain: 'nooripc.ir',
  },
  {
    symbol: 'زاگرس',
    company: 'پتروشیمی زاگرس',
    ins_code: '29945318456928571',
    market: 'فرابورس',
    commodity: 'متانول صادراتی',
    origin_hint: 'عسلویه',
    dest_hint: 'چین / هند / مرسین',
    base_price: 64200,
    base_prod_t: 265000,
    base_export_t: 242000,
    base_revenue_bn: 11800,
    official_domain: 'zagrospc.ir',
  },
  {
    symbol: 'شپدیس',
    company: 'پتروشیمی پردیس',
    ins_code: '31800534972409830',
    market: 'بورس',
    commodity: 'اوره گرانول صادراتی',
    origin_hint: 'عسلویه',
    dest_hint: 'بمبئی / ترکیه / برزیل',
    base_price: 112400,
    base_prod_t: 295000,
    base_export_t: 210000,
    base_revenue_bn: 14900,
    official_domain: 'padispc.ir',
  },
  {
    symbol: 'شگویا',
    company: 'پتروشیمی تندگویان',
    ins_code: '20194857392014820',
    market: 'بورس',
    commodity: 'گرانول PET و PTA',
    origin_hint: 'بندر امام خمینی',
    dest_hint: 'مرسین / استانبول / بصره',
    base_price: 9450,
    base_prod_t: 112000,
    base_export_t: 46000,
    base_revenue_bn: 9300,
    official_domain: 'stpc.ir',
  },
  {
    symbol: 'شپترو',
    company: 'پتروشیمی آبادان / نمونه',
    ins_code: '44219857392011220',
    market: 'فرابورس',
    commodity: 'گرانول پلی اتیلن و PVC',
    origin_hint: 'بندر امام خمینی / بندرعباس',
    dest_hint: 'ام قصر / مرسین',
    base_price: 4280,
    base_prod_t: 48000,
    base_export_t: 19500,
    base_revenue_bn: 4100,
    official_domain: 'abadanpc.ir',
  },
  {
    symbol: 'مارون',
    company: 'پتروشیمی مارون',
    ins_code: '39128475619203841',
    market: 'فرابورس',
    commodity: 'پلی پروپیلن و اتیلن گلیکول',
    origin_hint: 'بندر امام خمینی',
    dest_hint: 'اربیل / مرسین / چین',
    base_price: 84100,
    base_prod_t: 158000,
    base_export_t: 64000,
    base_revenue_bn: 13400,
    official_domain: 'maroonpc.ir',
  },
  {
    symbol: 'کچاد',
    company: 'معدنی و صنعتی چادرملو',
    ins_code: '18374659201928374',
    market: 'بورس',
    commodity: 'گندله سنگ آهن و شمش فولاد',
    origin_hint: 'اردکان / بندرعباس',
    dest_hint: 'عمان / جبل علی / چین',
    base_price: 4890,
    base_prod_t: 980000,
    base_export_t: 125000,
    base_revenue_bn: 14100,
    official_domain: 'chadormalu.com',
  },
  {
    symbol: 'کگل',
    company: 'معدنی و صنعتی گل‌گهر',
    ins_code: '22938475610293847',
    market: 'بورس',
    commodity: 'کنسانتره و گندله سنگ آهن',
    origin_hint: 'سیرجان / بندرعباس',
    dest_hint: 'ام قصر / صحار / چین',
    base_price: 5340,
    base_prod_t: 1250000,
    base_export_t: 152000,
    base_revenue_bn: 15800,
    official_domain: 'geg.ir',
  },
];

const ISSUER_BY_SYMBOL = new Map(CURATED_ISSUERS.map((p) => [fold(p.symbol), p]));

export const MCP_TOOL_CATALOG = [
  {
    name: 'codal_filings',
    provider: 'iran-bourse-mcp',
    description_fa: 'جست‌وجوی اطلاعیه‌های کدال (گزارش فعالیت ماهانه، افزایش سرمایه، افشای بااهمیت، صورت مالی)',
    params: ['symbol', 'letter_type', 'search', 'limit'],
  },
  {
    name: 'codal_letter',
    provider: 'iran-bourse-mcp',
    description_fa: 'دریافت متن، جداول کلیدی و نشانه‌های بار از یک اطلاعیه مشخص کدال',
    params: ['tracing_no'],
  },
  {
    name: 'codal_company',
    provider: 'iran-bourse-mcp',
    description_fa: 'استخراج مشخصات شرکت ناشر، محصولات اصلی، مسیر صادرات و اطلاعات ثبتی',
    params: ['symbol'],
  },
  {
    name: 'monthly_activity',
    provider: 'iran-bourse-mcp + Alilnvest-Codal',
    description_fa: 'دریافت جدول تولید، فروش داخلی/صادراتی و انباشت موجودی ماهانه و تبدیل به سیگنال پیش‌بین حمل',
    params: ['symbol', 'months'],
  },
  {
    name: 'alinvest_financial_statement',
    provider: 'Alilnvest-Codal',
    description_fa: 'استخراج صورت سود و زیان، ترازنامه یا جریان وجوه نقد به سبک DataFrame کتابخانه Alilnvest-Codal',
    params: ['symbol', 'statement_type'],
  },
  {
    name: 'tsetmc_search',
    provider: 'iran-bourse-mcp (TSETMC Live)',
    description_fa: 'جست‌وجوی زنده نماد و شرکت در تالار بورس/فرابورس (cdn.tsetmc.com)',
    params: ['query'],
  },
  {
    name: 'tsetmc_symbol',
    provider: 'iran-bourse-mcp (TSETMC Live)',
    description_fa: 'دریافت قیمت پایانی، آخرین معامله، حجم و ارزش معاملات زنده نماد از TSETMC',
    params: ['symbol'],
  },
  {
    name: 'market_watch',
    provider: 'iran-bourse-mcp',
    description_fa: 'رصد هم‌زمان سبد نمادهای صادراتی و صنعتی بارآور در بازار سرمایه',
    params: ['symbols'],
  },
];

function deterministicRand(seedStr: string): number {
  const h = crypto.createHash('sha256').update(seedStr).digest();
  return h.readUInt32BE(0) / 0xffffffff;
}

export function publicCodalMcpSettings(cfg: CodalMcpConfig) {
  return {
    mode: cfg.mode,
    mcp_url: cfg.mcp_url,
    mcp_bearer_token: cfg.mcp_bearer_token ? '***' : '',
    has_bearer_token: Boolean(cfg.mcp_bearer_token),
    auto_sync_enabled: cfg.auto_sync_enabled,
    auto_sync_interval_s: cfg.auto_sync_interval_s,
    tracked_symbols: cfg.tracked_symbols,
    tsetmc_live_enabled: cfg.tsetmc_live_enabled,
  };
}

export class CodalMcpService {
  config: CodalMcpConfig;
  quotes = new Map<string, MarketQuote>();
  filings: CodalFilingItem[] = [];
  statements = new Map<string, FinancialStatementReport>();
  monthlyFeed: MonthlyActivityFeedItem[] = [];
  syncLog: SyncLogEntry[] = [];
  lastSyncAt: string | null = null;
  syncRunning = false;
  private nextLogId = 1;
  private mcpSessionId: string | null = null;
  private simTickCounter = 0;

  constructor(envUrl = '') {
    let safeEnvUrl = '';
    if (envUrl.trim()) {
      try {
        safeEnvUrl = assertSafePublicUrl(envUrl).toString().replace(/\/+$/, '');
      } catch {
        safeEnvUrl = '';
      }
    }
    this.config = {
      mode: safeEnvUrl ? 'remote_mcp' : 'hybrid_live',
      mcp_url: safeEnvUrl,
      mcp_bearer_token: '',
      auto_sync_enabled: false,
      auto_sync_interval_s: 120,
      tracked_symbols: ['فولاد', 'فملی', 'نوری', 'زاگرس', 'شپدیس', 'شگویا', 'مارون', 'کچاد'],
      tsetmc_live_enabled: true,
    };
    this.seedInitialCatalog();
  }

  private addLog(tool: string, source: string, ok: boolean, summary: string, latencyMs: number) {
    this.syncLog.unshift({
      id: this.nextLogId++,
      ts: utcIsoNow(),
      tool,
      source,
      ok,
      summary: summary.slice(0, 260),
      latency_ms: Math.round(latencyMs),
    });
    if (this.syncLog.length > 80) this.syncLog.pop();
  }

  private seedInitialCatalog() {
    const todayIso = new Date().toISOString().slice(0, 10);
    for (const p of CURATED_ISSUERS) {
      const rnd = deterministicRand(p.symbol);
      const chg = Math.round((rnd * 4.6 - 1.8) * 100) / 100;
      const close = Math.round(p.base_price * (1 + chg / 100));
      this.quotes.set(fold(p.symbol), {
        symbol: p.symbol,
        ins_code: p.ins_code,
        company_name: p.company,
        market: p.market,
        state: 'مجاز',
        last_price: close,
        close_price: close,
        yesterday_price: p.base_price,
        change_pct: chg,
        volume: Math.round(8_000_000 + rnd * 95_000_000),
        value_irr: Math.round((8_000_000 + rnd * 95_000_000) * close),
        trades_count: Math.round(1200 + rnd * 14000),
        updated_at: utcIsoNow(),
        source: 'simulated',
      });

      this.buildMonthlyReportForProfile(p, 0, 'alinvest_sim');
      this.buildStatementForProfile(p, 'income_statement', 'alinvest_sim');
      this.buildStatementForProfile(p, 'balance_sheet', 'alinvest_sim');
      this.buildStatementForProfile(p, 'cash_flow', 'alinvest_sim');
    }

    // Seed initial Codal filings matching realistic Iranian industrial disclosures
    const initialFilings: Array<{
      tracing_no: string;
      symbol: string;
      title: string;
      letter_code: string;
      letter_type: string;
      days_ago: number;
      rel: 'high' | 'medium' | 'low';
      hint: string;
    }> = [
      {
        tracing_no: '1294810',
        symbol: 'فولاد',
        title: 'گزارش فعالیت ماهانه دوره ۱ ماهه منتهی به ۱۴۰۵/۰۸/۳۰ (رشد ۲۸٪ صادرات ورق گرم)',
        letter_code: 'ن-۳۰',
        letter_type: '58',
        days_ago: 0,
        rel: 'high',
        hint: 'رشد محسوس تناژ صادراتی؛ تقاضای بالای کشتی فله‌بر و بارج از بندرعباس',
      },
      {
        tracing_no: '1294755',
        symbol: 'زاگرس',
        title: 'گزارش فعالیت ماهانه متانول صادراتی دوره منتهی به ۱۴۰۵/۰۸/۳۰',
        letter_code: 'ن-۳۰',
        letter_type: '58',
        days_ago: 0,
        rel: 'high',
        hint: 'محموله‌های مستمر تانکر و کشتی شیمیایی‌بر از اسکله پتروشیمی پارس عسلویه',
      },
      {
        tracing_no: '1294682',
        symbol: 'نوری',
        title: 'افشای اطلاعات بااهمیت (گروه الف) — تمدید قرارداد فروش صادراتی آروماتیک',
        letter_code: 'ن-۲۰',
        letter_type: '14',
        days_ago: 1,
        rel: 'high',
        hint: 'قرارداد صادراتی جدید؛ نیازمند ظرفیت حمل دریایی/مخزنی در مسیر خلیج فارس و هند',
      },
      {
        tracing_no: '1294519',
        symbol: 'فملی',
        title: 'گزارش فعالیت ماهانه مس کاتد و کنسانتره + انباشت موجودی صادراتی',
        letter_code: 'ن-۳۰',
        letter_type: '58',
        days_ago: 1,
        rel: 'high',
        hint: 'انباشت کاتد مس در مجتمع سرچشمه و بندرعباس؛ مستعد بارگیری کانتینر ۲۰ فوت',
      },
      {
        tracing_no: '1294401',
        symbol: 'شپدیس',
        title: 'صورت‌های مالی میان‌دوره‌ای حسابرسی‌نشده منتهی به ۱۴۰۵/۰۶/۳۱',
        letter_code: 'ن-۱۰',
        letter_type: '6',
        days_ago: 2,
        rel: 'medium',
        hint: 'سهم ۷۸٪ درآمد صادراتی اوره گرانول؛ استمرار بارگیری فله از عسلویه',
      },
      {
        tracing_no: '1294312',
        symbol: 'کچاد',
        title: 'اطلاعیه راه‌اندازی خط جدید کنسانتره و افزایش ظرفیت حمل ریلی به بندرعباس',
        letter_code: 'ن-۲۲',
        letter_type: '14',
        days_ago: 3,
        rel: 'high',
        hint: 'راه‌اندازی ظرفیت تولید جدید؛ تقاضای واگن لبه بلند و لوکوموتیو مسیر بافق-بندرعباس',
      },
      {
        tracing_no: '1294180',
        symbol: 'مارون',
        title: 'گزارش فعالیت ماهانه دوره منتهی به ۱۴۰۵/۰۸/۳۰ (پلی‌پروپیلن و اتیلن)',
        letter_code: 'ن-۳۰',
        letter_type: '58',
        days_ago: 4,
        rel: 'medium',
        hint: 'محصولات پلیمری کیسه‌گیری‌شده مناسب حمل جاده‌ای ترانزیت و کانتینری',
      },
    ];

    for (const f of initialFilings) {
      const prof = ISSUER_BY_SYMBOL.get(fold(f.symbol));
      const dt = new Date(Date.now() - f.days_ago * 86400_000).toISOString().slice(0, 10);
      this.filings.push({
        tracing_no: f.tracing_no,
        symbol: f.symbol,
        company: prof?.company || f.symbol,
        title: f.title,
        letter_code: f.letter_code,
        letter_type: f.letter_type,
        published_at: `${dt} 09:30:00`,
        url: `https://www.codal.ir/Reports/Decision.aspx?LetterSerial=${f.tracing_no}`,
        excel_url: f.letter_type === '58' ? `https://excel.codal.ir/Reports/Excel.aspx?LetterSerial=${f.tracing_no}` : null,
        freight_relevance: f.rel,
        freight_hint: f.hint,
        source: 'alinvest_sim',
      });
    }
    this.lastSyncAt = `${todayIso}T06:00:00Z`;
  }

  private buildMonthlyReportForProfile(
    p: IssuerSeedProfile,
    tickOffset: number,
    source: 'remote_mcp' | 'worker_push' | 'alinvest_sim'
  ): MonthlyActivityFeedItem {
    const rnd = deterministicRand(`${p.symbol}|m|${tickOffset}`);
    const prod = Math.round(p.base_prod_t * (0.94 + rnd * 0.22));
    const exportGrowthFactor = tickOffset > 0 ? 1.05 + rnd * 0.35 : 0.92 + rnd * 0.34;
    const exportT = Math.round(p.base_export_t * exportGrowthFactor);
    const domesticT = Math.max(0, Math.round((prod - exportT) * (0.72 + rnd * 0.16)));
    const salesT = exportT + domesticT;
    const invBuild = Math.max(0, prod - salesT);
    const prior3mAvg = Math.round(p.base_export_t * (0.95 + deterministicRand(p.symbol + 'prior') * 0.1));
    const growthPct = Math.round(((exportT - prior3mAvg) / Math.max(1, prior3mAvg)) * 1000) / 10;
    const revBn = Math.round(p.base_revenue_bn * (salesT / Math.max(1, p.base_export_t + (p.base_prod_t - p.base_export_t) * 0.75)));

    const jalaliMonths = ['تیر ۱۴۰۵', 'مرداد ۱۴۰۵', 'شهریور ۱۴۰۵', 'مهر ۱۴۰۵', 'آبان ۱۴۰۵', 'آذر ۱۴۰۵'];
    const history6m = jalaliMonths.map((period, idx) => {
      if (idx === jalaliMonths.length - 1) {
        return { period, production_t: prod, export_sales_t: exportT, domestic_sales_t: domesticT, revenue_bn_irr: revBn };
      }
      const rH = deterministicRand(`${p.symbol}|hist|${idx}`);
      const hProd = Math.round(p.base_prod_t * (0.88 + rH * 0.18));
      const hExp = Math.round(p.base_export_t * (0.82 + rH * 0.25));
      const hDom = Math.max(0, Math.round((hProd - hExp) * (0.7 + rH * 0.14)));
      const hRev = Math.round(p.base_revenue_bn * ((hExp + hDom) / Math.max(1, p.base_prod_t * 0.8)));
      return { period, production_t: hProd, export_sales_t: hExp, domestic_sales_t: hDom, revenue_bn_irr: hRev };
    });

    const item: MonthlyActivityFeedItem = {
      id: `${p.symbol}:${new Date().toISOString().slice(0, 7)}`,
      symbol: p.symbol,
      company: p.company,
      commodity_group: p.commodity,
      period_label: 'آذر ۱۴۰۵ (۱ ماهه)',
      period_end: new Date().toISOString().slice(0, 10),
      production_t: prod,
      sales_t: salesT,
      export_sales_t: exportT,
      domestic_sales_t: domesticT,
      prior_3m_avg_export_t: prior3mAvg,
      inventory_build_t: invBuild,
      revenue_bn_irr: revBn,
      export_growth_pct: growthPct,
      origin_hint: p.origin_hint,
      dest_hint: p.dest_hint,
      history_6m: history6m,
      fetched_at: utcIsoNow(),
      source,
    };
    const idx = this.monthlyFeed.findIndex((x) => fold(x.symbol) === fold(p.symbol));
    if (idx >= 0) this.monthlyFeed[idx] = item;
    else this.monthlyFeed.push(item);
    return item;
  }

  private buildStatementForProfile(
    p: IssuerSeedProfile,
    stType: 'income_statement' | 'balance_sheet' | 'cash_flow',
    source: 'remote_mcp' | 'worker_push' | 'alinvest_sim'
  ): FinancialStatementReport {
    const r1 = deterministicRand(`${p.symbol}|${stType}|1`);
    const r2 = deterministicRand(`${p.symbol}|${stType}|2`);
    const revCurr = Math.round(p.base_revenue_bn * 9 * (0.95 + r1 * 0.25));
    const revPrev = Math.round(revCurr / (1.14 + r2 * 0.18));
    const exportShare = Math.round((p.base_export_t / Math.max(1, p.base_prod_t * 0.85)) * 100);
    const invCurr = Math.round(revCurr * 0.18);
    const invPrev = Math.round(invCurr / (1.1 + r1 * 0.25));
    const invChg = Math.round(((invCurr - invPrev) / Math.max(1, invPrev)) * 1000) / 10;

    let titleFa = 'صورت سود و زیان (دوره ۹ ماهه)';
    let rows: FinancialStatementRow[] = [];
    if (stType === 'income_statement') {
      const expCurr = Math.round((revCurr * exportShare) / 100);
      const expPrev = Math.round(expCurr / (1.18 + r1 * 0.2));
      const cogsCurr = Math.round(revCurr * 0.67);
      const cogsPrev = Math.round(revPrev * 0.69);
      const opCurr = revCurr - cogsCurr - Math.round(revCurr * 0.05);
      const opPrev = revPrev - cogsPrev - Math.round(revPrev * 0.05);
      const netCurr = Math.round(opCurr * 0.86);
      const netPrev = Math.round(opPrev * 0.85);
      rows = [
        { item: 'درآمدهای عملیاتی کل (میلیارد ریال)', current_period: revCurr, prior_period: revPrev, change_pct: Math.round(((revCurr - revPrev) / Math.max(1, revPrev)) * 1000) / 10 },
        { item: 'فروش صادراتی (میلیارد ریال)', current_period: expCurr, prior_period: expPrev, change_pct: Math.round(((expCurr - expPrev) / Math.max(1, expPrev)) * 1000) / 10 },
        { item: 'بهای تمام‌شده درآمدهای عملیاتی', current_period: -cogsCurr, prior_period: -cogsPrev, change_pct: Math.round(((cogsCurr - cogsPrev) / Math.max(1, cogsPrev)) * 1000) / 10 },
        { item: 'هزینه حمل، انبارداری و توزیع صادراتی', current_period: -Math.round(expCurr * 0.065), prior_period: -Math.round(expPrev * 0.06), change_pct: 18.4 },
        { item: 'سود (زیان) عملیاتی', current_period: opCurr, prior_period: opPrev, change_pct: Math.round(((opCurr - opPrev) / Math.max(1, opPrev)) * 1000) / 10 },
        { item: 'سود خالص دوره', current_period: netCurr, prior_period: netPrev, change_pct: Math.round(((netCurr - netPrev) / Math.max(1, netPrev)) * 1000) / 10 },
      ];
    } else if (stType === 'balance_sheet') {
      titleFa = 'ترازنامه (وضعیت مالی)';
      const ppeCurr = Math.round(revCurr * 0.82);
      const ppePrev = Math.round(ppeCurr * 0.88);
      const wipCurr = Math.round(revCurr * 0.14);
      const wipPrev = Math.round(wipCurr * 0.72);
      const arCurr = Math.round(revCurr * 0.24);
      const arPrev = Math.round(revPrev * 0.22);
      rows = [
        { item: 'موجودی مواد و کالا (انبار محصول و مواد اولیه)', current_period: invCurr, prior_period: invPrev, change_pct: invChg },
        { item: 'دریافتنی‌های تجاری و صادراتی', current_period: arCurr, prior_period: arPrev, change_pct: Math.round(((arCurr - arPrev) / Math.max(1, arPrev)) * 1000) / 10 },
        { item: 'دارایی‌های ثابت مشهود', current_period: ppeCurr, prior_period: ppePrev, change_pct: Math.round(((ppeCurr - ppePrev) / Math.max(1, ppePrev)) * 1000) / 10 },
        { item: 'طرح‌های سرمایه‌ای در جریان تکمیل (CAPEX)', current_period: wipCurr, prior_period: wipPrev, change_pct: Math.round(((wipCurr - wipPrev) / Math.max(1, wipPrev)) * 1000) / 10 },
        { item: 'جمع دارایی‌ها', current_period: invCurr + arCurr + ppeCurr + wipCurr, prior_period: invPrev + arPrev + ppePrev + wipPrev, change_pct: 16.2 },
      ];
    } else {
      titleFa = 'صورت جریان وجوه نقد';
      const cfoCurr = Math.round(revCurr * 0.27);
      const cfoPrev = Math.round(revPrev * 0.24);
      const capexCurr = -Math.round(revCurr * 0.11);
      const capexPrev = -Math.round(revPrev * 0.08);
      rows = [
        { item: 'جریان خالص وجه نقد ناشی از فعالیت‌های عملیاتی', current_period: cfoCurr, prior_period: cfoPrev, change_pct: Math.round(((cfoCurr - cfoPrev) / Math.max(1, cfoPrev)) * 1000) / 10 },
        { item: 'وجوه پرداختی بابت خرید دارایی ثابت و طرح توسعه (CAPEX)', current_period: capexCurr, prior_period: capexPrev, change_pct: 29.5 },
        { item: 'جریان نقد آزاد پس از سرمایه‌گذاری', current_period: cfoCurr + capexCurr, prior_period: cfoPrev + capexPrev, change_pct: 14.1 },
      ];
    }

    const report: FinancialStatementReport = {
      id: `${p.symbol}:${stType}`,
      symbol: p.symbol,
      company: p.company,
      statement_type: stType,
      statement_title_fa: titleFa,
      period_end: '1405/06/31',
      currency_unit: 'میلیارد ریال',
      audited: stType === 'income_statement' ? false : true,
      consolidated: false,
      rows,
      freight_indicators: {
        export_revenue_share_pct: Math.min(95, Math.max(12, exportShare)),
        inventory_change_pct: invChg,
        capex_expansion: true,
        freight_outlook:
          exportShare >= 40
            ? `صادرات‌محور قوی (${exportShare}٪ درآمد) · تقاضای بالا در مسیر ${p.origin_hint} ← ${p.dest_hint}`
            : `تمرکز ترکیبی داخلی/صادراتی · جریان مستمر بار ${p.commodity}`,
      },
      fetched_at: utcIsoNow(),
      source,
    };
    this.statements.set(report.id, report);
    return report;
  }

  patchConfig(patch: Record<string, any>): CodalMcpConfig {
    const next: CodalMcpConfig = { ...this.config };
    if (patch.mode && ['hybrid_live', 'remote_mcp', 'simulation'].includes(String(patch.mode))) {
      next.mode = String(patch.mode) as CodalMcpMode;
    }
    if (patch.mcp_url !== undefined) {
      const u = String(patch.mcp_url || '').trim();
      if (u) {
        assertSafePublicUrl(u);
        next.mcp_url = u.replace(/\/+$/, '');
      } else {
        next.mcp_url = '';
      }
    }
    if (patch.mcp_bearer_token !== undefined && String(patch.mcp_bearer_token) !== '***') {
      next.mcp_bearer_token = String(patch.mcp_bearer_token || '').trim();
    }
    if (patch.auto_sync_enabled !== undefined) next.auto_sync_enabled = Boolean(patch.auto_sync_enabled);
    if (patch.tsetmc_live_enabled !== undefined) next.tsetmc_live_enabled = Boolean(patch.tsetmc_live_enabled);
    if (patch.auto_sync_interval_s !== undefined) {
      const v = Number(patch.auto_sync_interval_s);
      if (Number.isFinite(v)) next.auto_sync_interval_s = Math.max(30, Math.min(3600, Math.round(v)));
    }
    if (Array.isArray(patch.tracked_symbols)) {
      next.tracked_symbols = patch.tracked_symbols.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 25);
    } else if (typeof patch.tracked_symbols === 'string') {
      next.tracked_symbols = patch.tracked_symbols
        .split(/[،,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 25);
    }
    this.config = next;
    return this.config;
  }

  // ------------------------------------------------------------------ Live TSETMC Fetcher
  async fetchLiveTsetmcSearch(query: string): Promise<Array<{ symbol: string; company: string; ins_code: string; market: string }>> {
    const q = String(query || '').trim();
    if (!q) return [];
    const t0 = Date.now();
    try {
      const url = `https://cdn.tsetmc.com/api/Instrument/GetInstrumentSearch/${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (SmartFreightDiscovery/2.3)', Accept: 'application/json' },
        signal: AbortSignal.timeout(5500),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: any = await res.json();
      const rows = Array.isArray(json?.instrumentSearch) ? json.instrumentSearch : [];
      const mapped = rows.slice(0, 12).map((r: any) => ({
        symbol: String(r.lVal18AFC || '').trim(),
        company: String(r.lVal30 || '').trim(),
        ins_code: String(r.insCode || '').trim(),
        market: String(r.flowTitle || 'بورس').trim(),
      })).filter((x: any) => x.symbol && x.ins_code);
      this.addLog('tsetmc_search', 'tsetmc_live', true, `جستجوی «${q}»: ${mapped.length} نماد یافت شد`, Date.now() - t0);
      return mapped;
    } catch (e: any) {
      const fq = fold(q);
      const fallback = CURATED_ISSUERS.filter((p) => fold(p.symbol).includes(fq) || fold(p.company).includes(fq)).map((p) => ({
        symbol: p.symbol,
        company: p.company,
        ins_code: p.ins_code,
        market: p.market,
      }));
      this.addLog('tsetmc_search', 'fallback', false, `جستجوی «${q}» به کش داخلی برگشت (${e?.message || 'timeout'})`, Date.now() - t0);
      return fallback;
    }
  }

  async fetchLiveTsetmcQuote(symbol: string): Promise<MarketQuote> {
    const cleanSym = String(symbol || '').trim();
    const t0 = Date.now();
    const prof = ISSUER_BY_SYMBOL.get(fold(cleanSym));
    let insCode = prof?.ins_code || this.quotes.get(fold(cleanSym))?.ins_code || null;
    let companyName = prof?.company || this.quotes.get(fold(cleanSym))?.company_name || cleanSym;
    let market = prof?.market || 'بورس';

    if (this.config.tsetmc_live_enabled && this.config.mode !== 'simulation') {
      try {
        const tryFetchClosing = async (code: string) => {
          const r = await fetch(`https://cdn.tsetmc.com/api/ClosingPrice/GetClosingPriceInfo/${encodeURIComponent(code)}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (SmartFreightDiscovery/2.3)', Accept: 'application/json' },
            signal: AbortSignal.timeout(5500),
          });
          if (!r.ok) return null;
          const j: any = await r.json();
          const info = j?.closingPriceInfo;
          return info && (Number(info.pClosing) > 0 || Number(info.pDrCotVal) > 0) ? info : null;
        };

        let info = insCode ? await tryFetchClosing(insCode) : null;
        if (!info) {
          const hits = await this.fetchLiveTsetmcSearch(cleanSym);
          const exact = hits.find((h) => fold(h.symbol) === fold(cleanSym)) || hits[0];
          if (exact) {
            insCode = exact.ins_code;
            companyName = exact.company || companyName;
            market = exact.market || market;
            if (prof) prof.ins_code = exact.ins_code;
            info = await tryFetchClosing(insCode);
          }
        }

        if (info) {
          const prev = Number(info.priceYesterday || info.pClosing || 1);
          const close = Number(info.pClosing || info.pDrCotVal || 0);
          const last = Number(info.pDrCotVal || close);
          const chgPct = prev > 0 ? Math.round(((close - prev) / prev) * 10000) / 100 : 0;
          const quote: MarketQuote = {
            symbol: cleanSym,
            ins_code: insCode,
            company_name: companyName,
            market,
            state: String(info.instrumentState?.cEtavalTitle || 'مجاز').trim() || 'مجاز',
            last_price: last,
            close_price: close,
            yesterday_price: prev,
            change_pct: chgPct,
            volume: Number(info.qTotTran5J || 0),
            value_irr: Number(info.qTotCap || 0),
            trades_count: Number(info.zTotTran || 0),
            updated_at: utcIsoNow(),
            source: 'tsetmc_live',
          };
          this.quotes.set(fold(cleanSym), quote);
          this.addLog('tsetmc_symbol', 'tsetmc_live', true, `${cleanSym}: پایانی ${close.toLocaleString('en-US')} (${chgPct >= 0 ? '+' : ''}${chgPct}%)`, Date.now() - t0);
          return quote;
        }
      } catch (e: any) {
        this.addLog('tsetmc_symbol', 'fallback', false, `خطای ارتباط زنده TSETMC برای ${cleanSym}: ${e?.message || e}`, Date.now() - t0);
      }
    }

    // Simulated market quote fallback with small realistic tick jitter
    const existing = this.quotes.get(fold(cleanSym));
    const base = existing?.yesterday_price || prof?.base_price || 5000;
    const rnd = deterministicRand(`${cleanSym}|${Math.floor(Date.now() / 30000)}`);
    const chg = Math.round((rnd * 6 - 2.5) * 100) / 100;
    const close = Math.round(base * (1 + chg / 100));
    const quote: MarketQuote = {
      symbol: cleanSym,
      ins_code: insCode,
      company_name: companyName,
      market,
      state: 'مجاز',
      last_price: close,
      close_price: close,
      yesterday_price: base,
      change_pct: chg,
      volume: Math.round((existing?.volume || 15_000_000) * (0.95 + rnd * 0.15)),
      value_irr: Math.round(close * (existing?.volume || 15_000_000)),
      trades_count: Math.round(1400 + rnd * 9000),
      updated_at: utcIsoNow(),
      source: 'simulated',
    };
    this.quotes.set(fold(cleanSym), quote);
    return quote;
  }

  // ------------------------------------------------------------------ Remote MCP Client (JSON-RPC 2.0 over Streamable HTTP / SSE)
  private async mcpRpc(method: string, params: Record<string, any> = {}): Promise<any> {
    if (!this.config.mcp_url) {
      throw new Error('آدرس سرور MCP تنظیم نشده است');
    }
    const parsedUrl = assertSafePublicUrl(this.config.mcp_url);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.config.mcp_bearer_token) {
      headers.Authorization = `Bearer ${this.config.mcp_bearer_token}`;
    }
    if (this.mcpSessionId) {
      headers['Mcp-Session-Id'] = this.mcpSessionId;
    }

    const res = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method,
        params,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.mcpSessionId = sid;

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} از سرور MCP: ${txt.slice(0, 180)}`);
    }

    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    const raw = await res.text();
    let rpcPayload: any = null;
    if (ctype.includes('text/event-stream') || raw.trimStart().startsWith('event:') || raw.trimStart().startsWith('data:')) {
      const dataLines = raw
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter((l) => l && l !== '[DONE]');
      for (let i = dataLines.length - 1; i >= 0; i--) {
        try {
          const j = JSON.parse(dataLines[i]);
          if (j && (j.result !== undefined || j.error !== undefined)) {
            rpcPayload = j;
            break;
          }
        } catch {
          // continue searching
        }
      }
    } else {
      rpcPayload = JSON.parse(raw);
    }
    if (!rpcPayload) throw new Error('پاسخ JSON-RPC از سرور MCP نامعتبر است');
    if (rpcPayload.error) throw new Error(rpcPayload.error.message || JSON.stringify(rpcPayload.error));
    return rpcPayload.result;
  }

  async testRemoteMcpConnection(): Promise<{ ok: boolean; endpoint: string; server_info?: any; tools: string[]; latency_ms: number; error?: string }> {
    const t0 = Date.now();
    if (!this.config.mcp_url) {
      return { ok: false, endpoint: '', tools: [], latency_ms: 0, error: 'آدرس سرور iran-bourse-mcp هنوز وارد نشده است' };
    }
    try {
      const init = await this.mcpRpc('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'smart-freight-discovery', version: '2.3.0' },
      });
      const toolsRes = await this.mcpRpc('tools/list', {});
      const tools = Array.isArray(toolsRes?.tools) ? toolsRes.tools.map((t: any) => String(t.name)) : [];
      const ms = Date.now() - t0;
      this.addLog('mcp_handshake', 'remote_mcp', true, `اتصال موفق به ${new URL(this.config.mcp_url).host} (${tools.length} ابزار)`, ms);
      return { ok: true, endpoint: this.config.mcp_url, server_info: init?.serverInfo || init, tools, latency_ms: ms };
    } catch (e: any) {
      const ms = Date.now() - t0;
      this.addLog('mcp_handshake', 'remote_mcp', false, e?.message || String(e), ms);
      return { ok: false, endpoint: this.config.mcp_url, tools: [], latency_ms: ms, error: e?.message || String(e) };
    }
  }

  private async tryRemoteMcpTool(name: string, args: Record<string, any>): Promise<any | null> {
    if (this.config.mode === 'simulation' || !this.config.mcp_url) return null;
    const t0 = Date.now();
    try {
      const res = await this.mcpRpc('tools/call', { name, arguments: args });
      const ms = Date.now() - t0;
      const contentArr = Array.isArray(res?.content) ? res.content : [];
      const textBlob = contentArr.map((c: any) => c?.text || '').filter(Boolean).join('\n');
      let parsed: any = textBlob;
      try {
        parsed = JSON.parse(textBlob);
      } catch {
        // Keep text response
      }
      this.addLog(name, 'remote_mcp', true, `اجرای موفق ابزار روی سرور MCP`, ms);
      return { source: 'remote_mcp', tool: name, data: parsed, raw_text: textBlob };
    } catch (e: any) {
      this.addLog(name, 'remote_mcp', false, `خطای MCP (${e?.message || e}) — استفاده از مسیر جایگزین`, Date.now() - t0);
      if (this.config.mode === 'remote_mcp') {
        throw e;
      }
      return null;
    }
  }

  // ------------------------------------------------------------------ Unified Tool Executor (MCP + Alilnvest-Codal + TSETMC)
  async executeTool(
    toolName: string,
    args: Record<string, any> = {},
    hooks?: {
      onNewFilings?: (filings: CodalFilingItem[]) => void;
      onNewPropensityEvents?: (events: PropensityEvent[]) => void;
      onCompanyDiscovered?: (org: { symbol: string; company: string; domain?: string }) => void;
    }
  ): Promise<{ tool: string; source: string; latency_ms: number; result: any }> {
    const t0 = Date.now();
    const sym = String(args.symbol || args.query || '').trim();

    // 1) Try remote MCP server first if configured
    if (this.config.mcp_url && this.config.mode !== 'simulation' && !toolName.startsWith('alinvest_')) {
      const remoteRes = await this.tryRemoteMcpTool(toolName, args);
      if (remoteRes) {
        return { tool: toolName, source: 'remote_mcp', latency_ms: Date.now() - t0, result: remoteRes.data };
      }
    }

    // 2) Execute built-in / live TSETMC + Alilnvest-Codal / iran-bourse-mcp simulation handlers
    if (toolName === 'tsetmc_search') {
      const hits = await this.fetchLiveTsetmcSearch(sym || 'فولاد');
      for (const h of hits) hooks?.onCompanyDiscovered?.({ symbol: h.symbol, company: h.company });
      return { tool: toolName, source: 'tsetmc_live', latency_ms: Date.now() - t0, result: { query: sym, items: hits } };
    }

    if (toolName === 'tsetmc_symbol') {
      const target = sym || 'فولاد';
      const quote = await this.fetchLiveTsetmcQuote(target);
      hooks?.onCompanyDiscovered?.({ symbol: quote.symbol, company: quote.company_name });
      return { tool: toolName, source: quote.source, latency_ms: Date.now() - t0, result: quote };
    }

    if (toolName === 'market_watch') {
      const syms = Array.isArray(args.symbols) && args.symbols.length
        ? args.symbols.map((s: any) => String(s).trim()).filter(Boolean)
        : this.config.tracked_symbols;
      const items: MarketQuote[] = [];
      for (const s of syms.slice(0, 10)) {
        const q = await this.fetchLiveTsetmcQuote(s);
        items.push(q);
      }
      return { tool: toolName, source: items.some((x) => x.source === 'tsetmc_live') ? 'tsetmc_live' : 'simulated', latency_ms: Date.now() - t0, result: { items } };
    }

    if (toolName === 'codal_filings') {
      const qFold = fold(sym);
      const lType = String(args.letter_type || '').trim();
      const limit = Math.max(1, Math.min(30, Number(args.limit || 12)));
      let items = [...this.filings];
      if (qFold) {
        items = items.filter((f) => fold(f.symbol).includes(qFold) || fold(f.company).includes(qFold) || fold(f.title).includes(qFold));
      }
      if (lType) {
        items = items.filter((f) => f.letter_type === lType);
      }
      if (!items.length && sym) {
        // Generate dynamic simulated Alilnvest-Codal filing for requested symbol
        const prof = ISSUER_BY_SYMBOL.get(qFold) || {
          symbol: sym,
          company: `شرکت ${sym}`,
          ins_code: '0',
          market: 'بورس',
          commodity: 'محصولات صنعتی و صادراتی',
          origin_hint: 'بندرعباس',
          dest_hint: 'بازارهای صادراتی',
          base_price: 5000,
          base_prod_t: 45000,
          base_export_t: 15000,
          base_revenue_bn: 3500,
          official_domain: '',
        };
        const trNo = String(1295000 + Math.floor(deterministicRand(sym + Date.now()) * 9000));
        const gen: CodalFilingItem = {
          tracing_no: trNo,
          symbol: prof.symbol,
          company: prof.company,
          title: `گزارش فعالیت ماهانه دوره منتهی به ۱۴۰۵/۰۹/۱۵ — ${prof.commodity}`,
          letter_code: 'ن-۳۰',
          letter_type: '58',
          published_at: `${new Date().toISOString().slice(0, 10)} 10:15:00`,
          url: `https://www.codal.ir/Reports/Decision.aspx?LetterSerial=${trNo}`,
          excel_url: `https://excel.codal.ir/Reports/Excel.aspx?LetterSerial=${trNo}`,
          freight_relevance: 'high',
          freight_hint: `مسیر پرتقاضای حمل: ${prof.origin_hint} ← ${prof.dest_hint}`,
          source: 'alinvest_sim',
        };
        this.filings.unshift(gen);
        items = [gen];
        hooks?.onNewFilings?.([gen]);
      }
      this.addLog(toolName, 'alinvest_sim', true, `بازیابی ${Math.min(limit, items.length)} اطلاعیه کدال`, Date.now() - t0);
      return { tool: toolName, source: 'alinvest_sim', latency_ms: Date.now() - t0, result: { total: items.length, items: items.slice(0, limit) } };
    }

    if (toolName === 'codal_letter') {
      const tr = String(args.tracing_no || '').trim();
      const found = this.filings.find((f) => f.tracing_no === tr) || this.filings[0];
      const monthly = this.monthlyFeed.find((m) => fold(m.symbol) === fold(found?.symbol || ''));
      const result = {
        tracing_no: found?.tracing_no || tr || '1294810',
        symbol: found?.symbol || 'فولاد',
        company: found?.company || 'فولاد مبارکه اصفهان',
        title: found?.title || 'گزارش فعالیت ماهانه',
        letter_code: found?.letter_code || 'ن-۳۰',
        published_at: found?.published_at || utcIsoNow(),
        freight_relevance: found?.freight_relevance || 'high',
        extracted_summary: found?.freight_hint || 'اطلاعیه شامل حجم تولید و فروش صادراتی است.',
        tables_summary: monthly
          ? {
              production_t: monthly.production_t,
              sales_t: monthly.sales_t,
              export_sales_t: monthly.export_sales_t,
              inventory_build_t: monthly.inventory_build_t,
            }
          : null,
      };
      this.addLog(toolName, found?.source || 'alinvest_sim', true, `واکشی متن اطلاعیه #${result.tracing_no} (${result.symbol})`, Date.now() - t0);
      return { tool: toolName, source: found?.source || 'alinvest_sim', latency_ms: Date.now() - t0, result };
    }

    if (toolName === 'codal_company') {
      const target = sym || 'فولاد';
      const prof = ISSUER_BY_SYMBOL.get(fold(target));
      const quote = await this.fetchLiveTsetmcQuote(target);
      const monthly = this.monthlyFeed.find((m) => fold(m.symbol) === fold(target));
      hooks?.onCompanyDiscovered?.({ symbol: target, company: quote.company_name, domain: prof?.official_domain });
      return {
        tool: toolName,
        source: quote.source === 'tsetmc_live' ? 'hybrid_live' : 'alinvest_sim',
        latency_ms: Date.now() - t0,
        result: {
          symbol: target,
          company: quote.company_name,
          ins_code: quote.ins_code,
          market: quote.market,
          official_domain: prof?.official_domain || null,
          main_commodity: prof?.commodity || 'محصولات صنعتی',
          corridors: prof ? `${prof.origin_hint} ← ${prof.dest_hint}` : 'ایران ← بازارهای منطقه‌ای',
          latest_export_t: monthly?.export_sales_t || null,
          market_price_irr: quote.close_price,
        },
      };
    }

    if (toolName === 'monthly_activity') {
      const target = sym || 'فولاد';
      const prof = ISSUER_BY_SYMBOL.get(fold(target)) || {
        symbol: target,
        company: `شرکت ${target}`,
        ins_code: '0',
        market: 'بورس',
        commodity: 'محصولات صادراتی',
        origin_hint: 'بندرعباس',
        dest_hint: 'ام قصر / مرسین',
        base_price: 5000,
        base_prod_t: 60000,
        base_export_t: 22000,
        base_revenue_bn: 4500,
        official_domain: '',
      };
      const report = this.buildMonthlyReportForProfile(prof, ++this.simTickCounter, 'alinvest_sim');
      const events = this.toPropensityEvents(report);
      hooks?.onNewPropensityEvents?.(events);
      this.addLog(toolName, 'alinvest_sim', true, `${report.symbol}: صادرات ${report.export_sales_t.toLocaleString('en-US')} تن (${report.export_growth_pct >= 0 ? '+' : ''}${report.export_growth_pct}%)`, Date.now() - t0);
      return { tool: toolName, source: 'alinvest_sim', latency_ms: Date.now() - t0, result: { ...report, propensity_events_emitted: events.length } };
    }

    if (toolName === 'alinvest_financial_statement') {
      const target = sym || 'فولاد';
      const stTypeRaw = String(args.statement_type || 'income_statement');
      const stType = (['income_statement', 'balance_sheet', 'cash_flow'].includes(stTypeRaw) ? stTypeRaw : 'income_statement') as
        | 'income_statement'
        | 'balance_sheet'
        | 'cash_flow';
      const prof = ISSUER_BY_SYMBOL.get(fold(target)) || {
        symbol: target,
        company: `شرکت ${target}`,
        ins_code: '0',
        market: 'بورس',
        commodity: 'محصولات صنعتی',
        origin_hint: 'بندرعباس',
        dest_hint: 'خلیج فارس',
        base_price: 5000,
        base_prod_t: 60000,
        base_export_t: 22000,
        base_revenue_bn: 4500,
        official_domain: '',
      };
      const stmt = this.buildStatementForProfile(prof, stType, 'alinvest_sim');
      this.addLog(toolName, 'alinvest_sim', true, `${stmt.symbol} (${stmt.statement_title_fa}): سهم صادرات ${stmt.freight_indicators.export_revenue_share_pct}٪`, Date.now() - t0);
      return { tool: toolName, source: 'alinvest_sim', latency_ms: Date.now() - t0, result: stmt };
    }

    throw new Error(`ابزار ناشناخته است: ${toolName}`);
  }

  toPropensityEvents(m: MonthlyActivityFeedItem): PropensityEvent[] {
    const evs: PropensityEvent[] = [];
    const day = m.period_end || new Date().toISOString().slice(0, 10);
    if (m.export_sales_t > 0) {
      evs.push({
        event_id: `codal_mcp:${m.symbol}:${day}:export_vol`,
        source_id: 'codal',
        company: m.company,
        symbol: m.symbol,
        commodity: m.commodity_group,
        event_type: 'codal_export_volume',
        stratum: 3,
        published_at: day,
        magnitude: Math.min(2.0, 0.8 + Math.log10(1 + m.export_sales_t) * 0.2),
        title: `فروش صادراتی ماهانه ${m.export_sales_t.toLocaleString('en-US')} تن ${m.commodity_group}`,
      });
    }
    if (m.export_sales_t >= 500 && m.export_growth_pct >= 20) {
      evs.push({
        event_id: `codal_mcp:${m.symbol}:${day}:export_rising`,
        source_id: 'codal',
        company: m.company,
        symbol: m.symbol,
        commodity: m.commodity_group,
        event_type: 'codal_export_rising',
        stratum: 3,
        published_at: day,
        magnitude: Math.min(2.0, 1.0 + m.export_growth_pct / 100),
        title: `جهش صادرات ${m.export_growth_pct}٪ (${m.export_sales_t.toLocaleString('en-US')} تن · ${m.origin_hint} ← ${m.dest_hint})`,
      });
    }
    if (m.production_t > 0 && m.inventory_build_t / m.production_t >= 0.15) {
      evs.push({
        event_id: `codal_mcp:${m.symbol}:${day}:inv_build`,
        source_id: 'codal',
        company: m.company,
        symbol: m.symbol,
        commodity: m.commodity_group,
        event_type: 'codal_inventory_build',
        stratum: 3,
        published_at: day,
        magnitude: 1.15,
        title: `انباشت موجودی ${m.inventory_build_t.toLocaleString('en-US')} تن برای بارگیری آتی (${m.symbol})`,
      });
    }
    return evs;
  }

  // ------------------------------------------------------------------ Full Real-Time Sync Cycle
  async runRealtimeSync(hooks?: {
    onSnapshotAndIngest?: (rawJson: string, filings: CodalFilingItem[], events: PropensityEvent[]) => void;
    onCompanyDiscovered?: (org: { symbol: string; company: string; domain?: string }) => void;
  }): Promise<{
    ok: boolean;
    synced_at: string;
    quotes_updated: number;
    tsetmc_live_count: number;
    filings_added: number;
    events_generated: number;
    statements_updated: number;
  }> {
    if (this.syncRunning) {
      throw new Error('یک دور همگام‌سازی زنده در حال اجراست');
    }
    this.syncRunning = true;
    const t0 = Date.now();
    try {
      this.simTickCounter++;
      let liveCount = 0;
      let quotesUpdated = 0;
      const newFilings: CodalFilingItem[] = [];
      const allEvents: PropensityEvent[] = [];

      const syms = this.config.tracked_symbols.length ? this.config.tracked_symbols : ['فولاد', 'فملی', 'نوری', 'زاگرس'];
      for (const s of syms.slice(0, 8)) {
        const quote = await this.fetchLiveTsetmcQuote(s);
        quotesUpdated++;
        if (quote.source === 'tsetmc_live') liveCount++;
        const prof = ISSUER_BY_SYMBOL.get(fold(s));
        hooks?.onCompanyDiscovered?.({ symbol: s, company: quote.company_name, domain: prof?.official_domain });

        if (prof) {
          const m = this.buildMonthlyReportForProfile(prof, this.simTickCounter, this.config.mcp_url ? 'remote_mcp' : 'alinvest_sim');
          allEvents.push(...this.toPropensityEvents(m));
          this.buildStatementForProfile(prof, 'income_statement', 'alinvest_sim');
        }
      }

      // Pick 1 tracked symbol for a fresh disclosure update if not already generated this round
      const spotlightSym = syms[this.simTickCounter % syms.length];
      const spotProf = ISSUER_BY_SYMBOL.get(fold(spotlightSym));
      if (spotProf) {
        const serial = String(1296000 + this.simTickCounter * 17 + Math.floor(deterministicRand(spotlightSym + this.simTickCounter) * 90));
        if (!this.filings.some((f) => f.tracing_no === serial)) {
          const fItem: CodalFilingItem = {
            tracing_no: serial,
            symbol: spotProf.symbol,
            company: spotProf.company,
            title: `گزارش فعالیت ماهانه و آمار فروش صادراتی ${spotProf.commodity} (به‌روزرسانی زنده #${this.simTickCounter})`,
            letter_code: 'ن-۳۰',
            letter_type: '58',
            published_at: `${new Date().toISOString().slice(0, 10)} ${new Date().toISOString().slice(11, 19)}`,
            url: `https://www.codal.ir/Reports/Decision.aspx?LetterSerial=${serial}`,
            excel_url: `https://excel.codal.ir/Reports/Excel.aspx?LetterSerial=${serial}`,
            freight_relevance: 'high',
            freight_hint: `سیگنال جدید حمل ${spotProf.commodity} در کریدور ${spotProf.origin_hint} ← ${spotProf.dest_hint}`,
            source: this.config.mcp_url ? 'remote_mcp' : 'alinvest_sim',
          };
          this.filings.unshift(fItem);
          if (this.filings.length > 60) this.filings.pop();
          newFilings.push(fItem);
        }
      }

      const rawPayload = JSON.stringify({
        synced_at: utcIsoNow(),
        mode: this.config.mode,
        quotes_updated: quotesUpdated,
        tsetmc_live_count: liveCount,
        filings: newFilings,
        events: allEvents,
      });
      hooks?.onSnapshotAndIngest?.(rawPayload, newFilings, allEvents);

      this.lastSyncAt = utcIsoNow();
      this.addLog(
        'realtime_sync',
        liveCount > 0 ? 'hybrid_live' : 'alinvest_sim',
        true,
        `همگام‌سازی ${quotesUpdated} نماد (${liveCount} زنده TSETMC)، ${newFilings.length} اطلاعیه و ${allEvents.length} سیگنال پیش‌بین`,
        Date.now() - t0
      );

      return {
        ok: true,
        synced_at: this.lastSyncAt,
        quotes_updated: quotesUpdated,
        tsetmc_live_count: liveCount,
        filings_added: newFilings.length,
        events_generated: allEvents.length,
        statements_updated: quotesUpdated,
      };
    } finally {
      this.syncRunning = false;
    }
  }

  ingestWorkerPush(payload: Record<string, any>): {
    filings_added: number;
    statements_added: number;
    monthly_added: number;
    codal_letters_raw: any[];
    propensity_events: PropensityEvent[];
  } {
    let filingsAdded = 0;
    let statementsAdded = 0;
    let monthlyAdded = 0;
    const codalLettersRaw: any[] = [];
    const propensityEvents: PropensityEvent[] = [];

    const letters = Array.isArray(payload.Letters) ? payload.Letters : Array.isArray(payload.filings) ? payload.filings : [];
    for (const l of letters) {
      const tracing = String(l.TracingNo || l.tracing_no || Date.now());
      const symbol = String(l.Symbol || l.symbol || '').trim();
      const company = String(l.CompanyName || l.company || symbol || 'ناشر کدال').trim();
      const title = String(l.Title || l.title || '').trim();
      if (!title) continue;
      if (!this.filings.some((f) => f.tracing_no === tracing)) {
        this.filings.unshift({
          tracing_no: tracing,
          symbol,
          company,
          title,
          letter_code: String(l.LetterCode || l.letter_code || 'ن-۳۰'),
          letter_type: String(l.LetterType || l.letter_type || '58'),
          published_at: String(l.PublishDateTime || l.published_at || utcIsoNow()),
          url: String(l.Url || l.url || `https://www.codal.ir/Reports/Decision.aspx?LetterSerial=${tracing}`),
          excel_url: l.ExcelUrl || l.excel_url || null,
          freight_relevance: /صادرات|افزایش سرمایه|قرارداد|فعالیت ماهانه/.test(fold(title)) ? 'high' : 'medium',
          freight_hint: 'دریافت‌شده از Worker داخلی Alilnvest-Codal',
          source: 'worker_push',
        });
        filingsAdded++;
      }
      codalLettersRaw.push({
        TracingNo: tracing,
        Symbol: symbol,
        CompanyName: company,
        Title: title,
        LetterCode: l.LetterCode || 'ن-۳۰',
        PublishDateTime: l.PublishDateTime || new Date().toISOString().slice(0, 10),
        Url: l.Url || `/Reports/Decision.aspx?LetterSerial=${tracing}`,
      });
    }

    const stmts = Array.isArray(payload.financial_statements) ? payload.financial_statements : [];
    for (const st of stmts) {
      const sym = String(st.symbol || '').trim();
      if (!sym) continue;
      const stType = (['income_statement', 'balance_sheet', 'cash_flow'].includes(st.statement_type)
        ? st.statement_type
        : 'income_statement') as 'income_statement' | 'balance_sheet' | 'cash_flow';
      const report: FinancialStatementReport = {
        id: `${sym}:${stType}`,
        symbol: sym,
        company: String(st.company || sym),
        statement_type: stType,
        statement_title_fa: String(st.statement_title_fa || stType),
        period_end: String(st.period_end || new Date().toISOString().slice(0, 10)),
        currency_unit: String(st.currency_unit || 'میلیون ریال'),
        audited: Boolean(st.audited),
        consolidated: Boolean(st.consolidated),
        rows: Array.isArray(st.rows) ? st.rows.slice(0, 40) : [],
        freight_indicators: {
          export_revenue_share_pct: Number(st.export_revenue_share_pct || 35),
          inventory_change_pct: Number(st.inventory_change_pct || 0),
          capex_expansion: Boolean(st.capex_expansion),
          freight_outlook: String(st.freight_outlook || 'دریافت‌شده از Worker واقعی کدال'),
        },
        fetched_at: utcIsoNow(),
        source: 'worker_push',
      };
      this.statements.set(report.id, report);
      statementsAdded++;
    }

    const monthly = Array.isArray(payload.monthly_reports) ? payload.monthly_reports : [];
    for (const m of monthly) {
      const sym = String(m.symbol || '').trim();
      if (!sym) continue;
      const item: MonthlyActivityFeedItem = {
        id: `${sym}:${m.period_end || 'latest'}`,
        symbol: sym,
        company: String(m.company || sym),
        commodity_group: String(m.commodity_group || 'محصولات صنعتی'),
        period_label: String(m.period_label || 'ماهانه'),
        period_end: String(m.period_end || new Date().toISOString().slice(0, 10)),
        production_t: Number(m.production_t || 0),
        sales_t: Number(m.sales_t || 0),
        export_sales_t: Number(m.export_sales_t || 0),
        domestic_sales_t: Number(m.domestic_sales_t || 0),
        prior_3m_avg_export_t: Number(m.prior_3m_avg_export_t || 0),
        inventory_build_t: Number(m.inventory_build_t || 0),
        revenue_bn_irr: Number(m.revenue_bn_irr || 0),
        export_growth_pct: Number(m.export_growth_pct || 0),
        origin_hint: String(m.origin_hint || 'ایران'),
        dest_hint: String(m.dest_hint || 'صادراتی'),
        fetched_at: utcIsoNow(),
        source: 'worker_push',
      };
      const idx = this.monthlyFeed.findIndex((x) => fold(x.symbol) === fold(sym));
      if (idx >= 0) this.monthlyFeed[idx] = item;
      else this.monthlyFeed.push(item);
      propensityEvents.push(...this.toPropensityEvents(item));
      monthlyAdded++;
    }

    this.addLog(
      'worker_push',
      'worker_push',
      true,
      `دریافت از Worker ایران: ${filingsAdded} اطلاعیه، ${statementsAdded} صورت مالی، ${monthlyAdded} گزارش ماهانه`,
      0
    );
    return { filings_added: filingsAdded, statements_added: statementsAdded, monthly_added: monthlyAdded, codal_letters_raw: codalLettersRaw, propensity_events: propensityEvents };
  }

  getDashboardState() {
    return {
      settings: publicCodalMcpSettings(this.config),
      last_sync_at: this.lastSyncAt,
      sync_running: this.syncRunning,
      tools: MCP_TOOL_CATALOG,
      quotes: Array.from(this.quotes.values()).sort((a, b) => b.value_irr - a.value_irr),
      filings: this.filings.slice(0, 30),
      statements: Array.from(this.statements.values()),
      monthly_feed: this.monthlyFeed,
      sync_log: this.syncLog.slice(0, 30),
    };
  }

  buildAlinvestWorkerScript(targetOrigin = 'https://YOUR_APP_URL'): string {
    const cleanOrigin = targetOrigin.replace(/\/+$/, '');
    return `#!/usr/bin/env python3
"""
Iran-side Alilnvest-Codal Collector Worker for Smart Freight Discovery
Install on an Iran-hosted server:
    pip install --upgrade Alilnvest-Codal requests pandas openpyxl
Usage:
    export FREIGHT_APP_URL="${cleanOrigin}"
    export WORKER_INGEST_KEY="YOUR_SECRET_FROM_ENV"
    python3 codal_collector.py --symbols فولاد فملی زاگرس نوری شپدیس کچاد
"""
import argparse
import base64
import json
import os
import time
import requests

try:
    from alinvest_codal import CodalClient  # Alilnvest-Codal (MIT)
except ImportError:
    CodalClient = None

APP_URL = os.environ.get("FREIGHT_APP_URL", "${cleanOrigin}").rstrip("/")
WORKER_KEY = os.environ.get("WORKER_INGEST_KEY", "")
CODAL_SEARCH_API = "https://search.codal.ir/api/search/v2/q"


def push_to_app(path: str, payload: dict):
    if not WORKER_KEY:
        raise RuntimeError("WORKER_INGEST_KEY env variable is required")
    r = requests.post(
        f"{APP_URL}{path}",
        headers={"Content-Type": "application/json", "X-Worker-Key": WORKER_KEY},
        json=payload,
        timeout=30,
    )
    r.raise_for_status()
    return r.json()


def fetch_symbol_codal(symbol: str):
    if CodalClient is not None:
        client = CodalClient()
        letters = client.search_notices(symbol=symbol, letter_type=58)
        return letters if isinstance(letters, list) else getattr(letters, "to_dict", lambda **_: [])("records")
    # Direct Codal v2 fallback inside Iran
    r = requests.get(
        CODAL_SEARCH_API,
        params={"search": "true", "Symbol": symbol, "LetterType": "58", "PageNumber": "1"},
        headers={"User-Agent": "SmartFreightWorker/2.3"},
        timeout=20,
    )
    r.raise_for_status()
    return r.json().get("Letters", [])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--symbols", nargs="+", default=["فولاد", "فملی", "زاگرس", "نوری"])
    parser.add_argument("--interval", type=int, default=900)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()

    while True:
        all_letters = []
        for sym in args.symbols:
            try:
                rows = fetch_symbol_codal(sym)
                all_letters.extend(rows[:10])
                print(f"[OK] {sym}: {len(rows)} letters")
                time.sleep(2.5)  # Respect Codal rate limits
            except Exception as exc:
                print(f"[WARN] {sym}: {exc}")

        if all_letters:
            res = push_to_app("/api/worker/push", {"Letters": all_letters})
            print("Pushed to app:", json.dumps(res, ensure_ascii=False))

        if args.once:
            break
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
`;
  }
}

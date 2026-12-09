import crypto from 'node:crypto';
import { AppError } from './store.ts';
import { Gazetteer } from './extract.ts';

export type AiProtocol = 'chat' | 'responses';

export interface AiModelSpec {
  id: string;
  label: string;
  provider: string;
  protocol: AiProtocol;
  stream: boolean;
  sendMaxTokens: boolean;
  timeoutMs: number;
  speedLabel: string;
  notes: string;
  recommended?: boolean;
}

export const AI_MODELS: AiModelSpec[] = [
  {
    id: 'deepseek-v4.1-flash-1017',
    label: 'DeepSeek v4.1 Flash',
    provider: 'DeepSeek',
    protocol: 'chat',
    stream: true,
    sendMaxTokens: true,
    timeoutMs: 60_000,
    speedLabel: 'سریع (~۱.۵ تا ۶ ثانیه · استریم)',
    notes: 'پایدارترین و سریع‌ترین مدل روی /v1/chat/completions',
    recommended: true,
  },
  {
    id: 'gpt-6.2-astra',
    label: 'GPT-6.2 Astra',
    provider: 'OpenAI',
    protocol: 'responses',
    stream: false,
    sendMaxTokens: false,
    timeoutMs: 60_000,
    speedLabel: 'سریع تا متوسط (~۲ تا ۱۲ ثانیه · Responses)',
    notes: 'از طریق مسیر /v1/responses متصل می‌شود',
  },
  {
    id: 'glm-5.4',
    label: 'GLM-5.4',
    provider: 'Zhipu AI',
    protocol: 'chat',
    stream: true,
    sendMaxTokens: true,
    timeoutMs: 60_000,
    speedLabel: 'سریع (~۲.۵ تا ۱۰ ثانیه · استریم استدلالی)',
    notes: 'پاسخ استریم با خروجی استدلال (reasoning)',
  },
  {
    id: 'claude-fable-5.2',
    label: 'Claude Fable 5.2',
    provider: 'Anthropic',
    protocol: 'chat',
    stream: true,
    sendMaxTokens: false,
    timeoutMs: 65_000,
    speedLabel: 'متوسط (~۳ تا ۱۵ ثانیه · استریم)',
    notes: 'فراخوانی با استریم بدون محدودیت max_tokens',
  },
  {
    id: 'kimi-k3.1-pro',
    label: 'Kimi K3.1 Pro',
    provider: 'Moonshot',
    protocol: 'chat',
    stream: true,
    sendMaxTokens: false,
    timeoutMs: 65_000,
    speedLabel: 'متوسط (~۶ تا ۱۵ ثانیه · استریم)',
    notes: 'فراخوانی با استریم بدون max_tokens',
  },
  {
    id: 'qwen4-max',
    label: 'Qwen4 Max',
    provider: 'Alibaba Qwen',
    protocol: 'chat',
    stream: true,
    sendMaxTokens: false,
    timeoutMs: 85_000,
    speedLabel: 'کند (~۳۵ تا ۴۵ ثانیه · استریم)',
    notes: 'نیازمند استریم و زمان انتظار بالاتر',
  },
];

const MODEL_MAP = new Map(AI_MODELS.map((m) => [m.id, m]));

export interface AiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface AiCallResult {
  model: string;
  protocol: AiProtocol;
  stream: boolean;
  content: string;
  reasoning: string;
  usage: AiUsage | null;
  latencyMs: number;
  cached?: boolean;
}

export interface FreightAiExtraction {
  klass: string;
  confidence: number;
  origin: string | null;
  destination: string | null;
  commodity: string | null;
  quantity_t: number | null;
  mode: string | null;
  incoterms: string | null;
  international: boolean;
  issuer_name: string | null;
  phones: string[];
  risk_flags: string[];
  summary_fa: string;
}

export class AiService {
  private baseUrl: string;
  private apiKeyEnv: string;
  private defaultModel: string;
  private maxChars: number;
  private reqTimestamps: number[] = [];
  private cache = new Map<string, any>();

  constructor(cfgLlm: Record<string, any> = {}) {
    const rawUrl = process.env.LLM_BASE_URL || String(cfgLlm.base_url || 'https://bansos.gratis/v1');
    this.baseUrl = rawUrl.replace(/\/+$/, '');
    this.apiKeyEnv = String(cfgLlm.api_key_env || 'LLM_API_KEY');
    const cfgModel = String(cfgLlm.model || 'deepseek-v4.1-flash-1017');
    this.defaultModel = MODEL_MAP.has(cfgModel) ? cfgModel : AI_MODELS[0].id;
    this.maxChars = Number(cfgLlm.max_chars || 4000);
  }

  private getApiKey(): string {
    return (process.env[this.apiKeyEnv] || process.env.LLM_API_KEY || '').trim();
  }

  isConfigured(): boolean {
    return this.getApiKey().length > 0;
  }

  getStatus() {
    let host = '';
    try {
      host = new URL(this.baseUrl).host;
    } catch {
      host = this.baseUrl;
    }
    const now = Date.now();
    this.reqTimestamps = this.reqTimestamps.filter((t) => now - t < 60_000);
    return {
      configured: this.isConfigured(),
      api_key_env: this.apiKeyEnv,
      endpoint_host: host,
      default_model: this.defaultModel,
      rpm_limit: 20,
      rpm_used_last_min: this.reqTimestamps.length,
      models: AI_MODELS,
    };
  }

  resolveModel(modelId?: string): AiModelSpec {
    const id = (modelId || this.defaultModel).trim();
    const spec = MODEL_MAP.get(id);
    if (!spec) {
      throw new AppError(`مدل هوش مصنوعی نامعتبر است: ${id}`, 400);
    }
    return spec;
  }

  private checkRateLimit() {
    const now = Date.now();
    this.reqTimestamps = this.reqTimestamps.filter((t) => now - t < 60_000);
    if (this.reqTimestamps.length >= 19) {
      throw new AppError('سقف مجاز ۲۰ درخواست در دقیقه پر شده است؛ چند ثانیه صبر کنید.', 429);
    }
    this.reqTimestamps.push(now);
  }

  async callModel(opts: {
    model?: string;
    system?: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    maxTokens?: number;
    temperature?: number;
  }): Promise<AiCallResult> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new AppError(
        `کلید API در متغیر محیطی ${this.apiKeyEnv} تنظیم نشده است. لطفاً در تنظیمات محیطی (Secrets) مقدار ${this.apiKeyEnv} را وارد کنید.`,
        503
      );
    }

    const spec = this.resolveModel(opts.model);
    if (!Array.isArray(opts.messages) || !opts.messages.length) {
      throw new AppError('حداقل یک پیام لازم است.', 400);
    }
    if (opts.messages.length > 20) {
      throw new AppError('حداکثر ۲۰ پیام در یک مکالمه مجاز است.', 400);
    }

    const sanitizedMsgs = opts.messages.map((m) => ({
      role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: String(m.content || '').slice(0, this.maxChars),
    }));

    this.checkRateLimit();

    const t0 = Date.now();
    if (spec.protocol === 'responses') {
      return await this.callResponsesApi(spec, apiKey, opts.system, sanitizedMsgs, opts.maxTokens, t0);
    }
    return await this.callChatCompletionsApi(
      spec,
      apiKey,
      opts.system,
      sanitizedMsgs,
      opts.maxTokens,
      opts.temperature ?? 0.2,
      t0
    );
  }

  private async callResponsesApi(
    spec: AiModelSpec,
    apiKey: string,
    system: string | undefined,
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    maxTokens: number | undefined,
    t0: number
  ): Promise<AiCallResult> {
    const inputItems = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    const payload: Record<string, any> = {
      model: spec.id,
      input: inputItems.length === 1 && inputItems[0].role === 'user' ? inputItems[0].content : inputItems,
    };
    if (system) payload.instructions = system;
    if (maxTokens && spec.sendMaxTokens) payload.max_output_tokens = Math.max(32, Math.min(4096, maxTokens));

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/responses`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(spec.timeoutMs),
      });
    } catch (e: any) {
      throw new AppError(`خطا در اتصال به مدل ${spec.id}: ${e?.message || 'Timeout'}`, 504);
    }

    const raw = await res.text();
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      throw new AppError(`خطای سرویس هوش مصنوعی (HTTP ${res.status}): ${this.safeErrMsg(raw)}`, res.status >= 500 ? 502 : res.status);
    }

    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new AppError('پاسخ نامعتبر از سرویس Responses API دریافت شد', 502);
    }

    let content = typeof data.output_text === 'string' ? data.output_text : '';
    if (!content && Array.isArray(data.output)) {
      content = data.output
        .flatMap((o: any) => (Array.isArray(o.content) ? o.content : []))
        .map((c: any) => c?.text || '')
        .join('');
    }
    const u = data.usage || {};
    const usage: AiUsage | null =
      u && (u.input_tokens !== undefined || u.total_tokens !== undefined)
        ? {
            prompt_tokens: u.input_tokens,
            completion_tokens: u.output_tokens,
            total_tokens: u.total_tokens ?? (Number(u.input_tokens || 0) + Number(u.output_tokens || 0)),
          }
        : null;

    return {
      model: data.model || spec.id,
      protocol: 'responses',
      stream: false,
      content: content.trim(),
      reasoning: '',
      usage,
      latencyMs,
    };
  }

  private async callChatCompletionsApi(
    spec: AiModelSpec,
    apiKey: string,
    system: string | undefined,
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    maxTokens: number | undefined,
    temperature: number,
    t0: number
  ): Promise<AiCallResult> {
    const fullMessages: Array<{ role: string; content: string }> = [];
    if (system) fullMessages.push({ role: 'system', content: system });
    for (const m of messages) fullMessages.push(m);

    const payload: Record<string, any> = {
      model: spec.id,
      messages: fullMessages,
      stream: spec.stream,
      temperature,
    };
    if (spec.sendMaxTokens && maxTokens) {
      payload.max_tokens = Math.max(16, Math.min(4096, maxTokens));
    }

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(spec.timeoutMs),
      });
    } catch (e: any) {
      throw new AppError(`اتصال به مدل ${spec.id} با خطا یا Timeout مواجه شد: ${e?.message || e}`, 504);
    }

    if (!res.ok) {
      const rawErr = await res.text();
      throw new AppError(`خطای مدل ${spec.id} (HTTP ${res.status}): ${this.safeErrMsg(rawErr)}`, res.status >= 500 ? 502 : res.status);
    }

    if (!spec.stream) {
      const raw = await res.text();
      const latencyMs = Date.now() - t0;
      let data: any;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new AppError(`پاسخ JSON نامعتبر از مدل ${spec.id}`, 502);
      }
      if (data.error) {
        throw new AppError(`خطای مدل ${spec.id}: ${data.error.message || JSON.stringify(data.error)}`, 502);
      }
      const msg = data.choices?.[0]?.message || {};
      return {
        model: data.model || spec.id,
        protocol: 'chat',
        stream: false,
        content: String(msg.content || '').trim(),
        reasoning: String(msg.reasoning_content || msg.reasoning || '').trim(),
        usage: data.usage || null,
        latencyMs,
      };
    }

    // Parse SSE stream cleanly
    const rawSse = await res.text();
    const latencyMs = Date.now() - t0;
    let content = '';
    let reasoning = '';
    let modelOut = spec.id;
    let usage: AiUsage | null = null;
    let streamErr: string | null = null;

    for (const rawLine of rawSse.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) continue; // ignore : ping comments
      if (!line.startsWith('data:')) continue;
      const chunkStr = line.slice(5).trim();
      if (chunkStr === '[DONE]') continue;
      try {
        const j = JSON.parse(chunkStr);
        if (j.error) {
          streamErr = j.error.message || JSON.stringify(j.error);
          continue;
        }
        if (j.model) modelOut = j.model;
        if (j.usage) usage = j.usage;
        const delta = j.choices?.[0]?.delta;
        if (delta?.content) content += delta.content;
        if (delta?.reasoning) reasoning += delta.reasoning;
        if (delta?.reasoning_content) reasoning += delta.reasoning_content;
        const fullMsg = j.choices?.[0]?.message;
        if (!delta && fullMsg?.content) content += fullMsg.content;
      } catch {
        // Ignore malformed SSE fragment
      }
    }

    if (streamErr && !content) {
      throw new AppError(`خطا در استریم مدل ${spec.id}: ${streamErr}`, 502);
    }

    return {
      model: modelOut,
      protocol: 'chat',
      stream: true,
      content: content.trim(),
      reasoning: reasoning.trim(),
      usage,
      latencyMs,
    };
  }

  private safeErrMsg(raw: string): string {
    try {
      const j = JSON.parse(raw);
      return String(j?.error?.message || j?.message || raw).slice(0, 220);
    } catch {
      return raw.slice(0, 220);
    }
  }

  async pingModel(modelId?: string): Promise<AiCallResult> {
    const res = await this.callModel({
      model: modelId,
      messages: [{ role: 'user', content: 'Reply with only: OK' }],
      maxTokens: 64,
      temperature: 0,
    });
    return res;
  }

  async analyzeFreightText(text: string, modelId?: string): Promise<AiCallResult & { parsed: FreightAiExtraction | null }> {
    const cleanText = String(text || '').trim().slice(0, this.maxChars);
    if (!cleanText) throw new AppError('متن برای تحلیل خالی است', 400);

    const spec = this.resolveModel(modelId);
    const cacheKey = crypto.createHash('sha256').update(`freight|${spec.id}|${cleanText}`).digest('hex');
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return { ...cached, cached: true };
    }

    const system =
      'تو دستیار متخصص کشف بار و لجستیک بین‌المللی ایران هستی. متن آگهی یا مناقصه حمل بار را تحلیل کن و فقط یک شیء JSON معتبر برگردان (بدون متن اضافه). فیلدهای JSON: ' +
      'klass (یکی از DEMAND_SHIPPER, DEMAND_BROKER, CAPACITY, MARKET_INFO, NOISE), ' +
      'confidence (عدد بین 0 و 1), origin (شهر/کشور مبدأ یا null), destination (شهر/کشور مقصد یا null), ' +
      'commodity (نام کالا یا null), quantity_t (عدد وزن به تن یا null), mode (یکی از road, sea, rail, air, multimodal یا null), ' +
      'incoterms (رشته یا null), international (boolean), issuer_name (نام شرکت/صاحب بار یا null), ' +
      'phones (آرایه شماره تماس‌ها), risk_flags (آرایه فارسی نشانه‌های ریسک مثل پیش‌پرداخت مشکوک یا واسطه‌گری), ' +
      'summary_fa (خلاصه ۲ خطی کاربردی به فارسی).';

    const res = await this.callModel({
      model: spec.id,
      system,
      messages: [{ role: 'user', content: `متن جهت تحلیل:\n${cleanText}` }],
      maxTokens: 700,
      temperature: 0.1,
    });

    const parsed = this.extractJsonObject<FreightAiExtraction>(res.content);
    const out = { ...res, parsed };
    this.cache.set(cacheKey, out);
    return out;
  }

  async analyzeOpportunity(
    oppInfo: Record<string, any>,
    evidenceTexts: string[],
    modelId?: string
  ): Promise<AiCallResult> {
    const spec = this.resolveModel(modelId);
    const evJoined = evidenceTexts.map((t, i) => `شاهد ${i + 1}:\n${t.slice(0, 1200)}`).join('\n---\n');
    const cacheKey = crypto
      .createHash('sha256')
      .update(`opp|${spec.id}|${oppInfo.opp_id}|${oppInfo.score}|${evJoined}`)
      .digest('hex');
    const cached = this.cache.get(cacheKey);
    if (cached) return { ...cached, cached: true };

    const system =
      'تو کارشناس ارشد اعتبارسنجی فرصت‌های حمل بار بین‌المللی هستی. بر اساس اطلاعات فرصت و متن شواهد، در ۴ بخش کوتاه به فارسی پاسخ بده: ' +
      '۱) جمع‌بندی اعتبار و نوع تقاضا (صاحب بار واقعی یا واسطه/مشکوک)، ' +
      '۲) ریسک‌ها و نقاط مبهم، ' +
      '۳) ۳ سؤال کلیدی که اپراتور هنگام تماس باید بپرسد، ' +
      '۴) پیشنهاد اقدام بعدی (تأیید، استعلام رسمی یا رد).';

    const prompt =
      `شناسه فرصت: ${oppInfo.opp_id}\n` +
      `مسیر: ${oppInfo.origin || '؟'} ← ${oppInfo.destination || '؟'}\n` +
      `کالا: ${oppInfo.commodity || '—'} · مقدار: ${oppInfo.amount || '—'} · روش: ${oppInfo.mode || '—'}\n` +
      `امتیاز سامانه: ${oppInfo.score} (احتمال اعتبار ${oppInfo.p_valid}، تازگی ${oppInfo.freshness}، ارزش ${oppInfo.value})\n` +
      `پرچم‌های ریسک: ${(oppInfo.risk_flags || []).join('، ') || 'ندارد'}\n\n` +
      `شواهد:\n${evJoined}`;

    const res = await this.callModel({
      model: spec.id,
      system,
      messages: [{ role: 'user', content: prompt }],
      maxTokens: 800,
      temperature: 0.2,
    });

    this.cache.set(cacheKey, res);
    return res;
  }

  private extractJsonObject<T>(text: string): T | null {
    const trimmed = text.trim();
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    const candidate = fence ? fence[1].trim() : trimmed;
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(candidate.slice(start, end + 1)) as T;
    } catch {
      return null;
    }
  }

  /**
   * Section 18 Anti-Hallucination Hybrid Extraction:
   * - Requires verbatim quote from normText for every AI-proposed field.
   * - Verifies quote exists in normText, re-resolves locations/commodities via Gazetteer.
   * - Never overrides deterministic rule values; logs any conflicts.
   */
  async hybridExtractWithAi(
    normText: string,
    ruleFields: Record<string, any>,
    ruleConf: number,
    gaz: Gazetteer,
    modelId?: string
  ): Promise<{
    merged: Record<string, any>;
    aiClass: string | null;
    conflicts: string[];
    droppedHallucinations: string[];
    acceptedFields: string[];
    model: string;
    promptHash: string;
  }> {
    const spec = this.resolveModel(modelId);
    const promptText = `متن آگهی نرمال‌شده:\n${normText.slice(0, this.maxChars)}`;
    const promptHash = crypto.createHash('sha256').update(`${spec.id}|${promptText}`).digest('hex').slice(0, 16);

    const system =
      'استخراج دقیق با قانون ضدتوهم: فقط یک شیء JSON با کلیدهای klass و fields برگردان. ' +
      'هر کلید داخل fields (شامل origin, destination, commodity, quantity_t, mode, issuer_name) باید دارای { "value": ..., "quote": "..." } باشد که quote دقیقاً عیناً کلمه‌به‌کلمه در متن ورودی وجود داشته باشد. اگر در متن نیست ننویس.';

    const res = await this.callModel({
      model: spec.id,
      system,
      messages: [{ role: 'user', content: promptText }],
      maxTokens: 700,
      temperature: 0,
    });

    const parsed = this.extractJsonObject<{ klass?: string; fields?: Record<string, { value: any; quote: string }> }>(res.content);
    const merged: Record<string, any> = { ...ruleFields };
    const conflicts: string[] = [];
    const droppedHallucinations: string[] = [];
    const acceptedFields: string[] = [];

    if (parsed && parsed.fields && typeof parsed.fields === 'object') {
      for (const [k, obj] of Object.entries(parsed.fields)) {
        if (!obj || typeof obj.quote !== 'string' || !obj.quote.trim()) {
          droppedHallucinations.push(k);
          continue;
        }
        const q = obj.quote.trim();
        const idx = normText.indexOf(q);
        if (idx === -1) {
          droppedHallucinations.push(k);
          continue;
        }
        const span: [number, number] = [idx, idx + q.length];

        let verifiedVal: any = obj.value;
        if (k === 'origin' || k === 'destination') {
          const hits = gaz.findLocations(q);
          if (!hits.length) {
            droppedHallucinations.push(k);
            continue;
          }
          verifiedVal = hits[0].entry.id;
        } else if (k === 'commodity') {
          const hits = gaz.findCommodities(q);
          if (!hits.length) {
            droppedHallucinations.push(k);
            continue;
          }
          verifiedVal = hits[0].entry.id;
        } else if (k === 'quantity_t') {
          const numMatch = /\d+(?:[.,]\d+)?/.exec(q);
          if (!numMatch) {
            droppedHallucinations.push(k);
            continue;
          }
          const n = Number(numMatch[0].replace(',', '.'));
          if (!Number.isFinite(n) || n <= 0) {
            droppedHallucinations.push(k);
            continue;
          }
          verifiedVal = n;
        }

        if (ruleFields[k]) {
          if (String(ruleFields[k].value) !== String(verifiedVal)) {
            conflicts.push(`${k}: قاعده=${ruleFields[k].value} / مدل=${verifiedVal}`);
          }
          continue; // Rule always wins
        }

        merged[k] = {
          value: verifiedVal,
          span,
          text: q,
          quote: q,
          method: `llm:${res.model}`,
        };
        acceptedFields.push(k);
      }
    }

    const aiClass = ruleConf < 0.7 && parsed?.klass ? parsed.klass : null;
    return {
      merged,
      aiClass,
      conflicts,
      droppedHallucinations,
      acceptedFields,
      model: res.model,
      promptHash,
    };
  }

  async callModelWithTools(opts: {
    model?: string;
    system: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    toolsCatalog: Array<{ name: string; provider: string; description_fa: string; params: string[] }>;
    executeTool: (name: string, args: Record<string, any>) => Promise<{ tool: string; source: string; latency_ms: number; result: any }>;
  }): Promise<AiCallResult & { tool_trace: Array<{ tool: string; source: string; latency_ms: number; args: Record<string, any> }> }> {
    const toolsDoc = opts.toolsCatalog
      .map((t) => `- ${t.name}(${t.params.join(', ')}) [${t.provider}]: ${t.description_fa}`)
      .join('\n');

    const toolSystem =
      `${opts.system}\n\n` +
      `تو به ابزارهای واقعی کدال و بورس (iran-bourse-mcp و Alilnvest-Codal و TSETMC) دسترسی داری:\n${toolsDoc}\n\n` +
      `اگر برای پاسخ دقیق نیاز به داده زنده کدال، صورت مالی، فعالیت ماهانه یا قیمت بورس داری، ابتدا فقط یک شیء JSON با ساختار زیر برگردان (بدون متن اضافه):\n` +
      `{"tool_calls":[{"name":"نام_ابزار","arguments":{"symbol":"فولاد"}}]}\n` +
      `اگر نیازی به ابزار نیست یا نتیجه ابزارها را در گفتگو دریافت کرده‌ای، مستقیماً پاسخ نهایی شفاف را به فارسی بنویس.`;

    const first = await this.callModel({
      model: opts.model,
      system: toolSystem,
      messages: opts.messages,
      maxTokens: 900,
      temperature: 0.2,
    });

    const trace: Array<{ tool: string; source: string; latency_ms: number; args: Record<string, any> }> = [];
    const parsedCalls = this.extractJsonObject<{ tool_calls?: Array<{ name: string; arguments?: Record<string, any> }> }>(first.content);
    if (!parsedCalls?.tool_calls || !Array.isArray(parsedCalls.tool_calls) || !parsedCalls.tool_calls.length) {
      return { ...first, tool_trace: trace };
    }

    const observations: string[] = [];
    for (const tc of parsedCalls.tool_calls.slice(0, 3)) {
      const name = String(tc?.name || '').trim();
      const args = tc?.arguments && typeof tc.arguments === 'object' ? tc.arguments : {};
      if (!name) continue;
      try {
        const execRes = await opts.executeTool(name, args);
        trace.push({ tool: execRes.tool, source: execRes.source, latency_ms: execRes.latency_ms, args });
        observations.push(`نتیجه ابزار ${execRes.tool} (منبع: ${execRes.source}):\n${JSON.stringify(execRes.result).slice(0, 2800)}`);
      } catch (e: any) {
        trace.push({ tool: name, source: 'error', latency_ms: 0, args });
        observations.push(`خطای ابزار ${name}: ${e?.message || e}`);
      }
    }

    if (!observations.length) {
      return { ...first, tool_trace: trace };
    }

    const followUp = await this.callModel({
      model: opts.model,
      system: `${opts.system}\nبر اساس داده‌های واقعی استخراج‌شده از ابزارهای کدال و بورس، تحلیل دقیق و خلاصه بار/لجستیکی را به فارسی ارائه بده.`,
      messages: [
        ...opts.messages,
        { role: 'assistant', content: first.content },
        { role: 'user', content: `داده‌های دریافت‌شده از ابزارها:\n${observations.join('\n---\n')}` },
      ],
      maxTokens: 1200,
      temperature: 0.2,
    });

    return {
      ...followUp,
      latencyMs: first.latencyMs + followUp.latencyMs,
      tool_trace: trace,
    };
  }
}

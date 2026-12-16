import Anthropic from '@anthropic-ai/sdk';
import { pathToFileURL } from 'node:url';

/** camelRun's Claude Managed Agents-compatible API. The SDK adds /v1 itself. */
export const CAMELRUN_BASE_URL = 'https://run.camelai.com/anthropic';
export const CAMELRUN_BETA = 'managed-agents-2026-04-01';
export const CAMELRUN_DEFAULT_MODEL = 'claude-sonnet-5-5';

export class CamelRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CamelRunError';
  }
}

export interface CamelRunConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
  pollIntervalMs?: number;
  turnTimeoutMs?: number;
}

export interface TurnResult {
  sessionId: string;
  reply: string;
  status: 'idle';
  stopReason: string;
  messageEventIds: string[];
  idleEventId: string;
  latencyMs: number;
}

export interface SessionVerification {
  environmentId: string;
  agentId: string;
  sessionId: string;
  camelrunAgentKey: string | null;
  firstTurn: TurnResult;
  followUp: TurnResult;
}

export function getCamelRunApiKey(): string {
  return (process.env.CAMELRUN_API_KEY || '').trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function eventText(ev: any): string {
  if (!Array.isArray(ev?.content)) return '';
  return ev.content
    .map((b: any) => (b?.type === 'text' ? String(b.text || '') : ''))
    .join('');
}

function isTurnTerminal(ev: any): boolean {
  return (
    ev?.type === 'session.status_idle' ||
    ev?.type === 'session.error' ||
    ev?.type === 'session.status_terminated'
  );
}

export class CamelRunClient {
  readonly baseURL: string;
  readonly model: string;
  private client: Anthropic;
  private pollIntervalMs: number;
  private turnTimeoutMs: number;
  private apiKey: string;

  constructor(config: CamelRunConfig = {}) {
    this.apiKey = (config.apiKey ?? getCamelRunApiKey()).trim();
    this.baseURL = (config.baseURL ?? CAMELRUN_BASE_URL).replace(/\/+$/, '');
    this.model = config.model ?? process.env.CAMELRUN_MODEL ?? CAMELRUN_DEFAULT_MODEL;
    this.pollIntervalMs = config.pollIntervalMs ?? 1500;
    this.turnTimeoutMs = config.turnTimeoutMs ?? 180_000;
    this.client = new Anthropic({
      baseURL: this.baseURL,
      apiKey: this.apiKey,
      defaultHeaders: { 'anthropic-beta': CAMELRUN_BETA },
    });
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  private requireKey(): void {
    if (!this.isConfigured()) {
      throw new CamelRunError(
        'CAMELRUN_API_KEY is not set. Add a camelRun tenant key (cr_live_...) to the server environment.'
      );
    }
  }

  getStatus() {
    return {
      configured: this.isConfigured(),
      api_key_env: 'CAMELRUN_API_KEY',
      base_url: this.baseURL,
      beta: CAMELRUN_BETA,
      model: this.model,
    };
  }

  async createCloudEnvironment(name = 'kashf-bar-camelrun') {
    this.requireKey();
    return await this.client.beta.environments.create({
      name,
      config: { type: 'cloud' },
    });
  }

  async createAgent(opts: { name?: string; model?: string; system?: string } = {}) {
    this.requireKey();
    return await this.client.beta.agents.create({
      name: opts.name ?? 'Kashf Bar Helper',
      model: opts.model ?? this.model,
      ...(opts.system ? { system: opts.system } : {}),
      tools: [{ type: 'agent_toolset_20260401' }],
    });
  }

  async createSession(agentId: string, environmentId: string, title = 'Kashf Bar camelRun check') {
    this.requireKey();
    return await this.client.beta.sessions.create({
      agent: agentId,
      environment_id: environmentId,
      title,
    });
  }

  private async listAllEvents(sessionId: string): Promise<any[]> {
    const events: any[] = [];
    for await (const ev of this.client.beta.sessions.events.list(sessionId, {
      order: 'asc',
      limit: 100,
    })) {
      events.push(ev);
    }
    return events;
  }

  /**
   * Send one user.message and wait for the turn to end.
   * Requires an agent.message and a session.status_idle event, with no session.error.
   */
  async sendTurn(sessionId: string, text: string): Promise<TurnResult> {
    this.requireKey();
    const startedAt = Date.now();
    const baseline = await this.listAllEvents(sessionId);
    const seenIds = new Set(baseline.map((ev) => ev.id));

    await this.client.beta.sessions.events.send(sessionId, {
      events: [
        {
          type: 'user.message',
          content: [{ type: 'text', text }],
        },
      ],
    });

    while (true) {
      const all = await this.listAllEvents(sessionId);
      const fresh = all.filter((ev) => !seenIds.has(ev.id));
      const errorEvent = fresh.find((ev) => ev.type === 'session.error');
      const terminated = fresh.find((ev) => ev.type === 'session.status_terminated');
      const idle = fresh.find((ev) => ev.type === 'session.status_idle');

      if (errorEvent) {
        const err = errorEvent.error || {};
        throw new CamelRunError(
          `Session ${sessionId} returned session.error: ${err.type || 'unknown'}${err.message ? ` - ${err.message}` : ''}`
        );
      }
      if (terminated) {
        throw new CamelRunError(`Session ${sessionId} terminated before the turn finished.`);
      }

      if (idle) {
        const messages = fresh.filter((ev) => ev.type === 'agent.message');
        const reply = messages.map(eventText).join('\n').trim();
        if (!reply) {
          throw new CamelRunError(
            `Session ${sessionId} went idle without an agent.message (stop_reason: ${idle.stop_reason?.type || 'unknown'}).`
          );
        }
        return {
          sessionId,
          reply,
          status: 'idle',
          stopReason: String(idle.stop_reason?.type || 'unknown'),
          messageEventIds: messages.map((ev) => ev.id),
          idleEventId: idle.id,
          latencyMs: Date.now() - startedAt,
        };
      }

      if (Date.now() - startedAt >= this.turnTimeoutMs) {
        throw new CamelRunError(
          `Timed out after ${this.turnTimeoutMs} ms waiting for session ${sessionId} to go idle.`
        );
      }
      await sleep(this.pollIntervalMs);
    }
  }

  /** Create environment, agent and session, then verify a reply and a follow-up in the same session. */
  async verifySession(opts: { firstPrompt?: string; followUpPrompt?: string } = {}): Promise<SessionVerification> {
    this.requireKey();
    const env = await this.createCloudEnvironment();
    const agent = await this.createAgent();
    const session = await this.createSession(agent.id, env.id);

    const firstTurn = await this.sendTurn(
      session.id,
      opts.firstPrompt ?? 'Reply with only this word: READY'
    );
    const followUp = await this.sendTurn(
      session.id,
      opts.followUpPrompt ?? 'Reply with only this word: STILL_HERE'
    );

    return {
      environmentId: env.id,
      agentId: agent.id,
      sessionId: session.id,
      camelrunAgentKey: (session as any).camelrun_agent_key ?? null,
      firstTurn,
      followUp,
    };
  }
}

async function main() {
  const integration = new CamelRunClient();
  if (!integration.isConfigured()) {
    console.error('CAMELRUN_API_KEY is not set.');
    process.exit(1);
  }
  const result = await integration.verifySession();
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: any) => {
    console.error(JSON.stringify({ ok: false, error: e?.message || String(e), request_id: e?.requestID || undefined }, null, 2));
    process.exit(1);
  });
}

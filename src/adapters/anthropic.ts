import Anthropic from '@anthropic-ai/sdk';
import type { LiveTool } from './live-tools.ts';
import { type DispatchRequest, type ProviderAdapter, type ProviderOutcome, ProviderTimeout, type Quote } from './provider.ts';

/** Prices in microdollars per million tokens. They are configuration, checked by a person against the provider's price page. */
export interface PriceTable {
  inputMicrosPerMTok: bigint;
  outputMicrosPerMTok: bigint;
}

export interface AnthropicAdapterOptions {
  name: string;
  client: Anthropic;
  model: string;
  prices: PriceTable;
  tools: Record<string, LiveTool>;
  effort?: 'low' | 'medium' | 'high';
  quoteTtlMs?: number;
}

const MTOK = 1_000_000n;
// The provider documents its token count as an estimate, so the quoted input is padded before it becomes a ceiling.
const INPUT_MARGIN_PERCENT = 5n;
const INPUT_MARGIN_TOKENS = 64n;
// Above this size some models switch to a higher price tier, which this table does not describe. Such a request gets no ceiling.
const MAX_QUOTED_INPUT_TOKENS = 50_000n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Cost of one request, rounded up to a whole microdollar. */
export function costMicros(prices: PriceTable, inputTokens: bigint, outputTokens: bigint): bigint {
  return ceilDiv(inputTokens * prices.inputMicrosPerMTok + outputTokens * prices.outputMicrosPerMTok, MTOK);
}

/**
 * One Messages request per operation against the Claude API.
 *
 * What the ledger can rely on:
 * - The quote is a ceiling: padded input tokens plus the full output cap, at the configured prices.
 * - A request is sent at most once. The API offers no idempotency key, so the client never retries and a lost reply
 *   stays on hold.
 * - The charge is computed from the usage the API returned. It is not read from an invoice.
 *
 * Refusal fallback to another model is deliberately not enabled: a fallback model bills at its own rates,
 * which would break the quoted ceiling.
 */
export class AnthropicAdapter implements ProviderAdapter {
  readonly name: string;
  private readonly options: AnthropicAdapterOptions;
  private readonly inputTokens = new Map<string, bigint>();

  constructor(options: AnthropicAdapterOptions) {
    this.name = options.name;
    this.options = options;
  }

  private request(tool: LiveTool) {
    return {
      model: this.options.model,
      system: tool.system,
      messages: [{ role: 'user' as const, content: tool.prompt }],
    };
  }

  async quote(toolName: string, now: Date): Promise<Quote | null> {
    const tool = Object.hasOwn(this.options.tools, toolName) ? this.options.tools[toolName]! : null;
    if (!tool) return null;
    const expiresAt = new Date(now.getTime() + (this.options.quoteTtlMs ?? 5 * 60_000));
    let counted = this.inputTokens.get(toolName);
    if (counted === undefined) {
      try {
        const count = await this.options.client.messages.countTokens(this.request(tool));
        counted = BigInt(count.input_tokens);
        this.inputTokens.set(toolName, counted);
      } catch {
        // Without a count there is no ceiling, and a request without a ceiling is refused by the ledger.
        return { maxMicros: null, expiresAt };
      }
    }
    const padded = counted + ceilDiv(counted * INPUT_MARGIN_PERCENT, 100n) + INPUT_MARGIN_TOKENS;
    if (padded > MAX_QUOTED_INPUT_TOKENS) return { maxMicros: null, expiresAt };
    return { maxMicros: costMicros(this.options.prices, padded, BigInt(tool.maxOutputTokens)), expiresAt };
  }

  async dispatch(request: DispatchRequest): Promise<ProviderOutcome> {
    const tool = Object.hasOwn(this.options.tools, request.tool) ? this.options.tools[request.tool]! : null;
    if (!tool) return { kind: 'no_charge', providerRequestId: 'not-sent', reason: 'tool_not_allowed' };
    try {
      const message = await this.options.client.messages.create({
        ...this.request(tool),
        max_tokens: tool.maxOutputTokens,
        output_config: { effort: this.options.effort ?? 'low' },
      });
      const usage = message.usage;
      // No cache breakpoint is ever sent. If cache tokens appear anyway they are billed at the dearer write rate.
      const cacheWrite = BigInt(usage.cache_creation_input_tokens ?? 0);
      const input = BigInt(usage.input_tokens) + BigInt(usage.cache_read_input_tokens ?? 0) + ceilDiv(cacheWrite * 5n, 4n);
      return { kind: 'charged', providerRequestId: message.id, chargedMicros: costMicros(this.options.prices, input, BigInt(usage.output_tokens)) };
    } catch (error) {
      // A connection failure or a server error says nothing about whether the request ran, so the hold stays.
      if (error instanceof Anthropic.APIConnectionError || error instanceof Anthropic.InternalServerError) throw new ProviderTimeout(this.name);
      const providerRequestId = error instanceof Anthropic.APIError ? (error.requestID ?? 'none') : 'none';
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
        return { kind: 'no_charge', providerRequestId, reason: 'provider_auth_failed' };
      }
      if (error instanceof Anthropic.RateLimitError) return { kind: 'no_charge', providerRequestId, reason: 'provider_rate_limited' };
      // Remaining 4xx replies are rejections made before any tokens were processed.
      if (error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 400 && error.status < 500) {
        return { kind: 'no_charge', providerRequestId, reason: 'provider_rejected' };
      }
      throw new ProviderTimeout(this.name);
    }
  }

  /** The API has no lookup for a single past request, so an unknown outcome cannot be resolved from here. */
  async lookup(): Promise<ProviderOutcome | null> {
    return null;
  }
}

import { AGENT_RUNTIME_LIMITS } from '../../shared/agentRuntime';

/**
 * A message's stored payload: its newest text that fits a stored payload, the oldest words leaving
 * first, as its live words do, so a long message keeps what the turn said last. Every runtime
 * stores its messages through this; the store's own limit stays the safety check.
 */
export function newestTextPayload<T extends { text: string }>(payload: T): T {
  let text = payload.text;
  for (;;) {
    const excess = Buffer.byteLength(JSON.stringify({ ...payload, text }), 'utf8') - AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes;
    if (excess <= 0 || !text) return text === payload.text ? payload : { ...payload, text };
    text = text.slice(excess);
    // Never begin on the second half of a surrogate pair.
    if (/^[\udc00-\udfff]/.test(text)) text = text.slice(1);
  }
}

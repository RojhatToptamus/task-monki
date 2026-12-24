import { describe, expect, it } from 'vitest';
import { AGENT_RUNTIME_LIMITS } from '../../shared/agentRuntime';
import { newestTextPayload } from './storedMessagePayload';

describe('a stored message payload', () => {
  // A message past the store's limit keeps its newest text, so it stays in the thread.
  it('keeps the newest text that fits, with its other fields, never splitting a character', () => {
    const payload = { type: 'agentMessage', id: 'item-1', text: `start${'🙂'.repeat(AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes / 3)}"\nend` };
    const stored = newestTextPayload(payload);
    expect(Buffer.byteLength(JSON.stringify(stored), 'utf8')).toBeLessThanOrEqual(AGENT_RUNTIME_LIMITS.maxTelemetryPayloadBytes);
    expect(stored).toMatchObject({ type: 'agentMessage', id: 'item-1' });
    expect(stored.text.endsWith('🙂"\nend')).toBe(true);
    expect(stored.text.codePointAt(0)).toBe(0x1f642);
    const small = { type: 'agentMessage', text: 'Done.' };
    expect(newestTextPayload(small)).toBe(small);
  });
});

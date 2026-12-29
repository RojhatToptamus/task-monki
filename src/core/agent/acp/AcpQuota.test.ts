import { describe, expect, it } from 'vitest';
import { turnFailure } from '../../../shared/turnFailure';
import { acpFailureWords, acpUsageWindows } from './AcpQuota';
import { AcpRpcError } from './AcpRpcClient';
import { CLAUDE_AGENT_ACP_PROFILE } from './AcpRuntimeProfiles';

describe('an ACP agent\'s limits', () => {
  // As claude-agent-acp 0.120.1 sends them.
  const pools = [
    { poolId: 'plan', label: 'Plan usage', state: 'available', meters: [
      { meterId: 'five_hour', label: '5-hour limit', usedPercent: 91.5, window: 'PT5H', resetsAt: '2027-01-04T16:00:00.000Z', status: 'warning' },
      { meterId: 'seven_day', label: 'Weekly limit', usedPercent: 6.9, window: 'P7D', resetsAt: '2027-01-10T00:00:00.000Z', status: 'ok' }
    ] },
    { poolId: 'seven_day_fable', label: 'Fable weekly', state: 'exhausted', meters: [
      { meterId: 'seven_day', label: 'Weekly limit', window: 'P7D', resetsAt: '2027-01-10T00:00:00.000Z', status: 'exceeded' }
    ] },
    { poolId: 'extra_usage', label: 'Extra usage', state: 'available', meters: [{ meterId: 'monthly_cap', label: 'Monthly spend limit', usedPercent: 99 }] }
  ];

  it('are its time windows, one model\'s own with the model', () => {
    expect(acpUsageWindows({ pools }, CLAUDE_AGENT_ACP_PROFILE)).toEqual([
      { usedPercent: 91.5, resetsAt: '2027-01-04T16:00:00.000Z', minutes: 300 },
      { usedPercent: 6.9, resetsAt: '2027-01-10T00:00:00.000Z', minutes: 10_080 },
      { usedPercent: 100, resetsAt: '2027-01-10T00:00:00.000Z', minutes: 10_080, model: 'Fable' }
    ]);
  });

  it.each([undefined, null, 'none', { pools: 'many' }, { pools: [null, { meters: [1, { window: 'P7D', resetsAt: 'soon', usedPercent: 99 }, { window: 'P7D', resetsAt: '2027-01-10T00:00:00Z', usedPercent: 'most' }] }] }])(
    'are nothing known in an answer of another shape', (answer) => { expect(acpUsageWindows(answer, CLAUDE_AGENT_ACP_PROFILE)).toEqual([]); });

  it('give the turn that they stopped their end, which the chat reads and does not show twice', () => {
    const failed = (cause: unknown, words: string) => turnFailure({ status: 'FAILED', terminalReason: acpFailureWords(cause, words, (text) => text.replace('sk-secret', '…')) } as never);
    const words = 'You’ve hit your session limit · resets 5pm';
    expect(failed(new AcpRpcError(-32003, words, { resetsAt: '2027-01-04T16:00:00Z' }), words)).toEqual({ cause: 'LIMIT', detail: words, until: '2027-01-04T16:00:00.000Z' });
    expect(failed(new AcpRpcError(-32003, 'Quota exceeded', {}), 'Quota exceeded')).toEqual({ cause: 'LIMIT', detail: 'Quota exceeded' });
    expect(failed(new AcpRpcError(-32603, 'Internal error', { resetsAt: '2027-01-04T16:00:00Z' }), 'Internal error')).toEqual({ cause: 'OTHER', detail: 'Internal error' });
  });

  it('say what the provider refused, which an agent can put beside a code for something else', () => {
    const failed = (code: number, message: string, data?: unknown) => turnFailure({ status: 'FAILED', terminalReason: acpFailureWords(new AcpRpcError(code, message, data), message, (text) => text.replace('sk-secret', '…')) } as never);
    // As Grok Build 2.0.25 sent it.
    const said = "Request blocked: We are unable to complete this request because it was blocked under the model provider's usage guidelines. Try a less sensitive prompt.";
    expect(failed(-32602, 'Invalid params', { message: said, failure: 'openai' })).toEqual({ cause: 'BLOCKED', detail: said });
    expect(failed(-32602, 'Invalid params', { message: `${said} sk-secret` })?.detail).not.toContain('sk-secret');
    expect(failed(-32602, 'Invalid params', { message: 'model is not a string' })).toEqual({ cause: 'OTHER', detail: 'Invalid params' });
  });
});

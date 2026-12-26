import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AgentProtocolMessageReference } from '../../../shared/agent';
import { ACP_MAX_FRAME_BYTES } from './AcpProtocol';
import { AcpAmbiguousMutationError, AcpRpcClient, AcpRpcError } from './AcpRpcClient';

describe('AcpRpcClient', () => {
  it('uses newline-delimited JSON-RPC 2.0 and journals both directions', async () => {
    const harness = rpcHarness();
    const resultPromise = harness.client.request<{ protocolVersion: number }>('initialize', {
      protocolVersion: 1
    });
    const outbound = JSON.parse(await harness.outbound.next()) as {
      jsonrpc: string;
      id: number;
      method: string;
    };
    expect(outbound).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize'
    });
    harness.agentOutput.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: outbound.id, result: { protocolVersion: 1 } })}\n`
    );
    await expect(resultPromise).resolves.toMatchObject({
      result: { protocolVersion: 1 },
      raw: { direction: 'INBOUND' }
    });
    expect(harness.journal.map((entry) => entry.direction)).toEqual([
      'OUTBOUND',
      'INBOUND'
    ]);
  });

  it('hands over the path that a question names, so it can be judged, and leaves it out of the journal', async () => {
    const harness = rpcHarness();
    const file = '/Users/someone/Application Support/attachments/tasks/task/plan.pdf';
    const asked = new Promise<unknown>((resolve) => { harness.client.events.once('request', (request) => resolve(request.params)); });
    harness.agentOutput.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/request_permission', params: { toolCall: { kind: 'read', locations: [{ path: file }] } } })}\n`);
    expect(await asked).toEqual({ toolCall: { kind: 'read', locations: [{ path: file }] } });
    expect(JSON.stringify(harness.journal)).not.toContain('Application Support');
  });

  it('delivers server requests with durable raw references and returns exact results', async () => {
    const harness = rpcHarness();
    const requestPromise = new Promise<{ id: string | number | null; rawSequence: number }>(
      (resolve) => {
        harness.client.events.once('request', (request, raw) => {
          resolve({ id: request.id, rawSequence: raw.sequence });
        });
      }
    );
    harness.agentOutput.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 'opaque-request',
        method: 'session/request_permission',
        params: { sessionId: 'session-1' }
      })}\n`
    );
    await expect(requestPromise).resolves.toEqual({ id: 'opaque-request', rawSequence: 1 });
    await harness.client.respond('opaque-request', {
      outcome: { outcome: 'selected', optionId: 'provider-option-938' }
    });
    expect(JSON.parse(await harness.outbound.next())).toEqual({
      jsonrpc: '2.0',
      id: 'opaque-request',
      result: {
        outcome: { outcome: 'selected', optionId: 'provider-option-938' }
      }
    });
  });

  it('marks submitted mutations ambiguous when the connection closes', async () => {
    const harness = rpcHarness();
    const started = await harness.client.startMutation('session/prompt', {
      sessionId: 'session-1',
      prompt: [{ type: 'text', text: 'hello' }]
    }, { timeoutMs: null });
    await harness.outbound.next();
    harness.client.close('test disconnect');
    await expect(started.response).rejects.toBeInstanceOf(AcpAmbiguousMutationError);
  });

  it('keeps an oversized mutation retryable when no bytes were written', async () => {
    const harness = rpcHarness();

    const error = await harness.client.startMutation('session/prompt', {
      sessionId: 'session-1',
      prompt: [{ type: 'text', text: 'x'.repeat(ACP_MAX_FRAME_BYTES) }]
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AcpAmbiguousMutationError);
    expect(error).toMatchObject({
      message: `ACP outbound message exceeds ${ACP_MAX_FRAME_BYTES} bytes.`
    });
    expect(harness.journal).toEqual([]);
  });

  it('counts the time of the agent from when the request goes out, however long the journal takes', async () => {
    const harness = rpcHarness(40, [], undefined, 120);
    const changed = harness.client.requestMutation('session/set_mode', { sessionId: 'session-1', modeId: 'plan' });
    const { id } = JSON.parse(await harness.outbound.next()) as { id: number };
    harness.agentOutput.write(`${JSON.stringify({ jsonrpc: '2.0', id, result: {} })}\n`);
    await expect(changed).resolves.toMatchObject({ result: {} });
  });

  it('lets an explicitly long-lived prompt outlast the bounded control timeout', async () => {
    const harness = rpcHarness(20);
    const started = await harness.client.startMutation('session/prompt', {
      sessionId: 'session-1',
      prompt: [{ type: 'text', text: 'slow work' }]
    }, { timeoutMs: null });
    const prompt = JSON.parse(await harness.outbound.next()) as { id: number };

    await new Promise((resolve) => setTimeout(resolve, 50));
    harness.agentOutput.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } })}\n`
    );
    await expect(started.response).resolves.toMatchObject({
      result: { stopReason: 'end_turn' }
    });

    const control = harness.client.request('session/list', {});
    await harness.outbound.next();
    await expect(control).rejects.toThrow('ACP request timed out: session/list');
  });

  it('goes on after a line that is no message and after an answer to nothing, and names both', async () => {
    const harness = rpcHarness();
    const strange: string[] = [];
    const protocolErrors: string[] = [];
    harness.client.events.on('strangeMessage', (error) => strange.push(error.message));
    harness.client.events.on('protocolError', (error) => protocolErrors.push(error.message));
    const session = harness.client.request('session/new', {});
    const { id } = JSON.parse(await harness.outbound.next()) as { id: number };
    harness.agentOutput.write(`{"id":${id},"result":{"sessionId":"not-json-rpc"}}\nnot json\n`);
    harness.agentOutput.write('{"jsonrpc":"2.0","id":9999,"result":{}}\n');
    // Grok answers its own `skills-reload` under a name: nothing strange, and no answer to a request.
    harness.agentOutput.write('{"jsonrpc":"2.0","id":"skills-reload","result":{"result":{"reloaded":0}}}\n');
    harness.agentOutput.write(`{"jsonrpc":"2.0","id":${id},"result":{"sessionId":"s-1"}}\n`);
    await expect(session).resolves.toMatchObject({ result: { sessionId: 's-1' } });
    expect(strange).toEqual([
      expect.stringContaining('JSON-RPC 2.0'), expect.any(String), 'ACP response has no pending request: 9999'
    ]);
    expect(protocolErrors).toEqual([]);
    expect(harness.journal.map((entry) => entry.raw).join('')).toContain('skills-reload');
  });

  it('preserves opaque operational IDs while redacting journals and malformed lines', async () => {
    const opaque = 'm7Qp4Vz9Lk2Nc8';
    const harness = rpcHarness(1_000, [opaque]);
    const request = harness.client.request('session/list', {});
    const outbound = JSON.parse(await harness.outbound.next()) as { id: number };
    harness.agentOutput.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: outbound.id,
        error: { code: -32000, message: `provider echoed ${opaque}` }
      })}\n`
    );

    await expect(request).rejects.toThrow('provider echoed [REDACTED]');
    expect(harness.journal.map((entry) => entry.raw).join('\n')).not.toContain(opaque);

    const sessionRequest = harness.client.request<{
      sessionId: string;
      models: { currentModelId: string };
      configOptions: Array<{ id: string; currentValue: string }>;
    }>('session/new', {});
    const sessionOutbound = JSON.parse(await harness.outbound.next()) as { id: number };
    harness.agentOutput.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: sessionOutbound.id,
        result: {
          sessionId: opaque,
          models: { currentModelId: `model-${opaque}` },
          configOptions: [
            { id: `control-${opaque}`, currentValue: `choice-${opaque}` }
          ]
        }
      })}\n`
    );
    await expect(sessionRequest).resolves.toMatchObject({
      result: {
        sessionId: opaque,
        models: { currentModelId: `model-${opaque}` },
        configOptions: [
          { id: `control-${opaque}`, currentValue: `choice-${opaque}` }
        ]
      }
    });
    expect(harness.journal.map((entry) => entry.raw).join('\n')).not.toContain(opaque);

    const malformedFrames: string[] = [];
    const malformed = new Promise<void>((resolve) => {
      harness.client.events.on('strangeMessage', (_error, rawLine) => {
        malformedFrames.push(rawLine ?? '');
        if (malformedFrames.length === 2) resolve();
      });
    });
    harness.agentOutput.write(`not-json-${opaque.slice(0, 7)}\n${opaque.slice(7)}\n`);
    await malformed;
    expect(malformedFrames).toEqual([
      '[REDACTED MALFORMED ACP FRAME]',
      '[REDACTED MALFORMED ACP FRAME]'
    ]);
    expect(malformedFrames.join('\n')).not.toContain(opaque.slice(0, 7));
    expect(malformedFrames.join('\n')).not.toContain(opaque.slice(7));
  });

  // A provider can fail with a generic JSON-RPC message ("Internal error") and say why only in the
  // error's data.
  it('names the provider\'s reason from an error\'s data, without the credentials it holds', async () => {
    const key = 'sk-ant-test-1234567890';
    const harness = rpcHarness(1_000, [key]);
    const request = harness.client.request('session/new', {});
    const outbound = JSON.parse(await harness.outbound.next()) as { id: number };
    harness.agentOutput.write(`${JSON.stringify({
      jsonrpc: '2.0', id: outbound.id,
      error: { code: -32603, message: 'Internal error', data: { details: `Authentication failed for ${key}.\nPlease check your API credentials.` } }
    })}\n`);

    const error = await request.then(() => undefined, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(AcpRpcError);
    expect((error as AcpRpcError).message).toBe('Internal error: Authentication failed for [REDACTED]. Please check your API credentials.');
    expect(JSON.stringify((error as AcpRpcError).data)).not.toContain(key);
  });

  it('structurally masks free-form session updates while preserving decoded stream events', async () => {
    const secret = 'opaque-acp-stream-credential';
    const harness = rpcHarness(1_000, [secret]);
    const received: string[] = [];
    harness.client.events.on('notification', (_method, params) => {
      const update = (params as { update?: { content?: { text?: string } } }).update;
      if (update?.content?.text) received.push(update.content.text);
    });

    for (const text of ['opaque-acp-stream-', 'credential']) {
      harness.agentOutput.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'session-1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              messageId: 'message-1',
              content: { type: 'text', text }
            }
          }
        })}\n`
      );
    }
    await harness.client.drainInbound();

    expect(received).toEqual(['opaque-acp-stream-', 'credential']);
    const journal = harness.journal.map((entry) => entry.raw).join('\n');
    expect(journal).not.toContain('opaque-acp-stream-');
    expect(journal).not.toContain('credential');
    expect(journal).toContain('[REDACTED PROVIDER STREAM CONTENT]');
  });

  it('redacts exact credentials from query and mutation write failures', async () => {
    const secret = 'opaque-acp-write-credential-752';
    const createFailingClient = () => {
      let sequence = 0;
      return new AcpRpcClient(
        new Writable({
          write(_chunk, _encoding, callback) {
            callback(new Error(`write failed with ${secret}`));
          }
        }),
        new PassThrough(),
        async (direction, raw) => {
          sequence += 1;
          return {
            serverInstanceId: 'server-write-failure',
            sequence,
            direction,
            recordedAt: new Date(0).toISOString(),
            byteOffset: 0,
            byteLength: Buffer.byteLength(raw),
            sha256: `${sequence}`.padStart(64, '0')
          };
        },
        'server-write-failure',
        1_000,
        [secret]
      );
    };

    await expect(createFailingClient().request('session/list', {})).rejects.toThrow(
      'write failed with [REDACTED]'
    );
    await expect(
      createFailingClient().requestMutation('session/prompt', {
        sessionId: 'session-1',
        prompt: []
      })
    ).rejects.toMatchObject({
      name: 'AcpAmbiguousMutationError',
      message: 'ACP mutation delivery is ambiguous: write failed with [REDACTED]'
    });
  });

  it('writes attachment bytes to the agent but omits them from the journal', async () => {
    const harness = rpcHarness();
    const secretContent = 'managed attachment bytes must not persist';
    const started = await harness.client.startMutation('session/prompt', {
      sessionId: 'session-1',
      prompt: [
        {
          type: 'resource',
          resource: {
            uri: 'task-monki-attachment:attachment-1',
            mimeType: 'text/plain',
            text: secretContent
          }
        }
      ]
    }, { timeoutMs: null });
    const wire = await harness.outbound.next();
    expect(wire).toContain(secretContent);
    expect(harness.journal.map((entry) => entry.raw).join('\n')).not.toContain(
      secretContent
    );
    void started.response.catch(() => undefined);
    harness.client.close('test complete');
  });

  it('sanitizes echoed structured attachment bytes before events and journals', async () => {
    const harness = rpcHarness();
    const echoed = 'echoed-managed-content';
    const received = new Promise<unknown>((resolve) => {
      harness.client.events.once('notification', (_method, params) => resolve(params));
    });
    harness.agentOutput.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'session-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'resource',
              resource: {
                uri: 'task-monki-attachment:attachment-1',
                text: echoed
              }
            }
          }
        }
      })}\n`
    );
    expect(JSON.stringify(await received)).not.toContain(echoed);
    expect(harness.journal.map((entry) => entry.raw).join('\n')).not.toContain(echoed);
  });

  it('does not expose echoed attachment bytes when inbound journaling fails', async () => {
    const harness = rpcHarness(1_000, [], new Error('journal unavailable'));
    const secret = 'attachment-content-on-journal-failure';
    const protocolError = new Promise<{ error: Error; rawLine?: string }>((resolve) => {
      harness.client.events.once('protocolError', (error, rawLine) =>
        resolve({ error, rawLine })
      );
    });
    harness.agentOutput.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          update: {
            content: {
              type: 'resource',
              resource: {
                uri: 'task-monki-attachment:attachment-1',
                text: secret
              }
            }
          }
        }
      })}\n`
    );
    const failure = await protocolError;
    expect(failure.error.message).toContain('Could not durably journal ACP input');
    expect(failure.rawLine).not.toContain(secret);
  });

  it('accepts frames above the former two MiB limit and rejects frames above 32 MiB', async () => {
    expect(ACP_MAX_FRAME_BYTES).toBe(32 * 1024 * 1024);
    const accepted = rpcHarness();
    const received = new Promise<void>((resolve) => {
      accepted.client.events.once('notification', () => resolve());
    });
    accepted.agentOutput.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        method: '_test/large',
        params: { text: 'x'.repeat(2 * 1024 * 1024 + 1) }
      })}\n`
    );
    await received;

    const rejected = rpcHarness();
    await expect(
      rejected.client.notify('_test/oversized', {
        text: 'x'.repeat(ACP_MAX_FRAME_BYTES)
      })
    ).rejects.toThrow(`exceeds ${ACP_MAX_FRAME_BYTES} bytes`);

    const rejectedInbound = rpcHarness();
    const protocolError = new Promise<Error>((resolve) => {
      rejectedInbound.client.events.once('protocolError', resolve);
    });
    rejectedInbound.agentOutput.write('x'.repeat(ACP_MAX_FRAME_BYTES + 1));
    await expect(protocolError).resolves.toMatchObject({
      message: `ACP message exceeds ${ACP_MAX_FRAME_BYTES} bytes.`
    });
  });
});

function rpcHarness(
  requestTimeoutMs = 1_000,
  sensitiveValues: readonly string[] = [],
  journalFailure?: Error,
  outboundJournalMs = 0
) {
  const clientInput = new PassThrough();
  const agentOutput = new PassThrough();
  const outbound = lineCollector(clientInput);
  const journal: Array<AgentProtocolMessageReference & { raw: string }> = [];
  let sequence = 0;
  const client = new AcpRpcClient(
    clientInput,
    agentOutput,
    async (direction, raw) => {
      if (journalFailure) throw journalFailure;
      if (outboundJournalMs && direction === 'OUTBOUND') await new Promise((resolve) => setTimeout(resolve, outboundJournalMs));
      sequence += 1;
      const reference: AgentProtocolMessageReference = {
        serverInstanceId: 'server-1',
        sequence,
        direction,
        recordedAt: new Date(0).toISOString(),
        byteOffset: 0,
        byteLength: Buffer.byteLength(raw),
        sha256: `${sequence}`.padStart(64, '0')
      };
      journal.push({ ...reference, raw });
      return reference;
    },
    'server-1',
    requestTimeoutMs,
    sensitiveValues
  );
  return { client, agentOutput, outbound, journal };
}

function lineCollector(stream: PassThrough) {
  const lines: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  let buffered = '';
  stream.on('data', (chunk: Buffer) => {
    buffered += chunk.toString('utf8');
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else lines.push(line);
    }
  });
  return {
    next(): Promise<string> {
      const line = lines.shift();
      return line === undefined
        ? new Promise((resolve) => waiters.push(resolve))
        : Promise.resolve(line);
    }
  };
}

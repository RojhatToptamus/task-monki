import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentModel } from '../../../shared/agent';
import type { AgentTurnAttachment } from '../AgentAttachmentDelivery';
import type { AcpInitializeResponse } from './AcpProtocol';
import {
  journalSafeAcpMessage,
  prepareAcpAttachmentDelivery,
  sanitizeAcpAttachmentContent
} from './AcpAttachmentDelivery';
import {
  CLAUDE_AGENT_ACP_PROFILE,
  GROK_ACP_PROFILE,
  OPENCODE_ACP_PROFILE
} from './AcpRuntimeProfiles';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  );
});

describe('ACP attachment delivery', () => {
  it('removes client-tool MCP credentials and managed paths from protocol journals', () => {
    const safe = journalSafeAcpMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'session/new',
      params: {
        cwd: '/worktree',
        mcpServers: [{
          name: 'task-monki-preview-tools',
          command: '/packaged/Task Monki',
          args: ['/packaged/client-tool-mcp-server.mjs'],
          env: [
            {
              name: 'TASK_MONKI_CLIENT_TOOL_SESSION_CREDENTIAL',
              value: 'session-secret'
            },
            {
              name: 'TASK_MONKI_CLIENT_TOOL_CREDENTIAL_FILE',
              value: '/managed/client-tool-credentials/grant/turn-grant'
            }
          ]
        }]
      }
    });

    expect(JSON.stringify(safe)).not.toContain('session-secret');
    expect(JSON.stringify(safe)).not.toContain('/managed/client-tool-credentials');
    expect(JSON.stringify(safe)).toContain('[REDACTED TASK MONKI CLIENT TOOL VALUE]');
  });

  it('gives a text by its path, and never the whole of it in the message', async () => {
    const attachment = await managedAttachment('notes.txt', 'private reference');
    const result = await prepareAcpAttachmentDelivery({ profile: GROK_ACP_PROFILE, initialize: initialize({}), model: model(['text']), prompt: 'Use the reference.', attachments: [attachment] });
    expect(result.prompt).toEqual([{ type: 'text', text: 'Use the reference.' }, { type: 'text', text: expect.stringContaining(`"notes.txt": ${attachment.path}`) }]);
    expect(JSON.stringify(result.prompt)).not.toContain('private reference');
    expect(result.submissionCandidates).toEqual([expect.objectContaining({ attachmentId: attachment.attachmentId, transport: 'managed-path' })]);
  });

  it('gives the agent the path of a file that the app does not read, and keeps the path out of the journals', async () => {
    const attachment = await managedAttachment('plan.pdf', '%PDF-1.4', 'file', 'application/pdf');
    attachment.path = path.join(path.dirname(attachment.path), 'Application Support', 'attachments', 'tasks', 'task', 'plan.pdf');
    await fs.mkdir(path.dirname(attachment.path), { recursive: true });
    await fs.writeFile(attachment.path, '%PDF-1.4', { mode: 0o400 });
    const { prompt, submissionCandidates } = await prepareAcpAttachmentDelivery({
      profile: CLAUDE_AGENT_ACP_PROFILE, initialize: initialize({}), model: model(['text']), prompt: 'What does page 3 say?', attachments: [attachment]
    });

    expect(prompt).toEqual([
      { type: 'text', text: 'What does page 3 say?' },
      { type: 'text', text: expect.stringMatching(/^\[From Task Monki: the person attached these files.*\n"plan\.pdf": .*plan\.pdf\n/su) }
    ]);
    expect(submissionCandidates).toEqual([expect.objectContaining({ transport: 'managed-path' })]);
    const journal = JSON.stringify(sanitizeAcpAttachmentContent({ prompt, title: `Read ${attachment.path}`, locations: [{ path: attachment.path }] }));
    expect(journal).not.toContain('Application Support');
    expect(journal).toContain('What does page 3 say?');
  });

  // OpenCode answers a prompt that starts one of its commands at once, while the command still works.
  it('sends OpenCode a message that starts with a slash as the person\'s words, never as a command', async () => {
    const text = async (profile: typeof OPENCODE_ACP_PROFILE, prompt: string) =>
      (await prepareAcpAttachmentDelivery({ profile, initialize: initialize({}), model: model(['text']), prompt, attachments: [] })).prompt;
    expect(await text(OPENCODE_ACP_PROFILE, '/review the change')).toEqual([{ type: 'text', text: 'The person wrote:\n/review the change' }]);
    expect(await text(OPENCODE_ACP_PROFILE, 'Review src/index.ts')).toEqual([{ type: 'text', text: 'Review src/index.ts' }]);
    expect(await text(CLAUDE_AGENT_ACP_PROFILE, '/review the change')).toEqual([{ type: 'text', text: '/review the change' }]);
  });

  it('maps a qualified image to native base64 and sanitizes structured echoes', async () => {
    const attachment = await managedAttachment(
      'screen.png',
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      'image',
      'image/png'
    );
    const claudeModel: AgentModel = {
      ...model(['text', 'image']),
      model: 'sonnet',
      displayName: 'Sonnet'
    };
    const result = await prepareAcpAttachmentDelivery({
      profile: CLAUDE_AGENT_ACP_PROFILE,
      initialize: initialize({ image: true }),
      runtimeVersion: '0.70.0',
      model: claudeModel,
      prompt: 'Inspect this.',
      attachments: [attachment]
    });
    expect(result.prompt[1]).toEqual({ type: 'text', text: expect.stringContaining("screen.png") });
    expect(result.prompt[2]).toEqual({
      type: 'image',
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
      mimeType: 'image/png'
    });
    expect(result.submissionCandidates[0]?.transport).toBe('native-image');
    expect(
      JSON.stringify(sanitizeAcpAttachmentContent(result.prompt[2]))
    ).not.toContain(Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'));

    const webp = await managedAttachment(
      'screen.webp',
      Buffer.from('RIFFtestWEBP'),
      'image',
      'image/webp'
    );
    await expect(
      prepareAcpAttachmentDelivery({
        profile: CLAUDE_AGENT_ACP_PROFILE,
        initialize: initialize({ image: true }),
        runtimeVersion: 'a-newer-version',
        model: claudeModel,
        prompt: 'Inspect this.',
        attachments: [webp]
      })
    ).resolves.toMatchObject({
      prompt: [expect.anything(), expect.anything(), { type: 'image', mimeType: 'image/webp' }]
    });
  });

  it('removes inspect_design image bytes from nested ACP tool results', () => {
    const sanitized = sanitizeAcpAttachmentContent({
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'tool_call_update',
          title: 'inspect_design',
          content: [{
            type: 'content',
            content: { type: 'image', data: 'transient-screenshot', mimeType: 'image/png' }
          }]
        }
      }
    });

    expect(JSON.stringify(sanitized)).not.toContain('transient-screenshot');
    expect(JSON.stringify(sanitized)).toContain(
      '[REDACTED TASK MONKI ATTACHMENT CONTENT]'
    );
  });

  it('sends Grok an image natively and rejects a format it does not take', async () => {
    const image = await managedAttachment(
      'screen.png',
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      'image',
      'image/png'
    );
    const grokModel: AgentModel = {
      ...model(['text', 'image']),
      runtimeId: 'grok-acp',
      modelProvider: 'xai',
      model: 'grok-4.6',
      displayName: 'Grok 4.6'
    };
    const result = await prepareAcpAttachmentDelivery({
      profile: GROK_ACP_PROFILE,
      initialize: initialize({ image: true }),
      runtimeVersion: 'grok 2.0.25',
      model: grokModel,
      prompt: 'Inspect it.',
      attachments: [image]
    });
    expect(result.prompt[1]).toEqual({ type: 'text', text: expect.stringContaining("screen.png") });
    expect(result.prompt[2]).toEqual({
      type: 'image',
      data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
      mimeType: 'image/png'
    });

    const gif = await managedAttachment(
      'screen.gif',
      Buffer.from('GIF89a'),
      'image',
      'image/gif'
    );
    await expect(
      prepareAcpAttachmentDelivery({
        profile: GROK_ACP_PROFILE,
        initialize: initialize({ image: true }),
        runtimeVersion: 'grok 2.0.25',
        model: grokModel,
        prompt: 'Inspect it.',
        attachments: [gif]
      })
    ).rejects.toThrow('not image/gif');
  });
});

async function managedAttachment(
  displayName: string,
  content: string | Buffer,
  kind: AgentTurnAttachment['kind'] = 'text',
  mediaType = 'text/plain'
): Promise<AgentTurnAttachment> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-acp-attachment-'));
  temporaryDirectories.push(directory);
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const filePath = path.join(directory, displayName);
  await fs.writeFile(filePath, bytes, { mode: 0o400 });
  await fs.chmod(filePath, 0o400);
  return {
    attachmentId: `attachment-${temporaryDirectories.length}`,
    ordinal: 0,
    displayName,
    kind,
    mediaType,
    byteCount: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    path: filePath,
    verifiedAt: new Date(0).toISOString()
  };
}

function initialize(
  promptCapabilities: NonNullable<
    AcpInitializeResponse['agentCapabilities']['promptCapabilities']
  >
): AcpInitializeResponse {
  return {
    protocolVersion: 1,
    agentCapabilities: { promptCapabilities },
    authMethods: []
  };
}

function model(inputModalities: string[]): AgentModel {
  return {
    id: 'claude-agent-acp:claude/model-1',
    runtimeId: 'claude-agent-acp',
    modelProvider: 'claude',
    model: 'model-1',
    displayName: 'Model 1',
    hidden: false,
    supportedReasoningEfforts: [],
    serviceTiers: [],
    inputModalities,
    isDefault: true
  };
}

import { describe, expect, it } from 'vitest';
import type {
  AgentItemRecord,
  InteractionRequestRecord,
  RunRecord
} from '../../shared/contracts';
import { buildOverviewRunActivityRows, overviewActivitySummary } from './overviewRunActivity';
import { buildRunActivityProjection } from './runActivity';

describe('run activity projection', () => {
  it('groups consecutive context reads and keeps the group key stable when appended', () => {
    const run = runFixture();
    const firstTwo = [
      readItem(
        'read-a',
        '/Users/dev/project/src/a.ts',
        '2026-07-07T10:01:00.000Z',
        'run-1',
        '/Users/dev/project'
      ),
      readItem(
        'read-b',
        '/Users/dev/project/src/b.ts',
        '2026-07-07T10:02:00.000Z',
        'run-1',
        '/Users/dev/project'
      )
    ];
    const projection = buildRunActivityProjection({ run, items: firstTwo });
    const appended = buildRunActivityProjection({
      run,
      items: [
        ...firstTwo,
        readItem(
          'read-c',
          '/Users/dev/project/src/c.ts',
          '2026-07-07T10:03:00.000Z',
          'run-1',
          '/Users/dev/project'
        )
      ]
    });

    expect(projection.rows).toMatchObject([
      {
        key: projection.rows[0]?.key,
        category: 'read',
        label: 'Read',
        detail: '2 files',
        grouped: true,
        children: [
          { label: 'Read', detail: 'src/a.ts' },
          { label: 'Read', detail: 'src/b.ts' }
        ]
      }
    ]);
    expect(appended.rows[0]?.key).toBe(projection.rows[0]?.key);
    expect(appended.rows[0]).toMatchObject({
      detail: '3 files',
      children: [
        { detail: 'src/a.ts' },
        { detail: 'src/b.ts' },
        { detail: 'src/c.ts' }
      ]
    });
  });

  it('counts reading a file of tests once, as reading and not as a check', () => {
    const projection = buildRunActivityProjection({ run: runFixture(), items: [commandItem({ id: 'read', payload: {
      command: 'cat test/session.test.ts', commandActions: [{ type: 'read', path: 'test/session.test.ts' }]
    } })] });
    expect(projection.rows.map((row) => row.category)).toEqual(['read']);
  });

  it('groups consecutive searches and directory listings separately', () => {
    const run = runFixture();
    const projection = buildRunActivityProjection({
      run,
      items: [
        commandItem({
          id: 'context',
          payload: {
            command: 'rg RunActivity src && rg ProviderActivityPanel src && ls src/renderer',
            commandActions: [
              { type: 'search', query: 'RunActivity', path: 'src' },
              { type: 'search', query: 'ProviderActivityPanel', path: 'src' },
              { type: 'listFiles', path: 'src/renderer' },
              { type: 'listFiles', path: 'src/shared' }
            ]
          }
        })
      ]
    });

    expect(projection.rows).toMatchObject([
      {
        category: 'search',
        label: 'Searched',
        detail: '2 times',
        children: [
          { detail: 'RunActivity in src' },
          { detail: 'ProviderActivityPanel in src' }
        ]
      },
      {
        category: 'list',
        label: 'Listed',
        detail: '2 directories',
        children: [
          { detail: 'src/renderer' },
          { detail: 'src/shared' }
        ]
      }
    ]);
  });

  it('names the files an ACP agent edits and what it searches from the worktree', () => {
    const cwd = '/home/dana/.task-monki/worktrees/1f0c';
    const projection = buildRunActivityProjection({
      run: runFixture(),
      cwd,
      groupContext: false,
      items: [
        itemFixture({ id: 'search', type: 'OTHER', payload: { kind: 'search', title: 'red', rawInput: { pattern: 'red', path: cwd } } }),
        itemFixture({ id: 'search-in', type: 'OTHER', payload: { kind: 'search', title: 'red', rawInput: { pattern: 'red', path: `${cwd}/src` } } }),
        // Before its diff, an edit names its file in its input alone.
        itemFixture({ id: 'begun', type: 'FILE_CHANGE', status: 'STARTED', payload: { kind: 'edit', rawInput: { file_path: `${cwd}/src/a.ts` } } }),
        itemFixture({ id: 'edited', type: 'FILE_CHANGE', payload: { kind: 'edit', content: [{ type: 'diff', path: `${cwd}/src/b.ts`, oldText: 'red', newText: 'blue' }] } }),
        itemFixture({ id: 'written', type: 'FILE_CHANGE', payload: { kind: 'edit', content: [{ type: 'diff', path: `${cwd}/new.txt`, oldText: null, newText: 'new' }] } })
      ]
    });
    expect(projection.rows.map((row) => [row.label, row.detail])).toEqual([
      ['Search', 'red'], ['Search', 'red in src'], ['Edit', 'src/a.ts'], ['Edit', 'src/b.ts'], ['Write', 'new.txt']
    ]);
  });

  it('lists one edited file once, however often its agent names it', () => {
    const cwd = '/home/dana/.task-monki/worktrees/1f0c';
    const file = `${cwd}/src/count.js`;
    const edits: Array<[string, Record<string, unknown>]> = [
      // The place as a whole path, and the input as the model wrote it.
      ['Edit', { kind: 'edit', content: [{ type: 'content', content: { type: 'text', text: 'Wrote file.' } }], locations: [{ path: file }], rawInput: { path: 'src/count.js', content: 'x' } }],
      // One diff, and the place beside it.
      ['Write', { kind: 'edit', content: [{ type: 'diff', path: file, newText: 'x' }], locations: [{ path: file }], rawInput: { Path: file } }],
      // A diff for each place in the file that changed.
      ['Edit', { kind: 'edit', content: [{ type: 'diff', path: file, oldText: null, newText: 'a' }, { type: 'diff', path: file, oldText: 'b', newText: 'c' }] }]
    ];
    for (const [label, payload] of edits) {
      const { rows } = buildRunActivityProjection({ run: runFixture(), cwd, groupContext: false, items: [itemFixture({ type: 'FILE_CHANGE', payload })] });
      expect(rows.map((row) => [row.label, row.detail])).toEqual([[label, 'src/count.js']]);
    }
  });

  it('lists what an agent read and every command it ran, also one that only reads', () => {
    const cwd = '/home/dana/.task-monki/worktrees/1f0c';
    const said = (items: AgentItemRecord[], approvedItems?: ReadonlySet<string>) =>
      buildRunActivityProjection({ run: runFixture(), cwd, groupContext: false, items, ...(approvedItems ? { approvedItems } : {}) }).rows
        .flatMap((row) => buildOverviewRunActivityRows([row])).map(overviewActivitySummary);
    expect(said([
      itemFixture({ id: 'read', type: 'OTHER', payload: { kind: 'read', title: `Read ${cwd}/src/a.ts`, locations: [{ path: `${cwd}/src/a.ts`, line: 1 }] } }),
      itemFixture({ id: 'attached', type: 'OTHER', payload: { kind: 'read', title: 'Read [Task Monki managed attachment path omitted]', locations: [] } }),
      commandItem({ id: 'list', payload: { kind: 'execute', title: 'ls -la', rawInput: { command: 'ls -la' } } }),
      commandItem({ id: 'named', payload: { kind: 'execute', title: 'cat notes.md' } }),
      commandItem({ id: 'nameless', payload: { kind: 'execute' } })
    ])).toEqual(['Read src/a.ts', 'Read an attached file', 'Ran ls -la', 'Ran cat notes.md', 'Ran command']);
    // Codex says what a command reads. It stands for the command where it names all of it, and nobody was asked.
    const looks = { command: 'cat src/a.ts', commandActions: [{ type: 'read', path: 'src/a.ts' }] };
    expect(said([commandItem({ id: 'looks', payload: looks })])).toEqual(['Read src/a.ts']);
    // An attached file has its name there. A record of 0.7.1 has a log's words in its place.
    for (const [path, words] of [['ölçüm ığ.txt', 'Read ölçüm ığ.txt'], ['[Task Monki managed attachment path omitted]', 'Read an attached file']] as const) {
      expect(said([commandItem({ id: 'given', payload: { command: `cat "${path}"`, commandActions: [{ type: 'read', path }] } })])).toEqual([words]);
    }
    expect(said([commandItem({ id: 'looks', payload: looks })], new Set(['looks']))).toEqual(['Ran cat src/a.ts']);
    expect(said([commandItem({ id: 'more', payload: { command: 'cat src/a.ts && ./send.sh', commandActions: [...looks.commandActions, { type: 'unknown' }] } })]))
      .toEqual(['Ran cat src/a.ts && ./send.sh']);
  });

  it('says of a search for every file that the files were listed', () => {
    const cwd = '/home/dana/.task-monki/worktrees/1f0c';
    const { rows } = buildRunActivityProjection({
      run: runFixture(), cwd, groupContext: false,
      items: ['**/*', 'src/**/*', '**/*.ts'].map((pattern) => itemFixture({ id: pattern, type: 'OTHER', payload: { kind: 'search', title: 'glob', rawInput: { pattern } } }))
        .concat(itemFixture({ id: 'in', type: 'OTHER', payload: { kind: 'search', title: 'glob', rawInput: { pattern: '*', path: `${cwd}/docs` } } }))
    });
    expect(rows.flatMap((row) => buildOverviewRunActivityRows([row])).map(overviewActivitySummary))
      .toEqual(['Listed project files', 'Listed src', 'Searched **/*.ts', 'Listed docs']);
  });

  it('says what a tool of Task Monki does or did, with the chat it is about', () => {
    const names: Record<string, string> = { 'task-2': 'Tax for books' };
    const calls: Array<[string, AgentItemRecord['status'], Record<string, unknown>]> = [
      ['reads', 'IN_PROGRESS', { title: 'mcp__task-monki-chats__read_chat', rawInput: { chat: 'task-2' } }],
      ['read', 'COMPLETED', { tool: 'read_chat', arguments: { chat: 'task-2' } }],
      ['asked', 'COMPLETED', { title: 'task-monki-chats__ask_chat', rawInput: { tool_name: 'task-monki-chats__ask_chat', tool_input: { chat: 'task-2', question: 'Why?' } } }],
      ['wrote', 'COMPLETED', { title: 'task-monki-chats_write_to_chat', rawInput: { chat: 'gone' } }],
      ['answered', 'FAILED', { tool: 'reply_to_chat', arguments: { message: 'Yes.' } }],
      ['looked', 'COMPLETED', { tool: 'list_chats', arguments: {} }]
    ];
    const { rows } = buildRunActivityProjection({
      run: runFixture(), groupContext: false, chatName: (chatId) => (chatId ? names[chatId] : 'Prices'),
      items: calls.map(([id, status, payload]) => itemFixture({ id, type: 'MCP_TOOL_CALL', status, payload }))
    });
    expect(rows.flatMap((row) => buildOverviewRunActivityRows([row])).map(overviewActivitySummary)).toEqual([
      'Reading “Tax for books”', 'Read “Tax for books”', 'Asked “Tax for books”', 'Wrote to another chat', 'Could not answer “Prices”', 'Looked for other chats'
    ]);
  });

  it('keeps shell wrappers and raw output out of activity labels while retaining execution details', () => {
    const run = runFixture();
    const projection = buildRunActivityProjection({
      run,
      items: [
        commandItem({
          id: 'verify',
          payload: {
            command: "/bin/zsh -lc 'npm test -- --runInBand /Users/dev/project/src/renderer/model/runActivity.ts'",
            commandActions: [{ type: 'unknown' }],
            exitCode: 0,
            durationMs: 12_000,
            aggregatedOutput: 'secret output\nsecond line'
          }
        })
      ]
    });

    expect(projection.rows).toMatchObject([
      {
        category: 'verify',
        label: 'Verify',
        detail: 'npm test -- --runInBand src/renderer/model/runActivity.ts',
        metric: '0:12',
        tone: 'success'
      }
    ]);
    expect(projection.rows[0].detail).not.toContain('/bin/zsh');
    expect(projection.rows[0].detail).not.toContain('/Users/dev/project');
    expect(projection.rows[0].detail).not.toContain('secret output');
    expect(projection.rows[0].execution?.output).toBe('secret output\nsecond line');
  });

  it('says a command the agent named no line for once, running or failed', () => {
    const summaries = (['IN_PROGRESS', 'FAILED'] as const).map((status) => {
      const projection = buildRunActivityProjection({
        run: runFixture(),
        items: [commandItem({ id: `bare-${status}`, status, payload: { commandActions: [{ type: 'unknown' }] } })]
      });
      return buildOverviewRunActivityRows(projection.rows).map(overviewActivitySummary);
    });

    expect(summaries).toEqual([['Running command'], ['Command failed']]);
  });

  it('maps file changes to write, edit, and patch rows', () => {
    const run = runFixture();
    const projection = buildRunActivityProjection({
      run,
      items: [
        itemFixture({
          id: 'files',
          type: 'FILE_CHANGE',
          payload: {
            changes: [
              {
                path: 'src/new.ts',
                kind: { type: 'add' },
                diff: '+++ b/src/new.ts\n+one\n+two\n'
              },
              {
                path: 'src/existing.ts',
                kind: { type: 'update' },
                diff: '--- a/src/existing.ts\n+++ b/src/existing.ts\n-old\n+new\n'
              },
              {
                path: 'src/moved.ts',
                kind: { type: 'patch' },
                diff: '--- a/src/moved.ts\n+++ b/src/moved.ts\n-old\n+new\n+extra\n'
              }
            ]
          }
        })
      ]
    });

    expect(projection.rows).toMatchObject([
      { category: 'write', label: 'Write', detail: 'src/new.ts', metric: '+2' },
      { category: 'edit', label: 'Edit', detail: 'src/existing.ts', metric: '+1 -1' },
      { category: 'patch', label: 'Patch', detail: 'src/moved.ts', metric: '+2 -1' }
    ]);
    expect(projection.sections.find((section) => section.key === 'files')?.rows).toHaveLength(3);
  });

  it('categorizes subagent, MCP, dynamic tool, web, and compaction events', () => {
    const run = runFixture();
    const projection = buildRunActivityProjection({
      run,
      items: [
        itemFixture({
          id: 'mcp',
          type: 'MCP_TOOL_CALL',
          payload: { server: 'docs', tool: 'search' }
        }),
        itemFixture({
          id: 'dynamic',
          type: 'DYNAMIC_TOOL_CALL',
          payload: { namespace: 'multi-agent', tool: 'spawn' }
        }),
        itemFixture({
          id: 'preview-tool',
          type: 'MCP_TOOL_CALL',
          payload: { title: 'mcp__task-monki-preview-tools__inspect_preview', rawInput: { what: 'status' } }
        }),
        itemFixture({
          id: 'design-tool',
          type: 'DYNAMIC_TOOL_CALL',
          payload: { namespace: null, tool: 'inspect_design', arguments: { operation: 'open_candidate' } }
        }),
        itemFixture({
          id: 'search',
          type: 'OTHER',
          payload: {
            kind: 'search',
            title: 'Find tests',
            rawInput: { query: '*.test.ts', path: 'src' }
          }
        }),
        itemFixture({
          id: 'web',
          type: 'WEB_SEARCH',
          payload: {
            kind: 'fetch',
            title: 'Fetch ACP docs',
            rawInput: { url: 'https://agentclientprotocol.com/protocol/v1/tool-calls' }
          }
        }),
        itemFixture({
          id: 'compact',
          type: 'CONTEXT_COMPACTION',
          payload: {}
        }),
        itemFixture({
          id: 'subagent',
          type: 'SUBAGENT',
          payload: { tool: 'code-reviewer' }
        })
      ]
    });

    expect(projection.rows.map((row) => row.category)).toEqual([
      'mcp',
      'mcp',
      'mcp',
      'mcp',
      'search',
      'web',
      'compaction',
      'subagent'
    ]);
    expect(projection.sections.map((section) => section.key)).toEqual([
      'files',
      'tools',
      'subagents'
    ]);
    // The open list says each of them as something done.
    expect(buildOverviewRunActivityRows(projection.rows).map(overviewActivitySummary)).toEqual([
      'Used docs/search', 'Used multi-agent/spawn', 'Read the preview', 'Checked the design', 'Searched *.test.ts in src',
      'Read https://agentclientprotocol.com/protocol/v1/tool-calls', 'Shortened its memory', 'Used code-reviewer'
    ]);
    expect(projection.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ category: 'mcp', label: 'MCP', detail: 'docs/search' }),
        expect.objectContaining({ category: 'mcp', label: 'Read', detail: 'the preview' }),
        expect.objectContaining({ category: 'mcp', label: 'Checked', detail: 'the design' }),
        expect.objectContaining({ category: 'search', label: 'Search', detail: '*.test.ts in src' }),
        expect.objectContaining({
          category: 'web',
          label: 'Web',
          detail: 'https://agentclientprotocol.com/protocol/v1/tool-calls'
        })
      ])
    );
  });

  it('does not fabricate an actionable request from run status alone', () => {
    const projection = buildRunActivityProjection({
      run: runFixture({ status: 'AWAITING_APPROVAL' }),
      items: [],
      interactions: []
    });

    expect(projection.rows).toEqual([]);
  });

  it('maps permission and question interactions into request rows', () => {
    const run = runFixture({ status: 'AWAITING_USER_INPUT' });
    const projection = buildRunActivityProjection({
      run,
      items: [],
      interactions: [
        interactionFixture({
          id: 'approval',
          type: 'COMMAND_APPROVAL',
          request: { startedAtMs: 1, command: 'npm test' },
          status: 'RESOLVED',
          resolvedAt: '2026-07-07T10:02:00.000Z'
        }),
        interactionFixture({
          id: 'question',
          type: 'USER_INPUT',
          request: {
            questions: [
              {
                id: 'scope',
                header: 'Scope',
                question: 'Which files should be changed?',
                isOther: false,
                isSecret: false
              }
            ]
          },
          status: 'PENDING',
          requestedAt: '2026-07-07T10:03:00.000Z'
        })
      ]
    });

    expect(projection.rows).toMatchObject([
      {
        category: 'permission',
        label: 'Permission',
        detail: 'command approval',
        status: 'completed'
      },
      {
        category: 'question',
        label: 'Question',
        detail: 'Scope',
        status: 'active'
      }
    ]);
    expect(projection.sections.find((section) => section.key === 'requests')?.rows).toHaveLength(2);
  });

  it('excludes stale activity from previous runs', () => {
    const run = runFixture({ id: 'current' });
    const projection = buildRunActivityProjection({
      run,
      items: [
        readItem('old-read', 'src/old.ts', '2026-07-07T10:01:00.000Z', 'old-run'),
        readItem('current-read', 'src/current.ts', '2026-07-07T10:02:00.000Z', 'current')
      ]
    });

    expect(projection.rows).toMatchObject([
      {
        category: 'read',
        label: 'Read',
        detail: 'src/current.ts'
      }
    ]);
    expect(JSON.stringify(projection.rows)).not.toContain('old-read');
  });

  it('shortens Windows repository paths without disguising external paths', () => {
    const run = runFixture();
    const projection = buildRunActivityProjection({
      run,
      groupContext: false,
      items: [
        readItem(
          'repository-read',
          'C:\\Users\\runner\\project\\repo\\README.md',
          '2026-07-07T10:01:00.000Z',
          'run-1',
          'C:\\Users\\runner\\project\\repo'
        ),
        readItem(
          'external-read',
          'D:\\external\\src\\secrets.txt',
          '2026-07-07T10:02:00.000Z',
          'run-1',
          'C:\\Users\\runner\\project\\repo'
        )
      ]
    });

    expect(projection.rows).toMatchObject([
      { category: 'read', detail: 'README.md' },
      { category: 'read', detail: 'D:/external/src/secrets.txt' }
    ]);
  });
});

function readItem(
  id: string,
  path: string,
  at: string,
  runId = 'run-1',
  cwd?: string
): AgentItemRecord {
  return commandItem({
    id,
    runId,
    providerCompletedAt: at,
    payload: {
      command: `sed -n 1,10p ${path}`,
      commandActions: [{ type: 'read', path }],
      ...(cwd ? { cwd } : {})
    }
  });
}

function commandItem(
  overrides: Partial<AgentItemRecord> = {}
): AgentItemRecord {
  return itemFixture({
    type: 'COMMAND_EXECUTION',
    payload: { command: 'npm test', commandActions: [{ type: 'unknown' }] },
    ...overrides
  });
}

function runFixture(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    runtimeId: 'codex',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    worktreeId: 'worktree-1',
    sessionId: 'session-1',
    mode: 'IMPLEMENTATION',
    origin: 'TASK_MONKI',
    status: 'RUNNING',
    recoveryState: 'NONE',
    requestedSettings: {},
    promptArtifactId: 'prompt-1',
    outputArtifactId: 'output-1',
    diagnosticArtifactId: 'diagnostic-1',
    startedAt: '2026-07-07T10:00:00.000Z',
    eventCount: 0,
    ...overrides,
    attachmentSelection: overrides.attachmentSelection ?? []
  };
}

function itemFixture(overrides: Partial<AgentItemRecord> = {}): AgentItemRecord {
  return {
    id: 'item-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    runId: 'run-1',
    sessionId: 'session-1',
    providerItemId: overrides.id ?? 'provider-item-1',
    type: 'AGENT_MESSAGE',
    status: 'COMPLETED',
    payload: { text: 'Progress: Working.' },
    rawMessage: rawMessageFixture(),
    createdAt: '2026-07-07T10:00:00.000Z',
    updatedAt: '2026-07-07T10:00:00.000Z',
    providerCompletedAt: '2026-07-07T10:01:00.000Z',
    ...overrides
  };
}

function interactionFixture(
  overrides: Partial<InteractionRequestRecord> = {}
): InteractionRequestRecord {
  return {
    id: 'interaction-1',
    runtimeId: 'codex',
    serverInstanceId: 'server-1',
    providerRequestId: 'request-1',
    taskId: 'task-1',
    iterationId: 'iteration-1',
    runId: 'run-1',
    sessionId: 'session-1',
    type: 'COMMAND_APPROVAL',
    status: 'PENDING',
    request: { startedAtMs: 1, command: 'npm test' },
    allowedActions: ['ACCEPT', 'DECLINE'],
    policyWarnings: [],
    requestRawMessage: rawMessageFixture(),
    requestedAt: '2026-07-07T10:01:00.000Z',
    ...overrides
  };
}

function rawMessageFixture() {
  return {
    serverInstanceId: 'server-1',
    sequence: 1,
    direction: 'INBOUND' as const,
    recordedAt: '2026-07-07T10:00:00.000Z',
    byteOffset: 0,
    byteLength: 1,
    sha256: 'hash'
  };
}

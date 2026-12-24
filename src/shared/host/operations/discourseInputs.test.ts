import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { carriesCommandId, HOST_OPERATIONS, hostCallAccess, isDiscourseOperation, OPERATION_NAMES } from './index';
import { discourseMentionCatalogResult, RUNNER_AGENT_UNAVAILABLE } from './discourseInputs';

const taskId = randomUUID();

describe('Discourse through a hub', () => {
  it('makes each Discourse operation a call on the runner for whoever reads, never kept, and the page\'s inputs the same on every host', () => {
    const discourse = OPERATION_NAMES.filter(isDiscourseOperation);
    expect(discourse).toHaveLength(21);
    for (const op of discourse) {
      expect(hostCallAccess(HOST_OPERATIONS[op]), op).toBe('readCode');
      expect(carriesCommandId(HOST_OPERATIONS[op]), op).toBe(false);
    }
    // A conversation is read by an object naming it, on This computer as through a hub.
    expect(HOST_OPERATIONS.getDiscourseConversation.parse({ conversationId: 'conversation-1' })).toEqual({ conversationId: 'conversation-1' });
    // What takes nothing takes nothing from a page, or an empty object.
    for (const op of ['getDiscourseMentionCatalog', 'listDiscourseDrafts', 'listDiscourseConversations'] as const) {
      for (const input of [undefined, {}]) expect(() => HOST_OPERATIONS[op].parse(input), op).not.toThrow();
    }
  });

  // The runtimes' accounts and configuration are the operator's, and a runner's words may name its paths.
  it('passes the mention catalog on by name alone, with no path, no runtime\'s state, and fixed words for an agent that cannot answer', () => {
    const at = '2026-11-06T12:00:00.000Z';
    const catalog = {
      agents: [{
        profile: { id: 'builtin.lead', displayName: 'Lead', roleTemplate: 'GENERAL', defaultModelPolicy: 'APP_DEFAULT_OR_PROVIDER_DEFAULT', defaultReasoningPolicy: 'APP_DEFAULT_OR_MODEL_DEFAULT', roleContractVersion: 4, revision: 1 },
        availability: 'UNAVAILABLE', unavailableReason: RUNNER_AGENT_UNAVAILABLE
      }],
      runtimeCatalog: { runtimes: [], models: [], defaultRuntimeId: 'deterministic', refreshedAt: at },
      tasks: [{ id: taskId, title: 'Round the coupon', repositoryId: randomUUID(), repositoryName: 'coupons', workflowPhase: 'IN_PROGRESS', availability: 'AVAILABLE', archived: false }],
      repositories: [{ id: randomUUID(), displayName: 'coupons', taskCount: 1, availability: 'AVAILABLE', accessMode: 'FILESYSTEM_READ' }],
      refreshedAt: at
    };
    expect(discourseMentionCatalogResult(JSON.parse(JSON.stringify(catalog)))).toEqual(catalog);
    const repository = catalog.repositories[0]!;
    const agent = catalog.agents[0]!;
    const refused: Array<[unknown, string]> = [
      [{ ...catalog, repositories: [{ ...repository, displayPath: '/srv/runner/repos/coupons' }] }, 'never by its path'],
      [{ ...catalog, repositories: [{ ...repository, unavailableReason: '/srv/runner/repos/coupons is missing' }] }, 'unexpected field "unavailableReason"'],
      [{ ...catalog, agents: [{ ...agent, unavailableReason: 'codex is signed in as ops@acme.invalid' }] }, 'unavailableReason must be the runner\'s words'],
      [{ ...catalog, runtimeCatalog: { ...catalog.runtimeCatalog, runtimes: [{ preflight: { accountLabel: 'ops@acme.invalid' } }] } }, 'runtimes must be empty'],
      [{ ...catalog, runtimeCatalog: { ...catalog.runtimeCatalog, models: [{ id: 'm', runtimeId: 'codex', model: 'm', displayName: 'M', hidden: false, supportedReasoningEfforts: [], serviceTiers: [], inputModalities: [], isDefault: true, native: { home: '/home/runner' } }] } }, 'unexpected field "native"'],
      [{ ...catalog, tasks: [{ ...catalog.tasks[0], worktreePath: '/srv/runner/work/1' }] }, 'unexpected field "worktreePath"'],
      [{ ...catalog, tasks: [{ ...catalog.tasks[0], title: 'Two\nlines' }] }, 'title must be one line']
    ];
    for (const [value, problem] of refused) expect(() => discourseMentionCatalogResult(value), problem).toThrow(problem);
  });
});

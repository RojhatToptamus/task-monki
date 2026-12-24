import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { testDirectory } from '../../../testSupport/testDirectory';
import { DISCOURSE_LIMITS } from '../../../shared/discourse';
import type {
  AgentAssignmentSnapshot,
  ContextSnapshotRecord,
  DiscourseAgentJobRecord,
  DiscourseParticipantRecord,
  DiscourseParticipantRevisionRecord,
  DiscourseResponseWaveRecord
} from '../../../shared/discourse';
import { AppDatabase } from './AppDatabase';
import { SqliteDiscourseStore } from './SqliteDiscourseStore';
import { ManagedFileStore } from './ManagedFileStore';
import { SqliteTaskAttachmentStore } from './SqliteTaskAttachmentStore';

describe('SqliteDiscourseStore', () => {
  // Unbounded, a conversation's changes and their receipts would grow without end. Bounded on every
  // write, a wave that reaches the limit could never settle, and startup's recovery could not write
  // its end.
  it('refuses new work near maxEventsPerConversation and still settles the wave already started', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store);
    const trigger = await fixture.store.appendHumanMessage({ conversationId: 'conversation-1', body: 'Plan a response.', clientMessageId: 'trigger-1' });
    const before = await fixture.store.getConversation('conversation-1');
    const assignment = assignmentFromRevision(before.participantRevisions[0]!);
    const wave = answerWave(trigger.id, trigger.contextRevisionId!, assignment);
    await fixture.store.createWave({ conversationId: 'conversation-1', expectedConversationRevision: before.conversation.recordRevision,
      wave, jobs: [answerJob(trigger.id, assignment)], contextSnapshot: contextSnapshot(wave, trigger.ordinal), clientOperationId: wave.clientOperationId });
    await fixture.store.close();
    await fixture.database.close();
    const edited = new DatabaseSync(fixture.databasePath);
    edited.prepare('UPDATE discourse_conversations SET latest_event_sequence = ? WHERE id = ?').run(DISCOURSE_LIMITS.maxEventsPerConversation - 1, 'conversation-1');
    edited.close();
    const database = await AppDatabase.open(fixture.databasePath, { acquireLease: false });
    const store = new SqliteDiscourseStore(database, new ManagedFileStore(path.join(path.dirname(fixture.databasePath), 'files')));
    await store.init();

    // Nothing new starts: a message, a rename.
    await expect(store.appendHumanMessage({ conversationId: 'conversation-1', body: 'One more', clientMessageId: 'message-over' }))
      .rejects.toThrow('records at most 100,000 changes');
    await expect(store.renameConversation({ conversationId: 'conversation-1', title: 'Renamed',
      expectedRevision: (await store.getConversation('conversation-1')).conversation.recordRevision, clientOperationId: 'rename-over' }))
      .rejects.toThrow('records at most');
    // What was started still ends, past the limit, and a read mark is kept.
    const stored = (await store.getConversation('conversation-1')).waves[0]!;
    await expect(store.updateWave({ conversationId: 'conversation-1', wave: { ...stored, recordRevision: stored.recordRevision + 1 },
      expectedRevision: stored.recordRevision, clientOperationId: 'wave-past-limit' })).resolves.toMatchObject({ id: wave.id });
    await expect(store.setConversationReadOrdinal({ conversationId: 'conversation-1', readOrdinal: trigger.ordinal,
      expectedRevision: (await store.getConversation('conversation-1')).conversation.recordRevision, clientOperationId: 'read-past-limit' }))
      .resolves.toMatchObject({ readOrdinal: trigger.ordinal });
    expect((await store.getConversation('conversation-1')).conversation.title).not.toBe('Renamed');
    await store.close();
    await database.close();
  });

  it('adopts message files atomically, survives restart, and deletes only the requested conversation files', async () => {
    const fixture = await createFixture();
    const managed = new ManagedFileStore(path.join(path.dirname(fixture.databasePath), 'files'));
    const uploads = new SqliteTaskAttachmentStore(fixture.database, managed);
    const conversation = await createConversation(fixture.store);
    const other = await createConversation(fixture.store, 'other-conversation', 'create-other');
    const stage = async (text: string) => {
      const draft = await uploads.createDraft();
      const file = await uploads.stageBytes({ draftId: draft.id, displayName: 'notes.txt', bytes: Buffer.from(text) });
      return { draft, file };
    };
    const selected = await stage('selected bytes');
    const unrelated = await stage('unrelated bytes');
    const request = { conversationId: conversation.id, body: 'Read this file.', clientMessageId: 'with-file', attachmentDraftId: selected.draft.id };
    await expect(fixture.store.appendHumanMessage({ ...request, sourceMessageIds: ['missing-message'] })).rejects.toThrow();
    expect((await uploads.listDraft(selected.draft.id)).attachments).toHaveLength(1);
    const message = await fixture.store.appendHumanMessage(request);
    expect(message.attachments?.map((file) => file.id)).toEqual([selected.file.id]);
    await expect(fixture.store.appendHumanMessage(request)).resolves.toEqual(message);
    await fixture.store.appendHumanMessage({ conversationId: other.id, body: 'Keep this.', clientMessageId: 'other-file', attachmentDraftId: unrelated.draft.id });
    await uploads.reconcile([]);
    await fixture.store.close();
    await fixture.database.close();
    const database = await AppDatabase.open(fixture.databasePath, { acquireLease: false });
    const reopened = new SqliteDiscourseStore(database, managed);
    await reopened.init();
    expect(new TextDecoder().decode((await reopened.readAttachment(conversation.id, selected.file.id)).bytes)).toBe('selected bytes');
    await expect(reopened.readAttachment(other.id, selected.file.id)).rejects.toThrow();
    const [delivered] = await reopened.verifyAttachments(conversation.id, [selected.file.id]);
    const reopenedUploads = new SqliteTaskAttachmentStore(database, managed);
    const unfinished = await reopenedUploads.createDraft();
    await reopenedUploads.stageBytes({ draftId: unfinished.id, displayName: 'unfinished.txt', bytes: Buffer.from('unsent bytes') });
    const [unsentFile] = await reopenedUploads.verifyDraft(unfinished.id);
    await reopened.saveDraft({ conversationId: conversation.id, body: 'Not sent yet.', policy: 'NONE', tokens: [], attachmentDraftId: unfinished.id });
    const keptDraft = await reopenedUploads.createDraft();
    await reopenedUploads.stageBytes({ draftId: keptDraft.id, displayName: 'keep.txt', bytes: Buffer.from('keep this draft') });
    const kept = await reopened.saveDraft({ conversationId: other.id, body: 'Keep this draft.', policy: 'NONE', tokens: [], attachmentDraftId: keptDraft.id });
    const current = await reopened.getConversation(conversation.id);
    await reopened.deleteConversation({ conversationId: conversation.id, expectedRevision: current.conversation.recordRevision, clientOperationId: 'delete-with-files' });
    await expect(fs.stat(delivered!.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(reopenedUploads.listDraft(unfinished.id)).rejects.toMatchObject({ code: 'ATTACHMENT_DRAFT_NOT_FOUND' });
    await expect(fs.stat(unsentFile!.absolutePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await reopenedUploads.listDraft(keptDraft.id)).attachments).toHaveLength(1);
    const shared = await reopened.saveDraft({ body: 'Same selected files.', policy: 'NONE', tokens: [], attachmentDraftId: keptDraft.id });
    await expect(reopened.deleteDraft({ draftId: kept.id, expectedRevision: kept.recordRevision + 1 })).rejects.toThrow('changed');
    await reopened.deleteDraft({ draftId: kept.id, expectedRevision: kept.recordRevision });
    expect((await reopenedUploads.listDraft(keptDraft.id)).attachments).toHaveLength(1);
    await reopened.deleteDraft({ draftId: shared.id, expectedRevision: shared.recordRevision });
    await expect(reopenedUploads.listDraft(keptDraft.id)).rejects.toMatchObject({ code: 'ATTACHMENT_DRAFT_NOT_FOUND' });
    await reopenedUploads.close();
    expect(new TextDecoder().decode((await reopened.readAttachment(other.id, unrelated.file.id)).bytes)).toBe('unrelated bytes');
    await reopened.close();
    await database.close();
  });
  it('reopens normalized conversation, message, and draft records', async () => {
    const fixture = await createFixture();
    const conversation = await createConversation(fixture.store);
    const message = await fixture.store.appendHumanMessage({
      conversationId: conversation.id,
      body: 'Keep this durable.',
      context: [{
        entityKind: 'TASK',
        entityId: 'task-1',
        labelSnapshot: 'Task One',
        availability: 'AVAILABLE'
      }],
      clientMessageId: 'message-1'
    });
    const draft = await fixture.store.saveDraft({
      conversationId: conversation.id,
      body: 'Continue later',
      policy: 'CHAT',
      tokens: []
    });
    await fixture.store.close();
    await fixture.database.close();

    const reopenedDatabase = await AppDatabase.open(fixture.databasePath, { acquireLease: false });
    const reopened = new SqliteDiscourseStore(reopenedDatabase, new ManagedFileStore(path.join(path.dirname(fixture.databasePath), 'files')));
    await reopened.init();

    await expect(reopened.getConversation(conversation.id)).resolves.toMatchObject({
      conversation: { id: conversation.id, latestOrdinal: 1 },
      participants: [{ id: 'participant-conversation-1' }],
      contextLinks: [{ entityId: 'task-1', createdByMessageId: message.id }],
      drafts: []
    });
    await expect(reopened.listMessages({ conversationId: conversation.id })).resolves.toEqual({
      messages: [message]
    });
    await expect(reopened.listDrafts()).resolves.toEqual([draft]);
    await reopened.close();
    await reopenedDatabase.close();
  });

  it('serializes concurrent appends and scopes idempotency receipts to their owner', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store, 'conversation-1', 'create-1');
    await createConversation(fixture.store, 'conversation-2', 'create-2');

    const [first, second] = await Promise.all([
      fixture.store.appendHumanMessage({
        conversationId: 'conversation-1',
        body: 'First',
        clientMessageId: 'message-1'
      }),
      fixture.store.appendHumanMessage({
        conversationId: 'conversation-1',
        body: 'Second',
        clientMessageId: 'message-2'
      })
    ]);
    expect(new Set([first.ordinal, second.ordinal])).toEqual(new Set([1, 2]));
    await expect(fixture.store.appendHumanMessage({
      conversationId: 'conversation-1',
      body: 'First',
      clientMessageId: 'message-1'
    })).resolves.toEqual(first);
    await expect(fixture.store.appendHumanMessage({
      conversationId: 'conversation-1',
      body: 'Changed',
      clientMessageId: 'message-1'
    })).rejects.toThrow('REQUEST_CONFLICT');

    const otherOwner = await fixture.store.appendHumanMessage({
      conversationId: 'conversation-2',
      body: 'Owner two',
      clientMessageId: 'message-1'
    });
    expect(otherOwner.conversationId).toBe('conversation-2');
    await fixture.store.close();
    await fixture.database.close();
  });

  it('loads only the selected conversation page', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store, 'conversation-1', 'create-1');
    await createConversation(fixture.store, 'conversation-2', 'create-2');
    await createConversation(fixture.store, 'conversation-3', 'create-3');
    await fixture.database.write((transaction) => {
      transaction.run(
        `UPDATE discourse_conversations SET title = 'Tampered' WHERE id = ?`,
        ['conversation-1']
      );
    });

    const first = await fixture.store.listConversations({ limit: 1 });
    expect(first.conversations.map(({ id }) => id)).toEqual(['conversation-3']);
    expect(first.nextCursor).toBeDefined();
    const second = await fixture.store.listConversations({
      limit: 1,
      cursor: first.nextCursor
    });
    expect(second.conversations.map(({ id }) => id)).toEqual(['conversation-2']);
    expect(second.nextCursor).toBeDefined();
    await expect(fixture.store.listConversations({
      limit: 1,
      cursor: second.nextCursor
    })).rejects.toThrow('Stored discourse aggregate is invalid');
    await fixture.store.close();
    await fixture.database.close();
  });

  it('joins an outer write and rolls records and receipts back together', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store);

    await expect(fixture.database.write(async () => {
      await fixture.store.appendHumanMessage({
        conversationId: 'conversation-1',
        body: 'Must roll back',
        clientMessageId: 'rollback-message'
      });
      throw new Error('outer failure');
    })).rejects.toThrow('outer failure');

    await expect(fixture.store.getMessageByClientId({
      conversationId: 'conversation-1',
      clientMessageId: 'rollback-message'
    })).resolves.toBeUndefined();
    await expect(fixture.store.getConversation('conversation-1')).resolves.toMatchObject({
      conversation: { latestOrdinal: 0, recordRevision: 1 },
      latestEventSequence: 1
    });
    const retry = await fixture.store.appendHumanMessage({
      conversationId: 'conversation-1',
      body: 'Must roll back',
      clientMessageId: 'rollback-message'
    });
    expect(retry.ordinal).toBe(1);
    await fixture.store.close();
    await fixture.database.close();
  });

  it('persists wave, context snapshot, and job records as one aggregate update', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store);
    const trigger = await fixture.store.appendHumanMessage({
      conversationId: 'conversation-1',
      body: 'Plan a response.',
      clientMessageId: 'trigger-1'
    });
    const before = await fixture.store.getConversation('conversation-1');
    const assignment = assignmentFromRevision(before.participantRevisions[0]!);
    const wave = answerWave(trigger.id, trigger.contextRevisionId!, assignment);
    const job = answerJob(trigger.id, assignment);
    const snapshot = contextSnapshot(wave, trigger.ordinal);

    const planned = await fixture.store.createWave({
      conversationId: 'conversation-1',
      expectedConversationRevision: before.conversation.recordRevision,
      wave,
      jobs: [job],
      contextSnapshot: snapshot,
      clientOperationId: wave.clientOperationId
    });
    expect(planned).toEqual({ wave, jobs: [job] });
    await expect(fixture.store.createWave({
      conversationId: 'conversation-1',
      expectedConversationRevision: before.conversation.recordRevision,
      wave,
      jobs: [job],
      contextSnapshot: snapshot,
      clientOperationId: wave.clientOperationId
    })).resolves.toEqual(planned);
    await expect(fixture.store.getConversation('conversation-1')).resolves.toMatchObject({
      contextSnapshots: [{ id: snapshot.id }],
      waves: [{ id: wave.id }],
      jobs: [{ id: job.id }]
    });
    await fixture.store.close();
    await fixture.database.close();
  });

  it('preserves participant and job insertion order across restart', async () => {
    const fixture = await createFixture();
    const first = participantSeed('conversation-1');
    first.participant.id = 'participant-z';
    first.participant.currentRevisionId = 'revision-z';
    first.revision.id = 'revision-z';
    first.revision.stableParticipantId = first.participant.id;
    const second = structuredClone(first);
    second.participant.id = 'participant-a';
    second.participant.agentProfileId = 'builtin.skeptic';
    second.participant.currentRevisionId = 'revision-a';
    second.revision.id = 'revision-a';
    second.revision.stableParticipantId = second.participant.id;
    second.revision.agentProfileId = second.participant.agentProfileId;
    second.revision.displayNameSnapshot = 'Skeptic';
    second.revision.configuredRole = 'GENERAL';

    await fixture.store.createConversation({
      id: 'conversation-1',
      title: 'Ordered conversation',
      defaultPolicy: 'CHAT',
      participants: [first.participant, second.participant],
      participantRevisions: [first.revision, second.revision],
      requestFingerprint: 'f'.repeat(64),
      clientOperationId: 'create-ordered'
    });
    const trigger = await fixture.store.appendHumanMessage({
      conversationId: 'conversation-1',
      body: 'Answer in configured order.',
      clientMessageId: 'ordered-message'
    });
    const aggregate = await fixture.store.getConversation('conversation-1');
    const assignments = aggregate.participants.map((participant) =>
      assignmentFromRevision(
        aggregate.participantRevisions.find(
          (revision) => revision.id === participant.currentRevisionId
        )!
      )
    );
    assignments[1]!.assignmentRole = 'REVIEWER';
    const wave = answerWave(trigger.id, trigger.contextRevisionId!, assignments[0]!);
    wave.assignments = assignments;
    const firstJob = answerJob(trigger.id, assignments[1]!);
    firstJob.id = 'job-z';
    const secondJob = answerJob(trigger.id, assignments[0]!);
    secondJob.id = 'job-a';
    secondJob.phase = 2;
    secondJob.attemptId = 'attempt-2';
    secondJob.generationKey = 'generation-2';
    await fixture.store.createWave({
      conversationId: 'conversation-1',
      expectedConversationRevision: aggregate.conversation.recordRevision,
      wave,
      jobs: [firstJob, secondJob],
      contextSnapshot: contextSnapshot(wave, trigger.ordinal),
      clientOperationId: wave.clientOperationId
    });
    await fixture.store.close();
    await fixture.database.close();

    const reopenedDatabase = await AppDatabase.open(fixture.databasePath, {
      acquireLease: false
    });
    const reopened = new SqliteDiscourseStore(reopenedDatabase, new ManagedFileStore(path.join(path.dirname(fixture.databasePath), 'files')));
    await reopened.init();
    const durable = await reopened.getConversation('conversation-1');
    expect(durable.participants.map(({ id }) => id)).toEqual([
      'participant-z',
      'participant-a'
    ]);
    expect(durable.jobs.map(({ id }) => id)).toEqual(['job-z', 'job-a']);
    await reopened.close();
    await reopenedDatabase.close();
  });

  it('fails closed when a durable aggregate ordinal is not contiguous', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store);
    await fixture.database.write((transaction) => {
      transaction.run(
        'UPDATE discourse_participants SET aggregate_ordinal = 1 WHERE conversation_id = ?',
        ['conversation-1']
      );
    });

    await expect(fixture.store.getConversation('conversation-1')).rejects.toThrow(
      'participant aggregate ordinal is not contiguous'
    );
    await fixture.store.close();
    await fixture.database.close();
  });

  it('rejects a filtered conversation index mismatch while reopening the full inventory', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store);
    await fixture.database.write((transaction) => {
      transaction.run(
        `UPDATE discourse_conversations SET status = 'ARCHIVED' WHERE id = ?`,
        ['conversation-1']
      );
    });
    await fixture.store.close();
    await fixture.database.close();

    const reopenedDatabase = await AppDatabase.open(fixture.databasePath, {
      acquireLease: false
    });
    const reopened = new SqliteDiscourseStore(reopenedDatabase, new ManagedFileStore(path.join(path.dirname(fixture.databasePath), 'files')));
    await expect(reopened.init()).rejects.toThrow('Stored discourse aggregate is invalid');
    await reopened.close();
    await reopenedDatabase.close();
  });

  it('rejects a child index mismatch while reopening the full inventory', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store);
    await fixture.database.write((transaction) => {
      transaction.run(
        `UPDATE discourse_participants SET agent_profile_id = 'builtin.skeptic'
          WHERE conversation_id = ?`,
        ['conversation-1']
      );
    });
    await fixture.store.close();
    await fixture.database.close();

    const reopenedDatabase = await AppDatabase.open(fixture.databasePath, {
      acquireLease: false
    });
    const reopened = new SqliteDiscourseStore(reopenedDatabase, new ManagedFileStore(path.join(path.dirname(fixture.databasePath), 'files')));
    await expect(reopened.init()).rejects.toThrow(/participant column agentProfileId/);
    await reopened.close();
    await reopenedDatabase.close();
  });

  it('rejects participant rows whose durable order disagrees with the conversation roster', async () => {
    const fixture = await createFixture();
    const first = participantSeed('conversation-1');
    const second = structuredClone(first);
    second.participant.id = 'participant-second';
    second.participant.agentProfileId = 'builtin.skeptic';
    second.participant.currentRevisionId = 'revision-second';
    second.revision.id = 'revision-second';
    second.revision.stableParticipantId = second.participant.id;
    second.revision.agentProfileId = second.participant.agentProfileId;
    second.revision.displayNameSnapshot = 'Skeptic';
    second.revision.configuredRole = 'GENERAL';
    await fixture.store.createConversation({
      id: 'conversation-1',
      title: 'Ordered conversation',
      defaultPolicy: 'CHAT',
      participants: [first.participant, second.participant],
      participantRevisions: [first.revision, second.revision],
      requestFingerprint: 'f'.repeat(64),
      clientOperationId: 'create-ordered-tamper'
    });
    await fixture.database.write((transaction) => {
      transaction.run(
        'UPDATE discourse_participants SET aggregate_ordinal = 2 WHERE id = ?',
        [first.participant.id]
      );
      transaction.run(
        'UPDATE discourse_participants SET aggregate_ordinal = 0 WHERE id = ?',
        [second.participant.id]
      );
      transaction.run(
        'UPDATE discourse_participants SET aggregate_ordinal = 1 WHERE id = ?',
        [first.participant.id]
      );
    });
    await fixture.store.close();
    await fixture.database.close();

    const reopenedDatabase = await AppDatabase.open(fixture.databasePath, {
      acquireLease: false
    });
    const reopened = new SqliteDiscourseStore(reopenedDatabase, new ManagedFileStore(path.join(path.dirname(fixture.databasePath), 'files')));
    await expect(reopened.init()).rejects.toThrow('conversation participant roster is inconsistent');
    await reopened.close();
    await reopenedDatabase.close();
  });

  it('rejects semantic payload corruption instead of silently repairing it', async () => {
    const fixture = await createFixture();
    await createConversation(fixture.store);
    await fixture.database.write((transaction) => {
      transaction.run(
        `UPDATE discourse_conversations
            SET payload_json = json_set(payload_json, '$.title', 'Tampered')
          WHERE id = ?`,
        ['conversation-1']
      );
    });

    await expect(fixture.store.getConversation('conversation-1')).rejects.toThrow(
      'Stored discourse aggregate is invalid'
    );
    await fixture.store.close();
    await fixture.database.close();
  });

  it('publishes a durable tombstone and cascades owned records atomically', async () => {
    const fixture = await createFixture();
    const conversation = await createConversation(fixture.store);
    await fixture.store.appendHumanMessage({
      conversationId: conversation.id,
      body: 'Delete with the owner.',
      clientMessageId: 'message-before-delete'
    });
    const current = await fixture.store.getConversation(conversation.id);
    const request = {
      conversationId: conversation.id,
      expectedRevision: current.conversation.recordRevision,
      clientOperationId: 'delete-1'
    };

    const tombstone = await fixture.store.deleteConversation(request);
    await expect(fixture.store.deleteConversation(request)).resolves.toEqual(tombstone);
    await expect(fixture.store.getConversation(conversation.id)).rejects.toThrow(
      'was deleted'
    );
    await expect(fixture.store.getConversationTombstone(conversation.id)).resolves.toEqual(
      tombstone
    );
    await expect(fixture.store.findCreatedConversation({
      clientOperationId: 'create-1',
      requestFingerprint: 'f'.repeat(64)
    })).resolves.toBeUndefined();
    await expect(fixture.database.read((reader) => reader.get<{ count: number }>(
      'SELECT count(*) AS count FROM discourse_messages WHERE conversation_id = ?',
      [conversation.id]
    )?.count)).resolves.toBe(0);
    await fixture.store.close();
    await fixture.database.close();
  });
});

async function createFixture(): Promise<{
  databasePath: string;
  database: AppDatabase;
  store: SqliteDiscourseStore;
}> {
  const root = await testDirectory('task-monki-sqlite-discourse-');
  const databasePath = path.join(root, 'task-monki.sqlite');
  const database = await AppDatabase.open(databasePath, { acquireLease: false });
  let tick = 0;
  const store = new SqliteDiscourseStore(database, new ManagedFileStore(path.join(root, 'files')), {
    now: () => new Date(Date.UTC(2026, 6, 13, 0, 0, tick++)).toISOString()
  });
  await store.init();
  return { databasePath, database, store };
}

async function createConversation(
  store: SqliteDiscourseStore,
  conversationId = 'conversation-1',
  operationId = 'create-1',
  ownerPersonId?: string
) {
  const seed = participantSeed(conversationId);
  return store.createConversation({
    ...(ownerPersonId ? { ownerPersonId } : {}),
    id: conversationId,
    title: 'Architecture review',
    defaultPolicy: 'CHAT',
    participants: [seed.participant],
    participantRevisions: [seed.revision],
    requestFingerprint: 'f'.repeat(64),
    clientOperationId: operationId
  });
}

function participantSeed(conversationId: string): {
  participant: DiscourseParticipantRecord;
  revision: DiscourseParticipantRevisionRecord;
} {
  return {
    participant: {
      id: `participant-${conversationId}`,
      conversationId,
      agentProfileId: 'builtin.lead',
      currentRevisionId: `participant-revision-${conversationId}`,
      enabled: true,
      recordRevision: 1,
      createdAt: '2026-07-13T00:00:00.000Z'
    },
    revision: {
      id: `participant-revision-${conversationId}`,
      conversationId,
      stableParticipantId: `participant-${conversationId}`,
      agentProfileId: 'builtin.lead',
      profileRevision: 1,
      displayNameSnapshot: 'Lead',
      runtimeId: 'codex',
      model: 'gpt-test',
      modelProvider: 'openai',
      configuredRole: 'GENERAL',
      roleContractVersion: 1,
      roleContractHash: 'a'.repeat(64),
      revision: 1,
      createdAt: '2026-07-13T00:00:00.000Z'
    }
  };
}

function assignmentFromRevision(
  revision: DiscourseParticipantRevisionRecord
): AgentAssignmentSnapshot {
  return {
    stableParticipantId: revision.stableParticipantId,
    participantRevisionId: revision.id,
    agentProfileId: revision.agentProfileId,
    profileRevision: revision.profileRevision,
    displayNameSnapshot: revision.displayNameSnapshot,
    runtimeId: revision.runtimeId,
    model: revision.model,
    ...(revision.modelProvider ? { modelProvider: revision.modelProvider } : {}),
    configuredRole: revision.configuredRole,
    roleContractVersion: revision.roleContractVersion,
    roleContractHash: revision.roleContractHash,
    assignmentRole: 'PRIMARY'
  };
}

function answerWave(
  triggerMessageId: string,
  contextRevisionId: string,
  assignment: AgentAssignmentSnapshot
): DiscourseResponseWaveRecord {
  return {
    id: 'wave-1',
    conversationId: 'conversation-1',
    triggerMessageId,
    assignments: [assignment],
    sourceMessageIds: [triggerMessageId],
    plannedContextRevisionId: contextRevisionId,
    contextSnapshotId: 'context-snapshot-1',
    attempt: 1,
    recordRevision: 1,
    status: 'PLANNED',
    phase: 'ANSWER',
    clientOperationId: 'wave-plan-1',
    requestFingerprint: 'b'.repeat(64),
    dispatchGate: {
      status: 'READY',
      previewFingerprint: 'preview-1',
      confirmedAtRevision: 1
    },
    createdAt: '2026-07-13T00:01:00.000Z'
  };
}

function answerJob(
  triggerMessageId: string,
  assignment: AgentAssignmentSnapshot
): DiscourseAgentJobRecord {
  return {
    id: 'job-1',
    conversationId: 'conversation-1',
    waveId: 'wave-1',
    assignment,
    phase: 1,
    targetMessageIds: [],
    visibleMessageIds: [triggerMessageId],
    contextSnapshotId: 'context-snapshot-1',
    attemptId: 'attempt-1',
    generationKey: 'generation-1',
    recordRevision: 1,
    status: 'QUEUED',
    delivery: 'NOT_SENT',
    createdAt: '2026-07-13T00:01:00.000Z'
  };
}

function contextSnapshot(
  wave: DiscourseResponseWaveRecord,
  triggerOrdinal: number
): ContextSnapshotRecord {
  return {
    id: wave.contextSnapshotId!,
    conversationId: wave.conversationId,
    waveId: wave.id,
    contextRevisionId: wave.plannedContextRevisionId,
    recordRevision: 1,
    status: 'READY',
    sources: [],
    transcriptOrdinals: [triggerOrdinal],
    attachmentIds: [],
    budget: {
      inputBytes: 128,
      estimatedInputTokens: 32,
      reservedOutputTokens: 16_000,
      sourceCount: 0
    },
    exclusions: [],
    contextSchemaVersion: 1,
    promptPolicyVersion: 1,
    createdAt: '2026-07-13T00:01:00.000Z',
    resolvedAt: '2026-07-13T00:01:00.000Z'
  };
}

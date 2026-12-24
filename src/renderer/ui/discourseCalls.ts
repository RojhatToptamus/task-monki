import type { RendererOperations } from '../../shared/host/operations';
import { DISCOURSE_OPERATIONS } from '../../shared/host/operations/discourse';
import { HostRequestError } from '../api/hostTransports';
import { discourseRefusal } from '../model/discourseHosts';

const DISCOURSE_OPERATION_NAMES = Object.keys(DISCOURSE_OPERATIONS) as (keyof typeof DISCOURSE_OPERATIONS)[];

/**
 * A host's operations with each Discourse refusal naming the operation it refused: a call on a
 * runner through its hub is answered by its call, whose refusal carries only its code.
 */
export function namedDiscourseRefusals(ops: RendererOperations): RendererOperations {
  const named = Object.fromEntries(DISCOURSE_OPERATION_NAMES.map((op) => [op, (input?: unknown) =>
    (ops[op] as (input?: unknown) => Promise<unknown>)(input).catch((caught: unknown) => {
      throw caught instanceof HostRequestError && !caught.op
        ? new HostRequestError(caught.message, caught.code, caught.retryable, caught.status, op)
        : caught;
    })]));
  return { ...ops, ...named } as RendererOperations;
}

/** A runner's refusal of a Discourse operation in that operation's words, by its code; undefined for anything else. */
export function discourseRefusalWords(caught: unknown): string | undefined {
  return caught instanceof HostRequestError && caught.op ? discourseRefusal(caught.code, caught.op) : undefined;
}

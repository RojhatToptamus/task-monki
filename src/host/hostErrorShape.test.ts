import { describe, expect, it } from 'vitest';
import { RemoteWorkError } from '../core/remote/RemoteWorkError';
import { PreviewFailure } from '../core/preview/PreviewFailure';
import { UserFacingError } from '../shared/userFacingError';
import { HostError, hostErrorShape } from '../shared/host/errors';

describe('a failed call at the host\'s edge', () => {
  it('passes on what was written for the person, by the error\'s type, with what stands behind it', () => {
    expect(hostErrorShape(new UserFacingError('The push failed.', { detail: 'remote: denied' })))
      .toEqual({ code: 'FAILED', message: 'The push failed.', retryable: false, detail: 'remote: denied' });
    for (const error of [new RemoteWorkError('SIGNED_OUT', 'Wait.'), new PreviewFailure({ code: 'BUSY', message: 'Wait.' })]) {
      expect(hostErrorShape(error)).toEqual({ code: 'FAILED', message: 'Wait.', retryable: false });
    }
    expect(hostErrorShape(new HostError('BUSY', 'Wait.', true))).toEqual({ code: 'BUSY', message: 'Wait.', retryable: true });
  });

  it('keeps every other error\'s words, and a refusal of the call itself, as the detail', () => {
    // The same sentence, not written for a person: only the type decides.
    const { message, detail } = hostErrorShape(new Error('Wait.'));
    expect(message).not.toContain('Wait.');
    expect(detail).toBe('Wait.');
    expect(hostErrorShape(new HostError('INVALID', 'Invalid input: taskId.'))).toMatchObject({ code: 'INVALID', message, detail: 'Invalid input: taskId.' });
    expect(hostErrorShape('gone')).toMatchObject({ message, detail: 'gone' });
  });
});

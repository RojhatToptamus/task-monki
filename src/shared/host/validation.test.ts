import { describe, expect, it } from 'vitest';
import { HostError } from './errors';
import { IDENTITY_KEYS, refuseIdentityFields } from './validation';

describe('host input validation', () => {
  it('refuses an identity claimed among a request\'s own fields, and passes the same keys inside them as data', () => {
    for (const key of IDENTITY_KEYS) {
      expect(() => refuseIdentityFields({ [key]: 'someone' })).toThrow(HostError);
      expect(() => refuseIdentityFields({ reviewRequest: { items: [{ [key]: 'someone' }] } })).not.toThrow();
    }
    for (const key of ['actorId', 'authorName', 'by', 'owner', 'personName', 'host']) {
      expect(() => refuseIdentityFields({ [key]: 'x' })).not.toThrow();
    }
  });
});

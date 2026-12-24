import { expect, it } from 'vitest';
import { compareAgentVersions } from './agentVersion';

it('orders versions by their numbers, a prerelease before its release', () => {
  expect(compareAgentVersions('0.180.1', '0.180.0')).toBe(1);
  expect(compareAgentVersions('0.99.0', '0.180.0')).toBe(-1);
  expect(compareAgentVersions('0.180.0+build.1', '0.180.0')).toBe(0);
  expect(compareAgentVersions('0.180.0-alpha.5', '0.180.0')).toBe(-1);
  expect(() => compareAgentVersions('0.180.x', '0.180.0')).toThrow('is not a version');
});

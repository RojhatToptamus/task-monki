import type { PreviewDescription } from 'previewhost';
import { expect, it } from 'vitest';
import { PREVIEW_RUN_LIMITS, previewRunCard } from './previewRun';

const run = (services: object, secrets: object[] = []) => ({ spec: { name: 'shop', type: 'environment', primary: 'web', services }, secrets, prerequisites: [] }) as unknown as PreviewDescription;
const web = { type: 'command', cwd: '/work/shop', command: ['node', 'server.js'], readyPath: '/' };

it('puts everything that a preview runs, reads and reaches on the card for its start', () => {
  const card = previewRunCard(run({
    install: { type: 'job', cwd: '/work/shop', command: ['npm', 'ci'] }, api: { ...web, cwd: '/work/api', ready: { type: 'command', command: ['sh', 'check it.sh'] } }, web: { ...web, dependsOn: ['install'] }
  }, [{ id: 'shop/key', bindings: [{ key: 'API_KEY', service: 'web' }] }]), '/work/shop');
  expect(card).toEqual([
    { name: 'install', words: 'npm ci', code: true, facts: ['at every start'] }, { name: 'api', words: 'node server.js', code: true, facts: ['in api, outside of the project', 'ready once the start page answers'] },
    { name: 'web', words: 'node server.js', code: true, facts: ['after install', 'ready once the start page answers'] }, { name: 'api readiness', words: 'sh "check it.sh"', code: true, facts: [] },
    { name: 'External folder', words: '/work/api', code: true, facts: [] }, { name: 'Secret', words: 'shop/key', code: true, facts: ['API_KEY in web'] }
  ]);
});

it('gives no card for a run that does not fit on one whole, so nobody says yes to a part of it', () => {
  expect(previewRunCard(run({ web: { ...web, command: ['sh', '-c', 'x'.repeat(PREVIEW_RUN_LIMITS.words)] } }), '/work/shop')).toBeUndefined();
  expect(previewRunCard(run(Object.fromEntries(Array.from({ length: PREVIEW_RUN_LIMITS.parts + 1 }, (_, index) => [`job-${index}`, web]))), '/work/shop')).toBeUndefined();
});

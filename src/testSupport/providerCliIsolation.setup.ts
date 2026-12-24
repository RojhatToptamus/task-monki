import fs from 'node:fs';
import { afterAll, afterEach, inject } from 'vitest';
import { createIsolatedHome, failOnDefaultCodexDiscovery } from './providerCliIsolation';

// Tests use fake provider CLIs only, so no test sees the machine's: not on
// PATH, not under HOME, and not through Task Monki's executable overrides.
const providerFreePath = inject('providerFreePath');
if (providerFreePath === undefined) {
  throw new Error('providerCliIsolation.setup.ts needs providerCliIsolation.globalSetup.ts.');
}
process.env.PATH = providerFreePath;
for (const key of inject('providerExecutableEnvironmentKeys')) delete process.env[key];

// Windows takes the home directory from USERPROFILE, which is left alone.
if (process.platform !== 'win32') {
  const home = createIsolatedHome();
  process.env.HOME = home.directory;
  afterEach(() => failOnDefaultCodexDiscovery(home));
  afterAll(() => {
    try {
      failOnDefaultCodexDiscovery(home);
    } finally {
      fs.rmSync(home.directory, { recursive: true, force: true });
    }
  });
}

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkArchitecture,
  collectProductionGraph,
  findCycles,
  findUnreachedCore,
  validateBoundaries
} from './check-architecture.mjs';

const roots = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true })));
});

describe('architecture dependency checks', () => {
  it('accepts dependencies that point toward shared contracts', async () => {
    const root = await fixture({
      'src/shared/contracts.ts': 'export interface Value { id: string }\n',
      'src/core/service.ts': "import type { Value } from '../shared/contracts';\nexport type Result = Value;\n",
      'src/renderer/model/view.ts': "import type { Value } from '../../shared/contracts';\nexport type View = Value;\n"
    });

    await expect(checkArchitecture(root)).resolves.toMatchObject({
      boundaryViolations: [],
      cycles: []
    });
  });

  it('rejects reversed layer dependencies and production test-support imports', async () => {
    const root = await fixture({
      'src/core/service.ts': 'export const service = true;\n',
      'src/shared/contracts.ts': "export { service } from '../core/service';\n",
      'src/renderer/ui/widget.ts': "import { fake } from '../../testSupport/fake';\nexport { fake };\n",
      'src/testSupport/fake.ts': 'export const fake = true;\n'
    });
    const graph = await collectProductionGraph(root);

    expect(validateBoundaries(root, graph)).toEqual([
      expect.objectContaining({
        source: 'src/renderer/ui/widget.ts',
        dependency: 'src/testSupport/fake.ts'
      }),
      expect.objectContaining({
        source: 'src/shared/contracts.ts',
        dependency: 'src/core/service.ts'
      })
    ]);
  });

  it('reports file-level cycles while ignoring test-only cycles', async () => {
    const root = await fixture({
      'src/core/first.ts': "export { second } from './second';\nexport const first = true;\n",
      'src/core/second.ts': "export { first } from './first';\nexport const second = true;\n",
      'src/core/ignored.test.ts': "import './ignored-helper.test';\n",
      'src/core/ignored-helper.test.ts': "import './ignored.test';\n"
    });
    const graph = await collectProductionGraph(root);

    expect(findCycles(root, graph)).toEqual([
      ['src/core/first.ts', 'src/core/second.ts']
    ]);
  });

  it('names a core file the app never reaches, and follows re-exports and programs started by path', async () => {
    const root = await fixture({
      'src/electron/main.ts': 'export const main = true;\n',
      'src/electron/preload.ts': 'export const preload = true;\n',
      'src/host/desktop/main.ts': "import { service } from '../../core/app/service';\nexport const host = service;\n",
      'src/host/server/main.ts': 'export {};\n',
      'src/host/server/relay.ts': 'export {};\n',
      'src/renderer/main.tsx': 'export const window = true;\n',
      'src/core/agent/acp/claude-agent-acp-loader.mjs': 'export {};\n',
      'src/core/agent/clientTools/client-tool-mcp-server.mjs': 'export {};\n',
      'src/core/preview/previewHostMain.ts': "import './started';\n",
      'src/core/preview/started.ts': 'export {};\n',
      'src/core/process/owned-process-launcher.mjs': 'export {};\n',
      'src/core/app/service.ts': "export { used as service } from './used';\n",
      'src/core/app/used.ts': 'export const used = true;\n',
      'src/core/app/forDevelopment.ts': 'export const forDevelopment = true;\n',
      'src/dev/server.ts': "import { forDevelopment } from '../core/app/forDevelopment';\nexport const server = forDevelopment;\n"
    });

    expect(findUnreachedCore(root, await collectProductionGraph(root))).toEqual(['src/core/app/forDevelopment.ts']);
  });

  it('keeps Electron main a shell and the host module free of Electron, with every host composing it', async () => {
    const root = await fixture({
      'src/core/app/service.ts': 'export const service = true;\n',
      'src/host/composeHost.ts': "import { service } from '../core/app/service';\nexport const createHost = service;\n",
      'src/host/desktop/main.ts': "import { app } from 'electron';\nimport { createHost } from '../composeHost';\nexport const entry = [app, createHost];\n",
      'src/dev/server.ts': "import { createHost } from '../host/composeHost';\nexport const server = createHost;\n",
      'src/electron/main.ts': "import { app } from 'electron';\nimport { service } from '../core/app/service';\nimport { createHost } from '../host/composeHost';\nexport const main = [app, service, createHost];\n"
    });

    const result = await checkArchitecture(root);

    expect(result.boundaryViolations).toEqual([
      expect.objectContaining({ source: 'src/electron/main.ts', dependency: 'src/core/app/service.ts' }),
      expect.objectContaining({ source: 'src/electron/main.ts', dependency: 'src/host/composeHost.ts' }),
      expect.objectContaining({
        source: 'src/host/desktop/main.ts',
        dependency: 'electron',
        detail: 'only Electron main and its preload load Electron; the host module and core run without it'
      })
    ]);
  });

  it('lets only the platform objects read the desktop\'s window bridges, by any name', async () => {
    const root = await fixture({
      'src/renderer/api/platform/desktopWindow.ts':
        'export interface DesktopWindow extends Window { taskMonkiDesktop?: unknown; designCanvas?: unknown; taskManagerShell?: unknown }\n',
      'src/renderer/api/platform/desktop.ts':
        'export const desktop = (win) => [win.taskMonkiDesktop, win.designCanvas, win.taskManagerShell];\n',
      'src/renderer/ui/App.tsx': 'export const chrome = window.taskManagerShell?.windowChromePlatform;\nexport const canvas = (platform) => platform.designCanvas;\n',
      // Through an alias, destructured, by name, or from the document's window.
      'src/renderer/ui/Alias.tsx': 'export const port = (win: Window) => win.taskMonkiDesktop;\n',
      'src/renderer/ui/Destructured.tsx': 'const { taskManagerShell } = window;\nexport const shell = taskManagerShell;\n',
      'src/renderer/ui/Named.tsx': "export const canvas = Reflect.get(window, 'designCanvas');\nexport const shell = document.defaultView?.taskManagerShell;\n",
      // A global declaration of a bridge would give every file the bridge's type.
      'src/renderer/global.d.ts': 'interface Window { taskMonkiDesktop?: unknown }\n',
      // The host's diagnostic handle is not a bridge, and main's preload names what it exposes.
      'src/renderer/api/diagnostics.ts': 'export const ops = () => window.taskMonkiHost;\n',
      'src/electron/preload.ts': "export const exposed = ['taskMonkiDesktop', 'designCanvas'];\n"
    });

    const result = await checkArchitecture(root);

    expect(result.boundaryViolations.map(({ source, dependency }) => `${source} ${dependency}`)).toEqual([
      'src/renderer/global.d.ts window.taskMonkiDesktop',
      'src/renderer/ui/Alias.tsx window.taskMonkiDesktop',
      'src/renderer/ui/App.tsx window.taskManagerShell',
      'src/renderer/ui/Destructured.tsx window.taskManagerShell',
      'src/renderer/ui/Named.tsx window.designCanvas',
      'src/renderer/ui/Named.tsx window.taskManagerShell'
    ]);
  });

  // Models import nothing from the renderer's API at all (the layer rule above).
  it('lets only main.tsx and test kits take values from the platform objects, however they are reached', async () => {
    const root = await fixture({
      'src/renderer/api/platform/platform.ts': 'export interface Platform { hub: unknown }\n',
      'src/renderer/api/platform/web.ts': "import type { Platform } from './platform';\nexport const createWebPlatform = (): Platform => ({ hub: undefined });\n",
      'src/renderer/ui/App.tsx':
        "import type { Platform } from '../api/platform/platform';\nimport { type Platform as Same } from '../api/platform/platform';\nexport type Props = { platform: Platform; same: Same };\n",
      'src/renderer/ui/Shortcut.tsx': "import { createWebPlatform } from '../api/platform/web';\nexport const platform = createWebPlatform();\n",
      'src/renderer/ui/later.ts': "export const later = () => import('../api/platform/web');\nexport const template = () => import(`../api/platform/web`);\n",
      'src/renderer/ui/computed.ts': "export const computed = (name: string) => import(`../api/platform/${name}`);\n",
      // The bridges' type, even as a type, would let any file type the window with them.
      'src/renderer/api/platform/desktopWindow.ts': 'export interface DesktopWindow extends Window { designCanvas?: unknown }\n',
      'src/renderer/ui/Typed.tsx':
        "import type { DesktopWindow } from '../api/platform/desktopWindow';\nconst w: DesktopWindow = window;\nconst { designCanvas } = w;\nexport const canvas = designCanvas;\n",
      // A re-export carries the value on to whoever imports the re-exporting module.
      'src/renderer/api/reexport.ts': "export { createWebPlatform } from './platform/web';\n",
      'src/renderer/main.tsx': "import { createWebPlatform } from './api/platform/web';\nexport const platform = createWebPlatform();\n",
      'src/testSupport/platformKit.ts': "import { createWebPlatform } from '../renderer/api/platform/web';\nexport const platform = createWebPlatform();\n"
    });

    const result = await checkArchitecture(root);

    expect(result.boundaryViolations.map(({ source, dependency }) => `${source} ${dependency}`)).toEqual([
      'src/renderer/api/reexport.ts src/renderer/api/platform/web.ts',
      'src/renderer/ui/computed.ts import(…)',
      'src/renderer/ui/later.ts src/renderer/api/platform/web.ts',
      'src/renderer/ui/later.ts src/renderer/api/platform/web.ts',
      'src/renderer/ui/Shortcut.tsx src/renderer/api/platform/web.ts',
      'src/renderer/ui/Typed.tsx src/renderer/api/platform/desktopWindow.ts'
    ]);
  });

  it('keeps provider implementations independent from one another', async () => {
    const root = await fixture({
      'src/core/agent/codex/adapter.ts':
        "import { bridge } from '../acp/bridge';\nexport { bridge };\n",
      'src/core/agent/acp/bridge.ts': 'export const bridge = true;\n'
    });
    const graph = await collectProductionGraph(root);

    expect(validateBoundaries(root, graph)).toEqual([
      expect.objectContaining({
        source: 'src/core/agent/codex/adapter.ts',
        dependency: 'src/core/agent/acp/bridge.ts',
        detail: 'provider adapters cannot depend on another provider implementation'
      })
    ]);
  });

  it('keeps the bots above the agents\' adapters, and the character to the part that draws it', async () => {
    const root = await fixture({
      'src/core/agent/codex/Adapter.ts': "import { store } from '../../bot/BotStore';\nexport const adapter = store;\n",
      'src/core/agent/runReply.ts': 'export const reply = true;\n',
      'src/core/bot/BotStore.ts': "import { reply } from '../agent/runReply';\nexport const store = reply;\n",
      'src/core/bot/BotTurns.ts': "import { adapter } from '../agent/codex/Adapter';\nexport const turns = adapter;\n",
      'src/renderer/character/damla/damla.ts': 'export const damla = true;\n',
      'src/renderer/parts/Character.tsx': "import { damla } from '../character/damla/damla';\nexport const Character = damla;\n",
      'src/renderer/parts/Row.tsx': "import { damla } from '../character/damla/damla';\nexport const Row = damla;\n"
    });
    expect(validateBoundaries(root, await collectProductionGraph(root)).map(({ source }) => source)).toEqual([
      'src/core/agent/codex/Adapter.ts', 'src/core/bot/BotTurns.ts', 'src/renderer/parts/Row.tsx'
    ]);
  });

  it('lets only Git host adapters and their listed importers name a provider, and the Git host layer none', async () => {
    const root = await fixture({
      'src/core/github/GitHubService.ts': "import { pages } from '../gitlab/pages';\nexport const service = pages;\n",
      'src/core/github/api.ts': "export { service } from './GitHubService';\n",
      'src/core/gitlab/pages.ts': 'export const pages = true;\n',
      'src/core/githost/lender.ts': "import { pages } from '../gitlab/pages';\nexport const lender = pages;\n",
      'src/core/app/TaskManagerService.ts': "import { service } from '../github/GitHubService';\nexport const app = service;\n",
      'src/core/review/reader.ts': "import { service } from '../github/api';\nexport const reader = service;\n"
    });
    const graph = await collectProductionGraph(root);

    expect(validateBoundaries(root, graph).map(({ source, dependency }) => `${source} ${dependency}`)).toEqual([
      'src/core/githost/lender.ts src/core/gitlab/pages.ts',
      'src/core/github/GitHubService.ts src/core/gitlab/pages.ts',
      'src/core/review/reader.ts src/core/github/api.ts'
    ]);
  });

  // A scope opened anywhere but a loan would hand Git a credential its place never lent, and
  // Electron main running more of the adapter than its link needs would pull the core into the shell.
  it('lets only a loan open a credential scope, and main run only each host\'s token check', async () => {
    const root = await fixture({
      'src/core/githost/gitHostScope.ts': 'export const openGitHostScope = true;\n',
      'src/core/githost/GitHostLender.ts': "import { openGitHostScope } from './gitHostScope';\nexport const lend = openGitHostScope;\n",
      'src/core/git/push.ts': "import { openGitHostScope } from '../githost/gitHostScope';\nexport const push = openGitHostScope;\n",
      'src/core/git/gitCli.ts': 'export const git = true;\n',
      'src/core/gitlab/gitLabAccount.ts': "import { git } from '../git/gitCli';\nexport const account = git;\n",
      'src/core/gitlab/GitLabApi.ts': 'export const api = true;\n',
      'src/electron/gitHostLinks.ts': "import { account } from '../core/gitlab/gitLabAccount';\nimport { api } from '../core/gitlab/GitLabApi';\nexport const link = [account, api];\n",
      'src/electron/main.ts': "import { account } from '../core/gitlab/gitLabAccount';\nexport const main = account;\n"
    });
    const graph = await collectProductionGraph(root);

    expect(validateBoundaries(root, graph).map(({ source, dependency }) => `${source} ${dependency}`)).toEqual([
      'src/core/git/push.ts src/core/githost/gitHostScope.ts',
      'src/core/gitlab/gitLabAccount.ts src/core/git/gitCli.ts',
      'src/electron/gitHostLinks.ts src/core/gitlab/GitLabApi.ts',
      'src/electron/main.ts src/core/gitlab/gitLabAccount.ts'
    ]);
  });
});

async function fixture(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-monki-architecture-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const file = path.join(root, relativePath);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content, 'utf8');
    })
  );
  return root;
}

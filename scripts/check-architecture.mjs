import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.mjs'];
const TEST_FILE_PATTERN = /(?:^|\/)[^/]+\.(?:test|spec)\.(?:ts|tsx|mts|mjs)$/u;
const GENERATED_SOURCE_SEGMENTS = [
  '/src/core/agent/codex/protocol/generated/',
  '/src/shared/codex-protocol/'
];

/**
 * Where the app starts: Electron's main process, its preload, the host process and the window.
 * The other entries are programs that the app starts by path, so no import leads to them.
 */
const APP_ENTRIES = [
  'src/electron/main.ts',
  'src/electron/preload.ts',
  'src/host/desktop/main.ts',
  'src/host/server/main.ts',
  'src/host/server/relay.ts',
  'src/renderer/main.tsx',
  'src/core/agent/acp/claude-agent-acp-loader.mjs',
  'src/core/agent/clientTools/client-tool-mcp-server.mjs',
  'src/core/preview/previewHostMain.ts',
  'src/core/process/owned-process-launcher.mjs'
];

const LAYER_RULES = [
  {
    prefix: 'src/host/',
    allowed: ['src/host/', 'src/core/', 'src/shared/'],
    detail: 'the host module composes core and cannot depend on Electron, the renderer or development hosts'
  },
  {
    prefix: 'src/shared/',
    allowed: ['src/shared/'],
    detail: 'shared contracts cannot depend on application or renderer code'
  },
  {
    prefix: 'src/core/bot/',
    // The one reader of an answer that every chat uses.
    allowed: ['src/core/bot/', 'src/core/agent/runReply.ts', 'src/core/browser/', 'src/core/chat/', 'src/core/storage/', 'src/shared/'],
    detail: 'a bot works through its records, the chats and the actions that the service hands it, and names no agent\'s program'
  },
  {
    prefix: 'src/core/',
    allowed: ['src/core/', 'src/shared/'],
    detail: 'core cannot depend on renderer, Electron, or development hosts'
  },
  {
    prefix: 'src/renderer/model/',
    allowed: ['src/renderer/model/', 'src/shared/'],
    detail: 'renderer models must stay independent of UI and transport adapters'
  },
  {
    prefix: 'src/renderer/api/',
    allowed: ['src/renderer/api/', 'src/shared/'],
    detail: 'renderer transport adapters must stay independent of UI and view models'
  },
  {
    prefix: 'src/renderer/parts/',
    allowed: ['src/renderer/parts/', 'src/renderer/character/', 'src/renderer/model/', 'src/renderer/api/hostTransports.ts', 'src/shared/'],
    detail: 'a part draws what it is given and cannot reach into the UI that uses it'
  },
  {
    prefix: 'src/renderer/ui/',
    allowed: [
      'src/renderer/ui/',
      'src/renderer/parts/',
      'src/renderer/model/',
      'src/renderer/api/',
      'src/shared/'
    ],
    detail: 'renderer UI cannot reach into core, Electron, or development hosts'
  },
  {
    prefix: 'src/dev/parts.tsx',
    allowed: ['src/renderer/parts/', 'src/renderer/model/', 'src/shared/'],
    detail: 'the reference page shows the parts and nothing else of the renderer'
  },
  {
    prefix: 'src/dev/',
    allowed: ['src/dev/', 'src/host/', 'src/core/', 'src/shared/'],
    detail: 'development hosts compose the host module and cannot depend on renderer or Electron'
  },
  {
    prefix: 'src/electron/',
    allowed: ['src/electron/', 'src/shared/'],
    detail: 'Electron main is a shell: the core runs in the host module, which main reaches through its port and shared contracts only'
  }
];

/**
 * Git host adapters: only an adapter's own folder names its provider. Outside it, only these files
 * import an adapter, each for the reason given. The Git host layer imports no adapter.
 */
const GIT_HOST_ADAPTERS = ['src/core/github/', 'src/core/gitlab/'];
const GIT_HOST_LAYER = 'src/core/githost/';
const GIT_HOST_ADAPTER_IMPORTERS = new Map([
  // A person's server has GitHub's delivery done by the app.
  ['src/host/server/gitHubSteps.ts', ['src/core/github/']],
  // The composition root builds each adapter.
  ['src/core/app/TaskManagerService.ts', GIT_HOST_ADAPTERS],
  // The lender of main's links, whose credential each host's adapter checks and names.
  ['src/host/desktop/desktopGitHostLender.ts', GIT_HOST_ADAPTERS],
  // The desktop's host says where each host's API is.
  ['src/host/desktop/main.ts', GIT_HOST_ADAPTERS],
  // Electron main holds this computer's links.
  ['src/electron/gitHostLinks.ts', GIT_HOST_ADAPTERS]
]);

/**
 * What Electron main runs of the Git host adapters: each one's token check, which imports shared
 * contracts alone, so main stays a shell that holds the links.
 */
const MAIN_GIT_HOST_MODULES = ['src/core/github/gitHubAccount.ts', 'src/core/gitlab/gitLabAccount.ts'];
/** Only a loan opens a credential scope: `withGitHostLoan` in the lender's module. */
const GIT_HOST_SCOPE = 'src/core/githost/gitHostScope.ts';
const GIT_HOST_SCOPE_OPENER = 'src/core/githost/GitHostLender.ts';

function gitHostViolation(source, dependency) {
  if (dependency === GIT_HOST_SCOPE && source !== GIT_HOST_SCOPE_OPENER) {
    return 'only a loan opens a Git host credential scope (withGitHostLoan); read the scope through GitHostLender';
  }
  if (MAIN_GIT_HOST_MODULES.includes(source) && !dependency.startsWith('src/shared/')) {
    return 'what Electron main runs of a Git host adapter imports shared contracts alone';
  }
  if (source.startsWith(GIT_HOST_LAYER) && GIT_HOST_ADAPTERS.some((prefix) => dependency.startsWith(prefix))) {
    return 'the Git host layer names no provider: adapters and lenders do';
  }
  const adapter = GIT_HOST_ADAPTERS.find((prefix) => dependency.startsWith(prefix));
  // Test support stands in for the hosts themselves, as their fakes do.
  if (!adapter || source.startsWith(adapter) || source.startsWith('src/testSupport/') || GIT_HOST_ADAPTER_IMPORTERS.get(source)?.includes(adapter)) return undefined;
  return 'only a Git host adapter names its provider; other code goes through the Git host layer';
}

export async function collectProductionGraph(rootDir) {
  const files = (await collectProductionFiles(rootDir)).sort();
  const fileSet = new Set(files);
  const graph = new Map();

  for (const file of files) {
    const source = await fs.readFile(file, 'utf8');
    const dependencies = new Set();
    for (const specifier of importSpecifiers(source)) {
      if (!specifier.startsWith('.')) continue;
      const resolved = resolveSourceImport(file, specifier, fileSet);
      if (resolved) dependencies.add(resolved);
    }
    graph.set(file, [...dependencies].sort());
  }

  return graph;
}

export function validateBoundaries(rootDir, graph) {
  const violations = [];
  for (const [source, dependencies] of graph) {
    const sourcePath = relativePath(rootDir, source);
    const rule = LAYER_RULES.find((candidate) => sourcePath.startsWith(candidate.prefix));
    const sourceProvider = agentProvider(sourcePath);
    for (const dependency of dependencies) {
      const dependencyPath = relativePath(rootDir, dependency);
      const gitHost = gitHostViolation(sourcePath, dependencyPath);
      if (gitHost) {
        violations.push({ source: sourcePath, dependency: dependencyPath, detail: gitHost });
        continue;
      }
      if (!rule) continue;
      if (dependencyPath.startsWith('src/testSupport/')) {
        violations.push({
          source: sourcePath,
          dependency: dependencyPath,
          detail: 'production code cannot depend on test support'
        });
        continue;
      }
      const intruder = intrusion(sourcePath, dependencyPath);
      if (intruder) {
        violations.push({ source: sourcePath, dependency: dependencyPath, detail: intruder });
        continue;
      }
      const dependencyProvider = agentProvider(dependencyPath);
      if (
        sourceProvider &&
        dependencyProvider &&
        sourceProvider !== dependencyProvider
      ) {
        violations.push({
          source: sourcePath,
          dependency: dependencyPath,
          detail: 'provider adapters cannot depend on another provider implementation'
        });
        continue;
      }
      const mainRunsGitHost = sourcePath === 'src/electron/gitHostLinks.ts' && MAIN_GIT_HOST_MODULES.includes(dependencyPath);
      if (!mainRunsGitHost && !rule.allowed.some((prefix) => dependencyPath.startsWith(prefix))) {
        violations.push({
          source: sourcePath,
          dependency: dependencyPath,
          detail: rule.detail
        });
      }
    }
  }
  return violations.sort(compareViolations);
}

/** The character has one part that draws it, and the bots stand above the agents' adapters. */
function intrusion(source, dependency) {
  if (dependency.startsWith('src/renderer/character/') && !source.startsWith('src/renderer/character/') && source !== 'src/renderer/parts/Character.tsx') {
    return 'only the part Character draws the character';
  }
  return agentProvider(source) && dependency.startsWith('src/core/bot/') ? 'an agent\'s adapter knows no bot' : undefined;
}

function agentProvider(file) {
  return /^src\/core\/agent\/(codex|acp)\//u.exec(file)?.[1];
}

export function findCycles(rootDir, graph) {
  const indexByFile = new Map();
  const lowLinkByFile = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];
  let index = 0;

  const visit = (file) => {
    indexByFile.set(file, index);
    lowLinkByFile.set(file, index);
    index += 1;
    stack.push(file);
    onStack.add(file);

    for (const dependency of graph.get(file) ?? []) {
      if (!graph.has(dependency)) continue;
      if (!indexByFile.has(dependency)) {
        visit(dependency);
        lowLinkByFile.set(
          file,
          Math.min(lowLinkByFile.get(file), lowLinkByFile.get(dependency))
        );
      } else if (onStack.has(dependency)) {
        lowLinkByFile.set(
          file,
          Math.min(lowLinkByFile.get(file), indexByFile.get(dependency))
        );
      }
    }

    if (lowLinkByFile.get(file) !== indexByFile.get(file)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== file);

    const selfCycle =
      component.length === 1 && (graph.get(component[0]) ?? []).includes(component[0]);
    if (component.length > 1 || selfCycle) {
      cycles.push(component.map((entry) => relativePath(rootDir, entry)).sort());
    }
  };

  for (const file of [...graph.keys()].sort()) {
    if (!indexByFile.has(file)) visit(file);
  }
  return cycles.sort((left, right) => left[0].localeCompare(right[0]));
}

/**
 * Core files that the app never reaches from `APP_ENTRIES`. A module only for development or tests
 * belongs in `src/dev` or `src/testSupport`.
 */
export function findUnreachedCore(rootDir, graph) {
  const reached = new Set();
  const next = APP_ENTRIES.map((entry) => path.join(rootDir, entry));
  for (const file of next) {
    if (!graph.has(file)) throw new Error(`The app's entry ${relativePath(rootDir, file)} does not exist.`);
  }
  while (next.length > 0) {
    const file = next.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    next.push(...(graph.get(file) ?? []));
  }
  return [...graph.keys()]
    .filter((file) => !reached.has(file))
    .map((file) => relativePath(rootDir, file))
    .filter((file) => file.startsWith('src/core/'))
    .sort();
}

/** Only Electron main and its preload load Electron: the host module runs without it. */
export async function validateElectronImports(rootDir) {
  const violations = [];
  const files = (await collectProductionFiles(rootDir)).filter((file) => {
    const source = relativePath(rootDir, file);
    return !source.startsWith('src/electron/');
  });
  for (const file of files.sort()) {
    const source = await fs.readFile(file, 'utf8');
    for (const specifier of importSpecifiers(source)) {
      if (specifier !== 'electron' && !specifier.startsWith('electron/')) continue;
      violations.push({
        source: relativePath(rootDir, file),
        dependency: specifier,
        detail: 'only Electron main and its preload load Electron; the host module and core run without it'
      });
    }
  }
  return violations;
}

const PLATFORM_PREFIX = 'src/renderer/api/platform/';
/** The one type that declares the desktop's window bridges. */
const DESKTOP_WINDOW = `${PLATFORM_PREFIX}desktopWindow.ts`;
/** What builds a platform: the app's entry, and the test kits that build one for a test. */
const builds = (source) => source === 'src/renderer/main.tsx' || source.startsWith('src/testSupport/');
/**
 * The desktop's bridges as renderer code would reach them. The two with their own names are
 * found wherever they are named: a property, an alias's property, a destructured name, a string.
 * `designCanvas` is also the platform's own field, so only the window's forms count for it.
 */
const BRIDGE_PATTERNS = [
  /\b(taskMonkiDesktop|taskManagerShell)\b/gu,
  /(?<!\bplatform)\s*(?:\?\.|\.)\s*(designCanvas)\b/gu,
  /['"`](designCanvas)['"`]/gu,
  /\{[^{}]*\b(designCanvas)\b[^{}]*\}\s*=\s*(?:window|globalThis|self|document\s*\.\s*defaultView)\b/gu
];

/**
 * The desktop's window bridges are read in one place: the platform objects under
 * `src/renderer/api/platform/`, which alone see the type that declares them (`DesktopWindow`).
 * This rule backs that type up for what the compiler cannot see, such as `Reflect.get`.
 */
export async function validateDesktopBridges(rootDir) {
  const violations = [];
  const files = (await collectProductionFiles(rootDir)).filter((file) => {
    const source = relativePath(rootDir, file);
    return source.startsWith('src/renderer/') && !source.startsWith(PLATFORM_PREFIX);
  });
  for (const file of files.sort()) {
    const source = await fs.readFile(file, 'utf8');
    const named = new Set(BRIDGE_PATTERNS.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1])));
    for (const bridge of [...named].sort()) {
      violations.push({
        source: relativePath(rootDir, file),
        dependency: `window.${bridge}`,
        detail: 'only src/renderer/api/platform/ reads the desktop\'s window bridges; the app takes them from its platform object'
      });
    }
  }
  return violations;
}

/**
 * Only `main.tsx` builds the platform, and test kits build one for a test. Everything else imports only types from
 * `src/renderer/api/platform/`, re-exports none of its values, and imports nothing it cannot
 * name: a dynamic import of a computed path is refused in the renderer. Nothing outside it
 * imports `DesktopWindow` at all, so no other code can type the window with the bridges.
 */
export async function validatePlatformImports(rootDir) {
  const violations = [];
  const files = await collectProductionFiles(rootDir);
  const fileSet = new Set(files);
  for (const file of files.sort()) {
    const sourcePath = relativePath(rootDir, file);
    if (sourcePath.startsWith(PLATFORM_PREFIX) || builds(sourcePath)) continue;
    const source = await fs.readFile(file, 'utf8');
    for (const { specifier, typeOnly } of importStatements(source)) {
      if (specifier === undefined) {
        if (sourcePath.startsWith('src/renderer/')) {
          violations.push({ source: sourcePath, dependency: 'import(…)', detail: 'renderer code imports only paths it names, so the platform rule can see them' });
        }
        continue;
      }
      if (!specifier.startsWith('.')) continue;
      const resolved = resolveSourceImport(file, specifier, fileSet);
      const dependency = resolved ? relativePath(rootDir, resolved) : undefined;
      if (dependency === DESKTOP_WINDOW) {
        violations.push({ source: sourcePath, dependency, detail: 'the desktop\'s window bridges are typed for src/renderer/api/platform/ alone, types included' });
        continue;
      }
      if (!dependency?.startsWith(PLATFORM_PREFIX) || typeOnly) continue;
      violations.push({
        source: sourcePath,
        dependency,
        detail: 'only src/renderer/main.tsx builds the platform; other code imports only types from src/renderer/api/platform/'
      });
    }
  }
  return violations;
}

/**
 * Each static, side-effect and dynamic import or re-export, and whether it brings types alone.
 * A dynamic import of anything but a plain literal has no specifier.
 */
function importStatements(source) {
  const statements = [];
  const clauses = /\b(import|export)\s+(type\s+)?([^'";]*?)\s+from\s+['"]([^'"]+)['"]/gu;
  for (const match of source.matchAll(clauses)) {
    const named = /^\{([^}]*)\}$/u.exec(match[3].trim());
    const allTyped = Boolean(named) && named[1].split(',').map((entry) => entry.trim()).filter(Boolean)
      .every((entry) => entry.startsWith('type '));
    statements.push({ specifier: match[4], typeOnly: Boolean(match[2]) || allTyped });
  }
  for (const match of source.matchAll(/\bimport\s+['"]([^'"]+)['"]/gu)) statements.push({ specifier: match[1], typeOnly: false });
  for (const match of source.matchAll(/(?<![.\w])import\s*\(\s*([^)]*?)\s*\)/gu)) {
    const literal = /^(['"`])([^'"`$]+)\1$/u.exec(match[1]);
    statements.push({ specifier: literal?.[2], typeOnly: false });
  }
  return statements;
}

export async function checkArchitecture(rootDir) {
  const graph = await collectProductionGraph(rootDir);
  return {
    productionFileCount: graph.size,
    boundaryViolations: [
      ...validateBoundaries(rootDir, graph),
      ...(await validateElectronImports(rootDir)),
      ...(await validateDesktopBridges(rootDir)),
      ...(await validatePlatformImports(rootDir))
    ].sort(compareViolations),
    cycles: findCycles(rootDir, graph)
  };
}

async function collectProductionFiles(rootDir) {
  return (await walkFiles(path.join(rootDir, 'src'))).filter(isProductionSourceFile);
}

function importSpecifiers(source) {
  const specifiers = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gu,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/gu
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.push(match[1]);
  }
  return specifiers;
}

function resolveSourceImport(sourceFile, specifier, fileSet) {
  const base = path.resolve(path.dirname(sourceFile), specifier);
  const candidates = [
    base,
    ...SOURCE_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...SOURCE_EXTENSIONS.map((extension) => path.join(base, `index${extension}`))
  ];
  return candidates.find((candidate) => fileSet.has(candidate));
}

async function walkFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const entryPath = path.join(directory, entry.name);
      return entry.isDirectory() ? walkFiles(entryPath) : [entryPath];
    })
  );
  return nested.flat();
}

function isProductionSourceFile(file) {
  const normalized = file.split(path.sep).join('/');
  return (
    SOURCE_EXTENSIONS.some((extension) => normalized.endsWith(extension)) &&
    !TEST_FILE_PATTERN.test(normalized) &&
    !GENERATED_SOURCE_SEGMENTS.some((segment) => normalized.includes(segment))
  );
}

function relativePath(rootDir, file) {
  return path.relative(rootDir, file).split(path.sep).join('/');
}

function compareViolations(left, right) {
  return (
    left.source.localeCompare(right.source) ||
    left.dependency.localeCompare(right.dependency)
  );
}

async function main() {
  const rootDir = process.cwd();
  const result = await checkArchitecture(rootDir);
  const unreachedCore = findUnreachedCore(rootDir, await collectProductionGraph(rootDir));
  if (result.boundaryViolations.length === 0 && result.cycles.length === 0 && unreachedCore.length === 0) {
    console.log(
      `Architecture check passed for ${result.productionFileCount} production source files.`
    );
    return;
  }

  if (result.boundaryViolations.length > 0) {
    console.error('Architecture boundary violations:');
    for (const violation of result.boundaryViolations) {
      console.error(
        `- ${violation.source} -> ${violation.dependency}: ${violation.detail}`
      );
    }
  }
  if (result.cycles.length > 0) {
    console.error('Production dependency cycles:');
    for (const cycle of result.cycles) console.error(`- ${cycle.join(' <-> ')}`);
  }
  if (unreachedCore.length > 0) {
    console.error('Core files that the app never reaches:');
    for (const file of unreachedCore) console.error(`- ${file}`);
  }
  process.exitCode = 1;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  await main();
}

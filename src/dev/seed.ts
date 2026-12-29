import path from 'node:path';
import { BOT_SEEDS, seedBots } from './seedBots';
import { seedTaskMonkiDevelopmentData, type DevSeedScenarioSet } from './seedData';

interface CliOptions {
  rootDir?: string;
  profileRoot?: string;
  repositoryPath?: string;
  worktreeRoot?: string;
  previewRoot?: string;
  scenarioSet?: DevSeedScenarioSet;
  reset?: boolean;
  bot?: string;
  help?: boolean;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const manifest = await seedTaskMonkiDevelopmentData({
    rootDir: options.rootDir,
    profileRoot: options.profileRoot,
    repositoryPath: options.repositoryPath,
    worktreeRoot: options.worktreeRoot,
    previewRoot: options.previewRoot,
    scenarioSet: options.scenarioSet,
    reset: options.reset
  });

  console.log(`Seeded Task Monki development data: ${manifest.rootDir}`);
  console.log(`Manifest: ${manifest.manifestPath}`);
  console.log(`Environment file: ${manifest.envFilePath}`);
  console.log('');
  for (const [key, value] of Object.entries(manifest.env)) {
    console.log(`export ${key}=${JSON.stringify(value)}`);
  }
  console.log('Seed files are mode 0600.');
  console.log('');
  console.log('Then run:');
  console.log('  npm run dev:host');
  console.log('  npm run dev:renderer');
  if (options.scenarioSet && options.scenarioSet !== 'all' && !options.bot) return;
  console.log('');
  console.log('Each state of a bot is a profile of its own. Source its environment file in place of the one above:');
  for (const { slug, shows, envFilePath } of await seedBots(path.join(manifest.rootDir, 'bots'), options.bot ? [options.bot] : undefined)) {
    console.log(`  [seed:${slug}] ${shows}\n    ${envFilePath}`);
  }
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    switch (arg) {
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--reset':
        options.reset = true;
        break;
      case '--root':
        options.rootDir = readValue(args, ++index, arg);
        break;
      case '--profile-root':
        options.profileRoot = readValue(args, ++index, arg);
        break;
      case '--repo-path':
        options.repositoryPath = readValue(args, ++index, arg);
        break;
      case '--worktree-root':
        options.worktreeRoot = readValue(args, ++index, arg);
        break;
      case '--preview-root':
        options.previewRoot = readValue(args, ++index, arg);
        break;
      case '--scenario-set':
        options.scenarioSet = readScenarioSet(readValue(args, ++index, arg));
        break;
      case '--bot':
        options.bot = readValue(args, ++index, arg);
        if (!Object.hasOwn(BOT_SEEDS, options.bot)) throw new Error(`Unknown bot seed: ${options.bot}`);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function readValue(args: string[], index: number, flag: string): string {
  const value = args[index];
  if (!value || value.startsWith('--')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function readScenarioSet(value: string): DevSeedScenarioSet {
  if (['all', 'board', 'agent', 'review', 'delivery', 'completion', 'workflow', 'preview'].includes(value)) {
    return value as DevSeedScenarioSet;
  }
  throw new Error(`Unknown scenario set: ${value}`);
}

function printHelp(): void {
  console.log(`Usage: node dist-tools/dev/seed.js [options]

Options:
  --reset                    Reset the seed-owned root before generating data.
  --root <path>              Seed root. Defaults to .local/task-monki-dev-seed.
  --profile-root <path>      Application persistence profile root.
  --repo-path <path>         Generated fixture repository path.
  --worktree-root <path>     Generated worktree root.
  --preview-root <path>      Generated preview runtime root.
  --bot <seed>               Of the bots, only this one, such as bot-asks.
  --scenario-set <set>       all, board, agent, review, delivery, completion, workflow, preview.
`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

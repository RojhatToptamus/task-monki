import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  enforcePosixMode,
  isOwnedByCurrentUser,
  posixModeMatches,
  syncDirectoryIfSupported
} from '../filesystem/secureFilesystem';
import { readProcessStart } from '../process/processStart';

/** Another live process holds the profile: a second app, or a host that has not exited yet. */
export class StoreOwnedElsewhereError extends Error {
  constructor(readonly ownerPid: number) {
    super(`Task store is already owned by process ${ownerPid}. Close the other Task Monki instance first.`);
    this.name = 'StoreOwnedElsewhereError';
  }
}

export const STORE_OWNERSHIP_LEASE_FILE = '.task-monki-owner.lock';

const STORE_LEASE_MAX_BYTES = 4 * 1024;
/** Another starter is about to finish what it does with the lease. */
const LOOK_AGAIN_MS = 25;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export interface StoreOwnershipLease {
  token: string;
  pid: number;
  acquiredAt: string;
  /** When its process started (`readProcessStart`). Absent where the system does not say, and in a lease of 0.7.0 or older. */
  started?: string;
}

export async function acquireStoreOwnershipLease(
  baseDir: string,
  leasePath: string
): Promise<StoreOwnershipLease> {
  const started = await readProcessStart(process.pid);
  const lease: StoreOwnershipLease = {
    token: randomUUID(),
    pid: process.pid,
    acquiredAt: new Date().toISOString(),
    ...(started ? { started } : {})
  };
  const ownerPath = storeLeaseOwnerPath(baseDir, path.basename(leasePath), lease.token);
  await writeStoreLeaseFile(ownerPath, lease);
  try {
    await syncDirectoryIfSupported(baseDir);
    await linkStoreLease(baseDir, leasePath, ownerPath);
  } catch (error) {
    await fs.unlink(ownerPath).catch(() => undefined);
    throw error;
  }
  try {
    await syncDirectoryIfSupported(baseDir);
    await assertStoreOwnershipLease(leasePath, lease);
    await cleanupOrphanedStoreLeaseFiles(baseDir, path.basename(leasePath), lease);
    return lease;
  } catch (error) {
    try {
      await releaseStoreOwnershipLease(baseDir, leasePath, lease);
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        'Task store ownership initialization failed and its lease could not be released.'
      );
    }
    throw error;
  }
}

/** Links the owner's file as the lease, clearing the lease of an owner that is gone. */
async function linkStoreLease(
  baseDir: string,
  leasePath: string,
  ownerPath: string
): Promise<void> {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    if (await linkIfFree(ownerPath, leasePath)) return;
    const existing = (await inspectStoreOwnershipLease(leasePath))?.lease;
    if (!existing) {
      await sleep(LOOK_AGAIN_MS);
      continue;
    }
    if (await ownerMayLive(existing)) throw new StoreOwnedElsewhereError(existing.pid);
    await reclaimStoreOwnershipLease(baseDir, leasePath, ownerPath, existing);
  }
  throw new Error('Task store ownership changed repeatedly during initialization.');
}

export async function assertStoreOwnershipLease(
  leasePath: string,
  expected: StoreOwnershipLease
): Promise<void> {
  const inspected = await inspectStoreOwnershipLease(leasePath).catch(() => undefined);
  const ownerPath = storeLeaseOwnerPath(
    path.dirname(leasePath),
    path.basename(leasePath),
    expected.token
  );
  const owner = await inspectStoreOwnershipLease(ownerPath).catch(() => undefined);
  if (
    !inspected ||
    !owner ||
    !sameStoreLease(inspected.lease, expected) ||
    !sameStoreLease(owner.lease, expected) ||
    !sameStoreLeaseIdentity(inspected.stat, owner.stat)
  ) {
    throw new Error('Task store ownership lease was lost before publication.');
  }
}

export async function releaseStoreOwnershipLease(
  baseDir: string,
  leasePath: string,
  expected: StoreOwnershipLease
): Promise<void> {
  await assertStoreOwnershipLease(leasePath, expected);
  const ownerPath = storeLeaseOwnerPath(
    baseDir,
    path.basename(leasePath),
    expected.token
  );
  await fs.unlink(leasePath);
  await syncDirectoryIfSupported(baseDir);
  await fs.unlink(ownerPath);
  await syncDirectoryIfSupported(baseDir);
}

type StoreLeaseStat = Awaited<ReturnType<typeof fs.lstat>>;

interface StoreLeaseInspection {
  lease: StoreOwnershipLease;
  stat: StoreLeaseStat;
}

/** Reads a lease file; undefined when it is gone, or was replaced while it was read. */
async function inspectStoreOwnershipLease(
  leasePath: string
): Promise<StoreLeaseInspection | undefined> {
  const before = await fs.lstat(leasePath).catch(undefinedIfGone);
  if (!before) return undefined;
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    !isOwnedByCurrentUser(before) ||
    !posixModeMatches(before, 0o600) ||
    before.size > STORE_LEASE_MAX_BYTES
  ) {
    throw new Error('Task store ownership lease failed its integrity check.');
  }
  const handle = await fs.open(
    leasePath,
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  ).catch(undefinedIfGone);
  if (!handle) return undefined;
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.dev !== before.dev ||
      (stat.ino !== 0 && before.ino !== 0 && stat.ino !== before.ino) ||
      stat.size !== before.size
    ) {
      return undefined;
    }
    const raw = await handle.readFile('utf8');
    try {
      const value = JSON.parse(raw) as Partial<StoreOwnershipLease>;
      if (
        typeof value.token !== 'string' ||
        !UUID_PATTERN.test(value.token) ||
        !Number.isSafeInteger(value.pid) ||
        (value.pid ?? 0) <= 0 ||
        !isCanonicalTimestamp(value.acquiredAt) ||
        (value.started !== undefined && typeof value.started !== 'string')
      ) {
        throw new Error('Task store ownership lease failed its integrity check.');
      }
      return { lease: value as StoreOwnershipLease, stat };
    } catch {
      throw new Error('Task store ownership lease failed its integrity check.');
    }
  } finally {
    await handle.close();
  }
}

function undefinedIfGone(error: NodeJS.ErrnoException): undefined {
  if (error.code !== 'ENOENT' && !isBeingDeleted(error)) throw error;
}

/** Windows keeps the name of a deleted file while somebody still has it open, and refuses every use of that name. */
function isBeingDeleted(error: NodeJS.ErrnoException): boolean {
  return process.platform === 'win32' && error.code === 'EPERM';
}

/**
 * Whether the process that wrote a lease can still live. A process that has its number now is another
 * one only when both starts are known and differ.
 */
async function ownerMayLive(lease: StoreOwnershipLease): Promise<boolean> {
  try {
    process.kill(lease.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
  }
  if (!lease.started) return true;
  const started = await readProcessStart(lease.pid);
  return !started || started === lease.started;
}

async function writeStoreLeaseFile(
  filePath: string,
  lease: StoreOwnershipLease
): Promise<void> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(
      filePath,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        (fsConstants.O_NOFOLLOW ?? 0),
      0o600
    );
    await handle.writeFile(`${JSON.stringify(lease)}\n`, 'utf8');
    await handle.sync();
    await enforcePosixMode(handle, 0o600);
    await handle.sync();
    await handle.close();
    handle = undefined;
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await fs.unlink(filePath).catch(() => undefined);
    throw error;
  }
}

/**
 * Removes the lease of an owner that is gone. Of several starters, only the one that holds that owner's
 * claim may: the claim's name is the owner's token, so it can be linked once. A starter that ended while
 * it held a claim is followed in the same way, by a claim with that starter's token.
 */
async function reclaimStoreOwnershipLease(
  baseDir: string,
  leasePath: string,
  ownerPath: string,
  dead: StoreOwnershipLease
): Promise<void> {
  const leaseName = path.basename(leasePath);
  let claimPath = storeLeaseClaimPath(baseDir, leaseName, dead.token);
  while (!(await linkIfFree(ownerPath, claimPath))) {
    const claimant = (await inspectStoreOwnershipLease(claimPath))?.lease;
    // It was cleared in the meantime.
    if (!claimant) return;
    if (await ownerMayLive(claimant)) throw new StoreOwnedElsewhereError(claimant.pid);
    claimPath = storeLeaseClaimPath(baseDir, leaseName, claimant.token);
  }
  try {
    await syncDirectoryIfSupported(baseDir);
    if ((await inspectStoreOwnershipLease(leasePath))?.lease.token === dead.token) {
      await fs.unlink(leasePath);
      await syncDirectoryIfSupported(baseDir);
    }
  } finally {
    await fs.rm(claimPath, { force: true });
  }
}

/** Gives a lease file a second name; false when the name is taken. */
async function linkIfFree(existingPath: string, newPath: string): Promise<boolean> {
  try {
    await fs.link(existingPath, newPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' && !isBeingDeleted(error as NodeJS.ErrnoException)) throw error;
    return false;
  }
}

async function cleanupOrphanedStoreLeaseFiles(
  baseDir: string,
  leaseName: string,
  active: StoreOwnershipLease
): Promise<void> {
  let removed = false;
  for (const name of await fs.readdir(baseDir)) {
    const token = storeLeaseArtifactToken(name, leaseName);
    if (!token || token === active.token) continue;
    const entryPath = path.join(baseDir, name);
    // One that cannot be read may be under way in another starter, and holds nothing: it stays.
    const inspected = await inspectStoreOwnershipLease(entryPath).catch(() => undefined);
    if (!inspected || await ownerMayLive(inspected.lease)) continue;
    await fs.rm(entryPath, { force: true });
    removed = true;
  }
  if (removed) await syncDirectoryIfSupported(baseDir);
}

function storeLeaseOwnerPath(baseDir: string, leaseName: string, token: string): string {
  return path.join(baseDir, `${leaseName}.${token}.owner`);
}

function storeLeaseClaimPath(baseDir: string, leaseName: string, token: string): string {
  return path.join(baseDir, `${leaseName}.${token}.claim`);
}

/** The token in the name of a file beside the lease. 0.7.0 named its claims `<token>.reclaim.<uuid>`. */
function storeLeaseArtifactToken(name: string, leaseName: string): string | undefined {
  const prefix = `${leaseName}.`;
  if (!name.startsWith(prefix)) return undefined;
  const [token = '', kind = ''] = name.slice(prefix.length).split('.');
  return UUID_PATTERN.test(token) && ['owner', 'claim', 'reclaim'].includes(kind) ? token : undefined;
}

function sameStoreLease(left: StoreOwnershipLease, right: StoreOwnershipLease): boolean {
  return (
    left.token === right.token &&
    left.pid === right.pid &&
    left.acquiredAt === right.acquiredAt
  );
}

function sameStoreLeaseIdentity(left: StoreLeaseStat, right: StoreLeaseStat): boolean {
  return (
    left.dev === right.dev &&
    (left.ino === 0 || right.ino === 0 || left.ino === right.ino)
  );
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

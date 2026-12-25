import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ContainedFileError, readContainedFile } from '../containedFile';
import { UserFacingError } from '../../../shared/userFacingError';

/** Reviewed file bytes are compared before every replacement. */
export interface PreviewRecipeFile {
  name: 'preview.yaml' | 'preview.yml';
  text: string;
}

/** The worktree's preview files, read only as regular files inside it, each at most 64 KiB (`readContainedFile`). */
export async function readPreviewRecipeFiles(
  root: string
): Promise<PreviewRecipeFile[]> {
  const found: PreviewRecipeFile[] = [];
  for (const name of ['preview.yaml', 'preview.yml'] as const) {
    let text: string | undefined;
    try {
      text = await readContainedFile(root, name, 65_536);
    } catch (error) {
      if (!(error instanceof ContainedFileError)) throw error;
      throw new UserFacingError(
        error.reason === 'TOO_LARGE'
          ? 'Preview configuration exceeds 64 KiB.'
          : 'Preview configuration must be a regular file, not a link.'
      );
    }
    if (text !== undefined) found.push({ name, text });
  }
  return found;
}

export async function readPreviewRecipeFile(
  root: string
): Promise<PreviewRecipeFile | undefined> {
  const files = await readPreviewRecipeFiles(root);
  if (files.length > 1)
    throw new UserFacingError(
      'Both preview.yaml and preview.yml exist. Compare them and choose one configuration.'
    );
  return files[0];
}

/** Explicit save compares the reviewed source and publishes the complete replacement. */
export async function writeReviewedPreviewRecipe(
  root: string,
  yaml: string,
  original?: PreviewRecipeFile
): Promise<PreviewRecipeFile['name']> {
  const assertUnchanged = async () => {
    const current = await readPreviewRecipeFile(root);
    if (current?.name !== original?.name || current?.text !== original?.text) {
      throw new UserFacingError(
        'Preview configuration changed or already exists. Reload and review the changes before replacing it.'
      );
    }
  };
  await assertUnchanged();
  const name = original?.name ?? 'preview.yaml';
  const destination = path.join(root, name);
  const mode = original ? (await fs.stat(destination)).mode & 0o777 : 0o600;
  const temporary = path.join(root, `.${name}.${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, 'wx', mode);
    try {
      await handle.writeFile(yaml);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await assertUnchanged();
    if (original) await fs.rename(temporary, destination);
    else await fs.link(temporary, destination); // Exclusive publication: a concurrently created file wins.
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
  return name;
}

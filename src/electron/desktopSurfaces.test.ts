import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { desktopSurfaces } from './desktopSurfaces';
import { NativeServices } from './nativeServices';

function electron() {
  return {
    shell: { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn(), openExternal: vi.fn(async () => undefined) },
    chooseFolder: vi.fn(async () => '/chosen'),
    showErrorBox: vi.fn()
  };
}

function touched(target: ReturnType<typeof electron>): number {
  return [target.shell.openPath, target.shell.showItemInFolder, target.shell.openExternal, target.chooseFolder, target.showErrorBox]
    .reduce((count, fn) => count + fn.mock.calls.length, 0);
}

describe('the desktop\'s native surfaces in a client check', () => {
  it('writes every one to the check\'s log and shows none on the machine\'s screen', async () => {
    const target = electron();
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const surfaces = desktopSurfaces(target, async (line) => void lines.push(line));
    const native = new NativeServices(surfaces);

    await native.call({ method: 'openPath', args: ['/repo/a.ts'] });
    await native.call({ method: 'revealPath', args: ['/repo'] });
    await native.call({ method: 'openExternal', args: ['https://github.com/o/r/pull/1'] });
    expect(await surfaces.chooseFolder('Choose folder')).toBeUndefined();
    surfaces.showError('Task Monki development seed', 'No profile.');
    await vi.waitFor(() => expect(lines).toHaveLength(5));

    expect(lines).toEqual([
      'open-path /repo/a.ts',
      'reveal /repo',
      'https://github.com/o/r/pull/1',
      'choose-folder Choose folder',
      'error Task Monki development seed'
    ]);
    expect(touched(target)).toBe(0);
  });

  it('still shows nothing when the log cannot be written', async () => {
    const target = electron();
    const failed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const surfaces = desktopSurfaces(target, async () => {
      throw new Error('EACCES');
    });
    await surfaces.openExternal('https://example.com/');
    expect(await surfaces.openPath('/a')).toBe('');
    expect(touched(target)).toBe(0);
    expect(failed).toHaveBeenCalledWith('Task Monki could not record a native action.', expect.any(Error));
  });

  it('reaches the operating system outside a check', async () => {
    const target = electron();
    const surfaces = desktopSurfaces(target);
    await surfaces.openPath('/a');
    surfaces.showItemInFolder('/b');
    await surfaces.openExternal('https://example.com/');
    expect(await surfaces.chooseFolder('Choose folder')).toBe('/chosen');
    surfaces.showError('t', 'c');
    expect(touched(target)).toBe(5);
  });

  // A new `shell.` or `dialog.` call elsewhere in main would reach the screen during a check.
  it('is the only way main reaches the shell or a dialog', () => {
    const source = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8');
    const builder = source.slice(source.indexOf('const surfaces = desktopSurfaces('), source.indexOf('/** Opens a link in the system browser'));
    expect(builder.length).toBeGreaterThan(0);
    const outside = source.replace(builder, '').split('\n').filter((line) => /\b(shell|dialog)\.\w+\(/u.test(line));
    expect(outside).toEqual([]);
  });
});

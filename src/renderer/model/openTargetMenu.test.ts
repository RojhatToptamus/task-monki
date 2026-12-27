import { describe, expect, it } from 'vitest';
import type { OpenTargetInspection } from '../../shared/contracts';
import { buildOpenTargetMenuModel } from './openTargetMenu';

describe('buildOpenTargetMenuModel', () => {
  it('opens in the first editor and lists the terminals after the editors, past a line', () => {
    const model = buildOpenTargetMenuModel(inspection({ targetType: 'worktree', apps: ['cursor', 'vscode', 'default'], terminals: ['terminal', 'ghostty'] }));
    expect(model.primary).toMatchObject({ label: 'Open', meta: 'Cursor', action: 'open', appId: 'cursor' });
    expect(model.openWith.map(({ label, action, meta, separated }) => [label, action, meta, separated])).toEqual([
      ['Cursor', 'open', 'Default', undefined], ['VS Code', 'open', undefined, undefined],
      ['Terminal', 'openTerminal', undefined, true], ['Ghostty', 'openTerminal', undefined, undefined]
    ]);
  });

  it('puts the app that was used last first, a terminal too, and passes one that is not installed any more', () => {
    const input = inspection({ targetType: 'worktree', apps: ['cursor', 'vscode', 'default'], terminals: ['terminal', 'ghostty'] });
    const model = buildOpenTargetMenuModel(input, ['iterm', 'ghostty', 'vscode']);
    expect(model.primary).toMatchObject({ meta: 'Ghostty', action: 'openTerminal', appId: 'ghostty' });
    expect(model.openWith.map(({ label }) => label)).toEqual(['Ghostty', 'Cursor', 'VS Code', 'Terminal']);
    // A file opens in no terminal: the editor that was used last leads there.
    const file = buildOpenTargetMenuModel({ ...input, target: { type: 'worktreeFile', kind: 'file' } }, ['ghostty', 'vscode']);
    expect(file.primary).toMatchObject({ meta: 'VS Code', appId: 'vscode' });
    expect(file.openWith.map(({ label }) => label)).toEqual(['VS Code', 'Cursor']);
  });

  it('falls back to the system default app when nothing is installed', () => {
    const model = buildOpenTargetMenuModel(inspection({ preferredAppId: 'default', targetType: 'worktree', apps: ['default'], terminals: [] }));
    expect(model.primary).toMatchObject({ label: 'Open', action: 'open', appId: 'default' });
    expect(model.primary.meta).toBeUndefined();
    expect(model.openWith).toEqual([]);
  });

  it('keeps copy file contents disabled with the core-provided reason', () => {
    const model = buildOpenTargetMenuModel(
      inspection({
        canCopyFileContents: false,
        copyFileContentsDisabledReason: 'Target is not a file.'
      })
    );

    expect(model.utilities.find((item) => item.id === 'copyFileContents')).toMatchObject({
      disabled: true,
      disabledReason: 'Target is not a file.'
    });
  });
});

function inspection(input: {
  preferredAppId?: OpenTargetInspection['preferredAppId'];
  targetType?: OpenTargetInspection['target']['type'];
  apps?: Array<'cursor' | 'vscode' | 'default'>;
  terminals?: Array<'terminal' | 'ghostty'>;
  canCopyFileContents?: boolean;
  copyFileContentsDisabledReason?: string;
} = {}): OpenTargetInspection {
  return {
    target: {
      type: input.targetType ?? 'worktreeFile',
      kind: 'file'
    },
    preferredAppId: input.preferredAppId ?? 'cursor',
    apps: (input.apps ?? ['cursor', 'default']).map((id) => ({
      id,
      label: id === 'cursor' ? 'Cursor' : id === 'vscode' ? 'VS Code' : 'Default app'
    })),
    revealLabel: 'Reveal in Finder',
    canOpen: true,
    canReveal: true,
    terminals: (input.terminals ?? []).map((id) => ({ id, label: id === 'terminal' ? 'Terminal' : 'Ghostty' })),
    canCopyFileContents: input.canCopyFileContents ?? true,
    copyFileContentsDisabledReason: input.copyFileContentsDisabledReason
  };
}

import { describe, expect, it } from 'vitest';
import { TITLEBAR_HEIGHT } from '../../electron/windowChrome';
import { readRendererStyles } from '../../testSupport/rendererStyles';

describe('window chrome layout styles', () => {
  it('keeps renderer chrome aligned with the native titlebar height', async () => {
    const css = await readRendererStyles();

    // The engine's overlay starts below the title bar by the same variable, so the drag area stays.
    const app = css.match(/\.tm-app\s*\{(?<body>[^}]*)\}/)?.groups?.body;
    const titlebar = css.match(/\.tm-titlebar\s*\{(?<body>[^}]*)\}/)?.groups?.body;
    expect(app).toContain(`--tm-titlebar-h: ${TITLEBAR_HEIGHT}px`);
    expect(titlebar).toContain('height: var(--tm-titlebar-h)');
  });
});

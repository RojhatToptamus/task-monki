import { describe, expect, it, vi } from 'vitest';
import { isOpenableExternalUrl, NativeServices } from './nativeServices';

function shell() {
  return { openPath: vi.fn(async () => ''), showItemInFolder: vi.fn(), openExternal: vi.fn(async () => undefined) };
}

describe('NativeServices', () => {
  it('opens only loopback previews, a service\'s .localhost address included, and https pages without credentials', async () => {
    expect(['http://127.0.0.1:5173/', 'http://localhost:3000/a', 'http://[::1]:8080/', 'http://shop--api.localhost:4100/', 'https://github.com/o/r/pull/1'].every(isOpenableExternalUrl)).toBe(true);
    expect(['http://example.com/', 'http://localhost.example.com/', 'http://evil-localhost/', 'https://user:secret@example.com/', 'http://user@127.0.0.1:1/', 'http://user@shop.localhost:1/', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url'].some(isOpenableExternalUrl)).toBe(false);
    const target = shell();
    const native = new NativeServices(target);
    await expect(native.call({ method: 'openExternal', args: ['http://example.com/'] })).rejects.toThrow('only loopback previews and https pages');
    expect(target.openExternal).not.toHaveBeenCalled();
  });

  it('passes an editor\'s refusal to open a path back to the host', async () => {
    const target = shell();
    target.openPath.mockResolvedValueOnce('No application can open it.');
    await expect(new NativeServices(target).call({ method: 'openPath', args: ['/tmp/a'] })).rejects.toThrow('No application can open it.');
  });

  it('refuses anything else', async () => {
    await expect(new NativeServices(shell()).call({ method: 'spawn', args: ['/bin/sh'] } as never)).rejects.toThrow('does not serve spawn');
  });
});

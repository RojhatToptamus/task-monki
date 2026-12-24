import { randomUUID } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import {
  DEFAULT_DEV_API_PORT,
  DEFAULT_DEV_RENDERER_PORT,
  DEV_API_TOKEN_HEADER,
  consumeDevApiToken,
  devRendererOrigin,
  isAllowedDevRendererRequest,
  parseDevPort
} from './src/dev/devApiSecurity';
import {
  rendererContentSecurityPolicy,
  VITE_REACT_REFRESH_PREAMBLE_SOURCE
} from './src/shared/rendererSecurity';

export default defineConfig(() => {
  const apiPort = parseDevPort(
    process.env.TASK_MANAGER_API_PORT,
    DEFAULT_DEV_API_PORT,
    'TASK_MANAGER_API_PORT'
  );
  const rendererPort = parseDevPort(
    process.env.TASK_MANAGER_RENDERER_PORT,
    DEFAULT_DEV_RENDERER_PORT,
    'TASK_MANAGER_RENDERER_PORT'
  );
  const rendererOrigin = devRendererOrigin(rendererPort);

  return {
    base: './',
    plugins: [devApiOriginGuard(rendererOrigin), react()],
    build: {
      outDir: 'dist-renderer',
      emptyOutDir: true
    },
    server: {
      host: '127.0.0.1',
      port: rendererPort,
      strictPort: true,
      cors: false,
      allowedHosts: ['127.0.0.1'],
      headers: {
        'Content-Security-Policy': rendererContentSecurityPolicy({
          developmentWebSocketOrigin: rendererOrigin.replace(/^http:/u, 'ws:'),
          developmentScriptSources: [VITE_REACT_REFRESH_PREAMBLE_SOURCE]
        }),
        'X-Frame-Options': 'DENY'
      },
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${apiPort}`,
          changeOrigin: true,
          configure(proxy) {
            proxy.on('proxyReq', (proxyRequest) => {
              proxyRequest.setHeader(DEV_API_TOKEN_HEADER, devProxyToken(apiPort) ?? '');
            });
            proxy.on('proxyRes', (proxyResponse, _request, response) => {
              const closeInterruptedResponse = () => {
                if (!response.writableEnded) {
                  response.destroy();
                }
              };
              proxyResponse.once('aborted', closeInterruptedResponse);
              proxyResponse.once('error', closeInterruptedResponse);
            });
            proxy.on('error', (_error, _request, response) => {
              if ('writeHead' in response && !response.headersSent) {
                sendDevApiProxyError(response);
                return;
              }
              response.destroy();
            });
          }
        }
      }
    },
    test: {
      environment: 'node',
      // Git's own switch for its test suite: no repository here has to survive a power cut.
      env: { GIT_TEST_FSYNC: '0' },
      // Durable SQLite and managed-file operations are slower on Windows,
      // especially on shared CI filesystems. Deadlocks still fail within 15 seconds.
      testTimeout: process.platform === 'win32' ? 15_000 : 5_000,
      // Process, filesystem, and local-Git integration tests intentionally run
      // real subprocesses. Bound file-level concurrency so the suite tests
      // lifecycle behavior instead of saturating the host process table.
      minWorkers: 1,
      maxWorkers: 2,
      // Tests use fake provider CLIs only; hide the machine's from every test.
      globalSetup: ['src/testSupport/providerCliIsolation.globalSetup.ts', 'src/testSupport/previewHost.globalSetup.ts'],
      setupFiles: ['src/testSupport/temporaryFolders.setup.ts', 'src/testSupport/providerCliIsolation.setup.ts'],
      include: [
        'src/**/*.{test,spec}.{ts,tsx}',
        'scripts/**/*.{test,spec}.mjs'
      ],
      exclude: ['src/renderer/**/*.dom.test.{ts,tsx}']
    }
  };
});

interface DevProxyTokenGlobal {
  __taskMonkiDevApiTokens?: Map<number, string>;
}

function devProxyToken(apiPort: number): string | undefined {
  const state = globalThis as typeof globalThis & DevProxyTokenGlobal;
  const tokens = (state.__taskMonkiDevApiTokens ??= new Map());
  const fresh = consumeDevApiToken(apiPort);
  if (fresh) tokens.set(apiPort, fresh);
  return tokens.get(apiPort);
}

function devApiOriginGuard(expectedOrigin: string): Plugin {
  return {
    name: 'task-monki-dev-api-origin-guard',
    configureServer(server) {
      server.middlewares.use('/api', (request, response, next) => {
        if (isAllowedDevRendererRequest(request.headers, expectedOrigin)) {
          next();
          return;
        }

        const requestId = randomUUID();
        response.writeHead(403, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'x-request-id': requestId
        });
        response.end(
          JSON.stringify({
            error: {
              code: 'INVALID_ORIGIN',
              message: 'Cross-site requests are not allowed.',
              retryable: false,
              requestId
            }
          })
        );
      });
    }
  };
}

function sendDevApiProxyError(response: import('node:http').ServerResponse): void {
  const requestId = randomUUID();
  response.writeHead(502, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-request-id': requestId
  });
  response.end(
    JSON.stringify({
      error: {
        code: 'DEV_API_UNAVAILABLE',
        message: 'The development API is unavailable.',
        retryable: true,
        requestId
      }
    })
  );
}

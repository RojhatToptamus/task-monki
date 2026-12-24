import React from 'react';
import { createRoot } from 'react-dom/client';
import { loadPlatform } from './api/platform/load';
import { App } from './ui/App';
import { AppProviders } from './ui/AppProviders';
// The interface and code faces ship with the app; nothing is fetched at runtime.
import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found.');
}

// One root on every platform: the page's platform, then the app on it.
const root = createRoot(rootElement);
void loadPlatform().then((platform) => root.render(
  <React.StrictMode>
    <AppProviders>
      <App platform={platform} />
    </AppProviders>
  </React.StrictMode>
));

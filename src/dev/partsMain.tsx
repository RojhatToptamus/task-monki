import { createRoot } from 'react-dom/client';
import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import '../renderer/styles.css';
import './parts.css';
import { PartsPage } from './parts';

createRoot(document.getElementById('root')!).render(<PartsPage />);

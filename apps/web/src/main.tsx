import '@fontsource/chakra-petch/600.css';
import '@fontsource/chakra-petch/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/700.css';
import '@xyflow/react/dist/style.css';
import './styles/tokens.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { readLocationRoute } from './app/router';
import { BRANDING } from './config/branding';
import { DiagHarness } from './diag/DiagHarness';

document.title = BRANDING.documentTitle;

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

// ?diag=1 is the B07a1 eyes harness route; the shell owns every other route.
const route = readLocationRoute();

createRoot(rootElement).render(
  <StrictMode>
    {route.diag ? <DiagHarness /> : <App />}
  </StrictMode>
);

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import AnalyzeWorker from './worker/analyze.worker.ts?worker&inline';
import { WorkerClient } from './worker/client.ts';
import { App } from './ui/App.tsx';
import './ui/theme.css';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found.');
}

// The production app supplies the Vite inline worker constructor; tests supply fakes.
const client = new WorkerClient(AnalyzeWorker);
client.start();

createRoot(rootEl).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);

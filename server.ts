import { config } from 'dotenv';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './server/app';

config({ path: ['.env.local', '.env'] });

async function start() {
  const app = createApiApp();
  if (process.env.NODE_ENV === 'production') {
    const dist = path.resolve('dist');
    app.use(express.static(dist));
    app.get(['/auth/reset-password', '/delete-account'], (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  }
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.info(`Rizz Voice is listening on http://localhost:${port}`));
}

void start().catch((error: unknown) => {
  console.error('Rizz Voice could not start.', error instanceof Error ? error.name : '');
  process.exitCode = 1;
});

import express, { type ErrorRequestHandler } from 'express';
import { createApiRouter, type HandlerOptions } from './handler.js';
import { createSupabaseStore } from './supabase-store.js';

export function createApiApp(options: HandlerOptions = { store: createSupabaseStore() }) {
  const app = express();
  app.disable('x-powered-by');

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const allowed = new Set(['https://localhost', 'capacitor://localhost']);
    if (process.env.PUBLIC_APP_URL) allowed.add(process.env.PUBLIC_APP_URL.replace(/\/$/, ''));
    if (origin && allowed.has(origin)) {
      res.vary('Origin');
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Authorization,Content-Type');
    }
    res.set('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.sendStatus(!origin || allowed.has(origin) ? 204 : 403);
      return;
    }
    next();
  });

  app.use('/api', express.json({ limit: '4mb' }), createApiRouter(options));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.', code: 'NOT_FOUND' });
  });
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = error?.status === 413 ? 413 : error?.type === 'entity.parse.failed' ? 400 : 503;
    if (status === 503) console.error('[Rizz Voice] API operation failed', error?.code ?? error?.name);
    res.status(status).json({
      error: status === 413 ? 'Request is too large.' : status === 400 ? 'Invalid JSON request.' : 'This service is temporarily unavailable.',
      code: status === 413 ? 'REQUEST_TOO_LARGE' : status === 400 ? 'INVALID_REQUEST' : 'SERVICE_UNAVAILABLE',
    });
  };
  app.use(handleError);
  return app;
}

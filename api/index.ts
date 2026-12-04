import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server/app.js';

const app = createApiApp();

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'https://localhost');
  const rewritten = url.searchParams.get('__voice_path');
  if (url.pathname === '/api/index' && rewritten) {
    url.searchParams.delete('__voice_path');
    req.url = '/api/' + rewritten.split('/').map(encodeURIComponent).join('/') + url.search;
  }
  app(req, res);
}

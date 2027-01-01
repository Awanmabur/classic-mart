import { Router } from 'express';
import { siteDictionaryScript } from '../i18n/site-language.js';

const router = Router();

// One small script per language, loaded by public/site-language.js.
router.get('/i18n/:code.js', (request, response) => {
  const script = siteDictionaryScript(String(request.params.code || '').toLowerCase());
  if (!script) return response.status(404).type('text/plain').send('Not found');
  response.set({
    'Content-Type': 'text/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
    ETag: script.etag,
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.fresh) return response.status(304).end();
  return response.send(script.body);
});

export default router;

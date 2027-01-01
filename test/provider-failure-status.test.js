import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { readableProviderFailures } from '../src/middleware/request.js';

test('provider failures never use the statuses Cloudflare replaces with its own page', async () => {
  const app = express();
  app.use(readableProviderFailures);
  app.get('/:code', (req, res) => res.status(Number(req.params.code)).send('our explanation'));
  for (const [sent, seen] of [[502, 503], [504, 503], [503, 503], [500, 500], [422, 422]]) {
    const response = await request(app).get(`/${sent}`);
    assert.equal(response.status, seen);
    assert.equal(response.text, 'our explanation');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';

const { clientIp } = await import('../src/middleware/client-ip.js');

function app() {
  const server = express();
  server.set('trust proxy', 1); // As in production: Caddy names its own peer.
  server.use(clientIp);
  server.get('/', (req, res) => res.send(req.ip));
  return server;
}
const seen = async headers => (await request(app()).get('/').set(headers)).text;

test('shoppers behind one Cloudflare edge keep their own addresses', async () => {
  assert.equal(await seen({ 'x-forwarded-for': '172.68.70.38', 'cf-connecting-ip': '41.210.1.2' }), '41.210.1.2');
  assert.equal(await seen({ 'x-forwarded-for': '172.68.70.38', 'cf-connecting-ip': '41.210.9.9' }), '41.210.9.9');
  assert.equal(await seen({ 'x-forwarded-for': '2606:4700::1', 'cf-connecting-ip': '2c0f:6d00::5' }), '2c0f:6d00::5');
});

test('a visitor who is not Cloudflare cannot choose an address', async () => {
  assert.equal(await seen({ 'x-forwarded-for': '203.0.113.7', 'cf-connecting-ip': '41.210.1.2' }), '203.0.113.7');
  assert.equal(await seen({ 'x-forwarded-for': '172.68.70.38, 203.0.113.7', 'cf-connecting-ip': '41.210.1.2' }), '203.0.113.7');
  assert.equal(await seen({ 'x-forwarded-for': '172.68.70.38', 'cf-connecting-ip': 'not-an-address' }), '172.68.70.38');
  assert.equal(await seen({ 'x-forwarded-for': '172.68.70.38' }), '172.68.70.38');
});

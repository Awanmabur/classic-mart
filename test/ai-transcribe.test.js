import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

test('a voice note becomes text, and unusable recordings are refused before any call', async () => {
  let seen = null, status = 200;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      seen = { url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString('latin1') };
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(status === 200 ? { text: ' nataka  viatu ' } : { error: { message: 'no' } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, { NODE_ENV: 'test', AI_PROVIDER: 'openai', AI_API_KEY: 'test-key', AI_BASE_URL: `http://127.0.0.1:${server.address().port}` });
  try {
    const { transcribeAudio, supportedAudioType } = await import('../src/services/ai-provider.js');
    const result = await transcribeAudio({ buffer: Buffer.from('OggS-sound'), contentType: 'audio/ogg; codecs=opus' });
    assert.equal(result.text, 'nataka viatu');
    assert.equal(seen.url, '/v1/audio/transcriptions');
    assert.equal(seen.auth, 'Bearer test-key');
    assert.match(seen.body, /name="model"\r\n\r\ngpt-transcribe/);
    assert.match(seen.body, /filename="recording\.ogg"/);
    assert.equal(supportedAudioType('text/html'), '');
    seen = null;
    await assert.rejects(transcribeAudio({ buffer: Buffer.from('x'), contentType: 'text/html' }), { code: 'AI_AUDIO_INVALID' });
    assert.equal(seen, null);
    status = 500;
    await assert.rejects(transcribeAudio({ buffer: Buffer.from('x'), contentType: 'audio/webm' }), { code: 'AI_PROVIDER_ERROR' });
  } finally { server.close(); }
});

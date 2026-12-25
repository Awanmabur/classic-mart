import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Settings are read once when the module loads, so each case runs in its own process.
const program = `
  const { AiModelRegistry } = await import('./src/models/index.js');
  AiModelRegistry.findOne = () => ({ sort: () => ({ lean: async () => null }) });
  const { describeListing, generateJson } = await import('./src/services/ai-provider.js');
  const out = {};
  try { out.listing = (await describeListing({ dataUrl: 'data:image/jpeg;base64,AA==', categories: [{ name: 'Bags', attributes: [{ key: 'material', label: 'Material', type: 'select', options: ['Leather', 'Canvas'] }] }, 'Shoes', 'Bags'], country: 'UG', role: 'seller' })).listing; } catch (error) { out.code = error.code; }
  try { await generateJson({ instructions: 'x', input: 'y', schemaHint: '{}' }); } catch (error) { out.chat = error.code; }
  console.log('RESULT' + JSON.stringify(out));
`;
async function run(model, provider = 'openai', failures = []) {
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      requests.push({ url: request.url, body: JSON.parse(body) });
      response.setHeader('content-type', 'application/json');
      const failure = failures[requests.length - 1];
      if (failure) { response.statusCode = failure; response.end(JSON.stringify({ error: { message: 'no' } })); return; }
      response.end(JSON.stringify({ output: [{ type: 'reasoning' }, { content: [{ type: 'output_text', text: JSON.stringify({ itemVisible: true, title: 'Canvas tote bag', description: 'A canvas tote bag with two handles.', category: 'Bags', tags: ['tote'], color: 'Beige' }) }] }] }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', program], { timeout: 30_000,
      env: { ...process.env, NODE_ENV: 'test', AI_PROVIDER: provider, AI_API_KEY: 'test-key', AI_CHAT_MODEL: model, AI_BASE_URL: `http://127.0.0.1:${server.address().port}` } });
    return { requests, result: JSON.parse(stdout.slice(stdout.lastIndexOf('RESULT') + 6)) };
  } finally { await new Promise(resolve => server.close(resolve)); }
}

test('one photo asks the model for a whole listing limited to the seller categories', async () => {
  const { requests, result } = await run('gpt-6-luna');
  assert.equal(result.listing.title, 'Canvas tote bag');
  const { url, body } = requests[0];
  assert.equal(url, '/v1/responses');
  assert.deepEqual(body.text.format.schema.properties.category.enum, ['Bags', 'Shoes', '']);
  assert.equal(body.text.format.strict, true);
  assert.equal(body.input[0].content[1].type, 'input_image');
  assert.deepEqual(body.reasoning, { effort: 'low' });
  assert.ok(requests.every(item => item.body.temperature === undefined), 'reasoning models refuse a temperature');
});

test('older models keep their temperature and a missing provider stays unavailable', async () => {
  const { requests } = await run('gpt-4o-mini');
  assert.ok(requests.length === 2 && requests.every(item => item.body.temperature === 0.2 && item.body.reasoning === undefined));
  const off = await run('gpt-6-luna', 'disabled');
  assert.equal(off.result.code, 'AI_PROVIDER_UNAVAILABLE');
  assert.equal(off.requests.length, 0);
});

test('the prompt lists the details each category asks for', async () => {
  const { requests } = await run('gpt-6-luna');
  assert.match(requests[0].body.instructions, /Bags: Material \(one of: Leather, Canvas\)/);
});

test('a failed photo reading is tried once more, and in plain form when the request itself was refused', async () => {
  const busy = await run('gpt-6-luna', 'openai', [503]);
  assert.equal(busy.result.listing.title, 'Canvas tote bag');
  assert.deepEqual(busy.requests[1].body, busy.requests[0].body);
  const refused = await run('gpt-6-luna', 'openai', [400]);
  assert.equal(refused.result.listing.title, 'Canvas tote bag');
  const { body } = refused.requests[1];
  assert.equal(body.text, undefined);
  assert.equal(body.reasoning, undefined);
  assert.match(body.input[0].content[0].text, /Categories: Bags \| Shoes/);
  const wrongKey = await run('gpt-6-luna', 'openai', [401]);
  assert.equal(wrongKey.result.code, 'AI_PROVIDER_ERROR');
  assert.equal(wrongKey.requests.length, 2, 'a wrong key is not tried again; the second request is the chat check');
});

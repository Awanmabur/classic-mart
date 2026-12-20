import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { csvCell } from '../src/core/csv.js';

test('formula-leading cells become literal text, including after whitespace, controls and BOM', () => {
  for (const value of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', ' =HYPERLINK("x")', '\t=1', '\r=1', '\u0000=1', '\uFEFF=1', '\n@x']) {
    assert.ok(csvCell(value).startsWith(`"'`), JSON.stringify(value));
  }
  assert.equal(csvCell('=HYPERLINK("https://example.invalid")'), `"'=HYPERLINK(""https://example.invalid"")"`);
});

test('ordinary values are quoted unchanged', () => {
  assert.equal(csvCell('Kampala, UG'), '"Kampala, UG"');
  assert.equal(csvCell(12500), '"12500"');
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell(undefined), '""');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('a=b'), '"a=b"');
});

test('exports use the shared cell rule instead of local formula checks', () => {
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
  const offenders = walk('src').filter(file => file.endsWith('.js') && file !== path.join('src', 'core', 'csv.js'))
    .filter(file => /\[=\+@-\]|\[=\+\\-@\]|\[=\+@\\-\]/.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, []);
});

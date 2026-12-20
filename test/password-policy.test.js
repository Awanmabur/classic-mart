import test from 'node:test';
import assert from 'node:assert/strict';
import { passwordProblem } from '../src/core/password-policy.js';
import { passwordChangeSchema, resetSchema, signUpSchema } from '../src/validation/identity.js';
import { userMessage } from '../src/core/errors.js';

test('accepts long passwords and passphrases without composition rules', () => {
  for (const password of [
    'correct horse battery staple',
    'mangoes ripen slowly in juba',
    'all lowercase but long enough',
    'Tr0ub4dor&3xyz',
    '839201746352',
    'ñandú café über straße',
  ]) assert.equal(passwordProblem(password), '', password);
});

test('refuses short, common, substituted, sequential and repeated passwords', () => {
  assert.match(passwordProblem('Short1!'), /at least 12/);
  assert.match(passwordProblem('x'.repeat(129) + 'abc'), /at most 128/);
  for (const password of ['Password2026!', 'P@ssw0rd1234', 'passwordpassword', 'Welcome@12345', 'iloveyou2024!', 'ClassicMart2026', 'Qwertyuiop12']) {
    assert.match(passwordProblem(password), /too common/, password);
  }
  for (const password of ['123456789012', 'abcdefghijkl', 'aaaaaaaaaaaa', 'abababababab', 'asdfghjklasd', '098765432109']) {
    assert.match(passwordProblem(password), /repeated or sequential/, password);
  }
});

test('refuses passwords built from the account email or name', () => {
  assert.match(passwordProblem('nyandeng2026!', { email: 'nyandeng@example.com' }), /too common/);
  assert.match(passwordProblem('Deng Akol 99', { name: 'Deng Akol' }), /too common/);
  assert.equal(passwordProblem('river stones at dusk', { email: 'nyandeng@example.com', name: 'Deng Akol' }), '');
});

test('signup, reset and password change schemas enforce the same policy with readable messages', () => {
  const signup = { name: 'Achol Garang', email: 'achol@example.com', phone: '+256700000000', password: 'achol garang 1', confirmPassword: 'achol garang 1', acceptTerms: 'on' };
  const refused = signUpSchema.safeParse(signup);
  assert.equal(refused.success, false);
  assert.match(userMessage(refused.error), /too common/);
  assert.equal(signUpSchema.safeParse({ ...signup, password: 'lanterns over the nile', confirmPassword: 'lanterns over the nile' }).success, true);
  const reset = resetSchema.safeParse({ publicId: 'usr_0123456789', code: '123456', password: 'Password2026!', confirmPassword: 'Password2026!' });
  assert.equal(reset.success, false);
  assert.match(userMessage(reset.error), /too common/);
  assert.equal(passwordChangeSchema.safeParse({ currentPassword: 'old', password: 'lanterns over the nile', confirmPassword: 'lanterns over the nile' }).success, true);
  assert.equal(userMessage(new Error('Plain failure')), 'Plain failure');
});

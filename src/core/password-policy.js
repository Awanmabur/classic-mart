// Password acceptance follows NIST SP 800-63B-4 (SEC-064..066): a length
// floor, no composition rules, and a check against common, sequential and
// context-specific choices. Passphrases with spaces and pasted passwords work.
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

// Base words that dominate breached-password corpora once digits, symbols and
// letter substitutions are removed ("Password2026!", "P@ssw0rd1234", ...).
const COMMON_WORDS = [
  'password', 'passwort', 'passwd', 'qwerty', 'qwertyuiop', 'asdfgh', 'asdfghjkl', 'zxcvbn', 'zxcvbnm',
  'iloveyou', 'welcome', 'letmein', 'admin', 'administrator', 'monkey', 'dragon', 'football', 'baseball',
  'soccer', 'sunshine', 'princess', 'starwars', 'whatever', 'trustno', 'master', 'shadow', 'superman',
  'batman', 'freedom', 'computer', 'login', 'hello', 'secret', 'changeme', 'default', 'abcdef', 'abcabc',
  'michael', 'jesus', 'jesuschrist', 'blessed', 'godisgood', 'charlie', 'jordan', 'liverpool', 'arsenal',
  'chelsea', 'manchester', 'barcelona', 'pokemon', 'naruto', 'samsung', 'iphone', 'google', 'facebook',
  'whatsapp', 'instagram', 'uganda', 'kampala', 'southsudan', 'juba', 'kenya', 'nairobi', 'classicmart',
  'classic', 'mart', 'marketplace', 'shopping', 'customer', 'seller', 'mypassword', 'newpassword',
  'pass', 'test', 'guest', 'user', 'root', 'access', 'secure', 'security', 'private', 'money', 'lovely',
];
const COMMON = new Set(COMMON_WORDS);
const SEQUENCES = ['abcdefghijklmnopqrstuvwxyz', '0123456789', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p'];
const LEET = { '@': 'a', '4': 'a', '8': 'b', '3': 'e', '6': 'g', '1': 'i', '!': 'i', '0': 'o', '$': 's', '5': 's', '7': 't', '+': 't', '2': 'z' };

const lettersOnly = value => value.replace(/[^a-z]/g, '');
const deLeet = value => value.replace(/[@483610!$57+2]/g, char => LEET[char]);

// True when the letters are made of known or contextual words with at most
// three other letters ("password" + "x", "deng" + "akol").
function dominatedBy(core, words) {
  if (!core) return false;
  if (COMMON.has(core)) return true;
  let rest = core;
  let removed = false;
  for (const word of [...new Set(words)].filter(word => word.length >= 4).sort((a, b) => b.length - a.length)) {
    if (rest.includes(word)) { rest = rest.split(word).join(''); removed = true; }
  }
  return removed && rest.length <= 3;
}

function sequential(value) {
  const compact = value.replace(/[^a-z0-9]/g, '');
  if (new Set(compact).size <= 2) return true;
  return SEQUENCES.some(sequence => {
    const looped = sequence.repeat(Math.ceil(compact.length / sequence.length) + 1);
    const reversed = [...looped].reverse().join('');
    return looped.includes(compact) || reversed.includes(compact);
  });
}

// Words a guesser would try for this account: email local part and name parts.
export function contextWords({ email = '', name = '' } = {}) {
  const local = String(email).toLowerCase().split('@')[0] || '';
  return [lettersOnly(local), ...String(name).toLowerCase().split(/\s+/).map(lettersOnly)].filter(word => word.length >= 4);
}

// Returns a user-facing reason the password is refused, or '' when accepted.
export function passwordProblem(password, context = {}) {
  const value = String(password ?? '');
  if ([...value].length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (value.length > PASSWORD_MAX_LENGTH) return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  const lower = value.toLowerCase();
  if (sequential(lower)) return 'Avoid repeated or sequential characters such as 111111 or abcdef.';
  const words = [...COMMON_WORDS, ...contextWords(context)];
  const trimmed = lower.replace(/^[^a-z@$!]+|[^a-z]+$/g, '');
  if (dominatedBy(lettersOnly(lower), words) || dominatedBy(lettersOnly(deLeet(trimmed)), words)) {
    return 'This password is too common or easy to guess. Try a longer phrase of unrelated words.';
  }
  return '';
}

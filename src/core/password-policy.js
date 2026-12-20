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
const SEQUENCES = ['abcdefghijklmnopqrstuvwxyz', '0123456789', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p'];
const LEET = { '@': 'a', '4': 'a', '8': 'b', '3': 'e', '6': 'g', '1': 'i', '!': 'i', '0': 'o', '$': 's', '5': 's', '7': 't', '+': 't', '2': 'z' };

const lettersOnly = value => value.replace(/[^a-z]/g, '');
// Undo substitutions inside words only ("p@ssw0rd"), so digits that follow a
// word ("password1234") stay digits.
const LEET_IN_WORD = /(?<=[a-z@483610!$57+2])[@483610!$57+2](?=[a-z@483610!$57+2]*[a-z])/g;
const deLeet = value => value.replace(LEET_IN_WORD, char => LEET[char]);

function sequential(value) {
  const compact = value.replace(/[^a-z0-9]/g, '');
  if (new Set(compact).size <= 2) return true;
  return SEQUENCES.some(sequence => {
    const looped = sequence.repeat(Math.ceil(compact.length / sequence.length) + 1);
    const reversed = [...looped].reverse().join('');
    return looped.includes(compact) || reversed.includes(compact);
  });
}

// True when the password is a known or contextual word plus little else:
// at most six other letters or digits, or only a repeated/sequential run
// ("password" + "2026", "deng" + "akol" + "99", "welcome" + "123456789").
function dominatedBy(value, words) {
  let rest = value;
  let removed = false;
  for (const word of [...new Set(words)].filter(word => word.length >= 4).sort((x, y) => y.length - x.length)) {
    if (rest.includes(word)) { rest = rest.split(word).join(' '); removed = true; }
  }
  if (!removed) return false;
  const remainder = rest.replace(/[^a-z0-9]/g, '');
  return remainder.length <= 6 || sequential(remainder);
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
  if (dominatedBy(lower, words) || dominatedBy(deLeet(lower), words)) {
    return 'This password is too common or easy to guess. Try a longer phrase of unrelated words.';
  }
  return '';
}

import { z } from 'zod';

// Sentences for the checks that do not carry their own. Without these, people
// read the validator's wording, such as "expected string to have >=3 characters".
const words = name => String(name).replace(/(?:Minor|Bps|PublicId|Id)$/, '').replaceAll('_', ' ')
  .replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().trim();

export function validationMessage(issue) {
  const field = words([...(issue.path || [])].reverse().find(part => typeof part === 'string') || '') || 'this field';
  const missing = issue.input === undefined || issue.input === null || issue.input === '';
  switch (issue.code) {
    case 'invalid_type': case 'invalid_union': return missing ? `Fill in ${field}.` : `Check ${field}. The value is not valid.`;
    case 'invalid_value': return missing ? `Choose ${field}.` : `Choose one of the options for ${field}.`;
    case 'invalid_format': return issue.format === 'email' ? 'Enter a valid email address.' : `Check ${field}. It is not in the right format.`;
    case 'unrecognized_keys': return 'This form has changed. Reload the page and try again.';
    case 'too_small': return missing ? `Fill in ${field}.`
      : issue.origin === 'string' ? `Write at least ${issue.minimum} characters for ${field}.`
        : issue.origin === 'array' || issue.origin === 'set' ? `Choose at least ${issue.minimum} for ${field}.`
          : issue.origin === 'date' ? `Choose a later date for ${field}.`
            : issue.inclusive ? `Enter ${issue.minimum} or more for ${field}.` : `Enter more than ${issue.minimum} for ${field}.`;
    case 'too_big': return issue.origin === 'string' ? `Use at most ${issue.maximum} characters for ${field}.`
      : issue.origin === 'array' || issue.origin === 'set' ? `Choose at most ${issue.maximum} for ${field}.`
        : issue.origin === 'date' ? `Choose an earlier date for ${field}.`
          : issue.inclusive ? `Enter ${issue.maximum} or less for ${field}.` : `Enter less than ${issue.maximum} for ${field}.`;
    case 'not_multiple_of': return `Enter a whole number for ${field}.`;
    default: return undefined;
  }
}

z.config({ customError: validationMessage });

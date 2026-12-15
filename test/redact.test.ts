import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { redact, scrubSecrets } from '../src/redact.js';

describe('redact', () => {
  it('removes credential fields and embedded secret strings', () => {
    const cleaned = redact({
      password: 'super-secret-password',
      identifier: 'alice',
      nested: { access_token: 'tok', epic: 'IX.D.FTSE.DAILY.IP' }
    });
    assert.deepEqual(cleaned, {
      password: '[redacted]',
      identifier: '[redacted]',
      nested: { access_token: '[redacted]', epic: 'IX.D.FTSE.DAILY.IP' }
    });
    const message = scrubSecrets('login failed for super-secret-password', ['super-secret-password']);
    assert.equal(message.includes('super-secret-password'), false);
  });
});

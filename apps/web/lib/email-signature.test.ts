import { resolveAccountSignature } from './email-signature';
import { describe, expect, it } from 'vitest';

describe('account signature precedence', () => {
  it('uses an explicit empty server signature instead of the old browser value', () => {
    expect(resolveAccountSignature({ first: '' }, 'first', 'Old signature')).toEqual({
      text: '',
      source: 'server',
    });
  });

  it('keeps the verified account browser value when the server has no entry', () => {
    expect(resolveAccountSignature({}, 'first', 'Browser signature')).toEqual({
      text: 'Browser signature',
      source: 'browser',
    });
  });

  it('uses the requested account only and never borrows another server signature', () => {
    const signatures = { first: 'First account', second: 'Second account' };
    expect(resolveAccountSignature(signatures, 'second', 'Old second')).toEqual({
      text: 'Second account',
      source: 'server',
    });
    expect(resolveAccountSignature(signatures, 'third', null)).toEqual({
      text: '',
      source: 'none',
    });
    expect(resolveAccountSignature(signatures, 'third', 'Third browser')).toEqual({
      text: 'Third browser',
      source: 'browser',
    });
  });
});

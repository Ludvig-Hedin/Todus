import { resolveMailRequestScope } from './mail-request-scope';
import { qualifyThreadId } from '@zero/shared';
import { describe, expect, it } from 'vitest';

describe('mail request account boundary', () => {
  it('separates equal provider IDs in different accounts without changing caller input', () => {
    const input = { id: qualifyThreadId('work', 'same-thread') };
    expect(resolveMailRequestScope('mail.get', input)).toEqual({
      connectionId: 'work',
      input: { id: 'same-thread' },
    });
    expect(input.id).toBe(qualifyThreadId('work', 'same-thread'));
    expect(
      resolveMailRequestScope('mail.get', { id: qualifyThreadId('personal', 'same-thread') })
        .connectionId,
    ).toBe('personal');
  });

  it('rejects conflicting account scopes and mixed-account bulk actions', () => {
    expect(() =>
      resolveMailRequestScope('mail.get', { id: qualifyThreadId('work', 'thread') }, 'personal'),
    ).toThrow();
    expect(() =>
      resolveMailRequestScope('mail.bulkDelete', {
        ids: [qualifyThreadId('work', 'one'), qualifyThreadId('personal', 'two')],
      }),
    ).toThrow();
    expect(() =>
      resolveMailRequestScope('mail.bulkArchive', {
        ids: [qualifyThreadId('work', 'one'), 'unscoped'],
      }),
    ).toThrow();
  });

  it('preserves native IDs and never decodes an unrelated entity ID', () => {
    expect(resolveMailRequestScope('mail.get', { id: 'native-thread' })).toEqual({
      connectionId: null,
      input: { id: 'native-thread' },
    });
    const id = qualifyThreadId('work', 'opaque-draft');
    expect(resolveMailRequestScope('drafts.get', { id }, 'work').input).toEqual({ id });
  });
});

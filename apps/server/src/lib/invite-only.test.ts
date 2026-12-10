import { describe, expect, it, vi } from 'vitest';

vi.mock('../env', () => ({ env: {} }));

import { isEmailInvited, isInviteOnly, parseInviteList } from './invite-only';

describe('invite-only sign-up gate', () => {
  it('lets everyone in when the gate is off', () => {
    expect(isInviteOnly({})).toBe(false);
    expect(isEmailInvited('anyone@example.com', {})).toBe(true);
    expect(isEmailInvited('anyone@example.com', { TODUS_INVITE_ONLY: 'false' })).toBe(true);
  });

  it('only allows listed emails when the gate is on', () => {
    const source = { TODUS_INVITE_ONLY: 'true', TODUS_INVITED_EMAILS: ' Friend@Example.com , other@x.io' };
    expect(isEmailInvited('friend@example.com', source)).toBe(true);
    expect(isEmailInvited('FRIEND@example.com ', source)).toBe(true);
    expect(isEmailInvited('other@x.io', source)).toBe(true);
    expect(isEmailInvited('stranger@example.com', source)).toBe(false);
  });

  it('supports whole-domain invites', () => {
    const source = { TODUS_INVITE_ONLY: 'TRUE', TODUS_INVITED_EMAILS: '@todus.app' };
    expect(isEmailInvited('team@todus.app', source)).toBe(true);
    expect(isEmailInvited('team@nottodus.app', source)).toBe(false);
  });

  it('refuses missing or malformed emails and an empty list', () => {
    const on = { TODUS_INVITE_ONLY: 'true', TODUS_INVITED_EMAILS: '' };
    expect(isEmailInvited('someone@example.com', on)).toBe(false);
    expect(isEmailInvited('', { ...on, TODUS_INVITED_EMAILS: 'a@b.c' })).toBe(false);
    expect(isEmailInvited(undefined, { ...on, TODUS_INVITED_EMAILS: 'a@b.c' })).toBe(false);
    expect(isEmailInvited('no-at-sign', { ...on, TODUS_INVITED_EMAILS: 'no-at-sign' })).toBe(false);
  });

  it('parses the list case-insensitively and drops blanks', () => {
    expect([...parseInviteList('A@b.c,, ,d@E.f')]).toEqual(['a@b.c', 'd@e.f']);
  });
});

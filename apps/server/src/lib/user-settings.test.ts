import { defaultUserSettings, mergeUserSettings, type SavedMailView } from './schemas';
import { readStoredSettings } from './user-settings';
import { describe, expect, it } from 'vitest';

const view: SavedMailView = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Client mail',
  query: 'subject:invoice',
  connectionId: 'first',
  folder: 'inbox',
  labelIds: [],
  grouping: 'threads',
};

describe('stored settings recovery', () => {
  it('recovers valid views without changing damaged records or other settings', () => {
    const stored = {
      ...defaultUserSettings,
      timezone: 'Europe/Stockholm',
      accountSignatures: { first: '', second: 'Second account' },
      savedMailViews: [view, { ...view, name: '' }, view],
    };
    const before = JSON.stringify(stored);
    const result = readStoredSettings(stored);
    expect(result.settingsReadError).toBeNull();
    expect(result.ignoredSavedMailViews).toBe(2);
    expect(result.settings.savedMailViews).toEqual([view]);
    expect(result.settings.timezone).toBe('Europe/Stockholm');
    expect(result.settings.accountSignatures).toEqual(stored.accountSignatures);
    expect(JSON.stringify(stored)).toBe(before);
  });

  it('adds compatible defaults for legacy records without protected fields', () => {
    const legacy = Object.fromEntries(
      Object.entries(defaultUserSettings).filter(
        ([key]) => key !== 'savedMailViews' && key !== 'accountSignatures',
      ),
    );
    const result = readStoredSettings(legacy);
    expect(result.settingsReadError).toBeNull();
    expect(result.settings.savedMailViews).toEqual([]);
    expect(result.settings.accountSignatures).toEqual({});
  });

  it('fails closed for malformed general settings or signature values', () => {
    expect(
      readStoredSettings({ ...defaultUserSettings, timezone: 42 }).settingsReadError,
    ).toBeTruthy();
    expect(
      readStoredSettings({
        ...defaultUserSettings,
        accountSignatures: { first: 42 },
      }).settingsReadError,
    ).toBeTruthy();
  });

  it('preserves protected fields when an ordinary merge omits them', () => {
    const current = {
      ...defaultUserSettings,
      accountSignatures: { first: '', second: 'Second account' },
      savedMailViews: [view],
    };
    const result = mergeUserSettings(current, { todusSignature: false });
    expect(result.accountSignatures).toEqual(current.accountSignatures);
    expect(result.savedMailViews).toEqual([view]);
    expect(result.todusSignature).toBe(false);
  });
});

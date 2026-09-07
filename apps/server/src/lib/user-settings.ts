import {
  defaultUserSettings,
  mergeUserSettings,
  userSettingsSchema,
  savedMailViewSchema,
  type SavedMailView,
} from './schemas';

// Old or damaged view records must not reset the rest of a user's settings.
export function readStoredSettings(value: unknown) {
  const record =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const general = userSettingsSchema.omit({ savedMailViews: true }).safeParse(record);
  const views: SavedMailView[] = [];
  let ignoredSavedMailViews = 0;
  const rawViews = record?.savedMailViews;
  if (Array.isArray(rawViews)) {
    for (const entry of rawViews) {
      const parsed = savedMailViewSchema.safeParse(entry);
      if (
        !parsed.success ||
        views.length === 20 ||
        views.some((view) => view.id === parsed.data.id)
      ) {
        ignoredSavedMailViews += 1;
      } else {
        views.push(parsed.data);
      }
    }
  } else if (rawViews !== undefined) {
    ignoredSavedMailViews = 1;
  }
  return {
    settings: general.success
      ? mergeUserSettings(undefined, { ...general.data, savedMailViews: views })
      : defaultUserSettings,
    ignoredSavedMailViews,
    settingsReadError: general.success
      ? null
      : 'Stored settings could not be read. They have not been changed.',
  };
}

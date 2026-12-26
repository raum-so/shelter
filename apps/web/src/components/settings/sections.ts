import type { Translate } from '@/i18n';

export const sectionLabels = (t: Translate) => ({
  branding: t('Branding', 'Branding'),
  cloudflare: t('Cloudflare & routing', 'Cloudflare & Routing'),
  github: 'GitHub',
  smtp: t('Email & SMTP', 'E-Mail & SMTP'),
  api: 'API & CLI',
  security: t('Security', 'Sicherheit'),
  builds: t('Builds', 'Builds'),
  updates: t('Updates', 'Updates'),
});

export type SettingsSection = keyof ReturnType<typeof sectionLabels>;

export function settingsDestinations(t: Translate) {
  const labels = sectionLabels(t);
  return (Object.keys(labels) as SettingsSection[]).map(key => ({
    key, label: labels[key], to: `/settings/${key}`,
  }));
}

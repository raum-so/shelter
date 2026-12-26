import type { Translate } from '@/i18n';

export const sectionLabels = (t: Translate) => ({
  branding: t('Branding', 'Aussehen'),
  cloudflare: t('Web addresses', 'Webadressen'),
  github: 'GitHub',
  smtp: t('Email', 'E-Mail'),
  api: t('AI & access', 'KI & Zugriffe'),
  security: t('Security', 'Sicherheit'),
  builds: t('Builds', 'Speicher für Builds'),
  updates: t('Updates', 'Updates'),
});

export type SettingsSection = keyof ReturnType<typeof sectionLabels>;

export const sectionGuides = (t: Translate) => ({
  branding: t('Change the name, logo and colors everyone sees in Shelter.', 'Lege fest, welchen Namen, welches Logo und welche Farben alle in Shelter sehen.'),
  cloudflare: t('Connect Cloudflare so people can reach your sites and this panel at your own addresses.', 'Verbinde Cloudflare, damit deine Websites und dieses Panel eigene Webadressen bekommen.'),
  github: t('Connect GitHub to publish your code and choose which projects update automatically.', 'Verbinde GitHub, um Code zu veröffentlichen. Im Projekt wählst du, ob das automatisch passiert.'),
  smtp: t('Choose the sender and mail server for messages such as sign-in links.', 'Lege fest, über welches Konto deine Dienste E-Mails wie Anmeldelinks verschicken.'),
  api: t('Connect Codex or other tools and decide what each one can read or change.', 'Verbinde Codex oder andere Werkzeuge und entscheide, was sie lesen oder ändern dürfen.'),
  security: t('Change your password, add a second sign-in step and review recent activity.', 'Ändere dein Passwort, richte einen zweiten Anmeldeschritt ein und prüfe die letzten Zugriffe.'),
  builds: t('Choose how much memory Shelter can use to prepare a new version of a site.', 'Lege fest, wie viel Arbeitsspeicher Shelter zum Vorbereiten einer neuen Version nutzen darf.'),
  updates: t('See which version of Shelter is running and check for a verified update.', 'Prüfe, welche Version von Shelter läuft und ob ein geprüftes Update bereitsteht.'),
}) satisfies Record<SettingsSection, string>;

export const sectionHelp = (t: Translate) => ({
  cloudflare: t('A domain is a name such as example.com. A Cloudflare tunnel sends visits to the right server without opening a public port.', 'Eine Domain ist ein Name wie beispiel.de. Ein Cloudflare-Tunnel leitet Besuche zum richtigen Server, ohne einen öffentlichen Port zu öffnen.'),
  github: t('A repository is a project folder on GitHub with a history of changes. You choose which folders Shelter can access.', 'Ein Repository ist ein Projektordner auf GitHub mit allen bisherigen Änderungen. Du wählst, welche Ordner Shelter sehen darf.'),
  api: t('Use the plugin for Codex. An API lets programs talk to Shelter. The CLI lets you do the same from a terminal.', 'Für Codex gibt es das Plugin. Über die API können Programme mit Shelter arbeiten. Die CLI ist dafür da, Befehle im Terminal einzugeben.'),
  smtp: t('SMTP is how apps send mail through your provider. You can find the server and port in your provider’s outgoing mail settings.', 'SMTP ist der Versandweg für E-Mails. Server und Port findest du bei deinem Anbieter unter „Postausgang“.'),
  builds: t('A build prepares your files for publishing. This limit only applies during preparation. Set the memory for a running site in its project.', 'Beim Build bereitet Shelter deine Dateien für die Veröffentlichung vor. Das Limit gilt nur dafür. Den Speicher der laufenden Website stellst du im Projekt ein.'),
  security: t('With two-step sign-in, a code from your phone protects your account even if someone learns your password.', 'Mit dem zweiten Anmeldeschritt schützt ein Code auf deinem Handy dein Konto, selbst wenn jemand dein Passwort kennt.'),
  branding: t('The preview shows your changes. Saving applies them to this panel and sign-in pages. Your websites keep their own design.', 'Prüfe die Vorschau vor dem Speichern. Die Gestaltung gilt für dieses Panel und die Anmeldung. Deine Websites behalten ihr Design.'),
  updates: t('An update changes Shelter itself. Your projects have separate versions that you publish from each project.', 'Ein Update betrifft Shelter selbst. Neue Versionen deiner Websites veröffentlichst du im jeweiligen Projekt.'),
}) satisfies Record<SettingsSection, string>;

const keywords: Record<SettingsSection, string> = {
  branding: 'Branding Design Logo Farben Colors', cloudflare: 'Cloudflare Domain DNS Routing Tunnel',
  github: 'Repository Git', smtp: 'SMTP Mailserver', api: 'API CLI Token', security: 'MFA 2FA Passwort Password',
  builds: 'RAM Memory Arbeitsspeicher', updates: 'Version Update',
};

export function settingsDestinations(t: Translate) {
  const labels = sectionLabels(t);
  return (Object.keys(labels) as SettingsSection[]).map(key => ({
    key, label: labels[key], to: `/settings/${key}`, keywords: keywords[key],
  }));
}

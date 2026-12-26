import type { Translate } from '@/i18n';

export const projectHelp = (t: Translate) => ({
  repository: t('A Git repository is a project folder with a history of changes. Copy its HTTPS address from the page that hosts your code.', 'Ein Git-Repository ist ein Projektordner mit allen bisherigen Änderungen. Kopiere seine HTTPS-Adresse auf der Seite, auf der dein Code liegt.'),
  branch: t('A branch is a separate line of work. Choose the one that contains the version you want to publish, often “main”.', 'Ein Branch ist ein eigener Entwicklungszweig. Wähle den mit der Version, die online gehen soll. Oft heißt er „main“.'),
  build: t('Shelter prepares your files before the site goes online. Use automatic detection unless your project needs a specific setup.', 'Shelter bereitet deine Dateien für die Website vor. Lass die automatische Erkennung an, wenn dein Projekt keine besonderen Vorgaben hat.'),
  directory: t('If the site is in a subfolder, enter its path, for example “apps/web”. Otherwise keep the default.', 'Liegt deine Website in einem Unterordner, trage dessen Pfad ein, etwa „apps/web“. Sonst lass die Voreinstellung stehen.'),
  dockerfile: t('A Dockerfile tells Shelter how to prepare and start the app. Enter the path to this file inside your project folder.', 'Ein Dockerfile beschreibt, wie die App vorbereitet und gestartet wird. Gib den Pfad zu dieser Datei im Projektordner an.'),
  port: t('The port is the internal number where your app receives requests, for example 3000. Find it in the app’s start settings.', 'Der Port ist die interne Nummer, unter der deine App Anfragen annimmt, etwa 3000. Sie steht in den Starteinstellungen der App.'),
  health: t('Shelter visits this path to check if the app responds before going live. Choose a page that opens without signing in.', 'Vor der Freigabe ruft Shelter diesen Pfad auf und prüft, ob die App antwortet. Wähle eine Seite, die ohne Anmeldung erreichbar ist.'),
  variable: t('A variable is a named value your app reads, such as a database address. Only add the names your app expects. Keep secret values out of browser code.', 'Eine Variable ist ein Wert mit Namen, etwa die Datenbankadresse. Verwende die Namen aus deiner App. Geheime Werte dürfen nicht im Browser landen.'),
  domain: t('A domain is a web address such as example.com. A subdomain adds a name in front, for example shop.example.com.', 'Eine Domain ist eine Webadresse wie beispiel.de. Eine Subdomain stellt einen Namen davor, etwa shop.beispiel.de.'),
});

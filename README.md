# Tagwerk

Ein persönlicher Planer für Aufgaben, Termine, Routinen, Projekte und Notizen, gestaltet im Retro-Futurismus der 1960er.

- Läuft als installierbare Web-App: im Browser öffnen und „App installieren" wählen.
- Funktioniert nach dem ersten Öffnen auch ohne Internet.
- Alle Einträge bleiben auf dem eigenen Gerät (Browser-Speicher). Es gibt keinen Server, keine Anmeldung und keine Synchronisierung.
- Unter „Daten sichern" lässt sich eine Sicherungsdatei herunterladen und wieder einspielen.

## Aufbau

| Datei | Zweck |
| --- | --- |
| `index.html` | Die ganze App: Gestaltung und Logik in einer Datei |
| `sw.js` | Hält die App für den Offline-Betrieb vor. Bei jeder Änderung `VERSION` erhöhen |
| `manifest.webmanifest` | Name, Symbole und Farben für die Installation |
| `fonts/` | Schriften Michroma und Jost (SIL Open Font License, Lizenztexte liegen bei) |
| `icons/` | App-Symbole |

## Benachrichtigungen

Pünktliche Erinnerungen kommen über einen kleinen Push-Server im eigenen Cloudflare-Konto. Die Anleitung steht in `push.html`, der Code des Servers in `push/worker.js`. Der Server speichert nur Titel und Uhrzeit der Erinnerungen und die Anmeldung des Geräts.

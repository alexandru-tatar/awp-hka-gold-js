---
name: portal
description: Verwenden beim Anlegen einer neuen Web-App im Portal und bei Anmeldung (Login), Rollen, Menü, manifest.json, Links und Seitenrahmen, beim Speichern von Daten (Datenbank, Migration, SQLite), und wenn die App fertig ist und ins Portal soll, zum Beispiel bei „Fertig. Bring sie ins Portal.“ oder beim Pull Request.
---

# Portal

Die App läuft im HKA Portal. Das Portal meldet die Person an, zeichnet den Seitenrahmen und das Menü und entscheidet, wer die App sehen darf. Ihre App baut nichts davon nach.

## Regeln

| ID | Regel | Stufe |
|---|---|---|
| R-PORT-1 | Kein eigenes Login, Passwort oder eigene Token-Prüfung. | muss |
| R-PORT-2 | Wer die Person ist, kommt nur aus `portal.user`; jede Seite verlangt Anmeldung. | muss |
| R-PORT-3 | Links nur über `portal.url(...)`; keine Adressen, die mit `/` beginnen. | muss |
| R-PORT-4 | `manifest.json` ist vollständig und aktuell (Name und Menütext auf Deutsch und Englisch, Kategorie, Rollen, Version). | muss |
| R-PORT-5 | `/healthz` bleibt unverändert; `platform_sdk/` wird nicht verändert. | muss |
| R-PORT-6 | Die App setzt und liest keine Cookies. | muss |
| R-PORT-7 | Rollen im Manifest sind die kleinste Gruppe, die die App braucht. | soll |
| R-PORT-8 | Das Datenbank-Schema ändert sich nur über eine neue, nummerierte Migration; vorhandene Migrationen und Daten bleiben erhalten. | muss |

## So geht es im JavaScript-Starter

1. **Anmeldung:** Es gibt kein eigenes Login, kein Passwort und keine eigene Token-Prüfung. `portal.install(app)` steht vor allen Routen und bleibt dort.
2. **Person:** Wer angemeldet ist, steht nur in `req.portal.user` (`sub`, `name`, `roles`). Lesen Sie die Rolle nie aus der Adresse oder aus einem Formular.
3. **Rollen:** Eine Seite für bestimmte Rollen schützen Sie mit `portal.requires("student")`. Tragen Sie im Manifest die kleinste Gruppe ein, die die App braucht. Fragen Sie, wer die App sehen darf. Rollen heißen zum Beispiel `student`, `employee` und `professor`. Erlaubt sind nur Namen aus dem Rollenverzeichnis der Plattform.
4. **Links:** Links bauen Sie mit `portal.url("/pfad")`. Schreiben Sie nie eine Adresse, die mit `/` beginnt.
5. **Manifest:** `manifest.json` ist vollständig und aktuell. Unbekannte Felder werden abgelehnt.
6. **Unverändert lassen:** `/healthz` und den Ordner `platform_sdk/`.
7. **Keine Cookies:** Die App setzt und liest keine. Zustand liegt auf dem Server, nicht beim Browser.
8. **Keine Login-Bibliotheken:** zum Beispiel `passport`, `jsonwebtoken`, `bcrypt`, `express-session`, `cookie-parser`.
9. **Dateien des Starters behalten:** Schreiben Sie die erste Seite in die vorhandene Vorlage `src/views/page.njk` und die Routen in `src/routes.js`. Weitere Seiten legen Sie als neue Dateien daneben an. Benennen oder löschen Sie `src/app.js`, `src/routes.js`, `src/server.js`, `src/db.js`, `src/views/page.njk`, `src/static/app.css`, `tests/app.test.js` und `tests/db.test.js` nicht. Der Selbsttest und die Pipeline erwarten diese Dateien. In `src/db.js` ergänzen Sie nur `MIGRATIONS`.
10. **Daten speichern:** Daten liegen in SQLite unter `DATA_DIR`. Öffnen Sie die Datenbank nur mit `db.connect(...)` aus `src/db.js`. Die Datei stellt WAL, `busy_timeout` und Fremdschlüssel selbst ein. Ändern Sie das Schema nur mit einem neuen Eintrag am Ende von `MIGRATIONS`. Vorhandene Einträge ändern oder löschen Sie nie. Nehmen Sie bevorzugt `ADD COLUMN` und neue Tabellen. Eine Tabelle neu aufbauen ist nur im Ausnahmefall erlaubt. Zu jeder Migration gehört ein Test mit einer alten Datenbank, wie in `tests/db.test.js`.
11. **Kurze Transaktionen:** Ein Aufruf `db.connect((conn) => { … })` ist eine Transaktion. Halten Sie ihn kurz und schachteln Sie keine Aufrufe ineinander. Rufen Sie darin keine Schnittstelle auf. Doppelte Einträge verhindert eine `UNIQUE`-Regel in der Datenbank, keine Abfrage vorher.
12. **Kein await in der Transaktion:** `node:sqlite` arbeitet synchron. Die Funktion für `db.connect` ist deshalb nie `async` und enthält kein `await`. Die Route selbst darf `async` sein. Jeder Aufruf hält den Server kurz an, also nur wenige Zeilen je Aufruf.
13. **Wenig personenbezogene Daten:** Speichern Sie nur, was die App wirklich braucht. Für die Person reicht meist `req.portal.user.sub`. Den Namen holen Sie beim Anzeigen aus `req.portal.user`.

```js
const portal = Portal.fromEnv();
const app = express();
portal.install(app); // Anmeldung und /healthz: vor allen Routen, nicht entfernen

router.get("/", portal.requires("student"), async (req, res) => {
  const user = req.portal.user; // einzige Quelle für Name und Rollen
  // …
});
```

```js
// src/db.js (Ausschnitt): nur hinten anhängen, nie ändern
const MIGRATIONS = [
  "CREATE TABLE buchung (id INTEGER PRIMARY KEY, person TEXT NOT NULL, raum TEXT NOT NULL, datum TEXT NOT NULL)",
  "ALTER TABLE buchung ADD COLUMN zeitfenster TEXT NOT NULL DEFAULT ''",
  "CREATE UNIQUE INDEX buchung_einmalig ON buchung (raum, datum, zeitfenster)",
];
```

```js
// src/routes.js (Ausschnitt): kurze Transaktion, synchron, ohne await
const express = require("express");
const db = require("./db");

const UNIQUE_VERLETZT = 2067; // SQLITE_CONSTRAINT_UNIQUE

/** false, wenn das Zeitfenster schon vergeben ist (UNIQUE-Regel). */
function buchen(person, raum, datum, zeitfenster) {
  try {
    db.connect((conn) => {
      conn
        .prepare("INSERT INTO buchung (person, raum, datum, zeitfenster) VALUES (?, ?, ?, ?)")
        .run(person, raum, datum, zeitfenster);
    });
  } catch (error) {
    if (error.errcode === UNIQUE_VERLETZT) return false;
    throw error;
  }
  return true;
}

router.post("/buchen", express.urlencoded({ extended: false }), async (req, res) => {
  const { raum, datum, zeitfenster } = req.body;
  if (!buchen(req.portal.user.sub, raum, datum, zeitfenster)) {
    // Seite mit der Meldung „Das Zeitfenster ist schon gebucht.“ zeigen
  }
  res.redirect(303, portal.url("/"));
});
```

```json
{
  "slug": "noten",
  "name": "Noten-Übersicht",
  "name_en": "Grades overview",
  "category": "Studium",
  "menu": { "label": "Meine Noten", "label_en": "My grades", "icon": "grades" },
  "roles": ["student"],
  "adapters": ["noten:read"],
  "version": "1.0.0"
}
```

Pflichtfelder sind `slug`, `name`, `name_en`, `category`, `menu` (mit `label`, `label_en` und `icon`), `roles` und `version`. Name und Menütext gibt es auf Deutsch und auf Englisch. Erlaubt sind:

| Feld | Werte |
|---|---|
| `slug` | Kleinbuchstaben, Ziffern, Bindestrich; 3 bis 31 Zeichen; beginnt mit einem Buchstaben |
| `name`, `name_en` | Name der App auf Deutsch und auf Englisch; 1 bis 60 Zeichen |
| `menu.label`, `menu.label_en` | Text im Menü auf Deutsch und auf Englisch; 1 bis 40 Zeichen |
| `category` | `Studium`, `Verwaltung`, `Kommunikation`, `Sonstiges` |
| `menu.icon` | `grades`, `mail`, `calendar`, `document`, `people`, `book`, `room`, `settings`, `info` |
| `roles` | mindestens eine Rolle aus dem Rollenverzeichnis, zum Beispiel `student` |
| `adapters` | optional; Form `system:recht`, zum Beispiel `noten:read`, `mail:send` |
| `version` | drei Zahlen mit Punkt, zum Beispiel `1.0.0` |

Quelle ist `schemas/manifest.schema.json` im Portal. Weicht dieser Text davon ab, gilt das Schema.

## Fertigstellen

1. Führen Sie `make lint` und `make test` aus und beheben Sie alle Fehler.
2. Erklären Sie der Person in zwei oder drei Sätzen, was ein Pull Request ist: eine Bitte, die Änderung in den Hauptzweig zu übernehmen. Eine zweite Person liest sie und gibt sie frei. Erst bei grüner Pipeline und mit Freigabe wird sie übernommen. In GitLab heißt er „Merge Request“.
3. Legen Sie den Pull Request an.

## Gut / schlecht

| Schlecht | Gut |
|---|---|
| eigenes Anmeldeformular, `passport`, `jsonwebtoken` | `req.portal.user` |
| Die Rolle wird aus der Adresse `?rolle=prof` gelesen | `portal.requires("professor")` und `req.portal.user.roles` |
| `<a href="/noten">` | `<a href="{{ notenUrl }}">` in der Vorlage; im Code `{ notenUrl: portal.url("/noten") }` übergeben |
| `"roles": []` oder das Feld fehlt | `"roles": ["student"]` |
| eine Datei in `platform_sdk/` bearbeitet | `platform_sdk/` unverändert lassen |
| Antwort enthält `Set-Cookie: theme=dark` | Einstellungen auf dem Server speichern oder weglassen |
| App für Noten mit den Rollen „Studierende“ und „Mitarbeitende“ | `"roles": ["student"]` |
| vorhandene Migration umgeschrieben oder Schema von Hand geändert | neuer Eintrag am Ende von `MIGRATIONS`, dazu ein Test mit alter Datenbank |
| `DROP TABLE` und neu anlegen, um eine Spalte zu ergänzen | `ALTER TABLE buchung ADD COLUMN zeitfenster TEXT NOT NULL DEFAULT ''` |
| erst mit `SELECT` prüfen, ob der Raum frei ist, dann `INSERT` | `UNIQUE (raum, datum, zeitfenster)` und Fehler `errcode` 2067 abfangen |
| `db.connect(...)` in einem zweiten `db.connect(...)` oder um einen Aufruf einer Schnittstelle | ein kurzer Aufruf je Aktion; Schnittstellen vorher aufrufen |
| `db.connect(async (conn) => { await … })` | Funktion ohne `async` und ohne `await`, nur die Datenbank-Befehle |
| Name und E-Mail der Person in jeder Zeile gespeichert | nur `req.portal.user.sub` speichern, den Namen beim Anzeigen aus `req.portal.user` |

## Prüfungen, die das absichern

A = automatisch, H = halbautomatisch (eine Person bestätigt), M = manuell (eine Person prüft). Die Prüfstellen stehen in `.agents/skills/README.md`.

| ID | Prüfung |
|---|---|
| R-PORT-1 | A (`lint`: verbotene Bibliotheken) |
| R-PORT-2 | A (`konf`: jede Route liefert ohne Anmeldung 401) |
| R-PORT-3 | A (`lint`) |
| R-PORT-4 | A (`ci`: Schema-Prüfung) |
| R-PORT-5 | A (`ci`: Prüfsumme, Routenliste) |
| R-PORT-6 | A (`konf`) |
| R-PORT-7 | M (`prf`) |
| R-PORT-8 | A (`test`: Beispieltest migriert eine alte Datenbank; `ci`: Selbsttest Starter) |

## Vor dem Abschluss

- [ ] Kein eigenes Login, `portal.install(app)` steht vor allen Routen
- [ ] Die Person kommt nur aus `req.portal.user`
- [ ] Alle Links laufen über `portal.url(...)`
- [ ] `manifest.json` ist vollständig, die Rollen sind so klein wie möglich
- [ ] `/healthz` und `platform_sdk/` sind unverändert
- [ ] Keine Cookies
- [ ] Die Dateien des Starters sind noch da, nichts ist umbenannt (`src/views/page.njk`, `src/routes.js`, `src/db.js`, `tests/app.test.js`, `tests/db.test.js`)
- [ ] Schema-Änderungen nur als neuer Eintrag am Ende von `MIGRATIONS`, mit Test gegen eine alte Datenbank
- [ ] `db.connect(...)` kurz, ohne `async` und ohne `await` in der Funktion
- [ ] `make lint` und `make test` laufen ohne Fehler

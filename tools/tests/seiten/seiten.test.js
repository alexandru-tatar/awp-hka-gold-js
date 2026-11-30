"use strict";

/**
 * Seitenprüfung der App (HKA-81): jede Seite im Entwicklungsmodus mit Fake-Daten, auf Deutsch und Englisch.
 *
 * Die Seiten stehen in tests/seiten.json; jede GET-Route der App muss dort stehen. Die App startet wie mit
 * make dev. Für jede Seite prüft der Browser die Seite selbst, jeden Dialog, den ein Knopf mit data-dialog-open
 * öffnet, und die eigenen Zustände aus tests/seiten.json (pruefer.js). Je Regel gibt es eine Prüfung mit einem
 * Fall je Seite, Sprache und Testperson. Rot: muss-Regeln und axe-Funde serious/critical. Warnung: soll-Regeln (R-UI-4, R-DES-5)
 * und axe-Funde moderate/minor; sie stehen im Bericht mit „!“, der Lauf bleibt grün.
 * Alle Befunde stehen zusätzlich in build/pruefberichte/seiten-befunde-aktuell.md.
 */

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const pruefer = require("./pruefer");

const FAELLE = pruefer.faelle();
let lauf = null;
let negativ = null;

let startFehler = null; // App oder Browser startet nicht: jeder Fall meldet es (wie die Fixture in Python)

before(async () => {
  if (!FAELLE.length) return;
  try {
    const b = await pruefer.browser();
    const { basis, stop } = await pruefer.app();
    try {
      lauf = {};
      for (const fall of FAELLE) lauf[fall.id] = await pruefer.pruefe(b, basis, fall);
      // Negativfall (Abnahmekriterium 1): erste Seite mit eingebauten Verstößen, nicht in der Befundliste
      negativ = await pruefer.pruefe(b, basis, FAELLE[0], pruefer.NEGATIVFALL);
    } finally {
      await stop();
    }
    pruefer.schreibeBefunde(lauf);
  } catch (error) {
    startFehler = error;
  }
});
after(pruefer.schliessen);

/** Befunde zu diesen Regeln (leer: axe-Funde ohne eigene Regel), ohne die durch eine Ausnahme gedeckten. */
function fundeZu(ergebnis, regeln) {
  const treffer = (b) => (regeln.length ? regeln.includes(b.regel) : b.regel === null);
  return ergebnis.funde.filter(([, b]) => treffer(b) && (b.ausnahme === null || b.ausnahme === undefined));
}

/** Die roten Befunde, an denen die Prüfung zu diesem Eintrag aus pruefungen.json scheitert. */
function roteBefunde(ergebnis, regeln) {
  return fundeZu(ergebnis, regeln).filter(([, b]) => b.stufe === "rot");
}

function meldung(funde) {
  const [zustand, befund] = funde[0];
  return `${zustand}: ${pruefer.zeile(befund)}${funde.length > 1 ? ` (+${funde.length - 1} weitere)` : ""}`;
}

/** Wie `pruefung` in common.js, aber mit dem Testkontext für Warnungen (t.diagnostic, siehe report.js). */
function pruefung(bereich, titel, regeln, fn) {
  const name = (fall) => [bereich, titel, regeln.join(", "), fall].join(" | ");
  // Seitenliste fehlt oder ist fehlerhaft: jede Prüfung einmal übersprungen, Grund im Bericht
  if (!FAELLE.length) test(name("keine Seiten"), { skip: pruefer.OHNE_SEITEN }, () => {});
  for (const fall of FAELLE) {
    test(name(fall.id), (t) => {
      if (startFehler) throw startFehler;
      return fn(fall, t);
    });
  }
}

test("Seiten | Seitenliste tests/seiten.json passt zu den Routen der App |  | ", () => {
  const { daten, probleme } = pruefer.seitenliste();
  const alle = [...pruefer.abgleich(daten, pruefer.routen()), ...probleme]; // fehlende Seiten zuerst
  const weitere = alle.length > 1 ? ` (+${alle.length - 1} weitere)` : "";
  assert.ok(!alle.length, [`${alle[0]}${weitere}`, ...alle.slice(1)].join("\n"));
});

pruefung("Seiten", "Jede Seite und jeder Zustand lädt im Entwicklungsmodus (Status 200, HTML)", [], (fall) => {
  assert.ok(!lauf[fall.id].fehler, lauf[fall.id].fehler);
});

test("Seiten | Negativfall: fehlendes Label, „OK“ und Kontrast werden rot |  | ", { skip: !FAELLE.length && pruefer.OHNE_SEITEN }, () => {
  if (startFehler) throw startFehler;
  assert.ok(!negativ.fehler, negativ.fehler);
  const erwartet = /data-hka-erwartet="([^"]*)"/.exec(pruefer.NEGATIVFALL)[1].split(",").sort();
  const rot = [...new Set(pruefer.AKTIV.flatMap((e) => roteBefunde(negativ, e.regeln).map(([, b]) => `${b.regel}:rot`)))].sort();
  assert.deepEqual(rot, erwartet, `rot: ${rot.join(", ") || "nichts"}, erwartet ${erwartet.join(", ")}`);
});

test("Seiten | Ausnahmen aus tests/seiten.json greifen (Abschnitt „Ausnahmen“) |  | ", (t) => {
  const alle = pruefer.ausnahmen();
  if (!alle.length) return;
  if (startFehler) throw startFehler;
  for (const a of alle) {
    const treffer = Object.entries(lauf).flatMap(([id, e]) => e.funde.filter(([, b]) => b.ausnahme === a.nr).map(() => id));
    const faelle = [...new Set(treffer)].sort();
    const wo = treffer.length ? `greift bei ${treffer.length} Befunden (${faelle.join(", ")})` : "greift nicht";
    // Abschnitt „Ausnahmen“ im Prüfbericht (report.js)
    t.diagnostic(`Ausnahme: ${a.nr}. ${a.regel} · ${a.seite} · ${a.element} · ${wo}\nBegründung: ${a.begruendung}`);
    if (!treffer.length) t.diagnostic(`Warnung: Ausnahme ${a.nr} (${a.regel} ${a.element}) greift nicht: entfernen`);
  }
});

// Eine Prüfung je aktivem Eintrag in tools/seiten/pruefungen.json (in beiden Golden Mastern gleich)
for (const { bereich, titel, regeln } of pruefer.AKTIV) {
  pruefung(bereich, titel, regeln, (fall, t) => {
    const ergebnis = lauf[fall.id];
    if (ergebnis.fehler) return t.skip("Seite nicht geladen");
    const funde = fundeZu(ergebnis, regeln);
    const rot = roteBefunde(ergebnis, regeln);
    assert.ok(!rot.length, rot.length ? meldung(rot) : "");
    if (funde.length) t.diagnostic(`Warnung: ${meldung(funde)}`);
  });
}

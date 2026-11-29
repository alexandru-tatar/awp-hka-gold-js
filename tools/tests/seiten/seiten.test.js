"use strict";

/**
 * Seitenprüfung der App (HKA-81): jede Seite im Entwicklungsmodus mit Fake-Daten, auf Deutsch und Englisch.
 *
 * Die App startet wie mit make dev. Für jede Seite prüft der Browser die Seite selbst und jeden Dialog,
 * den ein Knopf mit data-dialog-open öffnet (pruefer.js). Je Regel gibt es eine Prüfung mit einem Fall je
 * Seite und Sprache. Rot: muss-Regeln und axe-Funde serious/critical. Warnung: soll-Regeln (R-UI-4, R-DES-5)
 * und axe-Funde moderate/minor; sie stehen im Bericht mit „!“, der Lauf bleibt grün.
 * Alle Befunde stehen zusätzlich in build/pruefberichte/seiten-befunde-aktuell.md.
 */

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const pruefer = require("./pruefer");

const FAELLE = pruefer.faelle();
let lauf = null;

before(async () => {
  const { basis, stop } = await pruefer.app();
  try {
    const b = await pruefer.browser();
    lauf = {};
    for (const fall of FAELLE) lauf[fall.id] = await pruefer.pruefe(b, basis, fall);
  } finally {
    await stop();
  }
  pruefer.schreibeBefunde(lauf);
});
after(pruefer.schliessen);

function meldung(funde) {
  const [zustand, befund] = funde[0];
  return `${zustand}: ${pruefer.zeile(befund)}${funde.length > 1 ? ` (+${funde.length - 1} weitere)` : ""}`;
}

/** Wie `pruefung` in common.js, aber mit dem Testkontext für Warnungen (t.diagnostic, siehe report.js). */
function pruefung(bereich, titel, regeln, fn) {
  for (const fall of FAELLE) test([bereich, titel, regeln.join(", "), fall.id].join(" | "), (t) => fn(fall, t));
}

pruefung("Seiten", "Jede Seite lädt im Entwicklungsmodus (Status 200, HTML)", [], (fall) => {
  assert.ok(!lauf[fall.id].fehler, lauf[fall.id].fehler);
});

// Eine Prüfung je Eintrag in tools/seiten/pruefungen.json (in beiden Golden Mastern gleich)
for (const { bereich, titel, regeln } of pruefer.PRUEFUNGEN) {
  pruefung(bereich, titel, regeln, (fall, t) => {
    const ergebnis = lauf[fall.id];
    if (ergebnis.fehler) return t.skip("Seite nicht geladen");
    const funde = ergebnis.funde.filter(([, b]) => (regeln.length ? regeln.includes(b.regel) : b.regel === null));
    const rot = funde.filter(([, b]) => b.stufe === "rot");
    assert.ok(!rot.length, rot.length ? meldung(rot) : "");
    if (funde.length) t.diagnostic(`Warnung: ${meldung(funde)}`);
  });
}

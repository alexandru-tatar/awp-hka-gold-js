"use strict";

/**
 * Selbsttest der Seitenprüfung (HKA-81): Beispielseiten mit genau einem Verstoß oder ohne Verstoß.
 *
 * Jede Seite in beispiele/ nennt in <meta name="hka-erwartet"> die erwarteten Befunde als „Regel:Stufe“.
 * Rot muss die Prüfung bei einem Verstoß gegen eine muss-Regel werden, eine Warnung gibt es bei einer soll-Regel.
 * Die Beispielseiten prüfen alle Prüfungen, auch die noch nicht aktiven: Wer eine Prüfung einschaltet, weiß,
 * dass sie funktioniert. Welche aktiv sind, steht in tools/seiten/hka-regeln.js (BASIS) und pruefungen.json.
 */

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { after } = require("node:test");
const { PY_ROOT, pruefung } = require("../common");
const { AXE_SHA256, BEISPIELE, PRUEFUNGEN, ROOT, SKRIPTE, abgleich, ausnahmeFehler, befunde, browser, passt, pruefeZustaende, schliessen, zeile } = require("./pruefer");

after(schliessen);

const SEITEN = fs.readdirSync(BEISPIELE).filter((f) => f.endsWith(".html")).sort().map((f) => path.join(BEISPIELE, f));

async function pruefeSeite(datei) {
  const page = await (await browser()).newPage();
  try {
    await page.setContent(fs.readFileSync(datei, "utf-8"));
    const erwartet = ((await page.getAttribute('meta[name="hka-erwartet"]', "content")) ?? "").split(",").filter(Boolean);
    return { erwartet, gefunden: await befunde(page, { alle: true }) }; // auch die noch nicht aktiven Prüfungen
  } finally {
    await page.close();
  }
}

pruefung("Prüfregeln", "axe-core unverändert (SHA-256 wie in tools/seiten/README.md)", [], () => {
  const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(SKRIPTE, "axe.min.js"))).digest("hex");
  assert.equal(hash, AXE_SHA256);
  assert.ok(fs.readFileSync(path.join(SKRIPTE, "README.md"), "utf-8").includes(AXE_SHA256));
});

pruefung("Prüfregeln", "Beispielseiten: genau die erwarteten Befunde", [], async (datei) => {
  const { erwartet, gefunden } = await pruefeSeite(datei);
  const ist = [...new Set(gefunden.map((b) => `${b.regel}:${b.stufe}`))].sort();
  const details = gefunden.map(zeile).join("; ");
  assert.deepEqual(ist, [...new Set(erwartet)].sort(), `erwartet ${erwartet.sort().join(", ") || "keine"}, gefunden ${ist.join(", ") || "keine"}: ${details}`);
}, { cases: SEITEN });

pruefung("Prüfregeln", "Ein Befund nennt Element und Meldung", [], async () => {
  const { gefunden } = await pruefeSeite(path.join(BEISPIELE, "knopf-ok.html"));
  assert.equal(gefunden.length, 1);
  assert.equal(gefunden[0].element, "main > form > div.actions > button.btn.btn--primary");
  assert.ok(gefunden[0].text === "OK" && gefunden[0].quelle === "hka");
});

pruefung("Prüfregeln", "Aktive Prüfungen: BASIS in hka-regeln.js passt zu pruefungen.json", [], async () => {
  const page = await (await browser()).newPage();
  let basis, axeRegel;
  try {
    await page.addScriptTag({ path: path.join(SKRIPTE, "hka-regeln.js") });
    [basis, axeRegel] = await page.evaluate(() => [globalThis.hkaSeitenpruefung.basis, globalThis.hkaSeitenpruefung.axeRegel]);
  } finally {
    await page.close();
  }
  const regelnBasis = [...new Set(basis.map((p) => (p.startsWith("axe:") ? axeRegel[p.slice(4)] ?? null : p.slice(4))))].sort();
  const regelnAktiv = [...new Set(PRUEFUNGEN.filter((e) => e.aktiv).flatMap((e) => e.regeln))].sort();
  assert.ok(!regelnBasis.includes(null), `axe-Regel in BASIS ohne Regel der HKA: ${basis.join(", ")}`);
  assert.deepEqual(regelnBasis, regelnAktiv, `BASIS ${regelnBasis.join(", ")}, pruefungen.json ${regelnAktiv.join(", ")}`);
});

// Eigener Zustand wie in tests/seiten.json: erst ausfüllen, dann klicken, dann warten
const WEITER = {
  name: "Weiter mit Name",
  schritte: [{ fuelle: "#name", wert: "Erika" }, { klick: "#weiter" }, { warte: "#ohne-label" }],
};

pruefung("Prüfregeln", "Zustände: Dialoge und Schritte aus tests/seiten.json werden geprüft", [], async () => {
  const html = fs.readFileSync(path.join(BEISPIELE, "zustaende.html"), "utf-8");
  const page = await (await browser()).newPage();
  const ergebnis = { fehler: "", zustaende: [], funde: [] };
  try {
    await page.setContent(html);
    await pruefeZustaende(page, () => page.setContent(html), [WEITER], ergebnis);
  } finally {
    await page.close();
  }
  assert.deepEqual(ergebnis.zustaende, ["Seite", "Dialog frage", "Weiter mit Name"]);
  const ist = [...new Set(ergebnis.funde.map(([z, b]) => `${z}|${b.regel}|${b.stufe}`))].sort();
  assert.deepEqual(ist, ["Dialog frage|R-A11Y-3|rot", "Weiter mit Name|R-A11Y-3|rot"]);
});

const ADRESSEN = {
  "/ → /": true,
  "/noten → /noten?semester=2": true,
  "/noten/{id} → /noten/7": true,
  "/noten/:id → /noten/7": true,
  "/noten/{id} → /noten": false,
  "/noten → /kurse": false,
};

pruefung("Prüfregeln", "Seitenliste: Adressen passen zu Routen mit Parametern", [], (fall) => {
  const [route, pfad] = fall.split(" → ");
  assert.equal(passt(route, pfad), ADRESSEN[fall]);
}, { cases: Object.keys(ADRESSEN) });

pruefung("Prüfregeln", "Seitenliste: fehlende Seite und Eintrag ohne Route werden gemeldet", [], () => {
  const daten = { seiten: [{ pfad: "/" }, { pfad: "/alt" }], keine_seiten: { "/export.csv": "liefert CSV" } };
  const probleme = abgleich(daten, ["/", "/export.csv", "/noten", "/noten/:id"]);
  assert.deepEqual(probleme.map((p) => p.split(" (")[0]), [
    "Seite /noten fehlt in tests/seiten.json",
    "Seite /noten/:id fehlt in tests/seiten.json",
    "Eintrag /alt in tests/seiten.json passt zu keiner GET-Route der App",
  ]);
  assert.ok(probleme[1].includes("mit einer Beispieladresse"));
});

pruefung("Prüfregeln", "Ausnahme deckt den Befund an ihrem Element, nicht andere", [], async () => {
  const page = await (await browser()).newPage();
  const ergebnis = {};
  try {
    await page.setContent(fs.readFileSync(path.join(BEISPIELE, "knopf-ok.html"), "utf-8"));
    ergebnis.passend = await befunde(page, { ausnahmen: [{ nr: 1, regel: "R-UI-3", element: ".actions" }] });
    ergebnis.andereRegel = await befunde(page, { ausnahmen: [{ nr: 2, regel: "R-A11Y-1", element: ".actions" }] });
    ergebnis.falscherSelektor = await befunde(page, { ausnahmen: [{ nr: 3, regel: "R-UI-3", element: "[[kaputt" }] });
  } finally {
    await page.close();
  }
  assert.deepEqual(ergebnis.passend.map((b) => b.ausnahme), [1]);
  assert.deepEqual(ergebnis.andereRegel.map((b) => b.ausnahme), [null]);
  assert.deepEqual(ergebnis.falscherSelektor.map((b) => b.ausnahme), [null]);
});

const AUSNAHME = { regel: "R-A11Y-1", seite: "/", element: ".hinweis", begruendung: "Farbe vom Amt vorgegeben" };
const AUSNAHME_FAELLE = {
  "gültig": [{}, ""],
  "ohne Begründung": [{ begruendung: "" }, "Begründung fehlt"],
  "Begründung zu kurz": [{ begruendung: "weil" }, "Begründung fehlt oder ist zu kurz"],
  "Regel nicht aktiv": [{ regel: "R-UI-4" }, "Regel wird nicht geprüft"],
  "Seite fehlt": [{ seite: "/fehlt" }, "Seite steht nicht unter"],
  "ganze Seite": [{ element: "body" }, "ist die ganze Seite"],
  "ohne Element": [{ element: "" }, "element fehlt"],
  "globaler Schalter": [{ global: true }, "unbekannte Felder global"],
};

pruefung("Prüfregeln", "Ausnahme nur mit Begründung, Regel, Seite und einzelnem Element", [], (fall) => {
  const [aenderung, erwartet] = AUSNAHME_FAELLE[fall];
  const probleme = ausnahmeFehler(1, { ...AUSNAHME, ...aenderung }, ["/"]);
  if (erwartet) assert.ok(probleme.some((p) => p.includes(erwartet)), probleme.join("; "));
  else assert.deepEqual(probleme, []);
}, { cases: Object.keys(AUSNAHME_FAELLE) });

// ── Gleichlauf mit dem Python-Golden-Master ──────────────────────────────────

pruefung("Gleichlauf mit Python", "Regeln, axe-core und Beispielseiten byte-gleich", [], () => {
  const dateien = [...fs.readdirSync(SKRIPTE).sort().map((f) => path.join(SKRIPTE, f)), ...SEITEN];
  for (const datei of dateien) {
    const rel = path.relative(ROOT, datei);
    const andere = path.join(PY_ROOT, rel);
    assert.ok(fs.existsSync(andere), `${rel} fehlt im Python-Golden-Master`);
    assert.ok(fs.readFileSync(datei).equals(fs.readFileSync(andere)), `${rel} ist im Python-Golden-Master anders`);
  }
}, { skip: !fs.existsSync(PY_ROOT) && "awp-hka-gold-python liegt nicht neben diesem Repository" });

/** Python legt browsers.json in .venv/lib/python3.x/site-packages/playwright/driver/package/ ab. */
function pythonBrowsers() {
  const lib = path.join(PY_ROOT, ".venv", "lib");
  if (!fs.existsSync(lib)) return null;
  for (const version of fs.readdirSync(lib).filter((d) => d.startsWith("python3"))) {
    const datei = path.join(lib, version, "site-packages", "playwright", "driver", "package", "browsers.json");
    if (fs.existsSync(datei)) return datei;
  }
  return null;
}

const chromium = (datei) => JSON.parse(fs.readFileSync(datei, "utf-8")).browsers.find((b) => b.name === "chromium").revision;

pruefung("Gleichlauf mit Python", "Playwright nutzt dieselbe Chromium-Revision", [], () => {
  const andere = pythonBrowsers();
  const eigene = chromium(path.join(path.dirname(require.resolve("playwright-core")), "browsers.json"));
  assert.equal(eigene, chromium(andere), `JavaScript Chromium ${eigene}, Python ${chromium(andere)}: Versionen abstimmen`);
}, { skip: !fs.existsSync(PY_ROOT) ? "awp-hka-gold-python liegt nicht neben diesem Repository" : !pythonBrowsers() && ".venv fehlt im Python-Golden-Master (uv sync)" });

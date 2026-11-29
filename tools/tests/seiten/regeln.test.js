"use strict";

/**
 * Selbsttest der Seitenprüfung (HKA-81): Beispielseiten mit genau einem Verstoß oder ohne Verstoß.
 *
 * Jede Seite in beispiele/ nennt in <meta name="hka-erwartet"> die erwarteten Befunde als „Regel:Stufe“.
 * Rot muss die Prüfung bei einem Verstoß gegen eine muss-Regel werden, eine Warnung gibt es bei einer soll-Regel.
 */

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { after } = require("node:test");
const { PY_ROOT, pruefung } = require("../common");
const { AXE_SHA256, BEISPIELE, ROOT, SKRIPTE, befunde, browser, schliessen, zeile } = require("./pruefer");

after(schliessen);

const SEITEN = fs.readdirSync(BEISPIELE).filter((f) => f.endsWith(".html")).sort().map((f) => path.join(BEISPIELE, f));

async function pruefeSeite(datei) {
  const page = await (await browser()).newPage();
  try {
    await page.setContent(fs.readFileSync(datei, "utf-8"));
    const erwartet = ((await page.getAttribute('meta[name="hka-erwartet"]', "content")) ?? "").split(",").filter(Boolean);
    return { erwartet, gefunden: await befunde(page) };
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

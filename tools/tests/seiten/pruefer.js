"use strict";

/**
 * Seitenprüfung im Browser (HKA-81): Chromium über Playwright, axe-core und die Regeln der HKA.
 *
 * Die Prüfung selbst steht in tools/seiten/hka-regeln.js und ist in beiden Golden Mastern byte-gleich.
 * Dieses Modul startet nur den Browser, lädt die Skripte in die Seite und gibt die Befunde zurück.
 * Gleicher Aufbau wie tools/tests/seiten/pruefer.py im Python-Golden-Master.
 */

const path = require("node:path");
const { ROOT } = require("../common");

const SKRIPTE = path.join(ROOT, "tools", "seiten");
const BEISPIELE = path.join(__dirname, "beispiele");
const AXE_SHA256 = "20c09fe157a8a34a30e241aaa1fcdade657734f08ab379ecfbeb7d45cc46e878";
const OHNE_BROWSER = "Chromium für Playwright fehlt. Einmal ausführen: make browser";

let laufend = null;

/** Ein Browser für alle Prüfungen eines Laufs; `schliessen()` beendet ihn. */
function browser() {
  laufend ??= (async () => {
    const { chromium } = require("playwright");
    try {
      return await chromium.launch();
    } catch (error) {
      throw new Error(`${OHNE_BROWSER} (${String(error.message).split("\n")[0]})`, { cause: error });
    }
  })();
  return laufend;
}

async function schliessen() {
  if (laufend) await (await laufend.catch(() => null))?.close();
  laufend = null;
}

/** axe-core und hka-regeln.js in die geladene Seite bringen und prüfen. */
async function befunde(page) {
  await page.addScriptTag({ path: path.join(SKRIPTE, "axe.min.js") });
  await page.addScriptTag({ path: path.join(SKRIPTE, "hka-regeln.js") });
  return page.evaluate("hkaSeitenpruefung()");
}

/** Ein Befund in einer Zeile: Regel, Element, Text, Meldung. */
function zeile(b) {
  const text = b.text ? ` „${b.text}“` : "";
  return `${b.regel ?? b.quelle}: ${b.meldung} · ${b.element}${text}`;
}

module.exports = { ROOT, SKRIPTE, BEISPIELE, AXE_SHA256, browser, schliessen, befunde, zeile };

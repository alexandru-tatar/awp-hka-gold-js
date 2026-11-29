"use strict";

/**
 * Seitenprüfung im Browser (HKA-81): Chromium über Playwright, axe-core und die Regeln der HKA.
 *
 * Die Prüfung selbst steht in tools/seiten/hka-regeln.js und ist in beiden Golden Mastern byte-gleich.
 * Dieses Modul startet die App im Entwicklungsmodus (wie make dev: Test-Anmeldung, Fake-Schnittstellen,
 * Kit-CSS des Portals), meldet eine Testperson an, öffnet jede Seite auf Deutsch und Englisch und sammelt
 * die Befunde: für die Seite selbst und für jeden Dialog, den ein Knopf mit data-dialog-open öffnet.
 * Gleicher Aufbau wie tools/tests/seiten/pruefer.py im Python-Golden-Master.
 */

const cp = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { ROOT, readJson } = require("../common");

const SKRIPTE = path.join(ROOT, "tools", "seiten");
const BEISPIELE = path.join(__dirname, "beispiele");
const BERICHTE = path.join(ROOT, "build", "pruefberichte");
const LOG = path.join(BERICHTE, "seiten-app.log");
const AXE_SHA256 = "20c09fe157a8a34a30e241aaa1fcdade657734f08ab379ecfbeb7d45cc46e878";
const OHNE_BROWSER = "Chromium für Playwright fehlt. Einmal ausführen: make browser";
const SPRACHEN = { de: "de-DE", en: "en-GB" };
const PRUEFUNGEN = JSON.parse(fs.readFileSync(path.join(SKRIPTE, "pruefungen.json"), "utf-8"));
// Adressen, die keine Seiten der App sind
const KEINE_SEITE = ["/healthz", "/__dev", "/_sdk/"];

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

// ── App ──────────────────────────────────────────────────────────────────────

/** GET-Adressen der App ohne Parameter, wie die Konformitätsprüfung sie findet (ohne /healthz, /__dev, /_sdk). */
function routen() {
  delete process.env.PORTAL_DEV;
  process.env.PORTAL_ENV ??= "test";
  const cwd = process.cwd();
  process.chdir(ROOT); // Portal.fromEnv() liest manifest.json aus dem aktuellen Ordner
  try {
    const { Portal } = require(path.join(ROOT, "platform_sdk"));
    const { createApp } = require(path.join(ROOT, "src", "app"));
    const app = createApp(Portal.fromEnv());
    const flach = (stack, prefix = "") => stack.flatMap((layer) => {
      if (layer.route) return Object.keys(layer.route.methods).includes("get") ? [prefix + layer.route.path] : [];
      return layer.handle?.stack ? flach(layer.handle.stack, prefix + (layer.path ?? "")) : [];
    });
    const pfade = flach(app.router.stack).filter((p) => typeof p === "string" && !p.includes(":") && !KEINE_SEITE.some((k) => p.startsWith(k)));
    return [...new Set(pfade)].sort();
  } finally {
    process.chdir(cwd);
  }
}

function personen() {
  return require(path.join(ROOT, "platform_sdk", "devshim")).TEST_PERSONS.map((p) => p.sub);
}

/** Eine Seite in einer Sprache, angemeldet als eine Testperson. */
function faelle() {
  const person = personen()[0];
  return routen().flatMap((pfad) => Object.keys(SPRACHEN).map((sprache) => ({ id: `${sprache} ${pfad}`, pfad, sprache, person })));
}

function freierPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

/** App wie mit make dev starten (eigener Prozess, freier Port); liefert Basisadresse und stop(). */
async function app() {
  const port = await freierPort();
  const env = { ...process.env, PORTAL_DEV: "1", PORTAL_ENV: "development", PORT: String(port) };
  delete env.PORTAL_BASE_PATH;
  fs.mkdirSync(BERICHTE, { recursive: true });
  const log = fs.openSync(LOG, "w");
  const proc = cp.spawn(process.execPath, ["src/server.js"], { cwd: ROOT, env, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  const basis = `http://127.0.0.1:${port}`;
  const stop = () => new Promise((resolve) => {
    if (proc.exitCode !== null) return resolve();
    proc.once("exit", resolve);
    proc.kill("SIGTERM");
  });
  try {
    await warteAuf(basis, proc);
  } catch (error) {
    await stop();
    throw error;
  }
  return { basis, stop };
}

async function warteAuf(basis, proc, sekunden = 30) {
  const ende = Date.now() + sekunden * 1000;
  while (Date.now() < ende && proc.exitCode === null) {
    try {
      const antwort = await fetch(`${basis}/healthz`, { signal: AbortSignal.timeout(2000) });
      if (antwort.status === 200) return;
    } catch {
      // noch nicht bereit
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const rest = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf-8").trim().split("\n").slice(-1) : [];
  throw new Error(`App startet nicht im Entwicklungsmodus (${rest.join(" ") || "keine Ausgabe"}); Log: ${LOG}`);
}

// ── Durchlauf ────────────────────────────────────────────────────────────────

async function anmelden(context, basis, person) {
  const manifest = readJson("manifest.json");
  const daten = new URLSearchParams([["sub", person], ...(manifest.roles ?? []).map((r) => ["roles", r])]).toString();
  const antwort = await context.request.post(`${basis}/__dev/login`, {
    data: daten, headers: { "Content-Type": "application/x-www-form-urlencoded" },
  });
  if (!antwort.ok()) throw new Error(`Test-Anmeldung als ${person} gescheitert: Status ${antwort.status()}`);
}

/** Die Seite selbst, dann jeder Dialog, den ein sichtbarer Knopf mit data-dialog-open öffnet. */
async function* zustaende(page) {
  yield "Seite";
  const ziele = await page.$$eval("[data-dialog-open]", (els) => els.map((e) => e.dataset.dialogOpen));
  for (const ziel of ziele) {
    const knopf = page.locator(`[data-dialog-open="${ziel}"]`).first();
    if (!(await knopf.isVisible())) continue;
    await knopf.click();
    await page.waitForSelector(`dialog#${ziel}[open]`, { timeout: 3000 });
    yield `Dialog ${ziel}`;
    await page.keyboard.press("Escape");
    await page.waitForSelector(`dialog#${ziel}:not([open])`, { state: "attached", timeout: 3000 });
  }
}

async function pruefe(b, basis, fall) {
  const ergebnis = { fehler: "", zustaende: [], funde: [] };
  const sprache = SPRACHEN[fall.sprache];
  const context = await b.newContext({ locale: sprache, extraHTTPHeaders: { "Accept-Language": `${sprache},${fall.sprache};q=0.9` } });
  try {
    await anmelden(context, basis, fall.person);
    const page = await context.newPage();
    const antwort = await page.goto(basis + fall.pfad, { waitUntil: "load" });
    const typ = antwort?.headers()["content-type"] ?? "";
    if (!antwort || antwort.status() !== 200 || !typ.startsWith("text/html")) {
      ergebnis.fehler = `Status ${antwort ? antwort.status() : "keine Antwort"}, ${typ || "ohne Content-Type"}`;
      return ergebnis;
    }
    for await (const zustand of zustaende(page)) {
      ergebnis.zustaende.push(zustand);
      for (const befund of await befunde(page)) ergebnis.funde.push([zustand, befund]);
    }
  } catch (error) {
    ergebnis.fehler = String(error.message).split("\n")[0];
  } finally {
    await context.close();
  }
  return ergebnis;
}

/** Alle Befunde in einer Liste (der Prüfbericht nennt je Fall nur den ersten). */
function schreibeBefunde(ergebnisse) {
  const zeilen = ["# Befunde der Seitenprüfung", "", "## Geprüft", ""];
  for (const [id, e] of Object.entries(ergebnisse)) zeilen.push(`- ${id}: ${e.zustaende.join(", ") || "nicht geladen"}`);
  zeilen.push("", "## Befunde", "");
  const kopf = zeilen.length + 2;
  zeilen.push("| Sprache und Seite | Zustand | Stufe | Regel | Element | Meldung |", `${"| --- ".repeat(6)}|`);
  for (const [id, e] of Object.entries(ergebnisse)) {
    if (e.fehler) zeilen.push(`| ${id} | – | rot | – | – | Seite nicht geprüft: ${e.fehler} |`);
    for (const [zustand, b] of e.funde) {
      const element = `\`${b.element}\`${b.text ? ` „${b.text}“` : ""}`;
      const spalten = [id, zustand, b.stufe, b.regel ?? b.quelle, element, b.meldung];
      zeilen.push(`| ${spalten.map((s) => s.replaceAll("|", "\\|")).join(" | ")} |`);
    }
  }
  if (zeilen.length === kopf) zeilen.push("| – | – | – | – | – | keine Befunde |");
  const datei = path.join(BERICHTE, "seiten-befunde-aktuell.md");
  fs.writeFileSync(datei, `${zeilen.join("\n")}\n`, "utf-8");
  return datei;
}

module.exports = {
  ROOT, SKRIPTE, BEISPIELE, AXE_SHA256, PRUEFUNGEN, browser, schliessen, befunde, zeile, faelle, app, pruefe, schreibeBefunde,
};

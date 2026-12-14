"use strict";

/**
 * Seitenprüfung im Browser (HKA-81): Chromium über Playwright, axe-core und die Regeln der HKA.
 *
 * Die Prüfung selbst steht in tools/seiten/hka-regeln.js und ist in beiden Golden Mastern byte-gleich.
 * Dieses Modul startet die App im Entwicklungsmodus (wie make dev: Test-Anmeldung, Fake-Schnittstellen,
 * Kit-CSS des Portals), meldet je Seite aus tests/seiten.json die Testpersonen an, öffnet die Seite auf Deutsch
 * und Englisch und sammelt die Befunde: für die Seite selbst, für jeden Dialog, den ein Knopf mit
 * data-dialog-open öffnet, und für jeden Zustand, den die App in tests/seiten.json beschreibt.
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
const SEITENLISTE = path.join(ROOT, "tests", "seiten.json");
const AXE_SHA256 = "20c09fe157a8a34a30e241aaa1fcdade657734f08ab379ecfbeb7d45cc46e878";
const OHNE_BROWSER = "Chromium für Playwright fehlt. Einmal ausführen: make browser";
const OHNE_SEITEN = "keine Seiten: tests/seiten.json fehlt oder ist fehlerhaft (siehe Seitenliste)";
const SPRACHEN = { de: "de-DE", en: "en-GB" };
const PRUEFUNGEN = JSON.parse(fs.readFileSync(path.join(SKRIPTE, "pruefungen.json"), "utf-8"));
const AKTIV = PRUEFUNGEN.filter((p) => p.aktiv); // erste Version: nur diese Prüfungen (HKA-81)
const NEGATIVFALL = fs.readFileSync(path.join(SKRIPTE, "negativfall.html"), "utf-8");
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

/** axe-core und hka-regeln.js in die geladene Seite bringen und prüfen (alle: auch nicht aktive Prüfungen). */
async function befunde(page, { alle = false, ausnahmen = [], markieren = false } = {}) {
  await page.addScriptTag({ path: path.join(SKRIPTE, "axe.min.js") });
  await page.addScriptTag({ path: path.join(SKRIPTE, "hka-regeln.js") });
  return page.evaluate((optionen) => globalThis.hkaSeitenpruefung(optionen), { alle, ausnahmen, markieren });
}

/** Ein Befund in einer Zeile: Regel, Element, Text, Meldung. */
function zeile(b) {
  const text = b.text ? ` „${b.text}“` : "";
  return `${b.regel ?? b.quelle}: ${b.meldung} · ${b.element}${text}`;
}

// ── App ──────────────────────────────────────────────────────────────────────

/** GET-Adressen der App (ohne /healthz, /__dev, /_sdk); Parameter in der Form :name. */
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
    const pfade = flach(app.router.stack).filter((p) => typeof p === "string" && !KEINE_SEITE.some((k) => p.startsWith(k)));
    return [...new Set(pfade)].sort();
  } finally {
    process.chdir(cwd);
  }
}

function personen() {
  return require(path.join(ROOT, "platform_sdk", "devshim")).TEST_PERSONS.map((p) => p.sub);
}

const istParameter = (teil) => teil.startsWith("{") || teil.startsWith(":");

/** Passt die Adresse aus tests/seiten.json zur Route? Parameter ({id} oder :id) stehen für einen Abschnitt. */
function passt(route, pfad) {
  const teile = route.replace(/^\/+|\/+$/g, "").split("/");
  const soll = pfad.split("?")[0].replace(/^\/+|\/+$/g, "").split("/");
  return teile.length === soll.length && teile.every((t, i) => istParameter(t) || t === soll[i]);
}

const SCHRITTE = { klick: [], fuelle: ["wert"], warte: [] };

function schrittFehler(schritt) {
  if (!schritt || typeof schritt !== "object" || Array.isArray(schritt)) return "ist kein Objekt";
  const art = Object.keys(SCHRITTE).filter((k) => k in schritt);
  if (art.length !== 1) return `braucht genau eins von ${Object.keys(SCHRITTE).join(", ")}`;
  const fremd = Object.keys(schritt).filter((k) => k !== art[0] && !SCHRITTE[art[0]].includes(k)).sort();
  if (fremd.length) return `hat unbekannte Felder ${fremd.join(", ")}`;
  if (typeof schritt[art[0]] !== "string" || !schritt[art[0]]) return `„${art[0]}“ braucht einen CSS-Selektor`;
  return "";
}

/** tests/seiten.json lesen und prüfen; liefert die Liste und die Probleme (leer, wenn alles passt). */
function seitenliste() {
  const rel = path.relative(ROOT, SEITENLISTE);
  if (!fs.existsSync(SEITENLISTE)) return { daten: {}, probleme: [`${rel} fehlt: jede Seite der App dort eintragen (siehe README)`] };
  let daten;
  try {
    daten = JSON.parse(fs.readFileSync(SEITENLISTE, "utf-8"));
  } catch (error) {
    return { daten: {}, probleme: [`${rel} ist kein gültiges JSON (${error.message})`] };
  }
  if (!daten || typeof daten !== "object" || !Array.isArray(daten.seiten)) return { daten: {}, probleme: [`${rel} braucht eine Liste „seiten“`] };
  const probleme = [];
  const fremd = Object.keys(daten).filter((k) => !["seiten", "keine_seiten", "ausnahmen"].includes(k)).sort();
  if (fremd.length) probleme.push(`${rel}: unbekannte Felder ${fremd.join(", ")}`);
  const bekannt = personen();
  daten.seiten.forEach((seite, i) => {
    if (!seite || typeof seite !== "object" || !String(seite.pfad ?? "").startsWith("/")) {
      probleme.push(`Seite ${i + 1}: „pfad“ fehlt oder beginnt nicht mit /`);
      return;
    }
    const name = `Seite ${seite.pfad}`;
    const fremdeFelder = Object.keys(seite).filter((k) => !["pfad", "personen", "zustaende"].includes(k)).sort();
    if (fremdeFelder.length) probleme.push(`${name}: unbekannte Felder ${fremdeFelder.join(", ")}`);
    if (!Array.isArray(seite.personen ?? []) || !Array.isArray(seite.zustaende ?? [])) {
      probleme.push(`${name}: „personen“ und „zustaende“ sind Listen`);
      return;
    }
    for (const person of seite.personen ?? []) {
      if (!bekannt.includes(person)) probleme.push(`${name}: Testperson ${person} gibt es nicht (bekannt: ${bekannt.join(", ")})`);
    }
    for (const zustand of seite.zustaende ?? []) {
      if (!zustand || typeof zustand !== "object" || !zustand.name || !zustand.schritte?.length) {
        probleme.push(`${name}: Zustand braucht „name“ und „schritte“`);
        continue;
      }
      for (const schritt of zustand.schritte) {
        const fehler = schrittFehler(schritt);
        if (fehler) probleme.push(`${name}, Zustand „${zustand.name}“: Schritt ${fehler}`);
      }
    }
  });
  const keine = daten.keine_seiten ?? {};
  if (!keine || typeof keine !== "object" || Array.isArray(keine)) {
    probleme.push(`${rel}: „keine_seiten“ ist ein Objekt {"/pfad": "Grund"}`);
  } else {
    for (const [p, grund] of Object.entries(keine)) if (!String(grund).trim()) probleme.push(`keine_seiten ${p}: Grund fehlt`);
  }
  const liste = daten.ausnahmen ?? [];
  if (!Array.isArray(liste)) {
    probleme.push(`${rel}: „ausnahmen“ ist eine Liste`);
  } else {
    const seiten = daten.seiten.map((x) => x?.pfad);
    liste.forEach((a, i) => probleme.push(...ausnahmeFehler(i + 1, a, seiten)));
  }
  return { daten, probleme };
}

const AUSNAHME_FELDER = ["regel", "seite", "element", "begruendung"];
const GANZE_SEITE = ["*", "html", "body", ":root"]; // kein globaler Schalter: eine Ausnahme gilt für ein Element
const MIN_BEGRUENDUNG = 10;

/** Probleme einer Ausnahme aus tests/seiten.json (leer, wenn sie gültig ist). */
function ausnahmeFehler(nr, a, seiten) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return [`Ausnahme ${nr}: ist kein Objekt mit ${AUSNAHME_FELDER.join(", ")}`];
  const name = `Ausnahme ${nr} (${a.regel ?? "?"} auf ${a.seite ?? "?"})`;
  const probleme = [];
  const text = (f) => typeof a[f] === "string" && a[f].trim() !== "";
  const fremd = Object.keys(a).filter((k) => !AUSNAHME_FELDER.includes(k)).sort();
  if (fremd.length) probleme.push(`${name}: unbekannte Felder ${fremd.join(", ")}`);
  const fehlt = AUSNAHME_FELDER.slice(0, 3).filter((f) => !text(f));
  if (fehlt.length) probleme.push(`${name}: ${fehlt.join(", ")} fehlt`);
  if (typeof a.begruendung !== "string" || a.begruendung.trim().length < MIN_BEGRUENDUNG) {
    probleme.push(`${name}: Begründung fehlt oder ist zu kurz (Pflicht, mindestens ${MIN_BEGRUENDUNG} Zeichen)`);
  }
  const aktiv = [...new Set(AKTIV.flatMap((e) => e.regeln))].sort();
  if (text("regel") && !aktiv.includes(a.regel)) probleme.push(`${name}: Regel wird nicht geprüft (geprüft: ${aktiv.join(", ")})`);
  if (text("seite") && !seiten.includes(a.seite)) probleme.push(`${name}: Seite steht nicht unter „seiten“`);
  if (text("element") && GANZE_SEITE.includes(a.element.trim())) {
    probleme.push(`${name}: Element „${a.element}“ ist die ganze Seite; eine Ausnahme gilt für ein Element`);
  }
  return probleme;
}

/** Die Ausnahmen aus tests/seiten.json, je mit nr (ab 1); leer, wenn die Liste fehlerhaft ist. */
function ausnahmen() {
  const { daten, probleme } = seitenliste();
  return probleme.length ? [] : (daten.ausnahmen ?? []).map((a, i) => ({ nr: i + 1, ...a }));
}

/** Jede GET-Route steht in tests/seiten.json (als Seite oder unter keine_seiten), jeder Eintrag hat eine Route. */
function abgleich(daten, routenListe) {
  const rel = path.relative(ROOT, SEITENLISTE);
  const seiten = (daten.seiten ?? []).filter((s) => s && typeof s.pfad === "string").map((s) => s.pfad);
  const keine = Object.keys(daten.keine_seiten ?? {});
  const probleme = [];
  for (const route of routenListe) {
    if (keine.includes(route) || seiten.some((p) => passt(route, p))) continue;
    const wie = route.split("/").some(istParameter) ? "mit einer Beispieladresse " : "";
    probleme.push(`Seite ${route} fehlt in ${rel} (${wie}unter „seiten“ eintragen oder unter „keine_seiten“ mit Grund)`);
  }
  for (const pfad of [...seiten, ...keine]) {
    if (!routenListe.some((r) => passt(r, pfad))) probleme.push(`Eintrag ${pfad} in ${rel} passt zu keiner GET-Route der App`);
  }
  return probleme;
}

/** Je Seite aus tests/seiten.json, Sprache und Person ein Fall (ohne gültige Liste: keine Fälle). */
function faelle() {
  const { daten, probleme } = seitenliste();
  if (probleme.length) return [];
  const standard = personen().slice(0, 1);
  const alleAusnahmen = ausnahmen();
  return daten.seiten.flatMap((seite) => {
    const leute = seite.personen?.length ? seite.personen : standard;
    const hier = alleAusnahmen.filter((a) => a.seite === seite.pfad).map(({ nr, regel, element }) => ({ nr, regel, element }));
    return leute.flatMap((person) => Object.keys(SPRACHEN).map((sprache) => ({
      id: `${sprache} ${seite.pfad}${leute.length > 1 ? ` (${person})` : ""}`,
      pfad: seite.pfad, sprache, person, zustaende: seite.zustaende ?? [], ausnahmen: hier,
    })));
  });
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
async function* dialoge(page) {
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

async function schritt(page, s) {
  if ("klick" in s) await page.click(s.klick, { timeout: 3000 });
  else if ("fuelle" in s) await page.fill(s.fuelle, String(s.wert ?? ""), { timeout: 3000 });
  else await page.waitForSelector(s.warte, { timeout: 3000 });
}

/** Geladene Seite und ihre Dialoge prüfen, dann jeden eigenen Zustand: neu laden, Schritte, prüfen. */
async function pruefeZustaende(page, laden, eigene, ergebnis, ausnahmen = []) {
  for await (const zustand of dialoge(page)) {
    ergebnis.zustaende.push(zustand);
    for (const befund of await befunde(page, { ausnahmen })) ergebnis.funde.push([zustand, befund]);
  }
  for (const eigener of eigene) {
    await laden();
    for (const s of eigener.schritte) {
      try {
        await schritt(page, s);
      } catch (error) {
        throw new Error(`Zustand „${eigener.name}“: Schritt ${JSON.stringify(s)} gescheitert: ${error.message}`, { cause: error });
      }
    }
    ergebnis.zustaende.push(eigener.name);
    for (const befund of await befunde(page, { ausnahmen })) ergebnis.funde.push([eigener.name, befund]);
  }
}

/** Die Antwort der App für diese Adresse holen und html vor </main> einbauen (Negativfall). */
async function einbauen(context, url, html) {
  await context.route(url, async (route) => {
    const antwort = await route.fetch();
    await route.fulfill({ response: antwort, body: (await antwort.text()).replace("</main>", `${html}</main>`) });
  });
}

async function pruefe(b, basis, fall, html = "") {
  const ergebnis = { fehler: "", zustaende: [], funde: [] };
  const sprache = SPRACHEN[fall.sprache];
  const context = await b.newContext({ locale: sprache, extraHTTPHeaders: { "Accept-Language": `${sprache},${fall.sprache};q=0.9` } });
  try {
    await anmelden(context, basis, fall.person);
    if (html) await einbauen(context, basis + fall.pfad, html);
    const page = await context.newPage();
    const antwort = await page.goto(basis + fall.pfad, { waitUntil: "load" });
    const typ = antwort?.headers()["content-type"] ?? "";
    if (!antwort || antwort.status() !== 200 || !typ.startsWith("text/html")) {
      ergebnis.fehler = `Status ${antwort ? antwort.status() : "keine Antwort"}, ${typ || "ohne Content-Type"}`;
      return ergebnis;
    }
    await pruefeZustaende(page, () => page.goto(basis + fall.pfad, { waitUntil: "load" }), fall.zustaende, ergebnis, fall.ausnahmen);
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
      const stufe = b.ausnahme !== null && b.ausnahme !== undefined ? `Ausnahme ${b.ausnahme}` : b.stufe;
      const spalten = [id, zustand, stufe, b.regel ?? b.quelle, element, b.meldung];
      zeilen.push(`| ${spalten.map((s) => s.replaceAll("|", "\\|")).join(" | ")} |`);
    }
  }
  if (zeilen.length === kopf) zeilen.push("| – | – | – | – | – | keine Befunde |");
  const datei = path.join(BERICHTE, "seiten-befunde-aktuell.md");
  fs.writeFileSync(datei, `${zeilen.join("\n")}\n`, "utf-8");
  return datei;
}

module.exports = {
  ROOT, SKRIPTE, BEISPIELE, AXE_SHA256, OHNE_SEITEN, PRUEFUNGEN, AKTIV, NEGATIVFALL, browser, schliessen, befunde, zeile,
  routen, passt, seitenliste, abgleich, ausnahmeFehler, ausnahmen, faelle, app, pruefe, pruefeZustaende, schreibeBefunde,
};

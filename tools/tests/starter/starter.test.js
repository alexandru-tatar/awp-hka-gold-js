"use strict";

/**
 * Selbsttests des Golden Master (JavaScript-Starter).
 *
 * Prüft, dass der Starter die Vorgaben der Plattform erfüllt: Aufbau, Manifest, Abhängigkeiten,
 * ESLint-Verbote, Container, Image-Tag und Deploy, Gerüst der App, Anmeldung auf jeder Route,
 * unveränderte Portal-Bibliothek und Gleichlauf mit dem Python-Golden-Master. Die Tests bleiben grün, wenn eine Person ihre App im Starter baut,
 * solange sie sich an die Regeln hält.
 *
 * Aufruf: make check-starter                  (ohne Container)
 *         CHECK_DOCKER=1 make check-starter   (baut und startet zusätzlich den Container)
 */

// Betriebsmodus, ohne echtes Portal: muss vor dem Laden der App stehen
process.env.PORTAL_ENV = "test";
delete process.env.PORTAL_DEV;
delete process.env.PORTAL_BASE_PATH;

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  ROOT, PY_ROOT, bannedModules, eslintConfig, isBanned, makeTargets, manifestErrors, pruefung, readJson, readText, walk,
} = require("../common");

process.chdir(ROOT); // Portal.fromEnv() liest manifest.json aus dem aktuellen Ordner

const SRC = path.join(ROOT, "src");
const DOCKERFILE = readText("Dockerfile");
const JS_FILES = walk(SRC, ".js");
const TEMPLATES = walk(path.join(SRC, "views"), ".njk");
const CSS_FILES = walk(path.join(SRC, "static"), ".css");
const rel = (file) => path.relative(ROOT, file);
const run = (cmd, args, options = {}) => cp.spawnSync(cmd, args, { cwd: ROOT, encoding: "utf-8", ...options });
const nodeMajor = () => readText(".nvmrc").trim();

// ── Aufbau ───────────────────────────────────────────────────────────────────

const MANAGED = [
  "Makefile", "Dockerfile", ".dockerignore", ".gitignore", ".gitattributes", ".nvmrc", "package.json", "package-lock.json",
  "eslint.config.js", "manifest.json", "README.md", ".pre-commit-config.yaml", "tools/commit-schutz.sh",
  ".agents/skills/README.md", "platform_sdk/VERSION", "platform_sdk/SHA256",
  "platform_sdk/index.js", "src/app.js", "src/routes.js", "src/server.js", "src/db.js", "src/static/app.css",
  "src/views/page.njk", "tests/helpers.js", "tests/app.test.js", "tests/db.test.js",
];

pruefung("Aufbau", "Pflichtdateien vorhanden", [], (file) => {
  assert.ok(fs.statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile(), `${file} fehlt`);
}, { cases: MANAGED });

// Verweisdateien für einzelne KI-Werkzeuge (docs/ki-werkzeuge.md): enthalten nur den Verweis auf AGENTS.md
const POINTERS = ["CLAUDE.md"];

pruefung("Aufbau", "AGENTS.md führt zu den Skills und zu make check", [], () => {
  const text = readText("AGENTS.md");
  for (const needle of [".agents/skills/README.md", ".agents/skills/*/SKILL.md", "AGENTS.local.md", "DATA_DIR", "make check"]) {
    assert.ok(text.includes(needle), `AGENTS.md nennt ${needle} nicht`);
  }
});

pruefung("Aufbau", "Verweisdateien für KI-Werkzeuge enthalten nur den Verweis auf AGENTS.md", [], (file) => {
  const lines = readText(file).replace(/<!--[\s\S]*?-->/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  assert.ok(lines.length === 1 && lines[0].includes("AGENTS.md") && lines[0].length <= 200, `${file}: mehr als der Verweis auf AGENTS.md`);
}, { cases: POINTERS });

pruefung("Aufbau", "Pipeline: Prüfnachweis als ein Kommentar im Pull Request, nur nötige Rechte (P4)", [], () => {
  const text = readText(".github/workflows/pruefung.yml");
  const code = text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  assert.ok(!code.includes("pull_request_target"), "pull_request_target ist nicht erlaubt");
  const blocks = [...text.matchAll(/^( *)permissions:\n((?:\1 {2}\S.*\n)+)/gm)].map((m) => [
    m[1].length, m[2].split("\n").map((l) => l.trim()).filter(Boolean).sort(),
  ]);
  assert.deepEqual(blocks, [[0, ["contents: read"]], [4, ["contents: read", "pull-requests: write"]]]);
  assert.match(text, /^ {2}kommentar:\n(?: {4}.*\n)*? {4}needs: check\n/m, "Job kommentar nach check fehlt");
  assert.ok(text.includes("<!-- pruefnachweis -->") && text.includes("-X PATCH"), "Kommentar wird nicht ersetzt");
});

pruefung("Aufbau", "Befehle dev, start, test, lint, docker, lock, sdk-update", [], () => {
  const targets = makeTargets();
  for (const wanted of ["dev", "start", "test", "lint", "docker", "lock", "sdk-update"]) assert.ok(targets.has(wanted), wanted);
});

pruefung("Aufbau", "Seitenprüfung: make browser, make check-seiten, Teil von make check", [], () => {
  const targets = makeTargets();
  for (const wanted of ["browser", "check-seiten"]) assert.ok(targets.has(wanted), wanted);
  const check = /^check:.*?(?=^\S)/ms.exec(readText("Makefile"));
  assert.ok(check?.[0].includes("check-seiten"), "make check ruft check-seiten nicht auf");
});

pruefung("Aufbau", "Keine .env-Datei im Repository", ["R-SEC-1"], () => {
  assert.deepEqual(fs.readdirSync(ROOT).filter((f) => f === ".env" || f.startsWith(".env.")), []);
});

// ── Manifest ─────────────────────────────────────────────────────────────────

pruefung("Manifest", "manifest.json entspricht dem Schema", ["R-PORT-4"], () => {
  assert.deepEqual(manifestErrors(readJson("manifest.json")), []);
});

pruefung("Manifest", "Schnittstellen-Rechte passen genau zum Code", ["R-SCHN-5"], () => {
  // R-SCHN-5: genau die Rechte, die der Code über portal.adapters.<system> nutzt.
  const declared = new Set((readJson("manifest.json").adapters ?? []).map((a) => a.split(":")[0]));
  const used = new Set(JS_FILES.flatMap((f) => [...fs.readFileSync(f, "utf-8").matchAll(/portal\.adapters\.([a-z]+)\./g)].map((m) => m[1])));
  assert.deepEqual([...declared].sort(), [...used].sort());
});

// ── Abhängigkeiten und ESLint ────────────────────────────────────────────────

pruefung("Abhängigkeiten und Lint", "Node 24 in .nvmrc, package.json und Dockerfile", [], () => {
  assert.equal(nodeMajor(), "24");
  // ab 24.15 ist node:sqlite nicht mehr experimentell (src/db.js)
  assert.equal(readJson("package.json").engines.node, ">=24.15 <25");
  assert.ok(DOCKERFILE.includes(`ARG NODE_MAIN_VERSION=${nodeMajor()}`), "Dockerfile nennt eine andere Node-Version");
});

pruefung("Abhängigkeiten und Lint", "Keine verbotenen Abhängigkeiten", ["R-SCHN-1", "R-PORT-1", "R-DES-2"], () => {
  const names = Object.keys(readJson("package.json").dependencies ?? {});
  const forbidden = names.filter((n) => isBanned(n) || ["bootstrap", "tailwindcss"].includes(n));
  assert.deepEqual(forbidden, []);
});

pruefung("Abhängigkeiten und Lint", "Testwerkzeuge nur in devDependencies", [], () => {
  const names = Object.keys(readJson("package.json").dependencies ?? {});
  assert.deepEqual(names.filter((n) => ["jest", "eslint", "@eslint/js", "globals", "playwright", "playwright-core"].includes(n)), []);
});

pruefung("Abhängigkeiten und Lint", "ESLint-Verbote vollständig, keine Ausnahmen für src/", ["R-SCHN-1", "R-PORT-1", "R-PORT-6"], () => {
  const required = [
    "axios", "node-fetch", "got", "undici", "node:http", "node:https", "http", "https",
    "passport", "jsonwebtoken", "jose", "bcrypt", "express-session", "cookie-session", "cookie-parser",
  ];
  const banned = bannedModules();
  assert.deepEqual(required.filter((n) => !isBanned(n, banned)), []);
  assert.ok(isBanned("passport-local", banned), "Muster passport-* fehlt");
  const config = eslintConfig();
  assert.ok(config.some((b) => Array.isArray(b.rules?.["no-restricted-globals"])), "fetch ist nicht verboten");
  assert.ok(config.some((b) => b.ignores?.includes("platform_sdk/")), "platform_sdk/ ist nicht ausgenommen");
  const exempt = config.filter((b) => b.rules?.["no-restricted-modules"] === "off").flatMap((b) => b.files ?? []);
  assert.ok(!exempt.some((f) => f.startsWith("src")), "Ausnahmen für src/ sind nicht erlaubt");
});

pruefung("Abhängigkeiten und Lint", "package-lock.json passt zu package.json", [], () => {
  const result = run("npm", ["ci", "--dry-run", "--ignore-scripts", "--no-audit", "--no-fund"]);
  assert.equal(result.status, 0, result.stderr.split("\n").find((l) => l.includes("npm error")) ?? "npm ci --dry-run schlägt fehl");
}, { skip: cp.spawnSync("npm", ["--version"]).error ? "npm fehlt" : false });

pruefung("Abhängigkeiten und Lint", "ESLint meldet eingespieltes require(\"axios\")", ["R-SCHN-1"], () => {
  // Kanarienvogel (07 ST6): ein verbotener Import in src/ muss gemeldet werden, auch in CommonJS.
  const canary = path.join(SRC, "_canary_check.js");
  fs.writeFileSync(canary, 'const axios = require("axios");\n\nmodule.exports = axios;\n', "utf-8");
  let result;
  try {
    result = run("npx", ["eslint", "--no-cache", canary]);
  } finally {
    fs.rmSync(canary, { force: true });
  }
  assert.ok(result.status !== 0 && result.stdout.includes("no-restricted-modules"), "ESLint meldet den verbotenen Import nicht");
});

// ── Container ────────────────────────────────────────────────────────────────

pruefung("Container", "Betriebsregeln: UID 10001, HEALTHCHECK, /data (PF-113)", ["R-PORT-5"], () => {
  // PF-113: kein root, Gesundheitstest, Schreibrechte nur in /tmp und /data.
  assert.match(DOCKERFILE, /^USER 10001:10001$/m);
  assert.ok(DOCKERFILE.includes("HEALTHCHECK") && DOCKERFILE.includes("platform_sdk/healthcheck.js"), "HEALTHCHECK fehlt");
  assert.ok(DOCKERFILE.includes("DATA_DIR=/data") && DOCKERFILE.includes("chown 10001:10001 /data"), "/data fehlt");
  assert.ok(DOCKERFILE.includes("EXPOSE 8080"));
  assert.ok(DOCKERFILE.includes("src/server.js"));
});

pruefung("Container", "Container enthält nur node_modules, SDK, src, Manifest", [], () => {
  const copies = [...DOCKERFILE.matchAll(/^COPY (?:--from=\S+ )?(\S+)/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(copies)].sort(), ["/app/node_modules", "manifest.json", "platform_sdk", "src"]);
});

// Zeitzone (HKA-66): ENV TZ in der letzten Stufe gilt für jeden Start des Images. Ohne Zeitzonendaten (tzdata) fiele
// der Container trotz TZ still auf UTC zurück, darum prüft das Dockerfile beim Bauen, ob sie da sind.
const ZEITZONE = "Europe/Berlin";
const ZEITZONE_DATEN = `RUN test -f /usr/share/zoneinfo/${ZEITZONE}`;

/** Was an der Zeitzone im Dockerfile fehlt, als Meldungen (leer = in Ordnung). */
function zeitzoneFehler(dockerfile) {
  const text = dockerfile.replace(/\\\n/g, " "); // Fortsetzungszeilen zusammenfügen
  const letzteStufe = text.slice([...text.matchAll(/^FROM\s/gm)].at(-1).index);
  let tz = null;
  for (const [, anweisung] of letzteStufe.matchAll(/^ENV\s+(.*)$/gm)) {
    for (const [, name, wert] of anweisung.matchAll(/(\w+)=("[^"]*"|'[^']*'|\S+)/g)) {
      if (name === "TZ") tz = wert.replace(/^["']+|["']+$/g, "");
    }
  }
  const fehler = [];
  if (tz === null) fehler.push(`Dockerfile: ENV TZ=${ZEITZONE} fehlt in der letzten Stufe. Der Container liefe in UTC.`);
  else if (tz !== ZEITZONE) fehler.push(`Dockerfile: TZ=${tz} statt TZ=${ZEITZONE} in der letzten Stufe.`);
  if (!new RegExp(`^${ZEITZONE_DATEN.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s`, "m").test(letzteStufe)) {
    fehler.push(`Dockerfile: Prüfung der Zeitzonendaten (${ZEITZONE_DATEN}) fehlt in der letzten Stufe.`);
  }
  return fehler;
}

pruefung("Container", "Zeitzone Europe/Berlin: ENV TZ und Zeitzonendaten im Image (HKA-66, AK1)", [], () => {
  const fehler = zeitzoneFehler(DOCKERFILE);
  assert.deepEqual(fehler, [], fehler.join("\n"));
});

const OHNE_ZEITZONE = {
  "ohne-tz": [(d) => d.replace("ENV TZ=Europe/Berlin\n", ""), "fehlt in der letzten Stufe"],
  "tz-utc": [(d) => d.replace("ENV TZ=Europe/Berlin\n", "ENV TZ=UTC\n"), "TZ=UTC statt"],
  "tz-nur-im-builder": [
    (d) => d.replace("ENV TZ=Europe/Berlin\n", "").replace(" AS builder\n", " AS builder\nENV TZ=Europe/Berlin\n"),
    "fehlt in der letzten Stufe",
  ],
  "tz-spaeter-ueberschrieben": [(d) => `${d}ENV TZ=Etc/UTC\n`, "TZ=Etc/UTC statt"],
  "ohne-zeitzonendaten": [(d) => d.replace(ZEITZONE_DATEN, "RUN true"), "Prüfung der Zeitzonendaten"],
};

pruefung("Container", "Negativfall: Start ohne Zeitzone Europe/Berlin wird mit Meldung abgelehnt (HKA-66, AK3)", [], (fall) => {
  const [aendern, meldung] = OHNE_ZEITZONE[fall];
  const geaendert = aendern(DOCKERFILE);
  assert.notEqual(geaendert, DOCKERFILE, "Der Negativfall ändert das Dockerfile nicht");
  const fehler = zeitzoneFehler(geaendert);
  assert.ok(fehler.some((f) => f.includes(meldung)), JSON.stringify(fehler));
}, { cases: Object.keys(OHNE_ZEITZONE) });

pruefung("Container", "Kein Entwicklungsmodus im Betrieb (PF-107)", [], () => {
  // PF-107: PORTAL_DEV nur im Makefile (make dev), nie in Dateien, die in den Betrieb gehen.
  for (const file of [path.join(ROOT, "Dockerfile"), path.join(ROOT, "manifest.json"), ...JS_FILES, ...TEMPLATES]) {
    assert.ok(!fs.readFileSync(file, "utf-8").includes("PORTAL_DEV"), `PORTAL_DEV in ${rel(file)}`);
  }
});

pruefung("Container", ".dockerignore schließt .env, .git, Tests, lokale Daten aus", ["R-SEC-1"], () => {
  const ignored = new Set(readText(".dockerignore").split(/\s+/));
  for (const wanted of [".env", ".git", "node_modules", "tests", ".agents", "data"]) assert.ok(ignored.has(wanted), wanted);
});

pruefung("Container", ".gitignore schließt .env und lokale Daten aus", ["R-SEC-1"], () => {
  const ignored = new Set(readText(".gitignore").split(/\s+/));
  assert.ok(ignored.has(".env") && ignored.has("node_modules/") && ignored.has("data/"));
});

// ── Gerüst der App ───────────────────────────────────────────────────────────

pruefung("Gerüst der App", "portal.install(app) vor allen Routen", ["R-PORT-1", "R-PORT-2"], () => {
  const lines = readText("src/app.js").split("\n").map((l) => l.trim()).filter((l) => !l.startsWith("//"));
  const install = lines.findIndex((l) => /\bportal\.install\(app\)/.test(l));
  assert.ok(install >= 0, "portal.install(app) fehlt");
  const routes = lines.map((l, i) => [l, i]).filter(([l, i]) => i !== install && /\bapp\.(use|get|post|put|patch|delete|all)\(/.test(l)).map(([, i]) => i);
  assert.ok(routes.length > 0, "keine Routen");
  assert.ok(install < Math.min(...routes), "portal.install(app) steht nach einer Route");
});

pruefung("Gerüst der App", "Routen nur am Router aus portal.router()", ["R-PORT-3"], (file) => {
  assert.ok(!/\bapp\.(get|post|put|patch|delete|all)\(/.test(fs.readFileSync(file, "utf-8")), rel(file));
}, { cases: JS_FILES });

pruefung("Gerüst der App", "Keine Cookies im Code", ["R-PORT-6"], (file) => {
  const text = fs.readFileSync(file, "utf-8");
  assert.ok(!/\.cookie\(|\.cookies\b|set-cookie|express-session|cookie-parser/i.test(text), rel(file));
}, { cases: JS_FILES });

pruefung("Gerüst der App", "Kein HTML in JavaScript-Code", ["R-DES-4"], (file) => {
  assert.ok(!/["'`]\s*<[a-zA-Z]/.test(fs.readFileSync(file, "utf-8")), `${rel(file)}: HTML nur in Vorlagen`);
}, { cases: JS_FILES });

pruefung("Gerüst der App", "Datenbank: MIGRATIONS als Liste, user_version, WAL, Wartezeit, Fremdschlüssel", ["R-PORT-8"], () => {
  const text = readText("src/db.js");
  assert.ok(/^const MIGRATIONS = \[/m.test(text), "R-PORT-8: MIGRATIONS ist keine Liste in src/db.js");
  assert.ok(/^module\.exports = \{[^}]*\bMIGRATIONS\b[^}]*\bmigrate\b[^}]*\bconnect\b/m.test(text), "R-PORT-8: Exporte fehlen");
  for (const pragma of ["user_version", "journal_mode = WAL", "busy_timeout = 5000", "foreign_keys = ON"]) {
    assert.ok(text.includes(`PRAGMA ${pragma}`), `R-PORT-8: PRAGMA ${pragma} fehlt in src/db.js`);
  }
});

pruefung("Gerüst der App", "Geheimnisse nur aus APP_SECRET_…, ohne Ersatzwert", ["R-SEC-1", "R-SEC-2"], (file) => {
  // R-SEC-2: process.env.APP_SECRET_… ohne Ersatzwert.
  const text = fs.readFileSync(file, "utf-8");
  assert.ok(!/process\.env(\.APP_SECRET_\w+|\[\s*["']APP_SECRET_\w+["']\s*\])\s*(\|\||\?\?)/.test(text), rel(file));
}, { cases: JS_FILES });

// ── Vorlagen und CSS ─────────────────────────────────────────────────────────

pruefung(
  "Vorlagen und CSS", "Vorlagen: kein Rahmen, kein Menü, keine „/“-Links, alt",
  ["R-DES-3", "R-DES-4", "R-UI-1", "R-PORT-3", "R-A11Y-2", "R-A11Y-7"],
  (file) => {
    const html = fs.readFileSync(file, "utf-8");
    assert.ok(!/<(html|head|body)\b/i.test(html), "R-DES-4: eigener Seitenrahmen (<html>, <head>, <body>) in der Vorlage");
    assert.ok(!/<nav\b/i.test(html), "R-UI-1: eigenes Menü (<nav>) in der Vorlage");
    assert.ok(!/(href|src|action)="\//.test(html), "R-PORT-3: Adresse beginnt mit „/“ statt portal.url()");
    assert.ok(!/(href|src)="(https?:)?\/\//.test(html), "R-DES-3: externe Adresse in der Vorlage");
    assert.ok(!html.replaceAll(" ", "").includes("|safe"), "R-DES-4: | safe schaltet den Schutz der Vorlage ab");
    assert.ok(!html.includes("outline: none") && !html.includes("onclick"), "R-A11Y-2: outline: none oder onclick in der Vorlage");
    assert.ok(!/<img(?![^>]*\balt=)/.test(html), "R-A11Y-7: Bild ohne Alternativtext (alt)");
  },
  { cases: TEMPLATES },
);

pruefung("Vorlagen und CSS", "Nunjucks mit autoescape, kein autoescape-Aus in Vorlagen", ["R-DES-4"], () => {
  const routes = readText("src/routes.js");
  assert.match(routes, /nunjucks\.configure\(.*autoescape:\s*true/, "R-DES-4: autoescape ist nicht eingeschaltet");
  for (const file of TEMPLATES) {
    assert.ok(!/\{%-?\s*autoescape\s+false/.test(fs.readFileSync(file, "utf-8")), `R-DES-4: autoescape aus in ${rel(file)}`);
  }
});

pruefung("Vorlagen und CSS", "CSS nur mit Variablen, ohne externe Quellen", ["R-DES-1", "R-DES-3", "R-A11Y-2"], (file) => {
  const css = fs.readFileSync(file, "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|\b(rgb|rgba|hsl|hsla)\(/.test(css), "R-DES-1: Farbwert (#…, rgb(…), hsl(…)) im eigenen CSS");
  assert.ok(!/@import|url\(\s*["']?(https?:)?\/\//.test(css), "R-DES-3: externe Quelle oder @import im CSS");
  assert.ok(!/outline\s*:\s*(none|0)/.test(css), "R-A11Y-2: Fokus-Rahmen im CSS abgeschaltet");
}, { cases: CSS_FILES });

// ── Laufende App ─────────────────────────────────────────────────────────────

/** Adressen aus den Routen im Quelltext (`router.get("/…")`); `/healthz` und Adressen mit Parametern kommen anders vor. */
function routePaths() {
  const found = new Set(["/static/app.css"]);
  for (const file of JS_FILES) {
    for (const m of fs.readFileSync(file, "utf-8").matchAll(/\b(?:router|app)\.(?:get|post|put|patch|delete|all)\(\s*["'`]([^"'`]+)["'`]/g)) {
      if (m[1] !== "/healthz") found.add(m[1].replace(/:[A-Za-z0-9_]+/g, "1"));
    }
  }
  return [...found].sort();
}

async function withApp(fn) {
  const { Portal } = require(path.join(ROOT, "platform_sdk"));
  const { createApp } = require(path.join(ROOT, "src", "app"));
  const server = await new Promise((resolve) => {
    const s = createApp(Portal.fromEnv()).listen(0, "127.0.0.1", () => resolve(s));
  });
  const log = console.log;
  console.log = () => {}; // die Logzeilen des SDK gehören nicht in den Prüfbericht
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    console.log = log;
    await new Promise((resolve) => server.close(resolve));
  }
}

pruefung("Laufende App", "/healthz antwortet ohne Anmeldung", ["R-PORT-5"], async () => {
  await withApp(async (base) => assert.equal((await fetch(`${base}/healthz`)).status, 200));
});

pruefung("Laufende App", "Jede Route antwortet ohne Anmeldung mit 401", ["R-PORT-2", "R-PORT-6"], async () => {
  // R-PORT-2, wie die Konformitätsprüfung (PF-110): ohne Assertion immer 401.
  const paths = routePaths();
  assert.ok(paths.includes("/") && paths.includes("/static/app.css"), "Startseite oder Stylesheet fehlt in den Routen");
  await withApp(async (base) => {
    for (const p of paths) {
      for (const method of ["GET", "POST"]) {
        const response = await fetch(base + p, { method });
        assert.equal(response.status, 401, `${method} ${p}`);
        assert.equal(response.headers.get("set-cookie"), null, `${method} ${p}: Cookie gesetzt`);
      }
    }
  });
});

pruefung("Laufende App", "Test-Anmeldung ist im Betrieb nicht erreichbar", ["R-PORT-2"], async () => {
  await withApp(async (base) => assert.equal((await fetch(`${base}/__dev/login`)).status, 401));
});

// ── Portal-Bibliothek ────────────────────────────────────────────────────────

pruefung("Portal-Bibliothek", "platform_sdk/ unverändert (PF-103)", ["R-PORT-5"], () => {
  const result = run("node", ["platform_sdk/verify-tree.js"]);
  assert.equal(result.status, 0, result.stderr);
});

pruefung("Portal-Bibliothek", "platform_sdk/ wie in sdk-releases.json freigegeben", ["R-PORT-5"], () => {
  const releases = ["portal", "awp-hka-intranet-portal"].map((n) => path.join(ROOT, "..", n, "sdk", "sdk-releases.json")).find((f) => fs.existsSync(f));
  const version = readText("platform_sdk/VERSION").trim();
  const expected = JSON.parse(fs.readFileSync(releases, "utf-8"))[version].javascript;
  assert.equal(readText("platform_sdk/SHA256").trim(), expected);
}, { skip: ["portal", "awp-hka-intranet-portal"].some((n) => fs.existsSync(path.join(ROOT, "..", n, "sdk", "sdk-releases.json"))) ? false : "Portal-Repository liegt nicht neben diesem Repository" });

// ── Container (nur mit CHECK_DOCKER=1) ───────────────────────────────────────

const dockerSkip = process.env.CHECK_DOCKER !== "1" || cp.spawnSync("docker", ["--version"]).error ? "CHECK_DOCKER=1 setzen" : false;

pruefung("Container im Betrieb", "Container: schreibgeschützt, UID 10001, gesund, 401, date +%Z ist CET oder CEST (HKA-66, AK1)", ["R-PORT-2", "R-PORT-5"], async () => {
  // ST4: läuft als 10001, schreibgeschützt, ohne Rechte, in Europe/Berlin, und wird gesund.
  const image = "hka/portal-app:selftest";
  const name = `gold-js-selftest-${process.pid}`;
  const docker = (...args) => run("docker", args);
  assert.equal(docker("build", "--quiet", "--tag", image, ".").status, 0, "docker build schlägt fehl");
  assert.equal(
    docker("run", "--detach", "--rm", "--name", name, "--read-only", "--cap-drop=ALL", "--tmpfs", "/tmp", "--publish", "127.0.0.1::8080", image).status,
    0, "docker run schlägt fehl",
  );
  try {
    const url = `http://${docker("port", name, "8080").stdout.split(/\s+/)[0]}`;
    let status = "";
    for (let i = 0; i < 30 && !["healthy", "unhealthy"].includes(status); i += 1) {
      status = docker("inspect", "--format", "{{.State.Health.Status}}", name).stdout.trim();
      if (!["healthy", "unhealthy"].includes(status)) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.equal(status, "healthy");
    assert.equal(docker("exec", name, "id", "-u").stdout.trim(), "10001");
    const zone = docker("exec", name, "date", "+%Z").stdout.trim();
    assert.ok(["CET", "CEST"].includes(zone), `date +%Z im Container: ${zone || "keine Ausgabe"} statt CET oder CEST (HKA-66)`);
    assert.equal((await fetch(`${url}/healthz`)).status, 200);
    assert.equal((await fetch(`${url}/`)).status, 401);
  } finally {
    docker("stop", name);
  }
}, { skip: dockerSkip });

// ── Image und Deploy (HKA-65) ────────────────────────────────────────────────
// tools/build-image.sh und tools/deploy.sh laufen gegen Platzhalter für docker, ssh und scp. Die Platzhalter merken
// sich vergebene Tags und schreiben jeden Aufruf mit; es wird nichts gebaut und nichts übertragen.
// Mit CHECK_DOCKER=1 kommt ein echter Build dazu.

const bashUndMake = ["bash", "make"].some((cmd) => cp.spawnSync(cmd, ["--version"]).error) ? "bash und make fehlen" : false;
const SLUG = readJson("manifest.json").slug;
const DIGEST = `sha256:${"0".repeat(64)}`;
const FREMD = new Set(["STUFE", "BAUZEIT", "IMAGE", "ZIEL", "VM", "VM_USER", "OWNER_REPO", "MAKEFLAGS", "MAKELEVEL", "MFLAGS"]);
const sauberesEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !FREMD.has(key)));

const PLATZHALTER = {
  docker: String.raw`#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case "$1" in
  build)
    while [ $# -gt 0 ]; do
      if [ "$1" = --iidfile ]; then echo "sha256:platzhalter$(wc -l < "$FAKE_LOG" | tr -d ' ')" > "$2"; fi
      shift
    done ;;
  image) grep -qxF "$3" "$FAKE_TAGS"; exit $? ;;
  tag) echo "$3" >> "$FAKE_TAGS" ;;
  save) echo "TAR" ;;
  compose) case " $* " in *" config "*) echo '{"services": {"app": {}}}' ;; esac ;;
esac
`,
  // Das Skript, das deploy.sh mit "ssh -t … bash -c <skript>" auf der VM ausführt, landet in $FAKE_REMOTE.
  ssh: String.raw`#!/usr/bin/env bash
echo "ssh $*" >> "$FAKE_LOG"
for last; do :; done
case "$last" in
  "bash -c "*) eval "set -- $last"; printf '%s\n' "$3" > "$FAKE_REMOTE" ;;
esac
`,
  scp: String.raw`#!/usr/bin/env bash
echo "scp $*" >> "$FAKE_LOG"
`,
};

/** Führt fn mit Platzhaltern für docker, ssh und scp aus; danach wird der Ordner gelöscht. */
function mitPlatzhaltern(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gold-js-platzhalter-"));
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    for (const [name, text] of Object.entries(PLATZHALTER)) fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
    const files = { log: path.join(dir, "aufrufe.log"), tags: path.join(dir, "tags"), remote: path.join(dir, "remote.sh") };
    for (const file of Object.values(files)) fs.writeFileSync(file, "");
    const env = {
      ...sauberesEnv(), PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      FAKE_LOG: files.log, FAKE_TAGS: files.tags, FAKE_REMOTE: files.remote,
    };
    return fn({
      dir,
      run: (cmd, args, { cwd = ROOT, ...extra } = {}) => cp.spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: "utf-8", timeout: 60_000 }),
      aufrufe: (befehl) => fs.readFileSync(files.log, "utf-8").split("\n").filter((z) => z.startsWith(`${befehl} `)),
      log: () => fs.readFileSync(files.log, "utf-8"),
      remote: () => fs.readFileSync(files.remote, "utf-8"),
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Wert von --label org.opencontainers.image.<name>=… aus einem docker-build-Aufruf. */
const label = (aufruf, name) => aufruf.match(new RegExp(String.raw`--label org\.opencontainers\.image\.${name}=(\S+)`))[1];

/** Was tools/build-image.sh als revision einträgt: Commit, mit -dirty bei nicht committeten Änderungen. */
function gitRevision() {
  const head = run("git", ["rev-parse", "HEAD"]);
  if (head.error || head.status !== 0) return "unbekannt";
  return head.stdout.trim() + (run("git", ["status", "--porcelain"]).stdout.trim() ? "-dirty" : "");
}

/** Minute in Europe/Berlin als JJJJMMTT-HHMM und der Abstand zu UTC als +01:00 bzw. +02:00. */
function berlin(date) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  });
  const t = Object.fromEntries(format.formatToParts(date).map((p) => [p.type, p.value]));
  return { minute: `${t.year}${t.month}${t.day}-${t.hour}${t.minute}`, offset: t.timeZoneName.replace("GMT", "") };
}

/** Kopie von Makefile, Werkzeugen und Manifest mit eigenem slug (deploy.sh lehnt meine-app ab). */
function deployKopie(dir) {
  const kopie = path.join(dir, "app");
  fs.mkdirSync(path.join(kopie, "tools"), { recursive: true });
  for (const file of ["Makefile", "tools/deploy.sh", "tools/build-image.sh"]) fs.copyFileSync(path.join(ROOT, file), path.join(kopie, file));
  fs.writeFileSync(path.join(kopie, "manifest.json"), JSON.stringify({ ...readJson("manifest.json"), slug: "selbsttest-app" }, null, 2));
  return kopie;
}

pruefung("Image und Deploy", "make docker: Tag test-JJJJMMTT-HHMM mit der Bauzeit in Europe/Berlin (HKA-65, AK1)", [], () => mitPlatzhaltern((p) => {
  const vorher = berlin(new Date()).minute;
  const result = p.run("make", ["-s", "docker"]);
  const nachher = berlin(new Date()).minute;
  assert.equal(result.status, 0, result.stderr);
  const tag = result.stdout.trim().match(new RegExp(String.raw`^${SLUG}:test-(\d{8}-\d{4})$`));
  assert.ok(tag, result.stdout);
  assert.ok(vorher <= tag[1] && tag[1] <= nachher, `${tag[1]} liegt nicht zwischen ${vorher} und ${nachher}`);
  const created = label(p.aufrufe("docker build")[0], "created");
  assert.equal(berlin(new Date(created)).minute, tag[1]);
  assert.equal(created.slice(-6), berlin(new Date(created)).offset);
}), { skip: bashUndMake });

const STUFEN = {
  "test-winterzeit": [[], "2026-11-25T14:30:00+01:00", "test-20261125-1430"],
  "prod-sommerzeit": [["STUFE=prod"], "2026-07-01T09:05:59+02:00", "prod-20260701-0905"],
  "test-mitternacht": [["STUFE=test"], "2026-01-01T00:00:00+01:00", "test-20260101-0000"],
};

pruefung("Image und Deploy", "Tag aus der Bauzeit; Produktiv-Build mit make docker STUFE=prod (AK1, AK2)", [], (fall) => mitPlatzhaltern((p) => {
  const [makeArgs, bauzeit, tag] = STUFEN[fall];
  const result = p.run("make", ["-s", "docker", ...makeArgs], { BAUZEIT: bauzeit });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `${SLUG}:${tag}`);
  assert.equal(label(p.aufrufe("docker build")[0], "created"), bauzeit);
}), { cases: Object.keys(STUFEN), skip: bashUndMake });

const ABGELEHNT = {
  "stufe-staging": [[], { STUFE: "staging" }],
  "name-grossbuchstaben": [["Meine-App"], {}],
  "name-mit-tag": [["meine-app:latest"], {}],
  "option-tag": [["meine-app", "--tag", "meine-app:latest"], {}],
  "option-t": [["-t=meine-app:latest"], {}],
  "zeit-utc": [[], { BAUZEIT: "2026-11-25T14:30:00+00:00" }],
  "zeit-unvollstaendig": [[], { BAUZEIT: "2026-11-25T14:30" }],
};

pruefung("Image und Deploy", "Abgelehnt: falsche Stufe, ungültiger Name, eigenes Tag, Zeit nicht in Europe/Berlin", [], (fall) => mitPlatzhaltern((p) => {
  const [args, env] = ABGELEHNT[fall];
  const result = p.run("bash", ["tools/build-image.sh", ...args], env);
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("FEHLER"), result.stderr);
  assert.deepEqual(p.aufrufe("docker build"), []);
}), { cases: Object.keys(ABGELEHNT), skip: bashUndMake });

pruefung("Image und Deploy", "Labels: Bauzeit (created) und Git-Commit (revision) (AK3)", [], () => mitPlatzhaltern((p) => {
  const result = p.run("bash", ["tools/build-image.sh"], { BAUZEIT: "2026-11-25T14:30:00+01:00" });
  assert.equal(result.status, 0, result.stderr);
  const aufrufe = p.aufrufe("docker build");
  assert.equal(aufrufe.length, 1);
  assert.equal(label(aufrufe[0], "created"), "2026-11-25T14:30:00+01:00");
  assert.equal(label(aufrufe[0], "revision"), gitRevision());
}), { skip: bashUndMake });

pruefung("Image und Deploy", "Zweiter Build in derselben Minute: Zähler -2, vorhandenes Tag bleibt (AK4)", [], () => mitPlatzhaltern((p) => {
  const refs = [];
  for (const sekunde of ["00", "20", "40"]) {
    const result = p.run("bash", ["tools/build-image.sh"], { BAUZEIT: `2026-11-25T14:30:${sekunde}+01:00` });
    assert.equal(result.status, 0, result.stderr);
    refs.push(result.stdout.trim());
  }
  const basis = `${SLUG}:test-20261125-1430`;
  assert.deepEqual(refs, [basis, `${basis}-2`, `${basis}-3`]);
  // Jedes docker tag vergibt ein neues Tag; keins wird ein zweites Mal vergeben (das hieße: überschrieben).
  assert.deepEqual(p.aufrufe("docker tag").map((aufruf) => aufruf.split(" ").at(-1)), refs);
}), { skip: bashUndMake });

pruefung("Image und Deploy", "make deploy überträgt genau das gebaute Tag, nie latest (AK5)", [], () => mitPlatzhaltern((p) => {
  const result = p.run("make", ["-s", "deploy", "VM=vm.example.invalid"], {
    cwd: deployKopie(p.dir), OWNER_REPO: "hka/selbsttest-app", BAUZEIT: "2026-11-25T14:30:00+01:00",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const ref = "selbsttest-app:test-20261125-1430";
  assert.deepEqual(p.aufrufe("docker save"), [`docker save ${ref}`]);
  const remote = p.remote();
  assert.ok(remote.includes("sudo docker images selbsttest-app\n"), "docker images fehlt auf der VM");
  assert.ok(remote.includes(`  ${ref} >/dev/null`), "docker run startet ein anderes Image");
  assert.ok(!(p.log() + remote).includes("latest"), "latest kommt vor");
}), { skip: bashUndMake });

pruefung("Image und Deploy", "make deploy setzt den Stand für die Statusseite (HKA-71)", [], () => mitPlatzhaltern((p) => {
  const result = p.run("make", ["-s", "deploy", "VM=vm.example.invalid"], {
    cwd: deployKopie(p.dir), OWNER_REPO: "hka/selbsttest-app", BAUZEIT: "2026-11-25T14:30:00+01:00",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const remote = p.remote();
  // Tag aus der Image-Referenz; Bauzeit und Commit aus den Labels (Platzhalter liefern keine, dann leer)
  assert.ok(remote.includes("-e PORTAL_IMAGE_TAG=test-20261125-1430 "), "Tag fehlt beim Start");
  assert.ok(remote.includes("-e PORTAL_IMAGE_CREATED="), "Bauzeit fehlt beim Start");
  assert.ok(remote.includes("-e PORTAL_IMAGE_REVISION="), "Commit fehlt beim Start");
}), { skip: bashUndMake });

pruefung("Image und Deploy", "make deploy startet mit TZ=Europe/Berlin, auch mit IMAGE und compose.yml (HKA-66, AK2)", [], (modus) => mitPlatzhaltern((p) => {
  const kopie = deployKopie(p.dir);
  const args = ["-s", "deploy", "VM=vm.example.invalid"];
  if (modus === "fertiges-image") args.push(`IMAGE=ghcr.io/hka/app@${DIGEST}`);
  if (modus === "compose") fs.writeFileSync(path.join(kopie, "compose.yml"), "services:\n  app:\n    build: .\n");
  const result = p.run("make", args, { cwd: kopie, OWNER_REPO: "hka/selbsttest-app", BAUZEIT: "2026-11-25T14:30:00+01:00" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  if (modus === "compose") {
    // compose.deploy.yml kommt nach compose.yml und überschreibt damit eine eigene Angabe für "app"
    const ergaenzung = fs.readFileSync(path.join(kopie, "build", "deploy", "compose.deploy.yml"), "utf-8");
    const app = ergaenzung.match(/^ {2}app:\n([\s\S]*?)^(?! {4})/m)[1];
    assert.ok(app.includes("\n      TZ: Europe/Berlin\n"), "compose.deploy.yml: TZ: Europe/Berlin fehlt für app");
  } else {
    assert.ok(p.remote().includes("-e TZ=Europe/Berlin "), "docker run auf der VM ohne -e TZ=Europe/Berlin");
  }
}), { cases: ["gebaut", "fertiges-image", "compose"], skip: bashUndMake });

const IMAGES = {
  "latest": ["ghcr.io/hka/app:latest", false],
  "ohne-tag": ["ghcr.io/hka/app", false],
  "latest-mit-digest": [`ghcr.io/hka/app:latest@${DIGEST}`, false],
  "digest": [`ghcr.io/hka/app@${DIGEST}`, true],
  "festes-tag": ["ghcr.io/hka/app:sha-1a2b3c4", true],
};

pruefung("Image und Deploy", "make deploy mit IMAGE: festes Tag oder Digest, nie latest (AK5)", [], (fall) => mitPlatzhaltern((p) => {
  const [image, erlaubt] = IMAGES[fall];
  const result = p.run("make", ["-s", "deploy", "VM=vm.example.invalid", `IMAGE=${image}`], {
    cwd: deployKopie(p.dir), OWNER_REPO: "hka/selbsttest-app",
  });
  if (erlaubt) {
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(p.aufrufe("docker save"), [`docker save ${image}`]);
    assert.ok(p.remote().includes("sudo docker images ghcr.io/hka/app\n"), "docker images fehlt auf der VM");
  } else {
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes("latest"), result.stderr);
    assert.deepEqual([...p.aufrufe("docker pull"), ...p.aufrufe("docker save")], []);
  }
}), { cases: Object.keys(IMAGES), skip: bashUndMake });

pruefung("Image und Deploy", "Echter Build: Labels per docker inspect, Zähler -2, erstes Image bleibt (AK3, AK4)", [], () => {
  const name = `gold-js-selftest-${process.pid}`;
  const inspect = (ref) => {
    const result = run("docker", ["image", "inspect", ref]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout)[0];
  };
  const refs = [];
  const ids = [];
  try {
    for (const bauzeit of ["2026-11-25T14:30:00+01:00", "2026-11-25T14:30:30+01:00"]) {
      const result = run("bash", ["tools/build-image.sh", name], { env: { ...sauberesEnv(), BAUZEIT: bauzeit }, timeout: 900_000 });
      assert.equal(result.status, 0, result.stderr.slice(-3000));
      refs.push(result.stdout.trim());
      ids.push(inspect(refs.at(-1)).Id);
    }
    assert.deepEqual(refs, [`${name}:test-20261125-1430`, `${name}:test-20261125-1430-2`]);
    assert.notEqual(ids[0], ids[1]);
    assert.equal(inspect(refs[0]).Id, ids[0], "das erste Image ist überschrieben");
    const labels = refs.map((ref) => inspect(ref).Config.Labels);
    assert.equal(labels[0]["org.opencontainers.image.created"], "2026-11-25T14:30:00+01:00");
    assert.equal(labels[1]["org.opencontainers.image.created"], "2026-11-25T14:30:30+01:00");
    assert.equal(labels[0]["org.opencontainers.image.revision"], gitRevision());
  } finally {
    if (refs.length > 0) run("docker", ["rmi", ...refs]);
  }
}, { skip: dockerSkip });

// ── Commit-Schutz (HKA-63) ───────────────────────────────────────────────────
// Sicherung 1 von 3 gegen Secrets: Gitleaks läuft vor jedem Commit. tools/commit-schutz.sh richtet es im DevContainer
// ein. Die Version muss überall dieselbe sein wie im Secret-Scan der Pipeline.

const COMMIT_SCHUTZ = readText("tools/commit-schutz.sh");
const PRE_COMMIT_CONFIG = readText(".pre-commit-config.yaml");
const wert = (text, name) => text.match(new RegExp(String.raw`^\s*${name}:?=?\s*"?([^"\s]+)"?`, "m"))[1];

pruefung("Commit-Schutz", "Gitleaks-Version und Prüfsumme wie in der Pipeline", ["R-SEC-1"], () => {
  const pipeline = readText(".github/workflows/pruefung.yml");
  const version = wert(pipeline, "GITLEAKS_VERSION");
  assert.equal(wert(COMMIT_SCHUTZ, "GITLEAKS_VERSION"), version);
  assert.equal(wert(COMMIT_SCHUTZ, "GITLEAKS_SHA256_X64"), wert(pipeline, "GITLEAKS_SHA256"));
  assert.ok(PRE_COMMIT_CONFIG.includes("entry: gitleaks git --pre-commit --redact --staged"), "Hook gitleaks fehlt");
  assert.ok(PRE_COMMIT_CONFIG.includes("pass_filenames: false"));
});

pruefung("Commit-Schutz", "DevContainer richtet den Commit-Schutz beim Erstellen ein", ["R-SEC-1"], () => {
  assert.ok(readJson(".devcontainer/devcontainer.json").postCreateCommand.includes("bash tools/commit-schutz.sh"));
});

pruefung("DevContainer", "make dev startet beim Öffnen auf festem Port 8080 (Live-Vorschau unter „Meine Apps“)", [], () => {
  const devcontainer = readJson(".devcontainer/devcontainer.json");
  assert.deepEqual(devcontainer.forwardPorts, [8080]);
  assert.equal(devcontainer.portsAttributes["8080"].requireLocalPort, true);
  assert.equal(devcontainer.waitFor, "postCreateCommand"); // Aufgabe erst nach npm ci
  const text = fs.readFileSync(path.join(ROOT, ".vscode", "tasks.json"), "utf-8");
  const { tasks } = JSON.parse(text.split("\n").filter((line) => !line.trimStart().startsWith("//")).join("\n"));
  const task = tasks.find((t) => t.command === "make dev");
  assert.equal(task.runOptions.runOn, "folderOpen");
  assert.equal(task.isBackground, true);
  // Nicht als postAttachCommand: devcontainers/ci würde auf das laufende make dev warten.
  assert.ok(!`${devcontainer.postAttachCommand ?? ""}${devcontainer.postStartCommand ?? ""}`.includes("make dev"));
});

const commitWerkzeuge = ["gitleaks", "pre-commit"].some((cmd) => cp.spawnSync(cmd, ["--version"]).error)
  ? "Gitleaks oder pre-commit fehlt (tools/commit-schutz.sh einrichten, im DevContainer automatisch)"
  : false;

pruefung("Commit-Schutz", "Commit ohne Secret geht durch, Commit mit Secret bricht ab", ["R-SEC-1"], () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "commit-schutz-"));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" };
  const git = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];
  const ausfuehren = (cmd, args) => run(cmd, args, { cwd: dir, env, timeout: 300000 });
  try {
    ausfuehren("git", ["init", "-q"]);
    fs.copyFileSync(path.join(ROOT, ".pre-commit-config.yaml"), path.join(dir, ".pre-commit-config.yaml"));
    assert.equal(ausfuehren("pre-commit", ["install"]).status, 0);

    fs.writeFileSync(path.join(dir, "hallo.txt"), "Hallo\n", "utf-8");
    ausfuehren("git", ["add", "."]);
    const ohne = ausfuehren("git", [...git, "commit", "-q", "-m", "ohne Secret"]);
    assert.equal(ohne.status, 0, ohne.stdout + ohne.stderr);

    // Erfundenes Token im Format eines GitHub-Tokens, erst zur Laufzeit gebaut: so findet der Secret-Scan der
    // Pipeline es nicht in dieser Datei.
    const zeichen = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const token = "ghp" + "_" + Array.from({ length: 36 }, () => zeichen[crypto.randomInt(zeichen.length)]).join("");
    fs.writeFileSync(path.join(dir, "config.js"), `const TOKEN = "${token}";\n`, "utf-8");
    ausfuehren("git", ["add", "config.js"]);
    const mit = ausfuehren("git", [...git, "commit", "-q", "-m", "mit Secret"]);
    assert.notEqual(mit.status, 0, "Commit mit Secret ist durchgegangen");
    assert.match((mit.stdout + mit.stderr).toLowerCase(), /gitleaks/);
    assert.equal(ausfuehren("git", ["log", "--oneline"]).stdout.trim().split("\n").length, 1, "Der Commit mit Secret steht im Verlauf");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, { skip: commitWerkzeuge });

// ── Gleichlauf mit dem Python-Golden-Master (HKA-44, Kriterium 9) ────────────

const skipPy = fs.existsSync(PY_ROOT) ? false : "awp-hka-gold-python liegt nicht neben diesem Repository";
const pyText = (file) => fs.readFileSync(path.join(PY_ROOT, file), "utf-8");
const areas = (text, pattern) => new Set([...text.matchAll(pattern)].map((m) => m[1].replace(/JavaScript|Python/, "<Sprache>")));

pruefung("Gleichlauf mit Python", "Gleiche make-Befehle", [], () => {
  const python = new Set([...pyText("Makefile").matchAll(/^([a-z][a-z-]*):/gm)].map((m) => m[1]));
  assert.deepEqual([...makeTargets()].sort(), [...python].sort());
}, { skip: skipPy });

pruefung("Gleichlauf mit Python", "Gleiche Pflichtdateien, gleiches Manifest, gleiche SDK-Version", [], () => {
  const common = [
    "Makefile", "Dockerfile", ".dockerignore", ".gitignore", "manifest.json", "README.md", ".agents/skills/README.md",
    "AGENTS.md", "CLAUDE.md", "platform_sdk/VERSION", "platform_sdk/SHA256", "tools/tests/skills", "tools/tests/starter",
  ];
  for (const file of common) {
    assert.ok(fs.existsSync(path.join(ROOT, file)) && fs.existsSync(path.join(PY_ROOT, file)), `${file} fehlt in einem der Repositories`);
  }
  for (const file of ["AGENTS.md", ...POINTERS]) { // eine Quelle für die Regeln: in beiden Golden Mastern gleich
    assert.equal(readText(file), pyText(file), `${file} unterscheidet sich zwischen den Golden Mastern`);
  }
  assert.deepEqual(readJson("manifest.json"), JSON.parse(pyText("manifest.json")));
  assert.equal(readText("platform_sdk/VERSION"), pyText("platform_sdk/VERSION"));
}, { skip: skipPy });

pruefung("Gleichlauf mit Python", "Werkzeuge und Commit-Schutz gleich (HKA-65, HKA-63)", [], (file) => {
  assert.ok(fs.existsSync(path.join(PY_ROOT, file)), `${file} fehlt in awp-hka-gold-python`);
  assert.ok(fs.readFileSync(path.join(ROOT, file)).equals(fs.readFileSync(path.join(PY_ROOT, file))), `${file} weicht ab`);
}, { cases: ["tools/deploy.sh", "tools/build-image.sh", "tools/commit-schutz.sh", ".pre-commit-config.yaml", ".vscode/tasks.json"], skip: skipPy });

pruefung("Gleichlauf mit Python", "Zeitzone im Dockerfile gleich gesetzt (HKA-66, AK4)", [], () => {
  const zeilen = (text) => text.split("\n").filter((z) => /\bTZ\b|zoneinfo|Zeitzone/.test(z));
  const pyDockerfile = pyText("Dockerfile");
  assert.ok(zeilen(pyDockerfile).length > 0, "Dockerfile in awp-hka-gold-python setzt keine Zeitzone");
  assert.deepEqual(zeilen(DOCKERFILE), zeilen(pyDockerfile), "Zeilen zur Zeitzone weichen zwischen den Dockerfiles ab");
  assert.deepEqual(zeitzoneFehler(pyDockerfile), []);
}, { skip: skipPy });

pruefung("Gleichlauf mit Python", "Gleiche Prüfbereiche im Prüfbericht", [], () => {
  const own = (file) => fs.readFileSync(path.join(ROOT, "tools", "tests", file), "utf-8");
  const pairs = [
    ["starter/starter.test.js", "starter/test_starter.py"],
    ["skills/skills.test.js", "skills/test_skills.py"],
  ];
  for (const [js, py] of pairs) {
    const ours = areas(own(js), /^pruefung\(\s*"([^"]+)"/gm);
    const theirs = areas(pyText(`tools/tests/${py}`), /@pruefung\(\s*"([^"]+)"/g);
    ours.delete("Gleichlauf mit Python");
    theirs.delete("Gleichlauf mit <Sprache>");
    ours.delete("Gleichlauf mit <Sprache>");
    assert.deepEqual([...ours].sort(), [...theirs].sort(), js);
  }
}, { skip: skipPy });

// ── Einrichtung prüfen: make doctor (HKA-169) ────────────────────────────────
// tools/doctor.sh läuft mit eigenem PATH: echte Grundbefehle als Verweise, Platzhalter für docker, code, df und uname.
// So legt der Test fest, ob docker, make oder code "fehlen", unabhängig vom Rechner, auf dem er läuft.

const DOCTOR_GRUND = ["bash", "dirname", "grep", "awk", "mktemp", "cat", "rm", "sleep", "head", "tr"];
const DOCTOR_PLATZHALTER = {
  docker: String.raw`#!/usr/bin/env bash
case "$1" in
  info)
    case "${"${FAKE_DOCKER:-ok}"}" in
      ok) echo "29.1.3 ${"${FAKE_DOCKER_RAM:-16000000000}"}" ;;
      aus) echo "Cannot connect to the Docker daemon" >&2; exit 1 ;;
      haengt) exec sleep 30 ;;
    esac ;;
esac
`,
  code: String.raw`#!/usr/bin/env bash
case "${"${FAKE_CODE:-ok}"}" in
  haengt) exec sleep 30 ;;
  fehler) echo "Fehler" >&2; exit 1 ;;
esac
[ "$1" = --list-extensions ] && printf '%s\n' ${"${FAKE_CODE_EXT-ms-python.python MS-vscode-remote.remote-containers}"}
`,
  // Windows-Seite unter WSL: Liste mit Windows-Zeilenenden
  "cmd.exe": String.raw`#!/usr/bin/env bash
case "${"${FAKE_WIN:-ok}"}" in
  haengt) exec sleep 30 ;;
  fehler) echo "'code' is not recognized as an internal or external command" >&2; exit 1 ;;
esac
liste=${"${FAKE_WIN_EXT-ms-python.python ms-vscode-remote.remote-containers}"}
[ "$*" = "/d /c code --list-extensions" ] && printf '%s\r\n' $liste
`,
  df: String.raw`#!/usr/bin/env bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/platzhalter 900000000 1 ${"${FAKE_FREI_KB:-50000000}"} 1% /"
`,
  uname: String.raw`#!/usr/bin/env bash
echo "${"${FAKE_UNAME:-Linux}"}"
`,
};

/** Pfad eines Befehls im PATH oder null. */
function finde(befehl) {
  for (const ordner of (process.env.PATH || "").split(path.delimiter)) {
    const kandidat = path.join(ordner, befehl);
    try {
      fs.accessSync(kandidat, fs.constants.X_OK);
      return kandidat;
    } catch {
      // weitersuchen
    }
  }
  return null;
}

const doctorSkip = [...DOCTOR_GRUND, "make"].some((befehl) => finde(befehl) === null) ? "Grundbefehle für tools/doctor.sh fehlen" : false;

/** Startet tools/doctor.sh (oder make doctor) mit Platzhaltern. ohne: Befehle, die im PATH fehlen sollen. */
function doctor({ args = [], ohne = [], ueberMake = false, procVersion = "Linux version 6.8.0 (platzhalter)", env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gold-js-doctor-"));
  try {
    const bin = path.join(dir, "doctor-bin");
    fs.mkdirSync(bin);
    for (const name of [...DOCTOR_GRUND, "make"]) {
      if (!ohne.includes(name)) fs.symlinkSync(finde(name), path.join(bin, name));
    }
    for (const [name, text] of Object.entries(DOCTOR_PLATZHALTER)) {
      if (!ohne.includes(name)) fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
    }
    const proc = path.join(dir, "proc_version");
    fs.writeFileSync(proc, procVersion);
    const umgebung = { PATH: bin, HOME: dir, PORTAL_LANG: "de", DOCTOR_PROC_VERSION: proc, ...env };
    const [befehl, ...rest] = ueberMake ? [finde("make"), "--no-print-directory", "doctor"] : [finde("bash"), "tools/doctor.sh"];
    const start = Date.now();
    const result = cp.spawnSync(befehl, [...rest, ...args], { cwd: ROOT, env: umgebung, encoding: "utf-8", timeout: 60_000 });
    return { ...result, dauer: Date.now() - start };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Zeilen der Prüfungen als [Stufe, Text]; die Zeilen mit dem nächsten Schritt ("-> …") zählen nicht. */
const stufen = (ausgabe) => [...ausgabe.matchAll(/^ {2}(\S+) +(.+)$/gm)].map((m) => [m[1], m[2]]);
const hat = (ausgabe, stufe, text) => stufen(ausgabe).some(([s, t]) => s === stufe && t === text);

pruefung("Einrichtung (make doctor)", "Alles vorhanden: jede Prüfung OK, Exit-Code 0 (HKA-169, AK1)", [], () => {
  const result = doctor({ ueberMake: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const gefunden = stufen(result.stdout);
  assert.equal(gefunden.length, 6, result.stdout); // bash, make, Docker, VS Code, Speicher, Arbeitsspeicher
  assert.ok(gefunden.every(([stufe]) => stufe === "OK"), result.stdout);
  assert.ok(result.stdout.trimEnd().endsWith("Ergebnis: bereit"), result.stdout);
}, { skip: doctorSkip });

const OHNE_MAKE = { Linux: "sudo apt install make", Darwin: "xcode-select --install" };
pruefung("Einrichtung (make doctor)", "Ohne make: bash tools/doctor.sh nennt make und prüft den Rest (HKA-169, AK2)", [], (system) => {
  const result = doctor({ ohne: ["make"], env: { FAKE_UNAME: system } });
  assert.equal(result.status, 1, result.stdout);
  assert.ok(hat(result.stdout, "FEHLT", "make fehlt"), result.stdout);
  assert.ok(result.stdout.includes(OHNE_MAKE[system]), result.stdout);
  assert.ok(hat(result.stdout, "OK", "Docker 29.1.3, Dienst läuft"), result.stdout);
}, { cases: Object.keys(OHNE_MAKE), skip: doctorSkip });

const DOCKER_FAELLE = { fehlt: "Docker fehlt", aus: "Dienst läuft aber nicht", haengt: "antwortet nicht innerhalb von 1 s" };
pruefung("Einrichtung (make doctor)", "Docker fehlt, läuft nicht oder hängt: Fehler, Rest läuft weiter (HKA-169, AK3)", [], (fall) => {
  const result = doctor({ ohne: fall === "fehlt" ? ["docker"] : [], env: { FAKE_DOCKER: fall, DOCTOR_ZEITGRENZE: "1" } });
  assert.ok(result.dauer < 20_000, `${result.dauer} ms`);
  assert.equal(result.status, 1, result.stdout);
  const fehlt = stufen(result.stdout).filter(([stufe]) => stufe === "FEHLT").map(([, text]) => text);
  assert.ok(fehlt.length === 1 && fehlt[0].includes(DOCKER_FAELLE[fall]), result.stdout);
  assert.ok(stufen(result.stdout).some(([, text]) => text.startsWith("VS Code")), result.stdout);
  assert.ok(stufen(result.stdout).some(([, text]) => text.startsWith("Speicher:")), result.stdout);
  assert.ok(result.stdout.includes("Ergebnis: nicht bereit, 1 Pflichtprüfung(en) fehlen"), result.stdout);
}, { cases: Object.keys(DOCKER_FAELLE), skip: doctorSkip });

pruefung("Einrichtung (make doctor)", "Dev Containers fehlt oder code fehlt: nur Warnung, Exit-Code 0 (HKA-169)", [], (fall) => {
  const result = fall === "code" ? doctor({ ohne: ["code"] }) : doctor({ env: { FAKE_CODE_EXT: "ms-python.python" } });
  assert.equal(result.status, 0, result.stdout);
  const warnungen = stufen(result.stdout).filter(([stufe]) => stufe === "WARNUNG").map(([, text]) => text);
  assert.ok(warnungen.length === 1 && warnungen[0].includes("Dev Containers"), result.stdout);
  assert.ok(result.stdout.includes("ms-vscode-remote.remote-containers") || warnungen[0].includes("code"), result.stdout);
}, { cases: ["erweiterung", "code"], skip: doctorSkip });

const SPEICHER = {
  "4,6 GB frei": ["4500000", "16000000000", 1, "FEHLT", "OK"],
  "9,2 GB frei": ["9000000", "16000000000", 0, "WARNUNG", "OK"],
  "3 GB für Docker": ["50000000", "3000000000", 0, "OK", "WARNUNG"],
  "Docker Desktop mit 4 GB": ["50000000", "4100000000", 0, "OK", "OK"], // meldet etwas über 4·10^9 Byte
};
pruefung("Einrichtung (make doctor)", "Speicher: unter 5 GB Fehler, unter 10 GB Warnung, Docker unter 4 GB Warnung", [], (fall) => {
  const [freiKb, ram, status, stufePlatz, stufeRam] = SPEICHER[fall];
  const result = doctor({ env: { FAKE_FREI_KB: freiKb, FAKE_DOCKER_RAM: ram } });
  assert.equal(result.status, status, result.stdout);
  const gefunden = Object.fromEntries(stufen(result.stdout).map(([stufe, text]) => [text.split(":")[0], stufe]));
  assert.equal(gefunden.Speicher, stufePlatz, result.stdout);
  assert.equal(gefunden["Arbeitsspeicher für Docker"], stufeRam, result.stdout);
}, { cases: Object.keys(SPEICHER), skip: doctorSkip });

const PFADE = { "/mnt/c/Users/test/app": true, "/home/test/app": false };
pruefung("Einrichtung (make doctor)", "WSL: Projekt unter /mnt/c gibt nur einen Hinweis (HKA-169, AK4)", [], (pfad) => {
  const result = doctor({ procVersion: "Linux version 6.6.87-microsoft-standard-WSL2", env: { DOCTOR_PFAD: pfad } });
  assert.equal(result.status, 0, result.stdout);
  const hinweise = stufen(result.stdout).filter(([stufe]) => stufe === "HINWEIS").map(([, text]) => text);
  assert.equal(hinweise.length > 0, PFADE[pfad], result.stdout);
  if (PFADE[pfad]) assert.ok(hinweise[0].includes(pfad) && result.stdout.includes(".devcontainer/README.md"), result.stdout);
}, { cases: Object.keys(PFADE), skip: doctorSkip });

pruefung("Einrichtung (make doctor)", "Windows ohne WSL (Git Bash): Hinweis auf WSL2, Exit-Code 0", [], () => {
  const result = doctor({ env: { FAKE_UNAME: "MINGW64_NT-10.0-26100" } });
  assert.equal(result.status, 0, result.stdout);
  assert.ok(hat(result.stdout, "HINWEIS", "Windows ohne WSL (Git Bash) wird nicht offiziell unterstützt"), result.stdout);
}, { skip: doctorSkip });

pruefung("Einrichtung (make doctor)", "Meldungen auf Englisch mit PORTAL_LANG=en", [], () => {
  const result = doctor({ env: { PORTAL_LANG: "en", FAKE_DOCKER: "aus" } });
  assert.equal(result.status, 1, result.stdout);
  assert.ok(result.stdout.startsWith("Checking this computer (make doctor)"), result.stdout);
  assert.ok(hat(result.stdout, "MISSING", "Docker is installed, but the service is not running"), result.stdout);
  assert.ok(result.stdout.includes("Result: not ready"), result.stdout);
}, { skip: doctorSkip });

pruefung("Einrichtung (make doctor)", "Falscher Aufruf: Exit-Code 2", [], () => {
  const result = doctor({ args: ["--gibt-es-nicht"] });
  assert.equal(result.status, 2);
  assert.ok(result.stderr.includes("Unbekannte Option: --gibt-es-nicht"), result.stderr);
}, { skip: doctorSkip });

pruefung("Einrichtung (make doctor)", "Läuft mit bash 3.2 (macOS): keine Sprachmittel ab bash 4", [], () => {
  const text = readText("tools/doctor.sh");
  const verboten = {
    "declare -A": /declare\s+-A/, "local -n": /local\s+-n/, "${x,,} / ${x^^}": /\$\{\w+(,,|\^\^)/,
    mapfile: /\bmapfile\b/, readarray: /\breadarray\b/, "&>>": /&>>/, "|&": /\|&/, coproc: /\bcoproc\b/,
  };
  const gefunden = Object.entries(verboten).filter(([, muster]) => muster.test(text)).map(([name]) => name);
  assert.deepEqual(gefunden, []);
});

const WSL = "Linux version 6.6.87-microsoft-standard-WSL2";
const WSL_FAELLE = {
  ok: ["OK", "VS Code mit Erweiterung Dev Containers"],
  fehlt: ["WARNUNG", "Erweiterung Dev Containers fehlt in VS Code"],
  "ohne-cmd": ["HINWEIS", "Erweiterung Dev Containers nicht prüfbar: cmd.exe fehlt, kein Zugriff auf Windows"],
  haengt: ["HINWEIS", "Erweiterung Dev Containers nicht prüfbar: Windows antwortet nicht innerhalb von 1 s"],
  fehler: ["HINWEIS", "Erweiterung Dev Containers nicht prüfbar: VS Code unter Windows liefert keine Liste"],
};
pruefung("Einrichtung (make doctor)", "WSL: Dev Containers über die Windows-Seite (cmd.exe), sonst nicht prüfbar", [], (fall) => {
  const env = { DOCTOR_ZEITGRENZE: "1", FAKE_CODE_EXT: "ms-python.python" }; // code in WSL: ohne
  if (fall === "fehlt") env.FAKE_WIN_EXT = "ms-python.python";
  if (fall === "haengt" || fall === "fehler") env.FAKE_WIN = fall;
  const result = doctor({ ohne: fall === "ohne-cmd" ? ["cmd.exe"] : [], procVersion: WSL, env });
  assert.equal(result.status, 0, result.stdout);
  const vsCode = stufen(result.stdout).filter(([, text]) => text.includes("Dev Containers"));
  assert.deepEqual(vsCode, [WSL_FAELLE[fall]], result.stdout);
}, { cases: Object.keys(WSL_FAELLE), skip: doctorSkip });

const CODE_FAELLE = {
  haengt: "Erweiterung Dev Containers nicht prüfbar: code antwortet nicht innerhalb von 1 s",
  fehler: "Erweiterung Dev Containers nicht prüfbar: code meldet einen Fehler",
};
pruefung("Einrichtung (make doctor)", "code antwortet nicht rechtzeitig oder meldet Fehler: nicht prüfbar als Hinweis", [], (fall) => {
  const result = doctor({ env: { FAKE_CODE: fall, DOCTOR_ZEITGRENZE: "1" } });
  assert.ok(result.dauer < 20_000, `${result.dauer} ms`);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(stufen(result.stdout).filter(([stufe]) => stufe !== "OK"), [["HINWEIS", CODE_FAELLE[fall]]], result.stdout);
}, { cases: Object.keys(CODE_FAELLE), skip: doctorSkip });

pruefung("Gleichlauf mit Python", "tools/doctor.sh gleich (HKA-169)", [], () => {
  assert.ok(fs.existsSync(path.join(PY_ROOT, "tools/doctor.sh")), "tools/doctor.sh fehlt in awp-hka-gold-python");
  assert.ok(fs.readFileSync(path.join(ROOT, "tools/doctor.sh")).equals(fs.readFileSync(path.join(PY_ROOT, "tools/doctor.sh"))), "tools/doctor.sh weicht ab");
}, { skip: skipPy });

// ── Update mit Rückfall: tools/start-app.sh (HKA-170) ────────────────────────
// tools/start-app.sh läuft gegen einen Platzhalter für docker, der Container als Dateien in $FAKE_ZUSTAND führt
// (Inhalt: Image; <name>.laeuft: gestartet). Healthy wird ein Container, dessen Image in $FAKE_GESUND steht, sonst hat er
// den Zustand $FAKE_KRANK. $FAKE_FEHLER nennt Schritte, die scheitern: stop, kopieren, run.
// Pfade für rm und mv nur mit ${…:?}: Eine leere Variable bricht ab, statt einen falschen Pfad zu löschen.
// Mit CHECK_DOCKER=1 kommt ein Lauf mit echtem Docker dazu (Rückfall mit Daten).

// Einfache Strings statt Template: ${…} gehört hier zu bash, nicht zu JavaScript.
const START_PLATZHALTER = [
  '#!/usr/bin/env bash',
  'echo "docker $*" >> "${FAKE_LOG:?}"',
  'z=${FAKE_ZUSTAND:?}',
  'scheitert() { case " ${FAKE_FEHLER:-} " in *" $1 "*) return 0 ;; esac; return 1; }',
  'for letztes; do :; done',
  'case "$1" in',
  '  container) [ -f "${z:?}/${letztes:?}" ] ;;',
  '  inspect)',
  '    [ -f "${z:?}/${letztes:?}" ] || exit 1',
  '    case "$3" in',
  '      *Config.Image*) cat "${z:?}/${letztes:?}" ;;',
  '      *)',
  '        if [ ! -f "${z:?}/${letztes:?}.laeuft" ]; then echo "exited "',
  '        else',
  '          case " ${FAKE_GESUND:-} " in',
  '            *" $(cat "${z:?}/${letztes:?}") "*) echo "running healthy" ;;',
  '            *) echo "running ${FAKE_KRANK:-unhealthy}" ;;',
  '          esac',
  '        fi ;;',
  '    esac ;;',
  '  stop) scheitert stop && exit 1; rm -f "${z:?}/${2:?}.laeuft" ;;',
  '  rename)',
  '    mv "${z:?}/${2:?}" "${z:?}/${3:?}"',
  '    if [ -f "${z:?}/${2:?}.laeuft" ]; then mv "${z:?}/${2:?}.laeuft" "${z:?}/${3:?}.laeuft"; fi ;;',
  '  start) touch "${z:?}/${2:?}.laeuft" ;;',
  '  rm) rm -f "${z:?}/${letztes:?}" "${z:?}/${letztes:?}.laeuft" ;;',
  '  volume) ;;',
  '  logs) echo "Logzeile der App" ;;',
  '  run)',
  '    if [ "$2" = --rm ]; then scheitert kopieren && exit 1; exit 0; fi',
  '    scheitert run && exit 1',
  '    echo "${letztes:?}" > "${z:?}/${4:?}"; touch "${z:?}/${4:?}.laeuft"; echo "container-id" ;;',
  'esac',
  '',
].join("\n");

const START_NAME = "app-selbsttest-app";
const START_OPTIONEN = ["--network", "hka-portal-apps", "-v", `${START_NAME}-data:/data`];
const bashSkip = cp.spawnSync("bash", ["--version"]).error ? "bash fehlt" : false;

/** Führt fn mit einer Umgebung für tools/start-app.sh aus (Platzhalter für docker); danach wird der Ordner gelöscht. */
function mitStartApp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gold-js-start-"));
  try {
    const bin = path.join(dir, "start-bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "docker"), START_PLATZHALTER, { mode: 0o755 });
    const log = path.join(dir, "start-aufrufe.log");
    const zustand = path.join(dir, "zustand");
    fs.writeFileSync(log, "");
    fs.mkdirSync(zustand);
    const env = {
      ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_LOG: log, FAKE_ZUSTAND: zustand,
      PORTAL_LANG: "de", START_VERSUCHE: "3", START_PAUSE: "0",
    };
    return fn({
      zustand,
      container: (name, image, { laeuft = true } = {}) => {
        fs.writeFileSync(path.join(zustand, name), `${image}\n`);
        if (laeuft) fs.writeFileSync(path.join(zustand, `${name}.laeuft`), "");
      },
      image: (name) => (fs.existsSync(path.join(zustand, name)) ? fs.readFileSync(path.join(zustand, name), "utf-8").trim() : null),
      laeuft: (name) => fs.existsSync(path.join(zustand, `${name}.laeuft`)),
      start: (image, { args = null, ...extra } = {}) => cp.spawnSync(
        "bash", ["tools/start-app.sh", ...(args || [START_NAME, ...START_OPTIONEN, image])],
        { cwd: ROOT, env: { ...env, ...extra }, encoding: "utf-8", timeout: 60_000 },
      ),
      aufrufe: () => fs.readFileSync(log, "utf-8").split("\n").filter(Boolean),
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Erwarteter Teil des Aufrufs für den Hilfscontainer, der ein Volume kopiert. */
const kopieAufruf = (von, nach, image) => `-v ${von}:/von:ro -v ${nach}:/nach --entrypoint sh ${image} -c`;

pruefung("Update mit Rückfall", "Update: alte Version stoppen, Daten kopieren, neue healthy, alte gelöscht (HKA-170, AK1)", [], () => mitStartApp((s) => {
  s.container(START_NAME, "app:alt");
  const result = s.start("app:neu", { FAKE_GESUND: "app:alt app:neu" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, ""); // Meldungen nur auf stderr: deploy.sh verwirft stdout
  assert.equal(s.image(START_NAME), "app:neu");
  assert.ok(s.laeuft(START_NAME));
  assert.equal(s.image(`${START_NAME}-alt`), null);
  const aufrufe = s.aufrufe();
  const reihenfolge = [
    `docker stop ${START_NAME}`,
    `docker rename ${START_NAME} ${START_NAME}-alt`,
    `docker volume create ${START_NAME}-data-vorher`,
    kopieAufruf(`${START_NAME}-data`, `${START_NAME}-data-vorher`, "app:alt"),
    `docker run -d --name ${START_NAME} --network hka-portal-apps -v ${START_NAME}-data:/data app:neu`,
    `docker rm ${START_NAME}-alt`,
  ];
  const stellen = reihenfolge.map((teil) => aufrufe.findIndex((z) => z.includes(teil)));
  assert.ok(stellen.every((stelle) => stelle >= 0), aufrufe.join("\n"));
  assert.deepEqual(stellen, [...stellen].sort((a, b) => a - b), aufrufe.join("\n"));
  const kopie = aufrufe.find((z) => z.includes("/nach"));
  assert.ok(kopie.includes("--network none") && kopie.includes("--cap-drop ALL") && kopie.includes("--read-only"), kopie);
  assert.ok(result.stderr.includes("app:alt -> app:neu"), result.stderr);
  assert.ok(result.stderr.includes(`${START_NAME}-data-vorher`), result.stderr);
}), { skip: bashSkip });

const RUECKFALL_FAELLE = { unhealthy: { FAKE_KRANK: "unhealthy" }, zeitgrenze: { FAKE_KRANK: "starting" }, "startet-nicht": { FAKE_FEHLER: "run" } };
pruefung("Update mit Rückfall", "Neue Version nicht healthy: alte läuft wieder mit den Daten von vorher (HKA-170, AK2, AK3)", [], (fall) => mitStartApp((s) => {
  s.container(START_NAME, "app:alt");
  const result = s.start("app:neu", { FAKE_GESUND: "app:alt", ...RUECKFALL_FAELLE[fall] });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(s.image(START_NAME), "app:alt");
  assert.ok(s.laeuft(START_NAME));
  assert.equal(s.image(`${START_NAME}-alt`), null);
  const aufrufe = s.aufrufe();
  const stelleZurueck = aufrufe.findIndex((z) => z.includes(kopieAufruf(`${START_NAME}-data-vorher`, `${START_NAME}-data`, "app:alt")));
  const stelleStart = aufrufe.findIndex((z) => z === `docker start ${START_NAME}`);
  assert.ok(stelleZurueck >= 0 && stelleZurueck < stelleStart, aufrufe.join("\n")); // erst die Daten zurück, dann die alte Version
  assert.ok(result.stderr.includes("Rückfall auf app:alt"), result.stderr);
  assert.ok(result.stderr.includes("alte Version läuft wieder"), result.stderr);
  if (RUECKFALL_FAELLE[fall].FAKE_KRANK) assert.ok(result.stderr.includes("Logzeile der App"), result.stderr);
}), { cases: Object.keys(RUECKFALL_FAELLE), skip: bashSkip });

pruefung("Update mit Rückfall", "Erster Start nicht healthy: Fehler mit Logzeilen, ohne Rückfall (HKA-170, AK4)", [], () => mitStartApp((s) => {
  let result = s.start("app:neu", { FAKE_GESUND: "app:neu" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stderr.includes("Erster Start"), result.stderr);
  assert.ok(!s.aufrufe().some((z) => z.startsWith("docker stop") || z.startsWith("docker run --rm")));
  fs.unlinkSync(path.join(s.zustand, START_NAME));
  result = s.start("app:neu", { FAKE_GESUND: "" });
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes("ist nicht healthy (unhealthy)"), result.stderr);
  assert.ok(result.stderr.includes("Logzeile der App"), result.stderr);
  assert.ok(!result.stderr.includes("Rückfall auf"), result.stderr);
}), { skip: bashSkip });

pruefung("Update mit Rückfall", "Alte Version lässt sich nicht sichern: sie läuft weiter, nichts Neues startet", [], (schritt) => mitStartApp((s) => {
  s.container(START_NAME, "app:alt");
  const result = s.start("app:neu", { FAKE_GESUND: "app:alt app:neu", FAKE_FEHLER: schritt });
  assert.equal(result.status, 1);
  assert.equal(s.image(START_NAME), "app:alt");
  assert.ok(s.laeuft(START_NAME));
  assert.ok(!s.aufrufe().some((z) => z.startsWith("docker run -d")));
}), { cases: ["stop", "kopieren"], skip: bashSkip });

pruefung("Update mit Rückfall", "Rest eines abgebrochenen Updates wird aufgeräumt", [], (fall) => mitStartApp((s) => {
  s.container(`${START_NAME}-alt`, "app:alt", { laeuft: false });
  if (fall === "alt-und-name") s.container(START_NAME, "app:mitte");
  const result = s.start("app:neu", { FAKE_GESUND: "app:alt app:mitte app:neu" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(s.image(START_NAME), "app:neu");
  assert.equal(s.image(`${START_NAME}-alt`), null);
  assert.ok(result.stderr.includes(fall === "alt-und-name" ? "app:mitte -> app:neu" : "app:alt -> app:neu"), result.stderr);
}), { cases: ["nur-alt", "alt-und-name"], skip: bashSkip });

pruefung("Update mit Rückfall", "Falscher Aufruf: Exit-Code 2, nichts geändert; Meldungen auf Englisch", [], () => mitStartApp((s) => {
  for (const args of [["app-selbsttest-app"], ["meine-app", "app:neu"], ["app-A", "app:neu"]]) {
    assert.equal(s.start("", { args }).status, 2, args.join(" "));
  }
  assert.deepEqual(s.aufrufe(), []);
  s.container(START_NAME, "app:alt");
  const result = s.start("app:neu", { FAKE_GESUND: "app:alt", PORTAL_LANG: "en" });
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes("Fall back to app:alt"), result.stderr);
  assert.ok(!result.stderr.includes("Rückfall"), result.stderr);
}), { skip: bashSkip });

pruefung("Update mit Rückfall", "start-app.sh läuft mit bash 3.2 (macOS): keine Sprachmittel ab bash 4", [], () => {
  const text = readText("tools/start-app.sh");
  const verboten = {
    "declare -A": /declare\s+-A/, "local -n": /local\s+-n/, "${x,,} / ${x^^}": /\$\{\w+(,,|\^\^)/,
    mapfile: /\bmapfile\b/, readarray: /\breadarray\b/, "&>>": /&>>/, "|&": /\|&/, coproc: /\bcoproc\b/,
  };
  const gefunden = Object.entries(verboten).filter(([, muster]) => muster.test(text)).map(([name]) => name);
  assert.deepEqual(gefunden, []);
});

pruefung("Update mit Rückfall", "make deploy schickt start-app.sh mit und startet die App damit (HKA-170)", [], () => mitPlatzhaltern((p) => {
  const result = p.run("make", ["-s", "deploy", "VM=vm.example.invalid"], {
    cwd: deployKopie(p.dir), OWNER_REPO: "hka/selbsttest-app", BAUZEIT: "2026-11-25T14:30:00+01:00", PORTAL_LANG: "de",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const ziel = `~/deploy/${START_NAME}/start-app.sh`;
  assert.ok(p.aufrufe("scp").some((z) => z.startsWith("scp tools/start-app.sh ") && z.endsWith(`:${ziel}`)), p.log());
  const remote = p.remote();
  assert.ok(remote.includes(`sudo env PORTAL_LANG=de bash ${ziel} ${START_NAME} --network hka-portal-apps `), remote);
  assert.ok(!remote.includes(`docker rm -f ${START_NAME}`), remote); // die alte Version entfernt nur start-app.sh, nach dem Update
}), { skip: bashUndMake });

pruefung("Update mit Rückfall", "make deploy mit compose.yml: wie bisher, mit Hinweis ohne Rückfall (HKA-170, AK5)", [], () => mitPlatzhaltern((p) => {
  const kopie = deployKopie(p.dir);
  fs.writeFileSync(path.join(kopie, "compose.yml"), "services:\n  app: {}\n");
  // docker compose config liefert hier eine gültige Konfiguration, alles andere geht an den Platzhalter
  const huelle = path.join(p.dir, "compose-bin");
  fs.mkdirSync(huelle);
  fs.writeFileSync(path.join(huelle, "docker"), [
    "#!/usr/bin/env bash",
    `case " $* " in *" compose "*" config "*) echo '{"services": {"app": {}}}'; exit 0 ;; esac`,
    `exec "${path.join(p.dir, "bin", "docker")}" "$@"`,
    "",
  ].join("\n"), { mode: 0o755 });
  const result = p.run("make", ["-s", "deploy", "VM=vm.example.invalid"], {
    cwd: kopie, OWNER_REPO: "hka/selbsttest-app", BAUZEIT: "2026-11-25T14:30:00+01:00", PORTAL_LANG: "de",
    PATH: [huelle, path.join(p.dir, "bin"), process.env.PATH].join(path.delimiter),
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(!p.aufrufe("scp").some((z) => z.includes("start-app.sh")), p.log());
  const remote = p.remote();
  assert.ok(remote.includes("keinen Rückfall"), remote);
  assert.ok(!remote.includes("start-app.sh"), remote);
  assert.ok(remote.includes(`sudo docker rm -f ${START_NAME}`), remote);
}), { skip: bashUndMake });

const echterRueckfallSkip = dockerSkip
  || (cp.spawnSync("docker", ["image", "inspect", "alpine:3"]).status !== 0 ? "Image alpine:3 fehlt (docker pull alpine:3)" : false);
pruefung("Update mit Rückfall", "Echter Docker: Rückfall mit den Daten von vorher (HKA-170, AK2, AK3)", [], () => {
  const docker = (...args) => cp.spawnSync("docker", args, { encoding: "utf-8", timeout: 120_000 });
  const name = `app-selbsttest-js${process.pid}`;
  const images = ["alt", "neu"].map((stand) => `selbsttest-rueckfall-js${process.pid}:${stand}`);
  const befehle = {
    // alt schreibt seinen Stand nur beim ersten Start; healthy nur, wenn die Daten den alten Stand haben
    alt: 'CMD ["sh", "-c", "[ -f /data/stand ] || echo alt > /data/stand; exec sleep 600"]',
    // neu ändert die Daten (wie eine Migration) und wird nie healthy
    neu: 'CMD ["sh", "-c", "echo neu > /data/stand; exec sleep 600"]',
  };
  const gesund = { alt: 'test "$(cat /data/stand)" = alt', neu: "false" };
  const start = (stand, image) => cp.spawnSync("bash", [
    "tools/start-app.sh", name, "--health-cmd", gesund[stand], "--health-interval", "1s", "--health-retries", "1",
    "-v", `${name}-data:/data`, image,
  ], { cwd: ROOT, env: { ...process.env, PORTAL_LANG: "de", START_PAUSE: "1" }, encoding: "utf-8", timeout: 180_000 });
  try {
    for (const [i, stand] of ["alt", "neu"].entries()) {
      const cid = docker("create", "alpine:3").stdout.trim();
      assert.equal(docker("commit", "--change", befehle[stand], cid, images[i]).status, 0);
      docker("rm", cid);
    }
    const erster = start("alt", images[0]);
    assert.equal(erster.status, 0, erster.stderr);
    const result = start("neu", images[1]);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(`Rückfall auf ${images[0]}`), result.stderr);
    assert.ok(result.stderr.includes("alte Version läuft wieder"), result.stderr);
    assert.equal(docker("inspect", "-f", "{{.Config.Image}}", name).stdout.trim(), images[0]);
    assert.equal(docker("run", "--rm", "-v", `${name}-data:/d`, "alpine:3", "cat", "/d/stand").stdout.trim(), "alt");
    assert.notEqual(docker("container", "inspect", `${name}-alt`).status, 0);
  } finally {
    docker("rm", "-f", name, `${name}-alt`);
    docker("volume", "rm", `${name}-data`, `${name}-data-vorher`);
    docker("rmi", ...images);
  }
}, { skip: echterRueckfallSkip });

pruefung("Gleichlauf mit Python", "tools/start-app.sh gleich (HKA-170)", [], () => {
  assert.ok(fs.existsSync(path.join(PY_ROOT, "tools/start-app.sh")), "tools/start-app.sh fehlt in awp-hka-gold-python");
  assert.ok(fs.readFileSync(path.join(ROOT, "tools/start-app.sh")).equals(fs.readFileSync(path.join(PY_ROOT, "tools/start-app.sh"))), "tools/start-app.sh weicht ab");
}, { skip: skipPy });

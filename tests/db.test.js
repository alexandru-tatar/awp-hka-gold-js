"use strict";

/** Datenbank der App: Migrationen behalten Daten (HKA-84, R-PORT-8), Einstellungen, kurze Transaktionen. */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const db = require("../src/db");

const V1 = ["CREATE TABLE buchung (id INTEGER PRIMARY KEY, raum TEXT NOT NULL, datum TEXT NOT NULL)"];
const V2 = [
  ...V1,
  "ALTER TABLE buchung ADD COLUMN zeitfenster TEXT NOT NULL DEFAULT '';" +
    "CREATE UNIQUE INDEX buchung_einmalig ON buchung (raum, datum, zeitfenster)",
];
const ORIGINAL = { migrations: db.MIGRATIONS, dataDir: process.env.DATA_DIR };

let tmp;

function lesen(target, sql) {
  const conn = new DatabaseSync(target);
  try {
    return conn.prepare(sql).all();
  } finally {
    conn.close();
  }
}

function schreiben(target, sql) {
  const conn = new DatabaseSync(target);
  try {
    conn.exec(sql);
  } finally {
    conn.close();
  }
}

const version = (target) => lesen(target, "PRAGMA user_version")[0].user_version;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "db-test-"));
});

afterEach(() => {
  db.MIGRATIONS = ORIGINAL.migrations;
  if (ORIGINAL.dataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = ORIGINAL.dataDir;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** DATA_DIR auf den Testordner, MIGRATIONS auf V2 (wie die Fixture data_dir in Python). */
function dataDir() {
  process.env.DATA_DIR = tmp;
  db.MIGRATIONS = V2;
  return tmp;
}

test("alte Datenbank wird migriert und Daten bleiben", () => {
  const datei = path.join(tmp, "app.db");
  db.migrate(datei, V1);
  schreiben(datei, "INSERT INTO buchung (raum, datum) VALUES ('E 101', '2026-12-01')");

  expect(db.migrate(datei, V2)).toBe(2);
  expect(version(datei)).toBe(2);
  expect(lesen(datei, "SELECT raum, datum, zeitfenster FROM buchung")).toEqual([
    { raum: "E 101", datum: "2026-12-01", zeitfenster: "" },
  ]);
});

test("zweiter Lauf ändert nichts", () => {
  const datei = path.join(tmp, "app.db");
  db.migrate(datei, V2);
  schreiben(datei, "INSERT INTO buchung (raum, datum, zeitfenster) VALUES ('E 101', '2026-12-01', '08:00')");

  expect(db.migrate(datei, V2)).toBe(2);
  expect(lesen(datei, "SELECT count(*) AS n FROM buchung")).toEqual([{ n: 1 }]);
});

test("Fehler in einer Migration lässt den alten Stand", () => {
  const datei = path.join(tmp, "app.db");
  db.migrate(datei, V1);
  schreiben(datei, "INSERT INTO buchung (raum, datum) VALUES ('E 101', '2026-12-01')");
  const kaputt = [...V1, "ALTER TABLE buchung ADD COLUMN neu TEXT", "KEIN SQL"];

  expect(() => db.migrate(datei, kaputt)).toThrow(/syntax error/);
  expect(version(datei)).toBe(1);
  expect(lesen(datei, "PRAGMA table_info(buchung)").map((spalte) => spalte.name)).not.toContain("neu");
  expect(lesen(datei, "SELECT raum FROM buchung")).toEqual([{ raum: "E 101" }]);
});

test("neuere Datenbank wird abgelehnt", () => {
  const datei = path.join(tmp, "app.db");
  db.migrate(datei, V2);

  expect(() => db.migrate(datei, V1)).toThrow(/Version 2/);
  expect(version(datei)).toBe(2);
});

test("connect migriert beim ersten Öffnen", () => {
  const ordner = dataDir();
  db.connect((conn) => {
    expect(conn.prepare("PRAGMA foreign_keys").get().foreign_keys).toBe(1);
    expect(conn.prepare("PRAGMA busy_timeout").get().timeout).toBe(5000);
    expect(conn.prepare("PRAGMA journal_mode").get().journal_mode).toBe("wal");
    conn.exec("INSERT INTO buchung (raum, datum, zeitfenster) VALUES ('E 101', '2026-12-01', '08:00')");
  });

  expect(db.file()).toBe(path.join(ordner, "app.db"));
  expect(version(path.join(ordner, "app.db"))).toBe(2);
  expect(lesen(path.join(ordner, "app.db"), "SELECT raum FROM buchung")).toEqual([{ raum: "E 101" }]);
});

test("Fehler im Block wird zurückgerollt", () => {
  dataDir();
  expect(() =>
    db.connect((conn) => {
      conn.exec("INSERT INTO buchung (raum, datum, zeitfenster) VALUES ('E 101', '2026-12-01', '08:00')");
      throw new Error("Abbruch nach dem Schreiben");
    }),
  ).toThrow("Abbruch nach dem Schreiben");

  expect(db.connect((conn) => conn.prepare("SELECT count(*) AS n FROM buchung").get().n)).toBe(0);
});

test("UNIQUE verhindert Doppelbuchung", () => {
  dataDir();
  const buchen = (conn) =>
    conn.prepare("INSERT INTO buchung (raum, datum, zeitfenster) VALUES (?, ?, ?)").run("E 101", "2026-12-01", "08:00");
  db.connect(buchen);

  let fehler;
  try {
    db.connect(buchen);
  } catch (error) {
    fehler = error;
  }
  expect(fehler).toMatchObject({ code: "ERR_SQLITE_ERROR", errcode: 2067 }); // SQLITE_CONSTRAINT_UNIQUE
  expect(db.connect((conn) => conn.prepare("SELECT count(*) AS n FROM buchung").get().n)).toBe(1);
});

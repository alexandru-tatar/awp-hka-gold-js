"use strict";

/**
 * Datenbank der App (SQLite über node:sqlite): eine Datei unter DATA_DIR.
 * Das Schema ändert sich nur über MIGRATIONS (R-PORT-8).
 *
 * Kurze Transaktion, nichts verschachteln, kein await darin:
 *
 *   const db = require("./db");
 *   db.connect((conn) => {
 *     conn.prepare("INSERT INTO buchung (raum, datum, zeitfenster) VALUES (?, ?, ?)").run(raum, datum, zeitfenster);
 *   });
 */

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

// Nummer = Position (1, 2, …). Nur hinten anhängen; vorhandene Einträge nie ändern oder löschen.
// Beispiel:
//   const MIGRATIONS = [
//     "CREATE TABLE buchung (id INTEGER PRIMARY KEY, raum TEXT NOT NULL, datum TEXT NOT NULL)", // 1
//     "ALTER TABLE buchung ADD COLUMN zeitfenster TEXT NOT NULL DEFAULT ''", // 2
//   ];
const MIGRATIONS = [];

const migrated = new Set();

/** $DATA_DIR/app.db; lokal ohne DATA_DIR: data/app.db im Repository (steht in .gitignore). */
function file() {
  return path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), "app.db");
}

function open(target) {
  const conn = new DatabaseSync(target);
  conn.exec("PRAGMA busy_timeout = 5000");
  conn.exec("PRAGMA foreign_keys = ON");
  return conn;
}

function rollback(conn) {
  if (conn.isTransaction) conn.exec("ROLLBACK");
}

/** Fehlende Migrationen in einer Transaktion anwenden. Gibt die Version danach zurück. */
function migrate(target, migrations = module.exports.MIGRATIONS) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const conn = open(target);
  try {
    conn.exec("PRAGMA journal_mode = WAL"); // bleibt in der Datei gespeichert
    conn.exec("BEGIN IMMEDIATE"); // zweiter Prozess wartet hier und liest danach die neue Version
    try {
      const version = conn.prepare("PRAGMA user_version").get().user_version;
      if (version > migrations.length) {
        throw new Error(`Datenbank hat Version ${version}, die App kennt nur ${migrations.length}`);
      }
      for (let number = version + 1; number <= migrations.length; number += 1) {
        conn.exec(migrations[number - 1]);
        conn.exec(`PRAGMA user_version = ${number}`);
      }
      conn.exec("COMMIT");
    } catch (error) {
      rollback(conn);
      throw error;
    }
    return migrations.length;
  } finally {
    conn.close();
  }
}

/**
 * Eine kurze Transaktion: `work(conn)` läuft synchron, danach commit; bei einem Fehler rollback.
 * Die Verbindung wird immer geschlossen. Gibt zurück, was `work` zurückgibt.
 */
function connect(work) {
  const target = file();
  if (!migrated.has(target)) {
    migrate(target);
    migrated.add(target);
  }
  const conn = open(target);
  try {
    conn.exec("BEGIN IMMEDIATE");
    try {
      const result = work(conn);
      if (result && typeof result.then === "function") {
        throw new TypeError("db.connect: Die Funktion darf nicht async sein (kurze Transaktion ohne await).");
      }
      conn.exec("COMMIT");
      return result;
    } catch (error) {
      rollback(conn);
      throw error;
    }
  } finally {
    conn.close();
  }
}

module.exports = { MIGRATIONS, file, migrate, connect };

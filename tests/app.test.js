"use strict";

const { makeToken, startApp } = require("./helpers");

let app;

beforeAll(async () => {
  app = await startApp();
});

afterAll(async () => {
  await app.close();
});

const asStudent = () => ({ "X-Portal-Assertion": makeToken(app.portal), Accept: "text/html" });

test("GET /healthz antwortet ohne Anmeldung mit 200", async () => {
  const res = await fetch(`${app.base}/healthz`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "ok" });
});

test("ohne Anmeldung kommt 401 und kein Cookie", async () => {
  const res = await fetch(`${app.base}/`, { headers: { Accept: "text/html" } });
  expect(res.status).toBe(401);
  expect(await res.text()).toContain("Anmeldung fehlt");
  expect(res.headers.get("set-cookie")).toBeNull();
});

test("ungültige Anmeldung kommt als 401 mit problem+json", async () => {
  const res = await fetch(`${app.base}/`, { headers: { "X-Portal-Assertion": makeToken(app.portal, { aud: ["andere-app"] }) } });
  expect(res.status).toBe(401);
  expect(res.headers.get("content-type")).toBe("application/problem+json");
});

test("eine unbekannte Adresse ohne Anmeldung liefert ebenfalls 401", async () => {
  expect((await fetch(`${app.base}/gibt-es-nicht`)).status).toBe(401);
});

test("Startseite im Portal-Rahmen", async () => {
  const res = await fetch(`${app.base}/`, { headers: asStudent() });
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain('<html lang="de">');
  expect(html).toContain('href="#main"');
  expect(html.match(/<h1/g)).toHaveLength(1);
  expect(res.headers.get("set-cookie")).toBeNull();
});

test("Startseite auf Englisch, wenn die Person Englisch gewählt hat", async () => {
  const res = await fetch(`${app.base}/`, { headers: { ...asStudent(), "Accept-Language": "en-GB,en;q=0.9" } });
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain('<html lang="en">');
  expect(html).toContain("<h1>My app</h1>");
});

test("alle Texte gibt es auf Deutsch und Englisch", () => {
  const { TEXTS } = require("../src/routes");
  expect(Object.keys(TEXTS).sort()).toEqual(["de", "en"]);
  expect(Object.keys(TEXTS.de).sort()).toEqual(Object.keys(TEXTS.en).sort());
});

// Statusseite <base>/status (HKA-71): gleiche Fälle wie tests/test_app.py im Python-Golden-Master.
const BUILD = {
  PORTAL_IMAGE_TAG: "test-20261125-1430",
  PORTAL_IMAGE_CREATED: "2026-11-25T14:30:00+01:00",
  PORTAL_IMAGE_REVISION: "a1b2c3d",
};

describe("Statusseite", () => {
  afterEach(() => {
    for (const name of Object.keys(BUILD)) delete process.env[name];
  });

  test("ohne Build-Daten: unbekannt", async () => {
    const res = await fetch(`${app.base}/status`, { headers: asStudent() });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Object.keys(data).sort()).toEqual(["app", "commit", "gebaut", "tag"]);
    expect([data.tag, data.gebaut, data.commit]).toEqual(["unbekannt", "unbekannt", "unbekannt"]);
  });

  test("mit Build-Daten", async () => {
    Object.assign(process.env, BUILD);
    const data = await (await fetch(`${app.base}/status`, { headers: asStudent() })).json();
    expect([data.tag, data.gebaut, data.commit]).toEqual(["test-20261125-1430", "2026-11-25T14:30:00+01:00", "a1b2c3d"]);
  });

  test("verlangt Anmeldung", async () => {
    expect((await fetch(`${app.base}/status`)).status).toBe(401);
  });
});

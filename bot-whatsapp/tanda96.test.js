// Revisión de seguridad «como atacante» (3/12/2026): el aviso falso de WhatsApp y los mensajes del chat pensados para atascar el programa.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { firmaWebhookValida } from "./seguridad.js";
import { interpretarPedido, fon } from "./pedidolibre.js";
import { handleMessage, newSession, setCatalog, setAskDelivery } from "./bot.js";
const leer = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("WEBHOOK de WhatsApp: sin clave configurada NO se acepta nada (antes se aceptaba y cualquiera podía hacer pedidos «como» un cliente)", () => {
  const cuerpo = Buffer.from('{"entry":[]}');
  assert.equal(firmaWebhookValida(cuerpo, "sha256=abc", undefined), false);
  assert.equal(firmaWebhookValida(cuerpo, undefined, ""), false);
  assert.equal(firmaWebhookValida(cuerpo, undefined, undefined, { permitirSinClave: true }), true, "solo la demo y las pruebas");
  const buena = "sha256=" + crypto.createHmac("sha256", "secreto-de-prueba").update(cuerpo).digest("hex");
  assert.equal(firmaWebhookValida(cuerpo, buena, "secreto-de-prueba"), true);
  assert.equal(firmaWebhookValida(cuerpo, buena.replace(/.$/, "0"), "secreto-de-prueba"), false, "firma cambiada");
  assert.equal(firmaWebhookValida(Buffer.from('{"entry":[1]}'), buena, "secreto-de-prueba"), false, "cuerpo cambiado");
  assert.equal(firmaWebhookValida(cuerpo, "", "secreto-de-prueba"), false);
  assert.equal(firmaWebhookValida(cuerpo, undefined, "secreto-de-prueba"), false);
  assert.equal(firmaWebhookValida(cuerpo, ["x"], "secreto-de-prueba"), false, "cabecera repetida");
  const s = leer("./server.js");
  assert.match(s, /firmaWebhookValida\(raw, header, APP_SECRET, \{ permitirSinClave: process\.env\.DEMO === "1" \|\| !!process\.env\.VM_TEST \}\)/);
  assert.doesNotMatch(s, /if \(!APP_SECRET\) return true/);
});

test("CHAT: tope de mensajes por cliente y minuto", () => {
  const s = leer("./server.js");
  assert.match(s, /const chatLimite = rateLimiter\(Number\(process\.env\.CHAT_LIMIT \?\? 40\), 60e3\)/);
  assert.match(s, /if \(!chatLimite\(String\(account\.customerId\)\)\)[^\n]*429/);
});

const CAT = Array.from({ length: 4000 }, (_, i) => ({ id: "R" + i, name: `COCA COLA ${["ZERO", "LIGHT", "LATA", "BOTELLA"][i % 4]} ${i} 33 CL AGUA BEZOYA ${i % 7} L`, price: 0.5 + i / 1000, unitsPerBox: 6 }));

test("CHAT: un mensaje de 1.000 letras pensado para atascar no deja el programa parado (antes: 5-7 segundos con el catálogo grande)", () => {
  setAskDelivery(true); setCatalog(CAT);
  const cliente = { id: "9001", name: "BAR UNO", address: "Calle Uno 1", phone: "600000001", municipio: "47085", orders: [] };
  const abusos = ["agua,".repeat(200), "agua y ".repeat(140), "2 cajas de coca cola zero y 3 de agua, ".repeat(25), "a b c d e f g h i j k l m n o p ".repeat(31), "2 agua\n".repeat(140), ".".repeat(1000)];
  for (const t of abusos) {
    const t0 = performance.now();
    handleMessage(newSession(cliente, "/catalogo", {}), t.slice(0, 1000), { now: "2026-11-09T08:30:00Z" });
    assert.ok(performance.now() - t0 < 2500, `tardó demasiado con «${t.slice(0, 20)}…»: ${Math.round(performance.now() - t0)} ms`);
  }
});

test("CHAT: más de 40 artículos en un mensaje se avisa (no se pierden en silencio) y las palabras sueltas de más no cuentan", () => {
  const r = interpretarPedido(Array.from({ length: 60 }, (_, i) => `${i + 1} coca cola zero ${i}`).join(", "), { catalogo: CAT });
  assert.equal(r.recortado, true);
  assert.ok(r.claros.length + r.dudas.length <= 40);
  assert.equal(interpretarPedido("2 coca cola zero, 3 agua", { catalogo: CAT }).recortado, false);
  assert.match(leer("./bot.js"), /if \(r\.recortado\) avisos\.push\("• Tu mensaje tenía demasiados artículos/);
});

test("«de oído» con memoria da lo mismo que sin ella", () => {
  assert.equal(fon("kiero"), fon("quiero")); assert.equal(fon("kiero"), fon("quiero")); assert.equal(fon("Bezolla"), fon("bezoya")); assert.equal(fon(123), "123");
  for (let i = 0; i < 70_000; i++) fon("palabra" + i); // más que el tope de la memoria: sigue funcionando
  assert.equal(fon("kajas"), fon("cajas"));
});

import { agrupaIp, ipDe } from "./seguridad.js";
test("IPv6: los límites por dirección valen para todo el bloque /64 (si no, bastaba cambiar de dirección dentro del bloque)", () => {
  assert.equal(agrupaIp("2a00:1450:4001:81d:1234:5678:9abc:def0"), agrupaIp("2A00:1450:4001:81D:ffff:ffff:ffff:ffff"));
  assert.equal(agrupaIp("2a00:1450:4001:81d::1"), "2a00:1450:4001:81d::");
  assert.equal(agrupaIp("2a00:1450::1"), agrupaIp("2a00:1450:0:0:5:6:7:8"));
  assert.notEqual(agrupaIp("2a00:1450:4001:81d::1"), agrupaIp("2a00:1450:4001:81e::1"), "otro bloque, otra dirección");
  for (const x of ["203.0.113.4", "127.0.0.1", "::1", "fe80::1", "fd12:3456::1", "?", "", "abc", "2001::dead::beef", "2a00:zzzz::1"]) assert.equal(agrupaIp(x), x, `no se toca: ${x}`);
  assert.equal(agrupaIp("::ffff:203.0.113.4"), "203.0.113.4");
  assert.equal(ipDe({ headers: { "x-forwarded-for": "1.1.1.1, 2a00:1450:4001:81d:aaaa:bbbb:cccc:dddd" }, socket: { remoteAddress: "127.0.0.1" } }, true), "2a00:1450:4001:81d::");
  assert.equal(ipDe({ headers: {}, socket: { remoteAddress: "2a00:1450:4001:81d:1:2:3:4" } }, false), "2a00:1450:4001:81d::");
});

import { openAccountsDb } from "./cuentas-db.js";
import { bloquearIp, ipBloqueada, desbloquearIp, normalizaIp } from "./bloqueo-ips.js";
import { crearEscudo } from "./seguridad.js";
test("IPv6: bloquear UNA dirección a mano bloquea todo su bloque /64 (y desbloquear lo quita); la lista de «nunca bloquear» también vale por bloque", () => {
  const cuentas = openAccountsDb(":memory:");
  const b = bloquearIp(cuentas, "2a00:1450:4001:81d:1:2:3:4", 2, "prueba");
  assert.equal(b.ip, "2a00:1450:4001:81d::");
  assert.ok(ipBloqueada(cuentas, agrupaIp("2a00:1450:4001:81d:ffff:eeee:dddd:cccc")), "otra dirección del mismo bloque");
  assert.ok(!ipBloqueada(cuentas, agrupaIp("2a00:1450:4001:81e::1")), "otro bloque, no");
  desbloquearIp(cuentas, "2a00:1450:4001:81d:9:9:9:9");
  assert.ok(!ipBloqueada(cuentas, agrupaIp("2a00:1450:4001:81d:1:2:3:4")));
  assert.equal(normalizaIp("203.0.113.4"), "203.0.113.4");
  assert.throws(() => bloquearIp(cuentas, "2a00:1450:4001:81d::5", 2, "x", { nunca: ["2a00:1450:4001:81d:aaaa::1"] }), /nunca se bloquean/);
  const escudo = crearEscudo({ permitidas: ["2a00:1450:4001:81d:aaaa::1"] });
  for (let i = 0; i < 400; i++) escudo.revisa(agrupaIp(`2a00:1450:4001:81d:${i}::1`), "/api/x");
  assert.equal(escudo.revisa(agrupaIp("2a00:1450:4001:81d:7::1"), "/api/x"), null, "bloque en la lista de «nunca bloquear»");
});

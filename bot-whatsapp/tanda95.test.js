// Bloqueo manual de direcciones (lo usa el «guardián de seguridad» de la conexión con Claude y el panel).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { openAccountsDb } from "./cuentas-db.js";
import { normalizaIp, bloquearIp, desbloquearIp, ipBloqueada, listaBloqueos } from "./bloqueo-ips.js";
const leer = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const T0 = 1_800_000_000_000;

test("direcciones: se normalizan y se rechaza lo que no es una IP", () => {
  assert.equal(normalizaIp(" 8.8.8.8 "), "8.8.8.8"); assert.equal(normalizaIp("::ffff:8.8.4.4"), "8.8.4.4"); assert.equal(normalizaIp("2001:DB8::1"), "2001:db8:0:0::", "una IPv6 se guarda como su bloque /64");
  for (const mala of ["", "abc", "999.1.1.1", "1.2.3", "1.2.3.4.5", "08.1.1.1", "a;b", "1.1.1.1 ; rm", "::::", "x".repeat(60), null, undefined]) assert.equal(normalizaIp(mala), null, String(mala));
});
test("bloquear: caduca solo, se puede quitar y no se duplica", () => {
  const a = openAccountsDb(":memory:");
  const v = bloquearIp(a, "8.8.8.8", 24, "inundación", { ahora: T0 }); assert.equal(v.hasta, T0 + 24 * 3600e3);
  assert.deepEqual(ipBloqueada(a, "8.8.8.8", { ahora: T0 + 1000 }), { motivo: "inundación", espera: 24 * 3600 - 1 });
  assert.equal(ipBloqueada(a, "::ffff:8.8.8.8", { ahora: T0 + 1000 })?.motivo, "inundación"); // misma dirección escrita de otra forma
  assert.equal(ipBloqueada(a, "8.8.4.4", { ahora: T0 }), null); // otra dirección: libre
  assert.equal(ipBloqueada(a, "8.8.8.8", { ahora: T0 + 25 * 3600e3 }), null); // pasadas las horas, ya no
  bloquearIp(a, "8.8.8.8", 2, "otra vez", { ahora: T0 }); assert.equal(listaBloqueos(a, { ahora: T0 }).length, 1, "no se duplica: se renueva");
  assert.equal(desbloquearIp(a, "8.8.8.8", { ahora: T0 }), true); assert.equal(ipBloqueada(a, "8.8.8.8", { ahora: T0 + 1000 }), null);
  assert.equal(desbloquearIp(a, "8.8.8.8", { ahora: T0 }), false);
});
test("bloquear: nunca la oficina, ni redes privadas, ni Tailscale, ni lo que se ha dicho que no se bloquee; límites de horas y de lista", () => {
  const a = openAccountsDb(":memory:");
  for (const propia of ["127.0.0.1", "::1", "10.1.2.3", "192.168.1.5", "172.16.0.9", "100.101.102.103", "fd00::1"]) assert.throws(() => bloquearIp(a, propia, 5), /oficina|privada/, propia);
  assert.throws(() => bloquearIp(a, "9.9.9.9", 5, "", { nunca: ["9.9.9.9"] }), /nunca se bloquean/);
  for (const h of [0, 0.5, 169, NaN, "x", -1]) assert.throws(() => bloquearIp(a, "8.8.8.8", h), /entre 1 y 168/, String(h));
  assert.throws(() => bloquearIp(a, "no-es-una-ip", 5), /dirección IP/);
  assert.equal(ipBloqueada(a, "10.0.0.1"), null); // aunque alguien lo hubiera escrito a mano en la base, la oficina pasa siempre
  a.ajusteGuardar("ips_bloqueadas_manual", JSON.stringify([{ ip: "10.0.0.1", hasta: Date.now() + 1e6, motivo: "x" }])); assert.equal(ipBloqueada(a, "10.0.0.1"), null);
  const b = openAccountsDb(":memory:");
  for (let i = 1; i <= 200; i++) bloquearIp(b, `20.0.${Math.floor(i / 250)}.${i % 250 + 1}`, 1);
  assert.throws(() => bloquearIp(b, "30.0.0.1", 1), /Ya hay 200/);
});
test("bloquear: el motivo no puede llevar saltos de línea ni pasar de 120 letras (va al registro)", () => {
  const a = openAccountsDb(":memory:");
  const v = bloquearIp(a, "8.8.8.8", 1, "uno\ndos\u0000" + "x".repeat(300), { ahora: T0 }); assert.ok(!/[\n\u0000]/.test(v.motivo) && v.motivo.length <= 120);
});
test("la aplicación de los clientes mira los bloqueos a mano ANTES del escudo, y la ruta del panel exige confirmar", () => {
  const s = leer("server.js"); assert.match(s, /ipBloqueada\(getAccountsDb\(\), dir\) \?\? escudo\.revisa\(/);
  const a = leer("admin.js"); assert.match(a, /\/api\/admin\/ips-bloqueadas"\s*&&\s*post/); assert.match(a, /ips-bloqueadas\/quitar/);
  assert.equal((a.match(/ips-bloqueadas[\s\S]{0,400}Hace falta confirmar/g) ?? []).length >= 1, true);
});

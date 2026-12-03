// Tarifa para todos en el CHAT (3/12/2026): el chat enseña el precio de tarifa, avisa de «precio especial» y dice «aprox.»; nunca enseña el precio propio.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleMessage, newSession, setCatalog, setAskDelivery } from "./bot.js";

setAskDelivery(false);
setCatalog([
  { id: "A1", name: "AGUA CON GAS 1,5 L", price: 1, vat: 10 },
  { id: "B2", name: "CAFE MOLIDO NATURAL 250 G", price: 4, vat: 10 },
]);
const base = { id: "7001", name: "Bar Ejemplo", address: "Calle 1", orders: [] };

test("CHAT TARIFA: con precio especial se enseña la tarifa, la nota y «aprox.»; sin nada especial, como siempre", () => {
  const especial = handleMessage(newSession({ ...base, specialPrices: { A1: 0.1 } }), "6 agua con gas uds");
  assert.match(especial.reply, /precio especial/);
  assert.match(especial.reply, /aprox\./);
  assert.match(especial.reply, /precios de tarifa/);
  assert.ok(especial.reply.includes("6,00 €"), "6 × 1,00 € de tarifa"); // a tarifa: 6 × 1,00
  assert.ok(!especial.reply.includes("= 0,60 €") && !especial.reply.includes("0,10"), "no enseña lo que saldría con su precio propio");
  const con = handleMessage(newSession({ ...base, discounts: { A1: 20 } }), "6 agua con gas uds");
  assert.match(con.reply, /\(descuento\)/); assert.ok(!con.reply.includes("= 4,80 €"));
  const normal = handleMessage(newSession(base), "6 agua con gas uds");
  assert.ok(!/aprox\.|precio especial|tarifa/.test(normal.reply));
});

test("CHAT TARIFA: lo que a ESE cliente le sale a 0 € no se le vende en el chat; a los demás, sí", () => {
  const solo = handleMessage(newSession({ ...base, specialPrices: { A1: 0 } }), "6 agua con gas uds");
  assert.ok(!/AGUA CON GAS/.test(solo.reply), "no debe anotarlo");
  assert.match(handleMessage(newSession(base), "6 agua con gas uds").reply, /AGUA CON GAS/);
});

test("ETIQUETA «Precio especial»: fondo rojo y letra blanca (se ve mejor), también en modo oscuro", () => {
  const leer = (f) => readFileSync(new URL(f, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const ped = leer("./pedido.html"), cli = leer("./cliente.html");
  const regla = (src, sel) => src.match(new RegExp(sel.replace(/[.]/g, "\\.") + "\\s*\\{[^}]*\\}"))?.[0] ?? "";
  for (const r of [regla(ped, ".pf-esp"), regla(cli, ".vm-inicio .in-esp")]) {
    assert.ok(/background:#C8102E/.test(r) && /color:#fff/.test(r), r);
  }
});

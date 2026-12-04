// Catálogo: dentro de cada familia (subcategoría), los artículos van de MAYOR a MENOR precio por defecto.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const ped = fs.readFileSync(new URL("./pedido.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("ORDEN POR DEFECTO: subcategoría y, dentro, precio de mayor a menor", () => {
  assert.match(ped, /else if \(arbol && ordenCat === "hab"\)/);
  assert.match(ped, /rs\(x\) - rs\(y\) \|\| precioUd\(y\) - precioUd\(x\) \|\| porFamilia\(x, y\) \|\| cmpNombre\(x, y\)/);
  assert.match(ped, /\["hab", "Por familia, precio de mayor a menor"\], \["a3", "Orden de a3ERP"\]/); // el selector sigue: se puede volver al orden de a3ERP, nombre o precio
  assert.match(ped, /rs\(x\) - rs\(y\) \|\| porFamilia\(x, y\) \|\| cmpNombre\(x, y\)/); // el orden antiguo sigue disponible como «Orden de a3ERP»
});

test("ORDEN POR DEFECTO: simulación con la misma comparación", () => {
  const precioUd = p => Number(p.price) * (1 - (Number(p.discount) || 0) / 100);
  const cmpNombre = (a, b) => a.name.localeCompare(b.name);
  const rango = new Map([["s1", 0], ["s2", 1]]);
  const rs = p => rango.has(p.sub) ? rango.get(p.sub) : 9999;
  const items = [
    { id: "1", name: "B", sub: "s2", price: 1 }, { id: "2", name: "A", sub: "s1", price: 2 },
    { id: "3", name: "C", sub: "s1", price: 9 }, { id: "4", name: "D", sub: "s2", price: 5 }, { id: "5", name: "E", sub: "s1", price: 2 },
  ];
  const o = items.slice().sort((x, y) => rs(x) - rs(y) || precioUd(y) - precioUd(x) || cmpNombre(x, y)).map(p => p.id);
  assert.deepEqual(o, ["3", "2", "5", "4", "1"]);
});

test("ORDEN POR DEFECTO: es por precio de UNA unidad (precioUd), nunca por el de la caja", () => {
  assert.match(ped, /const precioUd = p => Number\(p\.price\) \* \(1 - \(Number\(p\.discount\) \|\| 0\) \/ 100\);/);
  const bloque = ped.split('else if (arbol && ordenCat === "hab")')[1].split("\n  }\n")[0];
  assert.match(bloque, /precioUd\(y\) - precioUd\(x\)/);
  assert.doesNotMatch(bloque, /precioCaja/);
});

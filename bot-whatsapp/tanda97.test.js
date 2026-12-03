import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildWorkbook } from "./xlsx.js";
import { libre } from "./puerto-libre.js";

const ADMIN = "clave-de-prueba-97", PORT = await libre(), BASE = `http://127.0.0.1:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vm-t97-"));
let proc, A, B;
const serie = (iso) => Math.round((Date.UTC(...iso.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x)))) - Date.UTC(1899, 11, 30)) / 86400000); // fecha → número de serie de Excel

before(async () => {
  proc = spawn(process.execPath, ["server.js"], {
    cwd: path.dirname(fileURLToPath(import.meta.url)), stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, VM_HOY: "2026-11-15", DEMO: "1", OFICINA_ESPERA_S: "0", ACCESO_SOLO_OFICINA: "0", ALTA_AUTOMATICA: "1", PORT: String(PORT), PUBLIC_URL: BASE, LOGIN_LIMIT: "1000", NIF_LIMIT: "1000", NIF_GLOBAL_FAILS: "1000", REGISTER_LIMIT: "1000", LINK_SECRET: "x", ADMIN_TOKEN: ADMIN, IMG_DIR: path.join(dir, "img") + path.sep, DB_PATH: path.join(dir, "pedidos.sqlite"), CATALOG_DB: path.join(dir, "cat.sqlite"), CUSTOMERS_DB: path.join(dir, "cli.sqlite"), ACCOUNTS_DB: path.join(dir, "cuentas.sqlite"), SYNC_DIR: path.join(dir, "sync"), BACKUP_DIR: path.join(dir, "respaldos"), ENTRADA_DIR: path.join(dir, "entrada"), PUSH_ALLOW_HTTP: "1" },
  });
  await new Promise((res, rej) => {
    let dicho = ""; const t = setTimeout(() => rej(new Error("el servidor no arrancó. Dijo: " + dicho.slice(-500))), 40000);
    proc.stderr.on("data", (d) => { dicho += String(d); });
    proc.stdout.on("data", (d) => { dicho += String(d); if (String(d).includes("Bot escuchando")) (clearTimeout(t), res()); });
    proc.on("exit", (c) => rej(new Error("el servidor salió: " + c + " " + dicho.slice(-500))));
  });
});
after(() => proc?.kill());

const json = { "Content-Type": "application/json" };
const call = async (method, url, { body, cookie, admin } = {}) => {
  const r = await fetch(BASE + url, { method, headers: { ...(body ? json : {}), ...(cookie ? { Cookie: cookie } : {}), ...(admin ? { Authorization: `Bearer ${ADMIN}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null), setCookie: r.headers.get("set-cookie") };
};
const entrar = async (telefono, empresa, pin) => { const r = await call("POST", "/api/acceso", { body: { telefono, empresa, pin } }); assert.equal(r.status, 200); return r.setCookie.split(";")[0]; };
// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Tarifa para todos (decisión de la empresa, 3/12/2026): nadie ve precios ni descuentos propios; solo una nota «Precio especial» / «Descuento»
// junto al precio de tarifa, y los totales son «aproximados». Estas pruebas NO activan PRECIOS_PROPIOS: comprueban el comportamiento normal.
// ─────────────────────────────────────────────────────────────────────────────────────────────────
import { precioEfectivo, especialDe, priceOrder, totals } from "./pricing.js";
import { webProducts } from "./weborder.js";
import { pdfPedido, datosPdf } from "./pdf.js";
import { correoPedido } from "./correo-cliente.js";

const plano = (b) => b.toString("latin1").replace(/\\([()\\])/g, "$1"); // en el PDF los paréntesis del texto van escapados
const PRODS = [
  { id: "1", name: "Agua 1,5 L", price: 10, vat: 21, unitsPerBox: 6 },
  { id: "2", name: "Cerveza lata", price: 20, vat: 21 },
  { id: "3", name: "Aceite 5 L", price: 30, vat: 10 },
];
const CLIENTE = { id: "9001", name: "Bar", specialPrices: { 1: 7.5 }, discounts: { 2: 15, 3: 0 }, recargoEquivalencia: false, orders: [] };

test("TARIFA: por defecto el precio y el descuento propios del cliente NO se aplican (solo tarifa)", () => {
  assert.deepEqual(precioEfectivo(PRODS[0], CLIENTE, "1"), { price: 10, discount: 0 });
  assert.deepEqual(precioEfectivo(PRODS[1], CLIENTE, "2"), { price: 20, discount: 0 });
  const ped = priceOrder({ items: [{ id: "1", qty: 2, unit: "ud" }, { id: "2", qty: 1, unit: "ud" }] }, CLIENTE, PRODS);
  assert.deepEqual(ped.items.map((i) => [i.price, i.discount, i.amount]), [[10, 0, 20], [20, 0, 20]]);
  assert.equal(ped.total, 40);
});

test("TARIFA: especialDe avisa de qué tiene cada cliente sin dar nunca el importe", () => {
  assert.equal(especialDe(PRODS[0], CLIENTE, "1"), "precio");      // su precio ≠ tarifa
  assert.equal(especialDe(PRODS[1], CLIENTE, "2"), "descuento");   // descuento propio > 0
  assert.equal(especialDe(PRODS[2], CLIENTE, "3"), null);          // 0 % no es nada especial
  assert.equal(especialDe(PRODS[0], { specialPrices: { 1: 10 } }, "1"), null); // su precio es la tarifa
  assert.equal(especialDe(PRODS[0], null, "1"), null);
  assert.equal(especialDe(PRODS[1], { discounts: { 2: 100 } }, "2"), null);  // el 100 % es un regalo, no «descuento»
  assert.equal(especialDe(PRODS[1], { discounts: { 2: "abc" } }, "2"), null); // un valor raro no cuenta
});

test("TARIFA: con PRECIOS_PROPIOS=1 vuelve la regla antigua (y entonces no hay nota)", () => {
  process.env.PRECIOS_PROPIOS = "1";
  try {
    assert.deepEqual(precioEfectivo(PRODS[0], CLIENTE, "1"), { price: 7.5, discount: 0 });
    assert.deepEqual(precioEfectivo(PRODS[1], CLIENTE, "2"), { price: 20, discount: 15 });
    assert.equal(especialDe(PRODS[0], CLIENTE, "1"), null);
  } finally { delete process.env.PRECIOS_PROPIOS; }
});

test("TARIFA: las ofertas públicas del panel siguen valiendo para todos", () => {
  const conOferta = { ...PRODS[1], promo: { tipo: "pct", valor: 10 } };
  assert.deepEqual(precioEfectivo(conOferta, CLIENTE, "2"), { price: 20, discount: 15 > 10 ? 10 : 10 }); // el 15 % propio NO cuenta: solo la oferta
});

test("TARIFA: el catálogo del cliente lleva el precio de tarifa y la nota, y ninguna cifra propia", () => {
  const web = webProducts(CLIENTE, PRODS, () => []), por = Object.fromEntries(web.map((p) => [p.id, p]));
  assert.equal(por["1"].price, 10); assert.equal(por["1"].especial, "precio"); assert.equal(por["1"].discount, 0);
  assert.equal(por["2"].price, 20); assert.equal(por["2"].especial, "descuento"); assert.equal(por["2"].discount, 0);
  assert.equal(por["3"].especial, undefined);
  const txt = JSON.stringify(web);
  assert.ok(!txt.includes("7.5") && !txt.includes("15"), "no debe salir su precio (7,5) ni su descuento (15 %)");
  // un artículo a 0 € (o con el 100 %) solo para ese cliente es un regalo o material: a él no se le vende; a los demás, sí
  assert.ok(!webProducts({ ...CLIENTE, specialPrices: { 3: 0 } }, PRODS, () => []).some((p) => p.id === "3"));
  assert.ok(!webProducts({ ...CLIENTE, discounts: { 3: 100 } }, PRODS, () => []).some((p) => p.id === "3"));
  assert.ok(webProducts(CLIENTE, PRODS, () => []).some((p) => p.id === "3"));
});

test("TARIFA: el PDF y el correo dicen «precio especial», «aprox.» y la nota de tarifa; sin nada especial salen como siempre", () => {
  const ped = priceOrder({ items: [{ id: "1", qty: 1, unit: "ud" }, { id: "2", qty: 1, unit: "ud" }], ref: "VM-2026-000001" }, CLIENTE, PRODS);
  const o = { ...ped, ref: "VM-2026-000001", created_at: "2026-12-03T10:00:00Z", delivery_date: "2026-12-04", address: "Calle 1", note: "", items: ped.items.map((i) => ({ ...i, vat_rate: i.vat })) };
  const pdf = plano(pdfPedido(datosPdf(o, { empresa: "VM", cliente: "Bar" })));
  assert.ok(pdf.includes("(precio especial)") && pdf.includes("(descuento)") && pdf.includes("aprox.") && pdf.includes("precios de tarifa"));
  const c = correoPedido(o, {});
  assert.match(c.text, /precio especial/); assert.match(c.text, /Total con IVA \(aprox\.\)/); assert.match(c.text, /precios de tarifa/);
  assert.ok(c.html.includes("(aprox.)") && c.html.includes("precio especial"));
  const limpio = priceOrder({ items: [{ id: "3", qty: 1, unit: "ud" }] }, CLIENTE, PRODS);
  const o2 = { ...o, items: limpio.items.map((i) => ({ ...i, vat_rate: i.vat })) };
  assert.ok(!plano(pdfPedido(datosPdf(o2, { empresa: "VM", cliente: "Bar" }))).includes("aprox."));
  assert.ok(!correoPedido(o2, {}).text.includes("aprox."));
});

test("TARIFA DE PUNTA A PUNTA: con precio y descuento propios cargados, el cliente ve solo la tarifa con su nota, el pedido sale a tarifa y Mi cuenta, el PDF y el correo lo dicen", async () => {
  for (const [tel, emp, mail, pin] of [["600000001", "Bar El Ejemplo", "a@ejemplo.es", "111111"], ["600000002", "tienda ficticia", "b@ejemplo.es", "222222"]])
    assert.equal((await call("POST", "/api/registro", { body: { telefono: tel, correo: mail, empresa: emp, pin, nif: "12345678Z" } })).status, 200);
  const A = await entrar("600000001", "Bar El Ejemplo", "111111"), B = await entrar("600000002", "Tienda Ficticia SL", "222222");
  const d0 = (await call("GET", "/catalogo/datos", { cookie: A })).json;
  const libres = d0.products.filter((p) => p.price > 0 && p.count === 0 && !p.oferta);
  const [px, py] = libres, x = px.id, y = py.id; assert.ok(x && y);
  const nA = d0.customer.name;
  const CAB = ["Artículo", "Descripción ", "Unidades", "", "Precio", "Fecha", "Desc.1", "Nº Documento", "Base", "Nombre", "Cód Almacén", "Cliente", "Desc. Almacén", "Coste", "Obt. precio coste"];
  const fila = (art, uds, precio, desc, fecha, doc, cli, nombre) => [`   ${art}`, "ART", String(uds), "", String(precio), String(serie(fecha)), String(desc), doc, "0", nombre, "1", `  ${cli}`, "Almacén central", "1.11", "PMED"];
  const espX = Math.round(px.price * 0.6 * 100) / 100;
  const excel = Buffer.from(buildWorkbook([{ name: "H", widths: [], rows: [CAB,
    fila(x, 6, espX, 0, "2026-11-02", "D1", "9001", nA),       // precio ESPECIAL en x
    fila(y, 2, py.price, 12.5, "2026-11-02", "D1", "9001", nA), // DESCUENTO propio del 12,5 % en y
  ] }]));
  const ap = await fetch(`${BASE}/api/admin/aplicar/consumo?fichero=c.xlsx&confirmo=1`, { method: "POST", headers: { "Content-Type": "application/octet-stream", Authorization: `Bearer ${ADMIN}` }, body: excel });
  assert.equal(ap.status, 200);
  const dA = (await call("GET", "/catalogo/datos", { cookie: A })).json, dB = (await call("GET", "/catalogo/datos", { cookie: B })).json;
  const pa = (d, id) => d.products.find((p) => p.id === id);
  // A ve la TARIFA en los dos artículos, con su nota; B no ve ninguna nota
  assert.deepEqual([pa(dA, x).price, pa(dA, x).discount, pa(dA, x).especial], [px.price, 0, "precio"]);
  assert.deepEqual([pa(dA, y).price, pa(dA, y).discount, pa(dA, y).especial], [py.price, 0, "descuento"]);
  assert.equal(pa(dB, x).especial, undefined); assert.equal(pa(dB, y).especial, undefined);
  const txtA = JSON.stringify(dA);
  assert.ok(!txtA.includes(`"price":${espX}`) && !txtA.includes("12.5"), "ni su precio especial ni su descuento salen en lo que recibe");
  // un pedido de A: sale a tarifa y guarda qué líneas son especiales
  const ped = await call("POST", "/catalogo", { cookie: A, body: { key: "clave-tarifa-97", lines: [{ id: x, qty: 2 }, { id: y, qty: 1 }] } });
  assert.equal(ped.status, 200); const ref = ped.json.ref; assert.match(ref, /^VM-/);
  const lista = (await call("GET", "/api/admin/pedidos", { admin: true })).json.find((o) => o.ref === ref);
  assert.ok(lista, "el pedido está en el panel");
  assert.deepEqual(lista.lineas.map((l) => l.especial).sort(), ["descuento", "precio"]); // la oficina ve qué líneas llevan algo propio en a3ERP
  assert.deepEqual(lista.lineas.map((l) => [l.precio, l.descuento]).sort(), [[px.price, 0], [py.price, 0]].sort()); // y los importes guardados son los de tarifa
  const cuenta = (await call("GET", "/api/mi-cuenta", { cookie: A })).json;
  const o = cuenta.pedidos.find((q) => q.doc === ref); assert.ok(o);
  assert.equal(o.tarifaAprox, true);
  assert.deepEqual(o.lineas.map((l) => l.esp).sort(), ["descuento", "precio"]);
  const esperado = Math.round((px.price * 2 + py.price) * (1 + (pa(dA, x).vat ?? 21) / 100) * 100) / 100; // solo para comprobar el orden de magnitud
  assert.ok(o.total > 0 && Math.abs(o.total - esperado) < o.total, "el total sale de la tarifa");
  const pdf = await fetch(`${BASE}/api/pedido/${ref}/pdf`, { headers: { Cookie: A } }); assert.equal(pdf.status, 200);
  const buf = plano(Buffer.from(await pdf.arrayBuffer()));
  assert.ok(buf.includes("especial)"), "el nombre largo se parte en líneas: basta con ver el final de la nota"); assert.ok(buf.includes("(descuento)") && buf.includes("aprox."));
  // el otro cliente no ve nada de esto en su cuenta
  assert.ok(!JSON.stringify((await call("GET", "/api/mi-cuenta", { cookie: B })).json).includes(ref));
});

test("TARIFA: las pantallas llevan la nota junto al precio y el aviso de «aproximado» en los totales", () => {
  const leer = (f) => fs.readFileSync(new URL(`./${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const ped = leer("pedido.html"), cli = leer("cliente.html"), emp = leer("empresa.html");
  assert.ok(ped.includes('es.className = "pf-esp"') && ped.includes("etqEsp(p)") && ped.includes('id="notaTarifa"') && ped.includes("Total con IVA (aprox.)"));
  assert.ok(ped.includes("Precio aproximado: son precios de tarifa, sin aplicar tus precios especiales"));
  assert.ok(cli.includes("in-esp") && cli.includes("tarifaAprox") && cli.includes("card.aprox") && cli.includes("j.aprox"));
  assert.ok(emp.includes("PRECIO ESPECIAL en a3ERP"));
  // la página no enseña nunca el precio propio: solo usa price/discount del servidor (que ya son de tarifa)
  assert.ok(!/specialPrices|customer_prices/.test(ped) && !/specialPrices|customer_prices/.test(cli));
});

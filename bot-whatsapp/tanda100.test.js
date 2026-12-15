// Nombre de los artículos escrito a mano en el panel (15/12/2026): lo ven los clientes y el Excel de a3ERP no lo pisa
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildWorkbook } from "./xlsx.js";
import { openCatalogDb } from "./catalogo-db.js";
import { openCustomersDb } from "./clientes-db.js";
import { openAccountsDb } from "./cuentas-db.js";
import { crearActualizador } from "./actualizar-datos.js";
import { etiquetaAccion } from "./actividad.js";

const libro = (rows) => Buffer.from(buildWorkbook([{ name: "H", widths: [], rows }]));
const CAB = ["Cód. artículo", "Artículo", "Precio venta", "Tipo IVA ventas", "Unidades paquete venta", "Obsoleto", "Bloqueado"];

test("NOMBRE A MANO: se guarda, sobrevive al Excel de a3ERP y a cambiar el precio, y se puede deshacer", () => {
  const catalogDb = openCatalogDb(":memory:");
  const a = crearActualizador({ catalogDb, customersDb: openCustomersDb(":memory:"), accountsDb: openAccountsDb(":memory:"), imgDir: fs.mkdtempSync(path.join(os.tmpdir(), "vm-img-")) });
  a.aplicar("productos", libro([CAB, ["1", "MOCAY VASO AMERICANO 200 ML", "1,159", "RED10", "10", "No", "No"], ["2", "LECHE", "1,00", "RED10", "6", "No", "No"]]));
  assert.equal(catalogDb.setNombre("1", "  Café americano  Mocay en vaso 200 ml "), "updated");
  assert.equal(catalogDb.get("1").name, "Café americano Mocay en vaso 200 ml");
  assert.equal(catalogDb.get("1").nombreA3erp, "MOCAY VASO AMERICANO 200 ML");
  assert.equal(catalogDb.setNombre("1", "Café americano Mocay en vaso 200 ml"), "unchanged");
  // cambiar el precio NO borra el nombre puesto a mano ni pisa el de a3ERP
  catalogDb.update("1", { price: 1.2 });
  assert.equal(catalogDb.get("1").name, "Café americano Mocay en vaso 200 ml");
  assert.equal(catalogDb.get("1").nombreA3erp, "MOCAY VASO AMERICANO 200 ML");
  // el mismo Excel de a3ERP: el nombre no cuenta como cambio y no se pisa
  const v = libro([CAB, ["1", "MOCAY VASO AMERICANO 200 ML", "1,2", "RED10", "10", "No", "No"], ["2", "LECHE", "1,00", "RED10", "6", "No", "No"]]);
  assert.equal(a.vistaPrevia("productos", v).resumen.modificados, 0);
  // un Excel que cambia el precio tampoco lo pisa
  a.aplicar("productos", libro([CAB, ["1", "MOCAY VASO AMERICANO 200 ML", "1,25", "RED10", "10", "No", "No"], ["2", "LECHE", "1,00", "RED10", "6", "No", "No"]]));
  assert.equal(catalogDb.get("1").price, 1.25);
  assert.equal(catalogDb.list().find((p) => p.id === "1").name, "Café americano Mocay en vaso 200 ml");
  assert.ok(catalogDb.history("1").some((h) => h.field === "nombre"));
  // límites
  assert.throws(() => catalogDb.setNombre("1", "x"), /al menos 2/);
  assert.throws(() => catalogDb.setNombre("1", "a".repeat(121)), /120/);
  assert.equal(catalogDb.setNombre("1", "Un\r\nBcc: x"), "updated");
  assert.doesNotMatch(catalogDb.get("1").name, /[\r\n]/);
  // volver al de a3ERP
  assert.equal(catalogDb.setNombre("1", null), "updated");
  assert.equal(catalogDb.get("1").name, "MOCAY VASO AMERICANO 200 ML");
  assert.equal(catalogDb.get("1").nombreA3erp, undefined);
  // escribir el mismo nombre que a3ERP no guarda nada aparte
  assert.equal(catalogDb.setNombre("1", "MOCAY VASO AMERICANO 200 ML"), "unchanged");
});

test("NOMBRE A MANO: ruta del panel, actividad y pantalla", () => {
  assert.equal(etiquetaAccion("POST", "/api/admin/articulos/1/nombre"), "Cambió el nombre de un artículo");
  const admin = fs.readFileSync(new URL("./admin.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(admin, /\(precio\|oferta\|avisar\|nombre\)/);
  assert.match(admin, /catalogDb\.setNombre\(prod\.id, b\.nombre\)/);
  const html = fs.readFileSync(new URL("./empresa.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(html, /Nombre que ven los clientes/);
  assert.match(html, /guardar\("nombre", \{ nombre: n \}/);
  assert.match(html, /Volver al nombre de a3ERP/);
});

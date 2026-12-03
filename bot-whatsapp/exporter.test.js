process.env.PRECIOS_PROPIOS = "1"; // estas pruebas comprueban la regla de los precios y descuentos PROPIOS de cada cliente (el interruptor que la reactiva); por defecto la app enseña la tarifa: ver tanda97.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { openDb } from "./db.js";
import { runExport } from "./exporter.js";
import { buildXlsx, buildWorkbook } from "./xlsx.js";
import { priceOrder } from "./pricing.js";
import { madrid, madridDate, FORMAT, capacidadPagina, imprimirHtml, esPorKilo, tipoDocumento, usarModeloPedido } from "./export-format.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "vm-exp-"));
const catalogo = [
  { id: "00123", name: "Artículo A & <B>", price: 1.5, unitsPerBox: 6, vat: 21 },
  { id: "B1", name: "Artículo B", price: 3, unitsPerBox: 4, vat: 10 },
];
// Pedido ya valorado (precio, cajas/unidades, descuento, IVA), tal como lo guarda el servidor
const pedido = (key, extra = {}) =>
  priceOrder(
    {
      key, phone: "34600000001", customerId: "C1", name: "Cliente de prueba", address: "Calle Falsa 1", text: "x", review: false,
      at: "2026-10-28T10:00:00.000Z", note: "",
      items: [{ id: "00123", name: "Artículo A & <B>", qty: 2, unit: "caja" }, { id: "B1", name: "Artículo B", qty: 1 }],
      ...extra,
    },
    { discounts: { B1: 10 }, recargoEquivalencia: !!extra.re },
    catalogo,
  );

// Lector mínimo de zip para comprobar el contenido del .xlsx
function unzip(buf) {
  const out = {};
  const eocd = buf.length - 22;
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nl);
    const lnl = buf.readUInt16LE(off + 26), lel = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnl + lel, off + 30 + lnl + lel + size);
    out[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString();
    p += 46 + nl;
  }
  return out;
}
// Texto de las celdas de una hoja: filas densas (columna A = posición 0; las vacías son "")
const colIndex = (l) => [...l].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const grid = (xml) =>
  [...xml.matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map((r) => {
    const row = [];
    for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>)/gs)) row[colIndex(c[1])] = c[2] ?? c[3] ?? "";
    return Array.from(row, (v) => v ?? "");
  });

test("xlsx: estructura válida, texto escapado, ceros conservados y reproducible", () => {
  const rows = [["Código", "Texto", "Cantidad"], ["00123", "A & <B> \u0001", 2.5], ["x", null, 1]];
  const a = buildXlsx(rows, { sheetName: "Pedidos" });
  assert.deepEqual(a, buildXlsx(rows, { sheetName: "Pedidos" }));
  const f = unzip(a);
  assert.ok(f["[Content_Types].xml"] && f["xl/workbook.xml"] && f["xl/worksheets/sheet1.xml"]);
  const sheet = f["xl/worksheets/sheet1.xml"];
  assert.match(sheet, /<t xml:space="preserve">00123<\/t>/);
  assert.match(sheet, /A &amp; &lt;B&gt; <\/t>/);
  assert.match(sheet, /<c r="C2"[^>]*><v>2.5<\/v><\/c>/);
});

test("xlsx: varias hojas con estilos por celda", () => {
  const f = unzip(buildWorkbook([{ name: "Uno", rows: [[{ v: "a", s: 4 }]] }, { name: "Dos", rows: [[{ v: 1.5, s: 2 }]] }]));
  assert.match(f["xl/workbook.xml"], /name="Uno"[\s\S]*name="Dos"/);
  assert.match(f["xl/worksheets/sheet1.xml"], /<c r="A1" s="4"/);
  assert.match(f["xl/worksheets/sheet2.xml"], /<c r="A1" s="2"><v>1.5<\/v>/);
});

test("exporta los pedidos pendientes una sola vez y guarda el historial", () => {
  const db = openDb(":memory:"), dir = tmp();
  db.createOrder(pedido("k1"));
  db.createOrder(pedido("k2"));
  const r = runExport(db, { dir });
  assert.equal(r.export.order_count, 2);
  assert.equal(r.export.line_count, 4);
  const buf = fs.readFileSync(r.filePath);
  assert.equal(crypto.createHash("sha256").update(buf).digest("hex"), r.export.sha256);
  assert.equal(db.listOrders({ exportStatus: "pending" }).length, 0);
  assert.equal(db.exportedOrders(r.export.id).length, 2);
  const again = runExport(db, { dir });
  assert.equal(again.export, null);
  assert.equal(fs.readdirSync(dir).length, 1);
  assert.equal(db.listExports().length, 1);
  db.createOrder(pedido("k3"));
  const next = runExport(db, { dir, now: new Date(Date.now() + 1000) });
  assert.equal(next.export.order_count, 1);
  assert.equal(db.listExports().length, 2);
});

test("exportar solo los pedidos elegidos: los demás siguen pendientes y se pueden exportar después", () => {
  const db = openDb(":memory:"), dir = tmp();
  const refs = ["a", "b", "c"].map((k) => db.createOrder(pedido(k, {})).order.ref);
  const r1 = runExport(db, { dir, refs: [refs[0], refs[2]] });
  assert.equal(r1.export.order_count, 2);
  const f = unzip(fs.readFileSync(r1.filePath));
  const hojas = [...f["xl/workbook.xml"].matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hojas.length, 3); // una hoja por pedido exportado (2) + la hoja plana «Líneas»
  assert.equal(hojas[2], "Líneas");
  assert.deepEqual(db.listOrders().map((o) => [o.ref, o.export_status]).sort(), [[refs[0], "exported"], [refs[1], "pending"], [refs[2], "exported"]]);
  // una referencia que no existe no exporta nada
  assert.equal(runExport(db, { dir, refs: ["VM-2026-999999"] }).export, null);
  // un pedido YA exportado se puede volver a exportar las veces que haga falta (conserva su exportación original)
  const r2 = runExport(db, { dir, refs: [refs[0], "VM-2026-999999"] });
  assert.equal(r2.export.order_count, 1); assert.notEqual(r2.export.id, r1.export.id);
  const r3 = runExport(db, { dir, refs: [refs[0], refs[2]] });
  assert.equal(r3.export.order_count, 2);
  assert.deepEqual(db.exportedOrders(r3.export.id).map((o) => o.ref), [refs[0], refs[2]]); // imprimir/ver esa exportación enseña sus pedidos
  assert.deepEqual(db.exportedOrders(r1.export.id).map((o) => o.ref), [refs[0], refs[2]]); // la exportación original sigue igual
  assert.equal(db.listOrders().find((o) => o.ref === refs[0]).export_id, r1.export.id);
  // exportar elegidos y ya exportados a la vez: el pendiente se marca, el exportado se repite
  const r4 = runExport(db, { dir, refs: [refs[0], refs[1]] });
  assert.equal(r4.export.order_count, 2);
  assert.deepEqual(db.listOrders().map((o) => o.export_status).sort(), ["exported", "exported", "exported"]);
  // y ya sin pendientes, «exportar todos» no saca nada
  assert.equal(runExport(db, { dir }).export, null);
});

// Estilos de una celda ya escrita: { negrita, color, relleno, alineado } leídos de styles.xml
const estiloDe = (files, xml, ref) => {
  const s = Number(new RegExp(`<c r="${ref}" s="(\\d+)"`).exec(xml)?.[1] ?? 0);
  const st = files["xl/styles.xml"];
  const xf = [...st.match(/<cellXfs[^>]*>(.*?)<\/cellXfs>/s)[1].matchAll(/<xf [^>]*?(?:\/>|>.*?<\/xf>)/gs)][s][0];
  const fontId = Number(/fontId="(\d+)"/.exec(xf)[1]), fillId = Number(/fillId="(\d+)"/.exec(xf)[1]);
  const font = [...st.match(/<fonts[^>]*>(.*?)<\/fonts>/s)[1].matchAll(/<font>.*?<\/font>/gs)][fontId][0];
  return { s, sz: Number(/<sz val="(\d+)"/.exec(font)?.[1] ?? 0), negrita: font.includes("<b/>"), color: /<color rgb="FF(\w+)"/.exec(font)?.[1] ?? null, relleno: fillId > 1, alineado: /horizontal="(\w+)"/.exec(xf)?.[1] ?? null };
};
const exportar = (pedidos) => {
  const db = openDb(":memory:"), dir = tmp();
  for (const p of pedidos) db.createOrder(p);
  return unzip(fs.readFileSync(runExport(db, { dir }).filePath));
};

test("hoja de pedido: cartel azul «Cliente 5900» + nombre comercial, y la población debajo del nombre", () => {
  const f = exportar([pedido("k1", { city: "MEDINA DEL CAMPO" })]);
  const xml = f["xl/worksheets/sheet1.xml"], rows = grid(xml);
  assert.deepEqual([rows[0][0], rows[0][3]], ["Cliente C1", "Cliente de prueba"]); // código a la izquierda (A-C), nombre a la derecha (D-J)
  assert.deepEqual([rows[1][0], rows[1][3]], ["", "MEDINA DEL CAMPO"]); // la población, justo debajo del nombre
  assert.match(xml, /<row r="1" ht="38" customHeight="1"><c r="A1"/);
  for (const m of ["A1:C1", "D1:J1", "A2:C2", "D2:J2"]) assert.ok(xml.includes(`<mergeCell ref="${m}"/>`), m);
  // sin población, no hay fila vacía
  const sin = grid(exportar([pedido("k2", {})])["xl/worksheets/sheet1.xml"]);
  assert.equal(sin[1][0], "Nº pedido");
});

test("hoja de pedido: cabecera sin código ni nombre de cliente, líneas con ☐ (columna B), sin IVA ni observaciones de línea, y totales", () => {
  const f = exportar([pedido("k1", {})]);
  const rows = grid(f["xl/worksheets/sheet1.xml"]);
  const todo = JSON.stringify(rows);
  for (const fuera of ["Código cliente", "Nombre comercial", "IVA %", "Observaciones línea"]) assert.equal(todo.includes(fuera), false, fuera + " no va en la hoja de pedido");
  assert.deepEqual([rows[1][0], rows[1][4], rows[1][5]], ["Nº pedido", "Fecha recep.", "Hora"]);
  assert.deepEqual([rows[2][0], rows[2][4], rows[2][5]], ["VM-2026-000001", "28/10/2026", "11:00"]); // el código de cliente solo sale en el cartel
  assert.deepEqual(rows[3], ["Código artículo", "", "Cajas", "Descripción", "Peso (kg)", "Unidades", "", "Precio", "Dto. %", "Importe"]);
  // 2 cajas × 6 = 12 uds × 1,50 = 18,00 · 1 ud × 3,00 − 10 % = 2,70
  assert.deepEqual(rows[4], ["00123", "☐", "2", "Artículo A &amp; &lt;B&gt;", "", "12", "", "1.5", "", "18"]); // vendido por cajas: ☐ y cajas (sin casilla a la derecha de las unidades)
  assert.deepEqual(rows[5], ["B1", "", "", "Artículo B", "", "1", "☐", "3", "10", "2.7"]); // solo unidades: sin ☐ a la izquierda ni cajas, y ☐ a la derecha de las unidades
  // totales justo debajo de las líneas (etiqueta en D, importe en J): base 20,70 · IVA 3,78 + 0,27 = 4,05 · total 24,75
  assert.deepEqual(rows.slice(6, 10).map((r) => [r[3], r[9]]), [["Total base imponible", "20.7"], ["Total IVA", "4.05"], ["Total R.E.", "0"], ["TOTAL PEDIDO", "24.75"]]);
  // nada flotante: ni figuras ni dibujos (la casilla es un carácter de la celda)
  assert.equal(Object.keys(f).some((n) => /drawing|vml|ctrlProp/i.test(n)), false);
});

test("hoja de pedido: formato de las líneas (alto 32, casilla ☐ y cajas grandes, filas alternas, precios en gris, centrado salvo descripción)", () => {
  const f = exportar([pedido("k1", {})]);
  const xml = f["xl/worksheets/sheet1.xml"];
  assert.equal([...xml.matchAll(/<row r="[56]" ht="32" customHeight="1">/g)].length, 2); // las dos líneas, filas finas de 32
  const caja = (ref) => estiloDe(f, xml, ref);
  assert.equal(caja("C5").negrita, true); // valor de cajas en negrita
  assert.match(f["xl/styles.xml"], /<sz val="42"/); assert.match(f["xl/styles.xml"], /<sz val="22"/); // casilla ☐ de 42 pt y cajas de 22 pt
  for (const c of ["H5", "I5", "J5"]) assert.equal(caja(c).color, "808080", c); // precio, dto. e importe en gris
  assert.notEqual(caja("A5").relleno, caja("A6").relleno); // una fila blanca y otra gris claro
  for (const c of ["A5", "B5", "C5", "F5", "G5", "H5", "I5"]) assert.equal(caja(c).alineado, "center", c); // centrado en horizontal
  assert.equal(caja("D5").alineado, "left"); assert.equal(caja("J5").alineado, "right"); // descripción a la izquierda e importe a la derecha, como la hoja modelo
  assert.equal(estiloDe(f, xml, "A4").alineado, "center"); // títulos de columna al medio
  assert.match(f["xl/styles.xml"], /<left style="thin"><color rgb="FF404040"\/><\/left>/); // bordes finos que separan líneas y columnas
});

test("unidades: con cajas, en negrita y tamaño normal; solo unidades, en negrita y GRANDES como las cajas", () => {
  const f = exportar([pedido("k1", {})]), xml = f["xl/worksheets/sheet1.xml"];
  const conCajas = estiloDe(f, xml, "F5"), soloUd = estiloDe(f, xml, "F6"), cajas = estiloDe(f, xml, "C5");
  assert.equal(conCajas.negrita, true); assert.equal(soloUd.negrita, true);
  assert.equal(soloUd.sz, cajas.sz); assert.equal(soloUd.sz, 22); // solo unidades: del tamaño del nº de cajas
  assert.ok(conCajas.sz < soloUd.sz, `con cajas no se amplía (${conCajas.sz} < ${soloUd.sz})`);
});

test("la casilla ☐ y el nº de cajas solo salen en lo que se vende por cajas", () => {
  const rows = grid(exportar([pedido("k1", {})])["xl/worksheets/sheet1.xml"]);
  assert.deepEqual([rows[4][1], rows[4][2]], ["☐", "2"]); // por cajas
  assert.deepEqual([rows[5][1], rows[5][2]], ["", ""]); // solo unidades: ni casilla a la izquierda ni cajas
  assert.equal(rows[4][6], ""); assert.equal(rows[5][6], "☐"); // la casilla de las unidades (a su derecha) solo sale si NO hay cajas
  const f = exportar([pedido("k1", {})]), xml = f["xl/worksheets/sheet1.xml"];
  assert.equal(estiloDe(f, xml, "G6").sz, estiloDe(f, xml, "B5").sz); // la misma casilla (mismo tamaño) que la de las cajas
});

test("artículos «KG»: recuadro de peso entre la descripción y las unidades, solo en esos", () => {
  const items = [{ id: "J1", name: "JAMON YORK KG", qty: 2 }, { id: "A1", name: "AGUA BEZOYA 1,5 KG", qty: 1 }, { id: "H1", name: "HARINA 1KG", qty: 1 }, { id: "Q1", name: "QUESO KG.", qty: 3 }];
  const f = exportar([pedido("kg", { items })]), xml = f["xl/worksheets/sheet1.xml"], rows = grid(xml);
  const filaDe = (cod) => rows.findIndex((r) => r[0] === cod) + 1; // nº de fila de Excel
  for (const cod of ["J1", "Q1"]) { // con «KG» suelto: descripción en D, recuadro vacío en E (borde grueso) y NO se combinan
    const n = filaDe(cod); assert.ok(n > 0); assert.equal(rows[n - 1][4], "");
    assert.equal(xml.includes(`<mergeCell ref="D${n}:E${n}"/>`), false, cod);
    assert.match(f["xl/styles.xml"], /<left style="medium">/);
    assert.ok(new RegExp(`<c r="E${n}" s="\\d+"`).test(xml), cod + " tiene la celda del recuadro");
  }
  for (const cod of ["A1", "H1"]) { const n = filaDe(cod); assert.equal(xml.includes(`<mergeCell ref="D${n}:E${n}"/>`), true, cod + " sin recuadro: la descripción ocupa también ese hueco"); } // con número («1,5 KG», «1KG») no es un artículo al peso
  assert.equal(rows[3][4], "Peso (kg)"); // el título de la columna
});

test("esPorKilo: solo «KG» suelto, sin número delante ni detrás", () => {
  for (const [n, e] of [["JAMON YORK KG", true], ["Chorizo kg", true], ["LOMO (KG)", true], ["QUESO KG.", true], ["AGUA 1KG", false], ["HARINA 1 KG", false], ["AZUCAR 1,5 KG", false], ["ARROZ KG 5", false], ["SAL 25KG", false], ["PAPEL KGS", false], ["", false], [null, false]]) assert.equal(esPorKilo(n), e, String(n));
});

test("impresión (HTML): casilla y cajas solo si hay cajas, recuadro de peso solo en los «KG», unidades grandes solo sin cajas", () => {
  const o = { ref: "VM-1", customer_id: "C1", name: "X", created_at: "2026-10-28T10:00:00Z", items: [
    { id: "A", name: "ARTICULO A", units: 12, boxes: 2, price: 1, amount: 12 }, { id: "B", name: "ARTICULO B", units: 1, price: 1, amount: 1 }, { id: "J", name: "JAMON KG", units: 2, price: 1, amount: 2 }] };
  const h = imprimirHtml([o], { autoprint: false }), fila = (cod) => h.split("<tr").find((x) => x.includes(`<td class="c">${cod}</td>`));
  assert.match(fila("A"), /<td class="chk">☐<\/td><td class="cajas">2<\/td>/); assert.match(fila("A"), /class="n u conCajas"/); assert.doesNotMatch(fila("A"), /class="peso"/);
  assert.match(fila("B"), /<td class="chk"><\/td><td class="cajas"><\/td>/); assert.match(fila("B"), /class="n u">1<\/td><td class="chk">☐<\/td>/); assert.match(fila("A"), /conCajas">12<\/td><td class="chk"><\/td>/); assert.doesNotMatch(fila("B"), /conCajas/); assert.match(fila("B"), /colspan="2"/);
  assert.match(fila("J"), /<td class="peso"><\/td>/); assert.doesNotMatch(fila("J"), /colspan="2"/);
  assert.match(h, /<th>Peso \(kg\)<\/th>/);
});

test("hoja de pedido: totales → entrega (con color) → observaciones del cliente (cuadro, texto en rojo si hay)", () => {
  const casos = [["2026-10-28", "ENTREGA: HOY, MIÉRCOLES 28 DE OCTUBRE", 8], ["2026-10-29", "ENTREGA: MAÑANA, JUEVES 29 DE OCTUBRE", 9], ["2026-11-02", "ENTREGA: LUNES 2 DE NOVIEMBRE", 10]];
  for (const [fecha, texto, estilo] of casos) {
    const f = exportar([pedido("k", { note: "Llamar antes", delivery: fecha })]);
    const xml = f["xl/worksheets/sheet1.xml"], rows = grid(xml);
    const t = rows.findIndex((r) => r[3] === "TOTAL PEDIDO"), e = rows.findIndex((r) => r[3] === texto), o = rows.findIndex((r) => r[3] === "Observaciones del cliente");
    assert.ok(t > 0 && e === t + 1 && o === e + 1 && rows[o + 1][3] === "Llamar antes", "orden: totales, entrega, observaciones, cuadro de texto");
    assert.match(xml, new RegExp(`<c r="D${e + 1}" s="${estilo}" t="inlineStr"><is><t xml:space="preserve">${texto}`));
    assert.equal(estiloDe(f, xml, `D${o + 2}`).color, "C00000"); // el texto de la observación, en rojo
    for (const fila of [e, o, o + 1]) assert.ok(xml.includes(`<mergeCell ref="D${fila + 1}:J${fila + 1}"/>`)); // de la D a la J
  }
  // sin observación: cuadro vacío; sin día de entrega: lo dice
  const f = exportar([pedido("k", {})]), rows = grid(f["xl/worksheets/sheet1.xml"]);
  const o = rows.findIndex((r) => r[3] === "Observaciones del cliente");
  assert.equal(rows[o - 1][3], "ENTREGA: SIN DÍA ELEGIDO");
  assert.equal(rows[o + 1][3], "");
});

test("impresión: A4 vertical ajustado al ancho, márgenes reducidos, área de impresión automática y páginas «1/3» abajo a la derecha", () => {
  const f = exportar([pedido("k1", {}), pedido("k2", {})]);
  for (const n of [1, 2, 3]) {
    const xml = f[`xl/worksheets/sheet${n}.xml`];
    assert.match(xml, /<pageSetUpPr fitToPage="1"\/>/);
    assert.match(xml, /<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"\/>/); // A4 vertical, 1 página de ancho
    assert.match(xml, /<pageMargins left="0\.25" right="0\.25"/); // márgenes reducidos
    assert.match(xml, /<oddFooter>&amp;L&amp;8&amp;R&amp;9&amp;P\/&amp;N<\/oddFooter>/); // solo «página/total», a la derecha
  }
  const wb = f["xl/workbook.xml"];
  const filas = grid(f["xl/worksheets/sheet1.xml"]).length;
  assert.ok(wb.includes(`<definedName name="_xlnm.Print_Area" localSheetId="0">'C1 · 000001'!$A$1:$J$${filas}</definedName>`)); // área de impresión = todo lo escrito
  assert.equal([...wb.matchAll(/_xlnm\.Print_Area/g)].length, 3);
});

test("observaciones de línea: al pie de la hoja (código + descripción + «*observación»), abajo de la página; sin ellas, nada", () => {
  const sin = grid(exportar([pedido("k1", {})])["xl/worksheets/sheet1.xml"]);
  assert.equal(JSON.stringify(sin).includes("Observaciones línea"), false); // parte totalmente en blanco
  const f = exportar([pedido("k2", { items: [{ id: "00123", name: "Artículo A & <B>", qty: 2, unit: "caja" }, { id: "B1", name: "Artículo B", qty: 1, note: "sin hielo & bien frío" }] })]);
  const xml = f["xl/worksheets/sheet1.xml"], rows = grid(xml);
  const h = rows.findIndex((r) => r[3] === "Observaciones línea");
  assert.ok(h > 0);
  assert.deepEqual([rows[h + 1][0], rows[h + 1][3]], ["B1", "Artículo B\n*sin hielo &amp; bien frío"]); // identifica la línea (código y descripción) y su observación
  assert.equal(h + 2, rows.length); // es lo último de la hoja
  // el hueco previo la deja al final de la página A4 (filas altas de relleno), y el pie de página ya no lleva texto
  assert.ok([...xml.matchAll(/<row r="\d+" ht="(\d+(?:\.\d+)?)"/g)].some((m) => Number(m[1]) > 100));
  assert.ok(capacidadPagina([14, 5, 7, 30, 11, 9, 7, 11]) > 700 && capacidadPagina([14, 5, 7, 30, 11, 9, 7, 11]) < 1000);
});

test("hojas: nombre «código · nº», sin repetirse aunque el cliente tenga dos pedidos", () => {
  const f = exportar([pedido("k1", {}), pedido("k2", {})]);
  assert.deepEqual([...f["xl/workbook.xml"].matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]), ["C1 · 000001", "C1 · 000002", "Líneas"]);
});

test("el recargo de equivalencia del cliente aparece en los totales", () => {
  const f = exportar([pedido("k1", { re: true })]); // 5,2 % de 18,00 = 0,94 · 1,4 % de 2,70 = 0,04
  const rows = grid(f["xl/worksheets/sheet1.xml"]);
  assert.deepEqual(rows.filter((r) => /^Total|^TOTAL/.test(r[3])).map((r) => r[9]), ["20.7", "4.05", "0.98", "25.73"]);
});

test("hoja «Líneas»: una fila por línea con los datos del pedido", () => {
  const db = openDb(":memory:"), dir = tmp();
  db.createOrder(pedido("k1"));
  const f = unzip(fs.readFileSync(runExport(db, { dir }).filePath));
  const rows = grid(f["xl/worksheets/sheet2.xml"]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0][0], "Nº pedido");
  assert.deepEqual(rows[1].slice(0, 7), ["VM-2026-000001", "C1", "Cliente de prueba", "28/10/2026", "11:00", "00123", "2"]);
});

test("retiene pedidos dudosos o de cliente desconocido hasta que se revisen", () => {
  const db = openDb(":memory:"), dir = tmp();
  db.createOrder(pedido("ok"));
  const dudoso = db.createOrder(pedido("dudoso", { review: true })).order;
  db.createOrder(pedido("nuevo", { customerId: null }));
  const r = runExport(db, { dir });
  assert.equal(r.export.order_count, 1);
  assert.equal(r.held, 2);
  assert.equal(db.approveOrder(dudoso.ref), true);
  const r2 = runExport(db, { dir, now: new Date(Date.now() + 1000) });
  assert.equal(r2.export.order_count, 1);
  assert.equal(r2.held, 1);
});

test("si falla la generación, los pedidos siguen pendientes y no queda fichero", () => {
  const db = openDb(":memory:"), dir = tmp();
  db.createOrder(pedido("k1"));
  assert.throws(() => runExport(db, { dir, format: { name: "roto", build() { throw new Error("formato roto"); } } }), /formato roto/);
  assert.equal(db.listOrders({ exportStatus: "pending" }).length, 1);
  assert.equal(db.listExports().length, 0);
  assert.equal(fs.readdirSync(dir).length, 0);
  assert.equal(runExport(db, { dir }).export.order_count, 1);
});

test("si falla anotar la exportación, se revierte y se descarta el fichero", () => {
  const db = openDb(":memory:");
  db.createOrder(pedido("k1"));
  let descartado = false;
  const build = (name) => () => ({ format: "t", fileName: name, sha256: "x", lineCount: 1, discard: () => (descartado = true) });
  db.exportPending(build("a.xlsx"));
  db.createOrder(pedido("k2"));
  assert.throws(() => db.exportPending(build("a.xlsx")));
  assert.equal(descartado, true);
  assert.equal(db.listOrders({ exportStatus: "pending" }).length, 1);
  assert.equal(db.listExports().length, 1);
});

test("un pedido guardado antes del cálculo de precios también se exporta", () => {
  const db = openDb(":memory:"), dir = tmp();
  db.createOrder({ key: "viejo", phone: "1", customerId: "C1", name: "X", at: "2026-10-28T10:00:00Z", items: [{ id: "A", name: "A", price: 2, qty: 3 }] });
  const f = unzip(fs.readFileSync(runExport(db, { dir }).filePath));
  const rows = grid(f["xl/worksheets/sheet1.xml"]);
  assert.deepEqual(rows[4], ["A", "", "", "A", "", "3", "☐", "2", "", "6"]); // sin cajas: ☐ a la derecha de las unidades
  assert.equal(FORMAT.name, "pedidos-v4");
});

test("madrid(): hora local con cambio de horario", () => {
  assert.equal(madrid("2026-07-01T10:00:00Z"), "2026-07-01 12:00");
  assert.equal(madrid("2026-12-01T10:00:00Z"), "2026-12-01 11:00");
  assert.equal(madridDate("2026-10-28T10:00:00Z"), "28/10/2026");
});

test("imprimir directamente: una página por pedido con casilla ☐ y cajas grandes, textos escapados y sin pasar por Excel", () => {
  const db = openDb(":memory:");
  db.createOrder(pedido("p1", { note: "Llamar <antes>" })); db.createOrder(pedido("p2"));
  const e = runExport(db, { dir: tmp() });
  const html = imprimirHtml(db.exportedOrders(e.export.id), { autoprint: false });
  assert.equal((html.match(/<section class="hoja">/g) ?? []).length, 2); // un pedido por página
  assert.match(html, /<td class="chk">☐<\/td><td class="cajas">2<\/td>/); // línea por cajas: casilla y nº de cajas
  assert.match(html, /td\.chk \{[^}]*font-size:50px/); assert.match(html, /td\.cajas \{[^}]*font-size:24px/);
  assert.match(html, /Artículo A &amp; &lt;B&gt;/); assert.match(html, /Llamar &lt;antes&gt;/); // nada sin escapar
  assert.match(html, /TOTAL PEDIDO/); assert.doesNotMatch(html, /<script>/); // sin autoimpresión cuando va dentro de la aplicación
  assert.match(imprimirHtml(db.exportedOrders(e.export.id)), /<script>addEventListener\('load'/); // abierta sola, se imprime sola
});

test("la descripción del artículo va en negrita (Excel y página para imprimir)", () => {
  const f = exportar([pedido("k1", {})]), xml = f["xl/worksheets/sheet1.xml"];
  assert.equal(estiloDe(f, xml, "D5").negrita, true); assert.equal(estiloDe(f, xml, "D6").negrita, true); // filas blanca y gris
  assert.equal(estiloDe(f, xml, "D5").alineado, "left"); // sigue a la izquierda
  const o = { ref: "VM-1", customer_id: "C1", name: "X", created_at: "2026-10-28T10:00:00Z", items: [{ id: "A", name: "ARTICULO A", units: 1, price: 1, amount: 1 }] };
  assert.match(imprimirHtml([o], { autoprint: false }), /td\.d \{[^}]*font-weight:700/);
});

test("ALBARÁN: los modelos de pedido que acaban en 002, 003 y 008 salen como ALBARÁN; el resto, FACTURA; sin dato, nada", () => {
  const modelos = { a: "LSTIMPRPEDV.002", b: "LSTIMPRPEDV.003", c: "LSTIMPRPEDV.008", d: "LSTIMPRPEDV.001", e: "LSTIMPRPEDV.012", f: "LSTIMPRPEDV.028", g: "LSTIMPRPEDV.102", h: "", i: "2" };
  usarModeloPedido((id) => modelos[id] ?? null);
  try {
    assert.deepEqual(["a", "b", "c"].map(tipoDocumento), ["ALBARÁN", "ALBARÁN", "ALBARÁN"]);
    assert.deepEqual(["d", "e", "f", "g"].map(tipoDocumento), ["FACTURA", "FACTURA", "FACTURA", "FACTURA"]); // 001, 012, 028 y 102 NO son 002/003/008
    assert.equal(tipoDocumento("h"), null); assert.equal(tipoDocumento("zz"), null);
    assert.equal(tipoDocumento("i"), "ALBARÁN");
    // y la hoja del Excel lo escribe
    const db = openDb(":memory:"), dir = tmp(); db.createOrder(pedido("kalb", { customerId: "b" }));
    const f = unzip(fs.readFileSync(runExport(db, { dir }).filePath));
    assert.ok(JSON.stringify(grid(f["xl/worksheets/sheet1.xml"])).includes("ALBARÁN"));
  } finally { usarModeloPedido(null); }
});

test("ALBARÁN en muchos sitios (para no confundirlo con una factura): pestaña, cartel, cabecera, total, pie de cada página, hoja «Líneas» y página para imprimir", () => {
  usarModeloPedido((id) => (id === "C1" ? "LSTIMPRPEDV.002" : null));
  try {
    const f = exportar([pedido("kalb2", {})]), xml = f["xl/worksheets/sheet1.xml"], rows = grid(xml);
    assert.deepEqual([...f["xl/workbook.xml"].matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]), ["ALBARÁN C1 · 000001", "Líneas"]); // la pestaña
    assert.equal(rows[0][0], "ALBARÁN"); assert.equal(rows[rows.length - 1][0], "ALBARÁN"); // franja arriba y abajo
    assert.ok(rows.some((r) => r[0] === "ALBARÁN" && r.includes("Cliente de prueba") === false && rows.indexOf(r) === 2), "ALBARÁN otra vez en el cartel azul (a la izquierda de la población)");
    assert.ok(rows.some((r) => r[0] === "ALBARÁN · Nº pedido")); // cabecera
    assert.ok(rows.some((r) => r[3] === "TOTAL ALBARÁN")); assert.ok(!rows.some((r) => r[3] === "TOTAL PEDIDO")); // total
    assert.match(xml, /<oddFooter>&amp;L&amp;&quot;Arial,Bold&quot;&amp;14ALBARÁN&amp;R&amp;9&amp;P\/&amp;N<\/oddFooter>/); // pie de cada página
    const lineas = grid(f["xl/worksheets/sheet2.xml"]); assert.equal(lineas[0][lineas[0].length - 1], "Documento"); assert.equal(lineas[1][lineas[1].length - 1], "ALBARÁN"); // hoja plana
    const o = { ref: "VM-1", customer_id: "C1", name: "X", city: "MEDINA", created_at: "2026-10-28T10:00:00Z", items: [{ id: "A", name: "ARTICULO A", units: 1, price: 1, amount: 1 }] };
    const h = imprimirHtml([o], { autoprint: false });
    assert.match(h, /<b class="dc">ALBARÁN<\/b>MEDINA/); assert.match(h, /<small>ALBARÁN · Nº pedido<\/small>/); assert.match(h, /TOTAL ALBARÁN/);
  } finally { usarModeloPedido(null); }
  // sin tipo de documento todo queda como antes (ya lo comprueban las demás pruebas); y una FACTURA lo dice igual
  usarModeloPedido(() => "LSTIMPRPEDV.001");
  try { const rows = grid(exportar([pedido("kfac", {})])["xl/worksheets/sheet1.xml"]); assert.equal(rows[0][0], "FACTURA"); assert.ok(rows.some((r) => r[3] === "TOTAL FACTURA")); } finally { usarModeloPedido(null); }
});

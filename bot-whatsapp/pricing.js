import { ordenarLineas } from "./ordenfamilia.js";
// Precios, descuentos, cajas/unidades e impuestos de un pedido, con las reglas de la empresa:
//
//  - Unidades: las que pide el cliente; si pide CAJAS, cajas × «unidades por caja» de la ficha del artículo.
//  - Precio: el de la tabla de precios especiales artículo/cliente; si no hay, el precio de venta de la ficha del artículo.
//  - Descuento: el de la tabla de descuentos artículo/cliente; si no hay, el descuento general de la ficha del artículo.
//  - IVA: el tipo de la ficha del artículo. Recargo de equivalencia (R.E.): si el cliente lo tiene, según el tipo de IVA.
//  - Los impuestos se calculan por tipo de IVA sobre la suma de bases (redondeo a 2 decimales), como en el «Detalle de
//    impuestos» de a3ERP. Se comprueba con un pedido real de a3ERP en pricing.test.js.
//
// Datos esperados (cuando existan; si faltan se usan valores neutros y se marca el pedido para revisar):
//   artículo: { id, name, price, unitsPerBox, discount, vat }
//   cliente:  { specialPrices: { [artículo]: precio }, discounts: { [artículo]: % }, recargoEquivalencia: boolean }
// Estos datos vendrán de las fichas de a3ERP (sincronización); mientras tanto hay datos ficticios en ejemplo/.

export const DEFAULT_VAT = 21;
// Recargo de equivalencia legal en España según el tipo de IVA (%). Confirmar con la gestoría si hay otros tipos.
export const RE_RATE = { 21: 5.2, 10: 1.4, 4: 0.5 };

// Los euros se redondean a céntimos hacia arriba en la mitad (0,005 → 0,01), pero SIN errores de coma flotante: los importes se calculan con ENTEROS
// (céntimos). Con números decimales normales 300 × 2,286 × 0,875 = 600,075 salía 600,07 en vez de 600,08.
export const round2 = (n) => Math.round(Number((Math.abs(n) * 100).toPrecision(14))) * Math.sign(n) / 100;
const escala = (x, dec) => BigInt(Math.round(Number(x) * 10 ** dec)); // x con como mucho «dec» decimales (los precios se guardan a 4 y los descuentos a 2)
const mitadArriba = (num, den) => (num * 2n + den) / (2n * den); // num/den redondeado al entero, la mitad hacia arriba (num ≥ 0)
/** Importe de una línea en CÉNTIMOS (entero): unidades × precio × (1 − descuento %), todo exacto. */
export function importeCentimos(units, price, discount = 0) {
  const u = escala(units, 3), pr = escala(price, 4), d = escala(discount, 2);
  const c = mitadArriba(u * pr * (10000n - d) * 100n, 1000n * 10000n * 10000n);
  return Number(c);
}

/** Fecha de hoy en Madrid (AAAA-MM-DD). */
// (Construir un formateador de fechas cuesta mucho y se llamaba una vez por artículo: ahora se crea uno y el resultado vale un segundo.)
const FORMATO_MADRID = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" });
let hoyCache = { seg: -1, dia: "" };
export const hoyMadrid = () => { const seg = Math.floor(Date.now() / 1000); if (seg !== hoyCache.seg) hoyCache = { seg, dia: FORMATO_MADRID.format(new Date()) }; return hoyCache.dia; };
/** Oferta del artículo si está vigente hoy (la empresa la pone en el panel): { tipo: "pct" | "eur", valor, hasta? } o null. */
export function promoVigente(product, hoy = hoyMadrid()) {
  const o = product?.promo;
  if (!o || !(Number(o.valor) > 0) || (o.tipo !== "pct" && o.tipo !== "eur")) return null;
  return o.hasta && hoy > o.hasta ? null : o;
}
/**
 * Precio y descuento que paga un cliente por un artículo: los suyos si los tiene (precio y descuento especiales) o los de la ficha, y encima la
 * oferta de la empresa: en % sustituye al descuento si es mayor (no se suma); en € se resta al precio de cada unidad.
 */
/** ¿Hay descuento general de tarifa? NO (decisión de la empresa, 22/11/2026): solo descuentos y precios propios de cada cliente. DESCUENTO_TARIFA=1 lo reactiva. */
export const descuentoTarifaActivo = () => process.env.DESCUENTO_TARIFA === "1";

/** ¿Se aplican los precios y descuentos PROPIOS de cada cliente en lo que ve y en lo que se le calcula? NO (decisión de la empresa, 3/12/2026): a todos se les enseña y calcula con el precio de TARIFA (más las ofertas públicas del panel); lo propio se cobra en a3ERP al facturar. PRECIOS_PROPIOS=1 lo vuelve a aplicar. */
export const preciosPropiosActivos = () => process.env.PRECIOS_PROPIOS === "1";
// Un descuento solo puede ser un número entre 0 y 100; cualquier otra cosa (texto, vacío, negativo, más de 100) cuenta como SIN descuento: nunca se aplica un descuento raro.
const pctValido = (v) => { const n = Number(v); return v !== null && v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null; };

/**
 * ¿Tiene ESTE cliente en ESTE artículo un precio o un descuento especial (distinto de la tarifa)? Devuelve "precio", "descuento" o null.
 * Solo sirve para poner una nota («Precio especial» / «Descuento») junto al precio de tarifa: nunca se enseña el importe ni el porcentaje.
 */
export function especialDe(product, customer, id) {
  if (preciosPropiosActivos()) return null; // si se aplican sus precios, ya los ve: no hace falta nota
  const sp = customer?.specialPrices?.[id], tarifa = Number(product?.price);
  if (sp !== undefined && sp !== null && Number.isFinite(Number(sp)) && Number.isFinite(tarifa) && Math.abs(Number(sp) - tarifa) > 0.00005) return "precio";
  const d = pctValido(customer?.discounts?.[id]);
  if (d !== null && d > 0 && d < 100) return "descuento";
  return null;
}

/** ¿Este artículo le sale a ESTE cliente a 0 € (precio propio 0) o con el 100 % de descuento propio? Entonces es un regalo o material: no se le vende (se esconde), aunque se enseñe la tarifa a todos. */
export function sinCosteParaCliente(customer, id) {
  const sp = customer?.specialPrices?.[id];
  if (sp !== undefined && sp !== null && sp !== "" && Number.isFinite(Number(sp)) && !(Number(sp) > 0)) return true;
  const d = pctValido(customer?.discounts?.[id]);
  return d !== null && d >= 100;
}

export function precioEfectivo(product, customer, id, precioDelPedido, hoy) {
  const propios = preciosPropiosActivos();
  let price = (propios ? customer?.specialPrices?.[id] : undefined) ?? product?.price ?? precioDelPedido ?? 0;
  // Decisión de la empresa (22/11/2026): NO hay descuentos generales de tarifa (el Excel de artículos de a3ERP no trae descuento); solo valen los PROPIOS de cada cliente (Excel «Consumo»). DESCUENTO_TARIFA=1 vuelve a aplicar el de la tarifa.
  const dtoTarifa = descuentoTarifaActivo() ? pctValido(product?.discount) : null;
  let discount = (propios ? pctValido(customer?.discounts?.[id]) : null) ?? dtoTarifa ?? 0; // con PRECIOS_PROPIOS=1, el descuento PROPIO del cliente en ese artículo (incluso 0 %) manda
  const o = promoVigente(product, hoy);
  if (o) { if (o.tipo === "pct") discount = Math.max(discount, Number(o.valor)); else price = Math.max(0, Math.round((price - Number(o.valor)) * 10000) / 10000); }
  return { price, discount };
}

/** Calcula los campos de una línea: { unit, boxes, units, price, discount, vat, amount, unsureBox } */
export function priceLine(item, product, customer, hoy) {
  const id = String(item.id);
  const qty = Number.isFinite(Number(item.qty)) ? Math.max(0, Number(item.qty)) : 0; // nunca negativa ni NaN: una cantidad rara jamás puede restar del total
  const upb = Number.isInteger(product?.unitsPerBox) && product.unitsPerBox >= 1 ? product.unitsPerBox : null;
  const byBox = item.unit === "caja";
  const { price, discount } = precioEfectivo(product, customer, id, item.price, hoy);
  const especial = especialDe(product, customer, id); // «precio» / «descuento» / null: solo para avisar de que en a3ERP se le aplicará algo propio
  const units = byBox ? qty * (upb ?? 1) : qty;
  return {
    unit: byBox ? "caja" : "ud",
    boxes: byBox ? qty : null,
    units,
    price,
    discount,
    vat: product?.vat ?? DEFAULT_VAT,
    amount: importeCentimos(units, price, discount) / 100,
    ...(especial ? { especial } : {}),
    unsureBox: byBox && !upb, // pidió cajas pero no sabemos cuántas unidades trae cada una
  };
}

/** Completa un pedido con precio, descuento, cajas/unidades e IVA de cada línea. Si algo es dudoso, lo marca para revisar. */
export function priceOrder(order, customer, catalog) {
  const byId = new Map((catalog ?? []).map((p) => [String(p.id), p]));
  let review = !!order.review;
  const items = (order.items ?? []).map((it) => {
    const p = priceLine(it, byId.get(String(it.id)), customer);
    if (p.unsureBox) review = true;
    const { unsureBox, ...fields } = p;
    return { ...it, ...fields };
  });
  const base = items.reduce((t, i) => t + Math.round(i.amount * 100), 0) / 100;
  return { ...order, items: ordenarLineas(items.map((i) => ({ ...i, family: byId.get(String(i.id))?.family }))).map(({ family, ...i }) => i), review, re: !!customer?.recargoEquivalencia, total: items.length ? base : order.total };
}

/** Totales de un pedido: bases por tipo de IVA, IVA, R.E. y total del pedido. */
export function totals(items, re = false) {
  const byVat = new Map(); // tipo de IVA → céntimos de base (enteros: sin errores de redondeo)
  for (const i of items) { const v = i.vat_rate ?? i.vat ?? DEFAULT_VAT; byVat.set(v, (byVat.get(v) ?? 0) + Math.round((i.amount ?? 0) * 100)); }
  const pct = (cents, rate) => Number(mitadArriba(BigInt(cents) * escala(rate, 2), 10000n)); // cents × rate / 100, a céntimos
  const groups = [...byVat].sort((a, b) => b[0] - a[0]).map(([vat, base]) => ({ vat, base, iva: pct(base, vat), re: re ? pct(base, RE_RATE[vat] ?? 0) : 0 }));
  const sum = (k) => groups.reduce((t, g) => t + g[k], 0);
  const base = sum("base"), iva = sum("iva"), reTotal = sum("re");
  const e = (c) => c / 100;
  return { groups: groups.map((g) => ({ vat: g.vat, base: e(g.base), iva: e(g.iva), re: e(g.re) })), base: e(base), iva: e(iva), re: e(reTotal), total: e(base + iva + reTotal) };
}

/** Artículo que solo se vende por cajas enteras (modo de venta «2-SOLO CAJA» de a3ERP con más de 1 unidad por caja, p. ej. la leche): no hay «Uds». Con 1 unidad por caja (p. ej. un cubo de basura) la caja y la unidad son lo mismo y se pide en unidades. */
export const soloCaja = (p) => p?.saleMode === "caja" && Number.isInteger(p?.unitsPerBox) && p.unitsPerBox > 1;

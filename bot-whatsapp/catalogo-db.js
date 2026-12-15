// Base de datos de PRODUCTOS (catálogo): precios, unidades por caja, IVA y descuento general de cada artículo.
// Es una base aparte de la de pedidos y de la de clientes. Se actualiza con upsertProducts() (por ejemplo cuando
// se sincronice con a3ERP) o con update() para un solo artículo; cada cambio queda registrado en product_changes.

import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS products (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  price         REAL NOT NULL CHECK (price >= 0),
  units_per_box INTEGER CHECK (units_per_box IS NULL OR units_per_box >= 1),
  vat           REAL NOT NULL DEFAULT 21,
  discount      REAL NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
  active        INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS product_changes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  field      TEXT NOT NULL,
  old_value  TEXT,
  new_value  TEXT,
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_changes_product ON product_changes(product_id, id);
`;

const FIELDS = { name: "name", price: "price", unitsPerBox: "units_per_box", vat: "vat", discount: "discount", active: "active", category: "category", subcategory: "subcategory", saleMode: "sale_mode" };

function normalize(p) {
  const id = String(p?.id ?? "").trim();
  if (!id) throw new Error("Un producto necesita código (id)");
  const name = String(p.name ?? "").trim();
  if (!name) throw new Error(`El producto ${id} necesita nombre`);
  const price = Number(p.price);
  if (!Number.isFinite(price) || price < 0) throw new Error(`Precio no válido en el producto ${id}`);
  const upb = p.unitsPerBox == null ? null : Number(p.unitsPerBox);
  if (upb !== null && (!Number.isInteger(upb) || upb < 1)) throw new Error(`Unidades por caja no válidas en el producto ${id}`);
  const vat = p.vat == null ? 21 : Number(p.vat);
  const discount = p.discount == null ? 0 : Number(p.discount);
  if (!Number.isFinite(vat) || vat < 0 || !Number.isFinite(discount) || discount < 0 || discount > 100) throw new Error(`IVA o descuento no válidos en el producto ${id}`);
  // Categoría y subcategoría (opcionales): las de la ficha de a3ERP; si faltan, se deducen del nombre (categorias.js)
  const clean = (v) => (String(v ?? "").trim().slice(0, 60) || null);
  return { id, name, price, unitsPerBox: upb, vat, discount, active: p.active === false ? 0 : 1, category: clean(p.category), subcategory: clean(p.subcategory), saleMode: p.saleMode === "caja" || p.saleMode === "ambos" ? p.saleMode : null };
}

/** Producto tal como lo usa el bot: { id, name, price, unitsPerBox?, vat, discount } */
// name_manual: nombre puesto a mano en el panel («Editar» → «Nombre del artículo»); manda sobre el de a3ERP y ninguna importación lo pisa
const toCatalog = (r) => ({ id: r.id, name: r.name_manual || r.name, ...(r.name_manual ? { nombreA3erp: r.name } : {}), price: r.price, ...(r.units_per_box ? { unitsPerBox: r.units_per_box } : {}), vat: r.vat, discount: r.discount, ...(r.category ? { category: r.category } : {}), ...(r.subcategory ? { subcategory: r.subcategory } : {}), ...(r.sale_mode ? { saleMode: r.sale_mode } : {}), ...(r.family ? { family: r.family } : {}), ...(r.promo_tipo ? { promo: { tipo: r.promo_tipo, valor: r.promo_valor, ...(r.promo_hasta ? { hasta: r.promo_hasta } : {}) } } : {}) });

export function openCatalogDb(path = process.env.CATALOG_DB ?? "catalogo.sqlite") {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  for (const col of ["category", "subcategory", "sale_mode", "promo_tipo", "promo_hasta", "family"]) if (!db.prepare("PRAGMA table_info(products)").all().some((x) => x.name === col)) db.exec(`ALTER TABLE products ADD COLUMN ${col} TEXT`);
  if (!db.prepare("PRAGMA table_info(products)").all().some((x) => x.name === "promo_valor")) db.exec("ALTER TABLE products ADD COLUMN promo_valor REAL"); // oferta de la empresa (no la toca la actualización desde a3ERP)
  db.exec("CREATE TABLE IF NOT EXISTS product_avisos (product_id TEXT PRIMARY KEY, clave TEXT NOT NULL, at TEXT NOT NULL)"); // el último aviso (campana) enviado de cada artículo
  if (!db.prepare("PRAGMA table_info(products)").all().some((x) => x.name === "name_manual")) db.exec("ALTER TABLE products ADD COLUMN name_manual TEXT"); // nombre puesto a mano (no lo toca la actualización desde a3ERP)
  const get = db.prepare("SELECT * FROM products WHERE id = ?");
  const base = (r) => ({ ...toCatalog(r), name: r.name, active: !!r.active }); // para reescribir un artículo: SIEMPRE con el nombre de a3ERP (el puesto a mano va aparte)
  const insert = db.prepare("INSERT INTO products (id, name, price, units_per_box, vat, discount, active, category, subcategory, sale_mode, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const logChange = db.prepare("INSERT INTO product_changes (product_id, field, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?)");

  // Aplica un producto ya normalizado: lo crea o actualiza solo lo que cambia, registrando cada cambio
  function apply(n, now) {
    const old = get.get(n.id);
    if (!old) {
      insert.run(n.id, n.name, n.price, n.unitsPerBox, n.vat, n.discount, n.active, n.category, n.subcategory, n.saleMode, now);
      logChange.run(n.id, "alta", null, n.name, now);
      return "added";
    }
    const changed = Object.entries(FIELDS).filter(([k, col]) => String(old[col] ?? "") !== String(n[k] ?? ""));
    if (!changed.length) return "unchanged";
    for (const [k, col] of changed) logChange.run(n.id, k, old[col] == null ? null : String(old[col]), n[k] == null ? null : String(n[k]), now);
    db.prepare(`UPDATE products SET ${changed.map(([, col]) => `${col} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...changed.map(([k]) => n[k]), now, n.id);
    return "updated";
  }

  const atomic = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };

  return {
    /**
     * Crea o actualiza productos (todo o nada). Solo se tocan y registran los campos que cambian.
     * deactivateMissing: los que no vengan en la lista se marcan como inactivos (para sincronizar un catálogo completo).
     */
    upsertProducts(list, { deactivateMissing = false, partial = false, now = new Date().toISOString() } = {}) {
      // partial: lo que el producto no trae (undefined) se conserva como está en la base (descuento, categoría, IVA…)
      const items = list.map((raw) => {
        const old = partial ? get.get(String(raw?.id)) : null;
        if (!old) return normalize(raw);
        const dado = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined));
        return normalize({ ...base(old), ...dado });
      });
      return atomic(() => {
        const out = { added: 0, updated: 0, unchanged: 0, deactivated: 0 };
        for (const n of items) out[apply(n, now)]++;
        if (deactivateMissing) {
          const keep = new Set(items.map((n) => n.id));
          for (const r of db.prepare("SELECT * FROM products WHERE active = 1").all()) {
            if (keep.has(r.id)) continue;
            apply(normalize({ ...base(r), active: false }), now);
            out.deactivated++;
          }
        }
        return out;
      });
    },

    /** Guarda el código de familia de a3ERP de cada artículo (pares [código, familia]). No toca nada más ni lo anota en el historial. Devuelve cuántos cambian. */
    setFamilias(pares) {
      const upd = db.prepare("UPDATE products SET family = ? WHERE id = ? AND COALESCE(family, '') <> ?");
      return atomic(() => { let n = 0; for (const [id, fam] of pares) { const f = String(fam ?? "").trim(); if (f) n += Number(upd.run(f, String(id), f).changes); } return n; });
    },

    /** Cambia campos de un producto existente: update("1001", { price: 2.5 }). Devuelve "updated" o "unchanged". */
    update(id, fields, now = new Date().toISOString()) {
      const r = get.get(String(id));
      if (!r) throw new Error(`No existe el producto ${id}`);
      return atomic(() => apply(normalize({ ...base(r), ...fields, id: r.id }), now));
    },

    /** Pone (o quita, con null o "") el nombre del artículo escrito a mano en el panel. Queda en el historial. Las importaciones de a3ERP no lo tocan. */
    setNombre(id, nombre, now = new Date().toISOString()) {
      const r = get.get(String(id));
      if (!r) throw new Error(`No existe el producto ${id}`);
      let n = String(nombre ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
      if (n.length > 120) throw new Error("El nombre no puede pasar de 120 letras.");
      if (n && n.length < 2) throw new Error("Escribe un nombre de al menos 2 letras.");
      if (n === r.name) n = ""; // igual que el de a3ERP: no hace falta guardarlo aparte
      const nuevo = n || null;
      if ((r.name_manual || null) === nuevo) return "unchanged";
      return atomic(() => {
        logChange.run(r.id, "nombre", r.name_manual || r.name, nuevo || r.name, now);
        db.prepare("UPDATE products SET name_manual = ?, updated_at = ? WHERE id = ?").run(nuevo, now, r.id);
        return "updated";
      });
    },

    /**
     * Pone o quita la oferta de un artículo: setPromo("1001", { tipo: "pct" | "eur", valor, hasta?: "AAAA-MM-DD" }) o setPromo("1001", null).
     * Queda anotada en el historial del artículo. No la pisa la actualización desde a3ERP.
     */
    setPromo(id, promo, now = new Date().toISOString()) {
      const r = get.get(String(id));
      if (!r) throw new Error(`No existe el producto ${id}`);
      let tipo = null, valor = null, hasta = null;
      if (promo) {
        tipo = promo.tipo; valor = Number(promo.valor); hasta = promo.hasta || null;
        if (tipo !== "pct" && tipo !== "eur") throw new Error("La oferta es en % o en €.");
        if (!Number.isFinite(valor) || valor <= 0) throw new Error("Escribe un valor mayor que 0.");
        if (tipo === "pct" && valor > 90) throw new Error("Un descuento no puede pasar del 90 %.");
        if (tipo === "eur" && valor >= r.price) throw new Error("El descuento en € tiene que ser menor que el precio.");
        if (hasta && !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) throw new Error("La fecha de fin no es válida.");
        valor = Math.round(valor * 10000) / 10000;
      }
      const texto = (t, v, h) => (t ? `${t === "pct" ? v + " %" : v + " €"}${h ? " hasta " + h : ""}` : null);
      return atomic(() => {
        const antes = texto(r.promo_tipo, r.promo_valor, r.promo_hasta), despues = texto(tipo, valor, hasta);
        if (antes === despues) return "unchanged";
        logChange.run(r.id, "oferta", antes, despues, now);
        db.prepare("UPDATE products SET promo_tipo = ?, promo_valor = ?, promo_hasta = ?, updated_at = ? WHERE id = ?").run(tipo, valor, hasta, now, r.id);
        return "updated";
      });
    },
    /** Último cambio de PRECIO de cada artículo: Map(id → { antes, despues, at }). */
    ultimosCambiosDePrecio: () => new Map(db.prepare("SELECT product_id AS id, old_value AS antes, new_value AS despues, changed_at AS at FROM product_changes WHERE field = 'price' AND id IN (SELECT MAX(id) FROM product_changes WHERE field = 'price' GROUP BY product_id)").all().map((x) => [x.id, { antes: Number(x.antes), despues: Number(x.despues), at: x.at }])),
    /** Último aviso (campana) mandado de cada artículo: Map(id → { clave, at }). */
    avisosHechos: () => new Map(db.prepare("SELECT product_id AS id, clave, at FROM product_avisos").all().map((x) => [x.id, { clave: x.clave, at: x.at }])),
    avisoHecho: (id, clave, now = new Date().toISOString()) => db.prepare("INSERT INTO product_avisos (product_id, clave, at) VALUES (?, ?, ?) ON CONFLICT(product_id) DO UPDATE SET clave = excluded.clave, at = excluded.at").run(String(id), clave, now),

    get: (id) => (get.get(String(id)) ? toCatalog(get.get(String(id))) : null),
    /** Catálogo para el bot (solo activos). */
    list: ({ activeOnly = true } = {}) =>
      db.prepare(`SELECT * FROM products ${activeOnly ? "WHERE active = 1" : ""} ORDER BY name`).all().map((r) => ({ ...toCatalog(r), active: !!r.active, updatedAt: r.updated_at })),
    count: () => db.prepare("SELECT COUNT(*) AS n FROM products").get().n,
    /** Cambia cuando se modifica el catálogo: sirve para que el bot recargue los precios sin reiniciar. */
    version: () => db.prepare("SELECT COUNT(*) || '-' || COALESCE(MAX(updated_at), '') AS v FROM products").get().v,
    history: (id, limit = 50) => db.prepare("SELECT field, old_value AS oldValue, new_value AS newValue, changed_at AS changedAt FROM product_changes WHERE product_id = ? ORDER BY id DESC LIMIT ?").all(String(id), limit),
    /** Copia consistente de la base en un fichero nuevo (sin parar el servicio). */
    backupTo(file) {
      db.prepare("VACUUM INTO ?").run(file);
    },
    close: () => db.close(),
  };
}

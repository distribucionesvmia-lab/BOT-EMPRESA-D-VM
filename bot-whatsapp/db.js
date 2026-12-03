// Base de datos propia de pedidos (SQLite, módulo integrado en Node 22.13+; sin dependencias).
// Aquí viven SOLO los datos nuevos del bot. Los datos que vengan del ERP no se guardan en este fichero,
// así una sincronización nunca puede borrar pedidos.
//
// Un pedido se identifica por:
//   - id/ref:  número correlativo y referencia legible (VM-2026-000123)
//   - key:     clave de idempotencia (UNIQUE). Si llega dos veces la misma clave, no se crea otro pedido.
//              Chat: "wa:<id del mensaje de WhatsApp>"; mini-app: "web:<identificador del enlace>".

import { ordenarLineas } from "./ordenfamilia.js";
import { DatabaseSync } from "node:sqlite";
import { madridDay } from "./delivery.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ref           TEXT UNIQUE,
  key           TEXT NOT NULL UNIQUE,
  customer_id   TEXT,
  phone         TEXT NOT NULL,
  name          TEXT,
  address       TEXT,
  text          TEXT,
  note          TEXT,
  total         REAL,
  review        INTEGER NOT NULL DEFAULT 0,
  reason        TEXT,
  re            INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'confirmed',
  export_status TEXT NOT NULL DEFAULT 'pending',
  exported_at   TEXT,
  export_id     INTEGER REFERENCES exports(id),
  created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS exports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at  TEXT NOT NULL,
  format      TEXT NOT NULL,
  file_name   TEXT NOT NULL UNIQUE,
  sha256      TEXT NOT NULL,
  order_count INTEGER NOT NULL,
  line_count  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS export_orders ( -- pedidos que entran en un Excel al VOLVER a exportarlos (el pedido conserva su exportación original)
  export_id INTEGER NOT NULL REFERENCES exports(id),
  order_id  INTEGER NOT NULL REFERENCES orders(id),
  PRIMARY KEY (export_id, order_id)
);
CREATE TABLE IF NOT EXISTS order_lines (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL REFERENCES orders(id),
  product_id TEXT NOT NULL,
  name       TEXT,
  price      REAL,
  qty        INTEGER NOT NULL,
  unit       TEXT NOT NULL DEFAULT 'ud',
  boxes      INTEGER,
  units      INTEGER,
  discount   REAL NOT NULL DEFAULT 0,
  vat_rate   REAL,
  amount     REAL,
  note       TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_export ON orders(export_status, created_at);
CREATE INDEX IF NOT EXISTS idx_lines_order ON order_lines(order_id);
CREATE TABLE IF NOT EXISTS processed_messages (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
`;

export function openDb(path = process.env.DB_PATH ?? "pedidos.sqlite") {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  // Bases creadas con versiones anteriores: añadir las columnas que falten
  const addColumn = (table, column, ddl) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  };
  addColumn("orders", "export_id", "INTEGER REFERENCES exports(id)");
  addColumn("orders", "re", "INTEGER NOT NULL DEFAULT 0");
  addColumn("orders", "reason", "TEXT");
  addColumn("orders", "notified_at", "TEXT"); // cuándo se envió el correo de aviso (null = pendiente)
  addColumn("orders", "notify_lock", "TEXT"); // reserva del envío (evita que dos procesos envíen el mismo)
  addColumn("orders", "delivery_date", "TEXT"); // día de entrega que pidió el cliente (AAAA-MM-DD)
  addColumn("orders", "modified_at", "TEXT"); // cuándo lo modificó el cliente (null = nunca)
  addColumn("orders", "city", "TEXT"); // población del cliente (sale bajo el nombre en el Excel de pedidos)
  // Índices de las consultas que se hacen en CADA visita de un cliente (sus pedidos) y al exportar / ver una exportación; sin ellos SQLite recorre todos los pedidos de todos los clientes
  db.exec("CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id, id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_orders_export_id ON orders(export_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at)");
  for (const [c, ddl] of [["unit", "TEXT NOT NULL DEFAULT 'ud'"], ["boxes", "INTEGER"], ["units", "INTEGER"], ["discount", "REAL NOT NULL DEFAULT 0"], ["vat_rate", "REAL"], ["amount", "REAL"], ["note", "TEXT"], ["especial", "TEXT"]]) { // especial: «precio» o «descuento» si ese cliente tiene algo propio en a3ERP (el pedido va a precio de tarifa)
    addColumn("order_lines", c, ddl);
  }

  const insertOrder = db.prepare(
    `INSERT OR IGNORE INTO orders (key, customer_id, phone, name, address, text, note, total, review, reason, re, created_at, delivery_date, city)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const setRef = db.prepare("UPDATE orders SET ref = ? WHERE id = ?");
  const insertLine = db.prepare(
    "INSERT INTO order_lines (order_id, product_id, name, price, qty, unit, boxes, units, discount, vat_rate, amount, note, especial) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const byKey = db.prepare("SELECT * FROM orders WHERE key = ?");
  const linesOf = db.prepare(
    "SELECT product_id AS id, name, price, qty, unit, boxes, units, discount, vat_rate, amount, note, especial FROM order_lines WHERE order_id = ? ORDER BY id",
  );
  const insertMsg = db.prepare("INSERT OR IGNORE INTO processed_messages (id, at) VALUES (?, ?)");

  const withLines = (row) => row && { ...row, review: !!row.review, re: !!row.re, items: ordenarLineas(linesOf.all(row.id)) };

// Qué pedidos entrarían en una exportación (todos los listos, o los elegidos con `refs`, repetidos incluidos). No escribe nada.
const seleccionExportacion = (refs) => {
  const pending = db.prepare("SELECT * FROM orders WHERE export_status = 'pending' AND status = 'confirmed' ORDER BY id").all().map(withLines);
  const allReady = pending.filter((o) => !o.review && o.customer_id && o.items.length);
  const held = pending.length - allReady.length;
  // refs: la empresa elige qué pedidos exportar; los demás siguen pendientes para otra exportación
  const nuevos = refs ? allReady.filter((o) => refs.has(o.ref)) : allReady;
  // volver a exportar: los pedidos ya exportados que la empresa elige se incluyen otra vez, tantas veces como quiera
  const repetidos = refs ? db.prepare("SELECT * FROM orders WHERE export_status = 'exported' AND status = 'confirmed' ORDER BY id").all().map(withLines).filter((o) => refs.has(o.ref) && o.customer_id && o.items.length) : [];
  const ready = [...nuevos, ...repetidos].sort((a, b) => a.id - b.id);
  return { nuevos, repetidos, ready, held };
};

  return {
    /**
     * Guarda un pedido confirmado. Atómico: o se guardan cabecera y líneas, o nada.
     * Devuelve { order, duplicate }. Si la clave ya existía, devuelve el pedido original con duplicate=true.
     */
    createOrder(o) {
      if (!o?.key) throw new Error("El pedido necesita una clave de idempotencia (key)");
      if (!Array.isArray(o.items) && o.items != null) throw new Error("items debe ser una lista");
      const at = o.at ?? new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      try {
        const r = insertOrder.run(o.key, o.customerId ?? null, String(o.phone), o.name ?? null, o.address ?? null, o.text ?? null, o.note || null, o.total ?? null, o.review ? 1 : 0, o.reason ?? null, o.re ? 1 : 0, at, o.delivery ?? null, o.city || null);
        if (r.changes === 0) {
          db.exec("COMMIT");
          return { order: withLines(byKey.get(o.key)), duplicate: true };
        }
        const id = Number(r.lastInsertRowid);
        setRef.run(`VM-${at.slice(0, 4)}-${String(id).padStart(6, "0")}`, id);
        for (const i of o.items ?? []) {
          insertLine.run(id, String(i.id), i.name ?? null, i.price ?? null, i.qty, i.unit ?? "ud", i.boxes ?? null, i.units ?? i.qty, i.discount ?? 0, i.vat ?? null, i.amount ?? null, i.note ?? null, i.especial ?? null);
        }
        db.exec("COMMIT");
        return { order: withLines(byKey.get(o.key)), duplicate: false };
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    hasOrderKey: (key) => !!byKey.get(key),

    /** Reserva el envío del correo de un pedido durante 2 minutos. false si ya se envió o lo está enviando otro proceso. */
    claimNotification(id, now = new Date().toISOString(), lockSeconds = 120) {
      const limit = new Date(new Date(now).getTime() - lockSeconds * 1000).toISOString();
      return db.prepare("UPDATE orders SET notify_lock = ? WHERE id = ? AND notified_at IS NULL AND (notify_lock IS NULL OR notify_lock < ?)").run(now, id, limit).changes === 1;
    },
    markNotified: (id, now = new Date().toISOString()) => void db.prepare("UPDATE orders SET notified_at = ? WHERE id = ?").run(now, id),
    /** Pedidos aún sin correo de aviso (los más antiguos primero). */
    pendingNotifications: ({ since = "1970-01-01", limit = 50 } = {}) =>
      db.prepare("SELECT * FROM orders WHERE notified_at IS NULL AND created_at >= ? ORDER BY id LIMIT ?").all(since, limit).map(withLines),

    /** Registra un mensaje de WhatsApp como procesado. Devuelve false si ya se había procesado (reenvío de Meta). */
    markMessage: (id) => insertMsg.run(String(id), new Date().toISOString()).changes === 1,

    /** Pedidos hechos por la aplicación o el chat por un cliente (los más recientes primero), con las unidades de cada línea. */
    ordersOf: (customerId, limit = 10) =>
      db.prepare("SELECT * FROM orders WHERE customer_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT ?").all(String(customerId), limit).map(withLines)
        .map((o) => ({ doc: o.ref ?? `W${o.id}`, date: String(o.created_at).slice(0, 10), lines: o.items.map((i) => ({ productId: String(i.product_id ?? i.id), qty: i.units ?? i.qty })).filter((l) => l.qty > 0),
          guardado: o.items.map((i) => ({ productId: String(i.product_id ?? i.id), name: i.name ?? null, qty: i.units ?? i.qty, price: i.price, discount: i.discount ?? 0, vat: i.vat ?? null, amount: i.amount, especial: i.especial ?? null })), re: !!o.re })), // guardado: los precios e importes de ESE día

    /** Todos los pedidos de un cliente tal como se guardaron (derecho de acceso y portabilidad): sin claves internas. */
    ordersFull: (customerId) =>
      db.prepare("SELECT * FROM orders WHERE customer_id = ? ORDER BY id").all(String(customerId)).map(withLines).map((o) => ({
        referencia: o.ref, fecha: o.created_at, estado: o.status, entrega: o.delivery_date ?? null, nombre: o.name, direccion: o.address, poblacion: o.city ?? null, telefono: o.phone, nota: o.note ?? null, total_base: o.total,
        lineas: o.items.map((i) => ({ codigo: i.id, descripcion: i.name, cantidad: i.qty, unidad: i.unit, cajas: i.boxes, unidades: i.units, precio: i.price, descuento: i.discount, iva: i.vat_rate, importe: i.amount, nota: i.note ?? null })),
      })),

    /** Días en que cada cliente hizo pedidos desde la aplicación: Map(idCliente → [AAAA-MM-DD…]). */
    orderDays() {
      const m = new Map();
      for (const r of db.prepare("SELECT customer_id, created_at FROM orders WHERE customer_id IS NOT NULL AND status != 'cancelled'").all()) { const d = madridDay(r.created_at); (m.get(r.customer_id) ?? m.set(r.customer_id, []).get(r.customer_id)).push(d); }
      return m;
    },
    /** Para las estadísticas: pedidos no cancelados desde una fecha (o todos) con sus líneas, en dos consultas. Solo lee. */
    ordersForStats(sinceIso = null) {
      const w = sinceIso ? " AND created_at >= ?" : "", args = sinceIso ? [sinceIso] : [];
      const rows = db.prepare("SELECT id, ref, customer_id, phone, name, re, created_at FROM orders WHERE status != 'cancelled'" + w + " ORDER BY created_at, id").all(...args);
      const byId = new Map(rows.map((r) => [r.id, { ...r, re: !!r.re, items: [] }]));
      for (const l of db.prepare("SELECT l.order_id, l.product_id AS id, l.name, l.price, l.qty, l.unit, l.boxes, l.units, l.discount, l.vat_rate, l.amount FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.status != 'cancelled'" + w.replace("created_at", "o.created_at") + " ORDER BY l.id").all(...args)) byId.get(l.order_id)?.items.push(l);
      return [...byId.values()];
    },
    /** Cambia cuando entra, se modifica o se cancela un pedido: sirve para saber si las estadísticas guardadas siguen valiendo. */
    ordersRevision() { const r = db.prepare("SELECT COUNT(*) AS n, MAX(id) AS m, MAX(COALESCE(modified_at, '')) AS x, SUM(status = 'cancelled') AS c FROM orders").get(); return `${r.n}:${r.m}:${r.x}:${r.c ?? 0}`; },
    getOrderByRef: (ref) => withLines(db.prepare("SELECT * FROM orders WHERE ref = ?").get(String(ref))) ?? null,
    /** Sustituye el contenido de un pedido pendiente (el cliente lo modifica): mismo número de pedido, sin duplicados, marcado como modificado. null si ya no está pendiente. */
    replaceOrder(ref, o, now = new Date().toISOString()) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const old = db.prepare("SELECT id FROM orders WHERE ref = ? AND export_status = 'pending' AND status != 'cancelled'").get(String(ref));
        if (!old) { db.exec("COMMIT"); return null; }
        db.prepare("UPDATE orders SET address = ?, text = ?, note = ?, total = ?, review = ?, reason = ?, re = ?, delivery_date = ?, city = ?, modified_at = ? WHERE id = ?")
          .run(o.address ?? null, o.text ?? null, o.note || null, o.total ?? null, o.review ? 1 : 0, o.reason ?? null, o.re ? 1 : 0, o.delivery ?? null, o.city ?? null, now, old.id);
        db.prepare("DELETE FROM order_lines WHERE order_id = ?").run(old.id);
        for (const i of o.items ?? []) insertLine.run(old.id, String(i.id), i.name ?? null, i.price ?? null, i.qty, i.unit ?? "ud", i.boxes ?? null, i.units ?? i.qty, i.discount ?? 0, i.vat ?? null, i.amount ?? null, i.note ?? null, i.especial ?? null);
        db.exec("COMMIT");
        return withLines(db.prepare("SELECT * FROM orders WHERE id = ?").get(old.id));
      } catch (err) { db.exec("ROLLBACK"); throw err; }
    },
    /** Los últimos pedidos de un cliente (para «Mis pedidos»). */
    recentOrders: (customerId, limit = 6) => db.prepare("SELECT * FROM orders WHERE customer_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT ?").all(String(customerId), limit).map(withLines),

    listOrders({ exportStatus, limit = 200 } = {}) {
      const rows = exportStatus
        ? db.prepare("SELECT * FROM orders WHERE export_status = ? ORDER BY id DESC LIMIT ?").all(exportStatus, limit)
        : db.prepare("SELECT * FROM orders ORDER BY id DESC LIMIT ?").all(limit);
      return rows.map(withLines);
    },

    /**
     * Exporta de forma atómica los pedidos confirmados y pendientes.
     * build(orders) debe generar y guardar el fichero y devolver { format, fileName, sha256, lineCount, discard() }.
     * Si algo falla (generar el fichero o anotar la exportación), no se marca ningún pedido y el fichero se descarta:
     * los pedidos siguen pendientes y se reintentan en la siguiente exportación.
     * Un pedido solo se exporta si es seguro: con código de cliente, con líneas y sin marca de "revisar".
     * refs (Set de referencias, opcional): solo se exportan esos pedidos; el resto sigue pendiente.
     * Devuelve { export, held }: export es null si no había nada que exportar; held, cuántos pedidos pendientes
     * quedan retenidos esperando revisión.
     */
    exportPending(build, now = new Date().toISOString(), { refs = null } = {}) {
      db.exec("BEGIN IMMEDIATE");
      let built;
      try {
        const { nuevos, repetidos, ready, held } = seleccionExportacion(refs);
        if (!ready.length) {
          db.exec("COMMIT");
          return { export: null, held };
        }
        built = build(ready);
        const r = db
          .prepare("INSERT INTO exports (created_at, format, file_name, sha256, order_count, line_count) VALUES (?, ?, ?, ?, ?, ?)")
          .run(now, built.format, built.fileName, built.sha256, ready.length, built.lineCount);
        const exportId = Number(r.lastInsertRowid);
        const mark = db.prepare("UPDATE orders SET export_status = 'exported', exported_at = ?, export_id = ? WHERE id = ? AND export_status = 'pending'");
        for (const o of nuevos) if (mark.run(now, exportId, o.id).changes !== 1) throw new Error(`El pedido ${o.ref} ya no estaba pendiente`);
        const unir = db.prepare("INSERT OR IGNORE INTO export_orders (export_id, order_id) VALUES (?, ?)");
        for (const o of repetidos) unir.run(exportId, o.id);
        db.exec("COMMIT");
        return { export: { id: exportId, ...db.prepare("SELECT * FROM exports WHERE id = ?").get(exportId) }, held };
      } catch (err) {
        db.exec("ROLLBACK");
        built?.discard?.();
        throw err;
      }
    },

    /** Lo que se exportaría ahora (sin exportar nada ni marcar nada): para ver el Excel antes de generarlo. */
    previewPending: ({ refs = null } = {}) => seleccionExportacion(refs ? new Set(refs) : null),

    /** Borra pedidos (cabecera, líneas y su presencia en Excel repetidos) por su referencia. Todo o nada. Devuelve { borrados, ids }. */
    deleteOrders(refs) {
      const lista = [...new Set(refs.map(String))];
      db.exec("BEGIN IMMEDIATE");
      try {
        const rows = lista.map((r) => db.prepare("SELECT id FROM orders WHERE ref = ?").get(r)).filter(Boolean);
        for (const { id } of rows) {
          db.prepare("DELETE FROM export_orders WHERE order_id = ?").run(id);
          db.prepare("DELETE FROM order_lines WHERE order_id = ?").run(id);
          db.prepare("DELETE FROM orders WHERE id = ?").run(id);
        }
        db.exec("COMMIT");
        return { borrados: rows.length, ids: rows.map((r) => r.id) };
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },

    listExports: (limit = 100) => db.prepare("SELECT * FROM exports ORDER BY id DESC LIMIT ?").all(limit),
    getExport: (id) => db.prepare("SELECT * FROM exports WHERE id = ?").get(id) ?? null,
    exportedOrders: (exportId) => db.prepare("SELECT * FROM orders WHERE export_id = ? OR id IN (SELECT order_id FROM export_orders WHERE export_id = ?) ORDER BY id").all(exportId, exportId).map(withLines),

    /** Un responsable da por revisado un pedido retenido (marcado "revisar"), para que entre en la siguiente exportación. */
    approveOrder(ref) {
      return db.prepare("UPDATE orders SET review = 0 WHERE ref = ? AND export_status = 'pending'").run(ref).changes === 1;
    },

    /** Copia consistente de toda la base de datos en un fichero nuevo (sin parar el servicio). */
    backupTo(file) {
      db.prepare("VACUUM INTO ?").run(file);
    },

    /** Comprobación de salud: la base de datos responde. */
    ping: () => db.prepare("SELECT 1 AS ok").get().ok === 1,

    close: () => db.close(),
  };
}

let shared;
/** Conexión compartida de la aplicación (ruta en DB_PATH; por defecto pedidos.sqlite). */
export const getDb = () => (shared ??= openDb());

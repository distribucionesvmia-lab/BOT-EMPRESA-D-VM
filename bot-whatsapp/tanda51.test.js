import { test } from "node:test";
import assert from "node:assert/strict";
import { crearEscudo, RUTA_DE_ESCANER } from "./seguridad.js";

test("escudo: la inundación desde una dirección se corta y se libera pasado el castigo", () => {
  let t = 1_000_000; const e = crearEscudo({ porMinuto: 5, ahora: () => t });
  for (let i = 0; i < 5; i++) assert.equal(e.revisa("203.0.113.9", "/api/yo"), null);
  const c = e.revisa("203.0.113.9", "/api/yo");
  assert.equal(c.motivo, "inundacion-de-peticiones"); assert.equal(c.espera, 600);
  assert.equal(e.revisa("198.51.100.1", "/api/yo"), null, "otra dirección no se ve afectada");
  t += 5 * 60_000; assert.ok(e.revisa("203.0.113.9", "/api/yo"), "sigue bloqueada");
  t += 6 * 60_000; assert.equal(e.revisa("203.0.113.9", "/api/yo"), null, "pasados 10 min vuelve");
});

test("escudo: reincidir duplica el castigo y lo estático tiene tope aparte", () => {
  let t = 0; const e = crearEscudo({ porMinuto: 1, estaticoPorMinuto: 3, ahora: () => t });
  e.revisa("203.0.113.5", "/x"); assert.equal(e.revisa("203.0.113.5", "/x").espera, 600);
  t += 11 * 60_000; e.revisa("203.0.113.5", "/x"); assert.equal(e.revisa("203.0.113.5", "/x").espera, 1200);
  for (let i = 0; i < 3; i++) assert.equal(e.revisa("203.0.113.6", "/img/1001"), null);
  assert.equal(e.revisa("203.0.113.6", "/img/1001").motivo, "inundacion-de-peticiones");
});

test("escudo: los escáneres de rutas de ataque se bloquean a la primera; las rutas normales no", () => {
  const e = crearEscudo();
  for (const r of ["/.env", "/.git/config", "/wp-login.php", "/phpmyadmin/", "/a/../../etc/passwd", "/backup.sql", "/cgi-bin/x"]) assert.ok(RUTA_DE_ESCANER.test(r), r);
  for (const r of ["/cliente", "/catalogo/datos", "/api/yo", "/img/1001", "/estatico/abc/app.js", "/entrar/abc", "/baja/abc", "/manifest.webmanifest"]) assert.ok(!RUTA_DE_ESCANER.test(r), r);
  assert.equal(e.revisa("203.0.113.7", "/.env").motivo, "busca-rutas-de-ataque");
  assert.ok(e.revisa("203.0.113.7", "/cliente"), "ya bloqueada también para lo normal");
});

test("escudo: la propia máquina (127.0.0.1) y direcciones desconocidas nunca se bloquean", () => {
  const e = crearEscudo({ porMinuto: 1 });
  for (let i = 0; i < 20; i++) { assert.equal(e.revisa("127.0.0.1", "/.env"), null); assert.equal(e.revisa("?", "/x"), null); }
});

test("server.js no se cae si el catálogo está vacío (getCatalog() devuelve null)", async () => {
  const { readFileSync } = await import("node:fs");
  const s = readFileSync(new URL("./server.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.ok(!/\(await getCatalog\(\)\)\.filter/.test(s), "usar ?. con el catálogo: puede ser null");
});

test("escudo: los robots de rutas de ataque quedan bloqueados 24 h, luego 30 días y luego 1 año, y no se les perdona al reiniciar", () => {
  let t = 5_000_000, guardado = null;
  const almacen = { cargar: () => guardado, guardar: (j) => { guardado = j; } };
  const e = crearEscudo({ ahora: () => t, almacen });
  const DIA = 86400e3;
  assert.equal(e.revisa("203.0.113.77", "/.env").espera, 24 * 3600, "1.ª vez: 24 h");
  t += DIA + 1000; assert.equal(e.revisa("203.0.113.77", "/cliente"), null, "pasadas 24 h vuelve a poder entrar…");
  assert.equal(e.revisa("203.0.113.77", "/wp-login.php").espera, 30 * 86400, "…y si reincide: 30 días");
  assert.ok(guardado && JSON.parse(guardado).length >= 1, "el bloqueo largo se guarda");
  // «reinicio» del programa: un escudo nuevo lo recuerda
  const e2 = crearEscudo({ ahora: () => t, almacen });
  assert.ok(e2.revisa("203.0.113.77", "/cliente"), "tras reiniciar sigue bloqueada");
  t += 31 * DIA; assert.equal(e2.revisa("203.0.113.77", "/cliente"), null);
  assert.equal(e2.revisa("203.0.113.77", "/.git/config").espera, 365 * 86400, "3.ª vez: 1 año");
  assert.equal(e2.revisa("203.0.113.88", "/.env").espera, 24 * 3600, "otra dirección empieza de cero");
});

test("escudo: las direcciones de la lista «nunca bloquear» y la propia máquina pasan siempre; un guardado roto no tira el programa", () => {
  const e = crearEscudo({ permitidas: ["198.51.100.50", " "] });
  assert.equal(e.revisa("198.51.100.50", "/.env"), null);
  assert.ok(e.revisa("198.51.100.51", "/.env"));
  assert.doesNotThrow(() => crearEscudo({ almacen: { cargar: () => "esto no es json", guardar: () => { throw new Error("disco lleno"); } } }).revisa("203.0.113.9", "/.env"));
});

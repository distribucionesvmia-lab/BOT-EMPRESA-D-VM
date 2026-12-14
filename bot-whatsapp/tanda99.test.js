// Las tareas de Windows no se paran a las 72 h y un vigilante arranca el programa si no responde.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const leer = (f) => fs.readFileSync(new URL("./deploy/windows/" + f, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("arreglar-tareas.bat quita el limite de 72 h y permite bateria y reintentos", () => {
  const b = leer("arreglar-tareas.bat");
  assert.match(b, /'VM Cliente','VM Empresa'/);
  assert.match(b, /ExecutionTimeLimit = 'PT0S'/);
  assert.match(b, /DisallowStartIfOnBatteries = \$false/);
  assert.match(b, /StopIfGoingOnBatteries = \$false/);
  assert.match(b, /RestartCount = 999/);
  assert.match(b, /Set-ScheduledTask/);
});

test("la instalacion llama a arreglar-tareas.bat", () => {
  assert.match(leer("instalar-tareas.bat"), /call "%~dp0arreglar-tareas\.bat"/);
  assert.match(leer("instalar-todo.ps1"), /arreglar-tareas\.bat/);
});

test("actualizar-auto.bat vigila los dos puertos y arranca lo que no responde", () => {
  const b = leer("actualizar-auto.bat");
  assert.match(b, /curl\.exe -s -m 4 http:\/\/localhost:3000\/health/);
  assert.match(b, /curl\.exe -s -m 4 http:\/\/localhost:3001\/health/);
  assert.match(b, /schtasks \/Run \/TN "VM Cliente"/);
  assert.match(b, /schtasks \/Run \/TN "VM Empresa"/);
  // el vigilante va antes de mirar la version, para que actue aunque no haya nada que actualizar
  assert.ok(b.indexOf("localhost:3000/health") < b.indexOf("git rev-parse HEAD"));
});

test("transiciones del catálogo: nunca una encima de otra, sin errores sueltos y sin nombre fijo en la lista", () => {
  const p = fs.readFileSync(new URL("./pedido.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(p, /html\.vt-lista #list \{ view-transition-name:lista;/);
  assert.ok(!/\n\s*#list \{ view-transition-name:lista; \}/.test(p), "el nombre de la transición no debe ir fijo en #list");
  const f = p.slice(p.indexOf("let vtActiva = null;"), p.indexOf("const irA ="));
  assert.match(f, /if \(!document\.startViewTransition \|\| vtActiva/);
  assert.match(f, /t\.finished\.catch\(omitida\)\.then\(suelta\)/);
  assert.match(f, /setTimeout\(suelta, 900\)/);
});

test("service worker: no dice «Sin conexión» al primer fallo y la página de aviso se reintenta sola", () => {
  const sw = fs.readFileSync(new URL("./pwa/sw.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(sw, /for \(let i = 0; i < 3; i\+\+\)/);
  assert.match(sw, /e\.respondWith\(conReintentos\(req\)\.catch\(sinConexion\)\)/);
  assert.match(sw, /conReintentos\(req\)\.then\(\(r\) => \{ if \(r\.ok && !r\.redirected\)/);
  assert.match(sw, /setInterval\(function\(\)\{if\(\+\+t<200\)prueba\(\)\},3000\)/);
  assert.match(sw, /fetch\("\/health"/);
});

test("SCROLL FLUIDO: en vertical la cabecera no se pliega al bajar, sin cristal sobre la lista en táctil y sin frenar el deslizamiento", () => {
  const ped = fs.readFileSync(new URL("./pedido.html", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(ped, /const PLIEGA_AL_BAJAR = \(\) => innerHeight <= 520;/);
  assert.match(ped, /if \(!PLIEGA_AL_BAJAR\(\)\) \{ if \(app\.classList\.contains\("compacto"\)\) app\.classList\.remove\("compacto"\);/);
  assert.match(ped, /@media \(hover:none\) \{\n\s+\.tabbar, \.ds-material, \.cartfoot, \.tot, \.app\.compacto header \{ -webkit-backdrop-filter:none; backdrop-filter:none;/);
  assert.match(ped, /#list \{ overscroll-behavior-y:contain; \}/);
  assert.match(ped, /if \(Math\.abs\(list\.scrollTop - alto\) > 1\) list\.scrollTop = alto;/);
});

test("PDF EN IPHONE: «Imprimir» y «Descargar» abren el menú de compartir (cliente y catálogo)", () => {
  for (const f of ["cliente.html", "pedido.html"]) {
    const s = fs.readFileSync(new URL("./" + f, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const i = s.indexOf("function abrirPdf("); const cuerpo = s.slice(i, s.indexOf("\n}\n", i));
    assert.match(cuerpo, /navigator\.share\(\{ files: \[archivo\]/, f);
    assert.match(cuerpo, /d\.addEventListener\("click"/, f);
    assert.match(cuerpo, /if \(compartir\(\)\) return;/, f);
  }
});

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

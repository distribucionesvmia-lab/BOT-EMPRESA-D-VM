// Bloqueo MANUAL de direcciones: lo pide la oficina (panel o conexión con Claude) cuando ve un ataque. Se guarda en la tabla `ajustes` de la base de cuentas,
// que comparten la aplicación de los clientes y el panel (son dos programas distintos), y la aplicación de los clientes lo consulta en cada petición.
// Nunca se bloquea la propia máquina, la red de la oficina ni Tailscale; todo bloqueo caduca (1 hora a 7 días) y se puede quitar.
import { esRedPrivada, agrupaIp } from "./seguridad.js";

const CLAVE = "ips_bloqueadas_manual", MAX = 200, HORAS_MAX = 24 * 7;
const memo = new WeakMap(); // por base de datos: se lee como mucho cada 3 segundos
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/, IPV6 = /^[0-9a-f:]{2,39}$/i;

/** Dirección tal como la ve el programa: sin «::ffff:» y en minúsculas. Devuelve null si no parece una dirección IP. */
export function normalizaIp(v) {
  let s = String(v ?? "").trim().toLowerCase().replace(/^::ffff:/, "");
  const m = IPV4.exec(s);
  if (m) return m.slice(1).every((x) => Number(x) <= 255 && String(Number(x)) === x) ? s : null;
  // Una dirección IPv6 de internet se bloquea (y se desbloquea) como BLOQUE /64, igual que la mira el resto del programa (`agrupaIp`): si no, bastaría cambiar de dirección dentro del bloque
  return s.includes(":") && IPV6.test(s) && (s.match(/::/g) ?? []).length <= 1 ? agrupaIp(s) : null;
}
function leer(accounts, ahora = Date.now(), fresco = false) {
  const c = memo.get(accounts);
  if (!fresco && c && ahora - c.t < 3000) return c.v;
  let v = []; try { const j = JSON.parse(accounts.ajuste(CLAVE) || "[]"); if (Array.isArray(j)) v = j.filter((x) => x && typeof x.ip === "string" && x.hasta > ahora); } catch { /* sin lista */ }
  memo.set(accounts, { t: ahora, v });
  return v;
}
/** Lista de direcciones bloqueadas ahora (las caducadas ya no salen). */
export const listaBloqueos = (accounts, { ahora = Date.now() } = {}) => leer(accounts, ahora, true).map((x) => ({ ip: x.ip, desde: x.desde, hasta: x.hasta, motivo: x.motivo ?? "" }));
/** ¿Está bloqueada a mano esta dirección? { motivo, espera (segundos) } o null. La propia máquina y las redes privadas nunca. */
export function ipBloqueada(accounts, ip, { ahora = Date.now() } = {}) {
  const n = normalizaIp(ip); if (!n || esRedPrivada(n)) return null;
  const b = leer(accounts, ahora).find((x) => x.ip === n);
  return b ? { motivo: b.motivo || "bloqueada-por-la-oficina", espera: Math.max(1, Math.ceil((b.hasta - ahora) / 1000)) } : null;
}
/** Bloquea una dirección `horas` horas (1 a 168). Lanza un Error claro si no se puede (no es una dirección, es de la oficina, lista llena…). */
export function bloquearIp(accounts, ip, horas, motivo = "", { ahora = Date.now(), nunca = [] } = {}) {
  const n = normalizaIp(ip); if (!n) throw new Error("Eso no es una dirección IP válida.");
  if (esRedPrivada(n) || n === "::1") throw new Error("Esa dirección es de la propia oficina o de una red privada (Tailscale incluida): no se bloquea.");
  if (nunca.map((x) => normalizaIp(x)).includes(n)) throw new Error("Esa dirección está en la lista de las que nunca se bloquean.");
  const h = Number(horas); if (!Number.isFinite(h) || h < 1 || h > HORAS_MAX) throw new Error(`Las horas tienen que estar entre 1 y ${HORAS_MAX} (7 días).`);
  const lista = leer(accounts, ahora, true).filter((x) => x.ip !== n);
  if (lista.length >= MAX) throw new Error(`Ya hay ${MAX} direcciones bloqueadas: quita alguna antes.`);
  const nuevo = { ip: n, desde: ahora, hasta: ahora + Math.round(h * 3600e3), motivo: String(motivo ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) };
  accounts.ajusteGuardar(CLAVE, JSON.stringify([...lista, nuevo])); memo.delete(accounts);
  return nuevo;
}
/** Quita el bloqueo. Devuelve true si la dirección estaba bloqueada. */
export function desbloquearIp(accounts, ip, { ahora = Date.now() } = {}) {
  const n = normalizaIp(ip); if (!n) throw new Error("Eso no es una dirección IP válida.");
  const lista = leer(accounts, ahora, true), resto = lista.filter((x) => x.ip !== n);
  if (resto.length === lista.length) return false;
  accounts.ajusteGuardar(CLAVE, JSON.stringify(resto)); memo.delete(accounts);
  return true;
}

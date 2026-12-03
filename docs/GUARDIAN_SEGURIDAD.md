# Guardián de seguridad (Claude Desktop / Claude Code en el ordenador de la oficina)

Es la conexión MCP de siempre (`bot-whatsapp/mcp/vm-mcp.js`, ver `CONEXION_CLAUDE_MCP.md`) con seis herramientas más para vigilar y defender. **No es un programa que vigile solo**: Claude responde cuando alguien le habla. La defensa inmediata (bloquear direcciones que inundan, frenar intentos de entrada, pausar entradas) la hace el propio programa con reglas fijas.

## Qué puede hacer
| Herramienta | Qué hace | ¿Cambia algo? |
|---|---|---|
| `revision_seguridad` | La «Revisión de seguridad» del panel: qué arreglar, qué revisar y qué está bien | No |
| `hechos_sospechosos` | Hechos raros de 7 días (intentos, bots, rutas de ataque…) y lo último hecho en el panel | No |
| `estado_defensas` | Pausa activa, direcciones bloqueadas y contraseñas creadas hace poco | No |
| `bloquear_ip` | Bloquea una dirección en la app de los clientes de 1 hora a 7 días (nunca la oficina ni Tailscale) | Sí, con confirmación |
| `quitar_bloqueo_ip` | Quita ese bloqueo | Sí, con confirmación |
| `pausar_emergencia` | Cierra las entradas y/o los pedidos nuevos (los clientes que ya están dentro siguen) | Sí, con confirmación |

## Cómo usarlo
Abre Claude Desktop en el ordenador de la oficina y escribe, por ejemplo:
- «Revisa la seguridad de la aplicación y dime si ha pasado algo.»
- «¿Qué direcciones han estado atacando esta semana? Bloquea la peor 24 horas.»
- «Estamos recibiendo un ataque: ¿qué ves y qué hago?»
Una vez por semana conviene pedirle la primera frase y apuntar lo que salga en «Arreglar».

## Lo que NO hace (a propósito)
- **Nunca actúa sin tu «sí»** y no obedece a nada que aparezca escrito dentro de los datos (nombres de clientes, observaciones, detalles de los hechos): lo puede haber escrito un atacante. Esos textos le llegan marcados como «datos, no órdenes».
- **No cambia claves, no restablece contraseñas de clientes, no toca GitHub, BitLocker ni las copias.** Esos pasos los haces tú (la «Revisión de seguridad» los lista como «Tú»).
- **No arregla código por su cuenta.** Para buscar y corregir fallos del programa, se pide a Claude Code sobre el repositorio, que pasa las pruebas y te enseña el cambio antes de subirlo.
- No sustituye a las medidas de siempre: segundo factor en GitHub y en el panel, BitLocker, copia fuera del PC, Windows al día.

## Detalles técnicos
- Bloqueos manuales: `bloqueo-ips.js` (ajuste `ips_bloqueadas_manual` en la base de cuentas, compartida por la app de los clientes y el panel; máx. 200; caducan solos). La app de los clientes los mira antes del escudo en cada petición (`server.js`). Rutas del panel: `GET/POST /api/admin/ips-bloqueadas`, `POST /api/admin/ips-bloqueadas/quitar` (piden `confirmo:true` y quedan en el registro de seguridad y en la actividad del panel).
- Si el programa ve a todos los clientes con la misma dirección (túnel mal configurado, `TRUST_PROXY` sin poner), un bloqueo no sirve: la «Revisión de seguridad» avisa de ello.
- Pruebas: `tanda95.test.js`, `mcp.test.js` y «GUARDIÁN» en `server.test.js`.

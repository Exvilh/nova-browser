# Arquitectura y decisiones

## Piezas

```
NOVA-Setup.exe ─ instala ─▶ nova.exe (apps/launcher, Rust)
                              │  prepara el perfil, API local, actualizaciones
                              ▼
                            engine/chrome.exe (Chromium de Helium, con la marca cambiada)
                              ├─ uBlock Origin (original)
                              ├─ NOVA Dark     (extensions/nova-dark)
                              └─ NOVA          (extensions/nova: inicio, Studio, centro, Sync)
                                    │ solo datos cifrados
                                    ▼
                            cloud/sync-worker (Cloudflare Workers + D1, tuyo)
```

Una instalación contiene `nova.exe`, `current.json` y `versions/<versión>/` con motor, extensiones, lanzador y `nova.json`.

## Bases elegidas

| Base | Decisión | Motivo |
|---|---|---|
| [Helium](https://github.com/imputnet/helium) (GPL-3.0) | **Windows** | Parte de ungoogled-chromium, conserva Manifest V2 (necesario para uBlock Origin completo), publica binarios firmados y sigue de cerca a Chromium |
| [Bare Browser](https://github.com/BareBrowser/bare-browser) (BSD-3) | **Android** | Misma versión de Chromium, extensiones de escritorio y uBlock Origin; activo |
| [Cromite](https://github.com/uazo/cromite) (GPL-3.0) | Descartado | Cuando se revisó (diciembre de 2026), su última versión era Chromium 153, seis por detrás |
| Electron | Descartado | El encargo lo excluye; además no es un navegador completo |

## Decisiones que conviene conocer

**Lanzador aparte.** Chromium no deja que una extensión cambie el DNS, el modo solo HTTPS o el tema de la ventana. `nova.exe` lo hace al arrancar y ofrece una API en `127.0.0.1:47811-47820`. La API solo acepta `POST`, comprueba `Host` y `Origin`, y exige que la conexión venga del proceso del motor que el propio lanzador inició.

**Primer arranque.** Se abre el motor sin ventana, a través de una tubería privada, para dejar listo uBlock Origin. Después se abre la ventana con una página en blanco que NOVA cambia por la de inicio o por el enlace pedido cuando las extensiones ya funcionan.

**Listas de uBlock Origin.** uBlock no bloquea nada hasta haber cargado todas sus listas. Si el servidor de una lista regional no responde, NOVA la aparta (`nova-lists-aside` en el perfil) y la vuelve a añadir cuando responda. NOVA añade una sola excepción, `@@||play.google.com/log^$xhr,domain=consent.google.com`: sin ella, el aviso de cookies de Google no deja pasar a Chrome Web Store.

**Tienda.** Las peticiones de instalación y actualización de extensiones pasan por el lanzador, que habla directamente con Google. No intervienen servidores de Helium ni de NOVA.

**Actualizaciones.** El canal es un JSON con su firma Ed25519, y la clave pública viaja dentro de cada versión. El lanzador lo consulta un minuto después de arrancar y cada seis horas; comprueba firma, versión y hash, y descomprime la versión nueva junto a la actual. Se usa desde el siguiente arranque, a prueba. Si el motor no arranca o falla en los primeros 20 segundos, vuelve la versión anterior y no se reintenta la que falló.

**Versiones de la base.** `tools/update.mjs` compara con lo publicado por Google, Helium y uBlock, y consulta fallos conocidos en [osv.dev](https://osv.dev/). Al actualizar comprueba hash y firma digital de imput, localiza los logotipos por contenido, construye, pasa todas las pruebas y firma. Si algo falla, restaura las versiones anteriores del proyecto.

**Servidor de sincronización.** Se comparó Supabase con Cloudflare. Supabase [pausa los proyectos gratuitos inactivos](https://supabase.com/pricing); Workers con [D1](https://developers.cloudflare.com/d1/platform/pricing/) no, y el servidor solo tiene que guardar bloques cifrados.

**Ventana.** El motor dibuja la barra y las pestañas, así que NOVA las viste de dos maneras. Un tema que el lanzador genera al arrancar (`window.rs`) pinta el cristal con los colores que la página de inicio toma del fondo. Y `tools/look.mjs` cambia números de dibujo en `chrome.dll`: el radio de las esquinas pasa de 8 a 16, que en elementos de 32 px da una cápsula, y el ancho máximo de una pestaña pasa de unos 200 px a 4000, para que se repartan toda la ventana. Cada sitio se busca por el código que lo rodea y debe aparecer las veces previstas, con el valor conocido. Si una versión nueva del motor no encaja, conserva sus esquinas y la construcción avisa: una corrección de seguridad no espera por esto.

**Barra flotante.** Es opcional. El motor esconde su barra y `bar.ts` dibuja otra dentro de cada página, donde el cristal sí deforma lo que tiene debajo. Una página podría imitarla, y por eso la barra normal es la del motor.

**Contenido protegido.** Widevine lo instala el motor. Activarlo despertaría también el actualizador de Helium, así que el lanzador lo dirige a un puerto local cerrado. El lanzador responde a su consulta (`/com`), se la hace a Google solo con el identificador y las versiones, y solo si el usuario ha dicho que sí. Algunos servicios exigen además que `chrome.exe` y `chrome.dll` lleven la firma de Widevine, que tiene Helium y no NOVA. Cambiar el icono o las esquinas la invalida y NOVA no la imita. Por eso hay un ajuste que, al reiniciar, vuelve a los archivos originales (`look.rs`): se pierden las cápsulas y el icono de NOVA en el motor mientras esté activo.

## Seguridad

- No se desactivan el sandbox, el aislamiento de sitios ni ninguna otra protección de Chromium.
- Del motor se cambian recursos (textos, iconos, información de versión) y números de dibujo. Las instrucciones son las que publica Helium.
- Esos cambios invalidan la firma digital de imput. La integridad se apoya en la firma Ed25519 de NOVA sobre el paquete completo. NOVA no tiene certificado propio.
- No hay Google Safe Browsing. uBlock Origin incluye listas de sitios maliciosos, que cubren menos.

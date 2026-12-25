# NOVA nativo: progreso

Rama `nativo`, sin subir a GitHub. La versión publicada (0.1.5, sobre Helium) sigue intacta en `main`.

**Estado (25 de diciembre de 2026):** hay dos prototipos terminados y falta que se apruebe uno. No se ha empezado nada de lo demás.

- **A. WebView2** (`prototype/main.cpp`): no se aprobó, porque pierde la tienda de extensiones y la privacidad de Helium, y pone en riesgo uBlock Origin.
- **B. Helium con el cristal nativo encima** (`prototype/overlay.cpp`): se hizo para conservarlo todo. Es el recomendado.

## Orden acordado

1. [x] Prototipos: web real y cápsula de cristal
2. [ ] Navegación y pestañas
3. [ ] Cristal en todos los controles
4. [ ] Barra lateral
5. [ ] Inicio y extras

En cada parte: compilar, probar, capturar, medir y corregir.

## Prototipo B: Helium con el cristal nativo

Probarlo: `node native/probar.mjs [web…]`. Usa una copia de NOVA y un perfil propios en `native/out`. Sin botones de ventana todavía: se cierra con Alt+F4, y Ctrl+L saca la barra de Helium para escribir una dirección.

Cómo funciona:

- El motor es el mismo de NOVA, sin modificar, con su barra escondida (`helium.browser.zen_mode`).
- El cristal es una ventana cuyo dueño es la de Helium: Windows la mantiene encima y la esconde con ella. Deja pasar el ratón; otra ventana invisible con la forma de la cápsula lo recoge.
- `IGraphicsCaptureItemInterop::CreateForWindow` captura la ventana de Helium y se dibuja con el mismo shader que en A.
- `DirtyRegions` (Windows 11 24H2) dice qué trozo ha cambiado: si no está bajo el cristal, no se dibuja.
- Sigue a la ventana con `SetWinEventHook`, y manda atrás, adelante y pestaña nueva con `WM_APPCOMMAND`. No entra código en Helium ni se abre ningún puerto.

Tropiezos:

- Helium solo esconde su barra cuando recibe un movimiento de ratón. Con el ratón en otro sitio hay que mandárselo (`hideBar`). En las pruebas parecía un fallo de la barra flotante de la 0.1.5 y no lo es.
- Su barra asoma si el ratón llega al borde de arriba; por eso la ventana invisible lo cubre.
- Las pruebas de DRM no se pueden lanzar a la vez que otras: cambian archivos del motor en `dist/NOVA`.
- `Glass.h` lo genera el compilador de shaders; no puede haber un `glass.h`.

Comprobado con el cristal puesto (`NOVA_GLASS=1` en las pruebas de siempre):

- uBlock Origin, NOVA Dark y privacidad 6 de 6; instalar de la Chrome Web Store 2 de 2; permiso de Widevine 2 de 2; DRM 4 de 4.
- El cristal va un fotograma por detrás de la página, a 180 Hz.
- Al mover la ventana a 600, 1200 y 2400 px/s, en 167 de 180 fotos está en su sitio; lo peor, un fotograma.
- Minimizar, restaurar, maximizar y pantalla completa (se esconde y vuelve). Atrás, adelante y pestaña nueva.

| Escena | | NOVA 0.1.5 | Helium con cristal | Con cristal y las inactivas suspendidas |
|---|---|---|---|---|
| 10 pestañas (media de 3) | Memoria privada | 1524 MB | 1550 MB | 778 MB |
| | CPU en reposo | 7,3 % | 6,5 % | 2,2 % |
| 1 pestaña (media de 2) | Memoria privada | 650 MB | 738 MB | |
| | CPU en reposo | 2,3 % | 2,6 % | |
| Vídeo 1080p60 (media de 2) | CPU navegador + compositor | 10,6 + 0,6 % | 13,6 + 5,7 % | |
| | GPU navegador + compositor | 7,8 + 0 % | 7,3 + 0,4 % | |
| | Fotogramas perdidos | 0 de 3773 | 1 de 3835 | |
| Animación a 180 Hz (media de 2) | CPU navegador + compositor | 18,7 + 0,8 % | 31,4 + 13,7 % | |

La animación varió mucho entre las dos pasadas (22 y 41 %). La mejora de memoria viene de suspender, algo que NOVA 0.1.5 también puede hacer a mano; una pestaña suspendida se recarga al volver a ella.

Sin comprobar en B:

- Arrastrar la ventana con el ratón de verdad y Snap al arrastrar (el aviso que se manda a Windows está puesto, pero no probado).
- Menús y globos de Helium que se abran debajo de la cápsula, varias ventanas a la vez, varias pantallas con distinta escala, Windows 10, batería y GPU integrada.
- La dirección y la lista de pestañas: tendrán que venir de la extensión de NOVA, por mensajería nativa.
- Un cambio de Helium en su modo sin barra obligaría a adaptarse.

## Cómo se usa el prototipo A

- Compilar: `native\build.cmd` (Visual Studio Build Tools 2022, SDK 22621 y Node; descarga el SDK de WebView2 y comprueba su hash).
- Abrir: `native\out\nova-prototype.exe [web…]`. Opciones: `--glass=live|full|simple|off`, `--light`, `--suspend`, `--extension=carpeta`, `--extensions`, `--slow`, `--stats=archivo`, `--data=carpeta`.
- La cápsula se arrastra con el ratón.
- Medir: `node native/test/compare.mjs <pages1|pages10|motion|video> <nova|glass|glass-suspend|proto|suspend|off>`, de una en una.

## Cómo funciona el cristal en A

1. WebView2 dibuja en un `ContainerVisual` (`ICoreWebView2CompositionController`).
2. Un `CompositionVisualSurface` mira solo el trozo de página que hay bajo la cápsula.
3. `GraphicsCaptureItem.CreateFromVisual` entrega ese trozo como textura cada vez que cambia.
4. `glass.hlsl` lo desenfoca a un cuarto de resolución, lo refracta en el borde y le pone brillo, sombra y tinte. El tono claro u oscuro sale de la luz de la página.

Decisiones y tropiezos:

- Los efectos de Windows.UI.Composition no admiten desplazamiento ni shaders propios; por eso hace falta capturar.
- La captura va a 60 fps si no se pide otra cosa. `MinUpdateInterval` (Windows 11 24H2) lo quita; su definición sale de los metadatos de Windows, porque el SDK 22621 no la trae.
- Las visuales capturadas tienen que estar en el árbol de la ventana: hay informes de que sueltas no entregan fotogramas en 26H2.
- Una extensión se instala una sola vez por perfil. Reinstalarla en cada arranque reinicia uBlock Origin y deja webs esperando.
- El vídeo de prueba no admite saltos: se queda esperando datos.

## Medidas de A

Un solo equipo: Windows 11 Pro (compilación 26300), i5-12400F, RTX 4060 Ti, 2560 px a 180 Hz. Mismas webs, uBlock Origin en ambos, comprobando que todas habían cargado. CPU en % de un núcleo durante 10 s. El prototipo no tiene todavía interfaz, ni las extensiones propias de NOVA: parte de su ventaja en memoria se perderá.

| Escena | | NOVA 0.1.5 | Prototipo | Prototipo, inactivas suspendidas |
|---|---|---|---|---|
| 10 pestañas (media de 3) | Memoria privada | 1651 MB | 1241 MB | 1015 MB |
| | Memoria física privada | 1132 MB | 869 MB | 334 MB |
| | CPU en reposo | 6,4 % | 5,2 % | 6,0 % |
| 1 pestaña (media de 2) | Memoria privada | 645 MB | 454 MB | |
| | CPU en reposo | 1,3 % | 3,8 % | |

| Escena | | NOVA 0.1.5 | Prototipo sin cristal | Prototipo con cristal |
|---|---|---|---|---|
| Animación a 180 Hz | fps de la página / del cristal | 180 / – | 180 / – | 180 / 180 |
| | CPU navegador + compositor | 15,7 + 0,4 % | 20 + 11 % | 26,4 + 17,1 % |
| | GPU navegador + compositor | 0,9 + 0 % | 2 + 0,8 % | 2,9 + 11 % |
| Vídeo 1080p60 (media de 2) | Fotogramas perdidos | 0 | 0 | 0 |
| | CPU navegador + compositor | 8,1 + 0,1 % | 8,2 + 4,2 % | 14,4 + 7,9 % |
| | GPU navegador + compositor | 7,8 + 0 % | 9,1 + 0,2 % | 10,5 + 8,7 % |

- El cristal va un fotograma por detrás de la página (5,6 ms). Sin `MinUpdateInterval`, dos o tres.
- Con la página quieta, el cristal no dibuja nada. Pero si algo se mueve fuera de la cápsula, también se redibuja. En B está resuelto.
- El shader tarda entre 0,03 y 0,08 ms; el coste está en la captura y en el compositor.

## Comprobado en A

- Clic, rueda y arrastre llegan a la web; los clics en la cápsula, no.
- Doce arranques seguidos sin fallos, en menos de 1,1 s con una web local.
- Widevine y PlayReady responden, y una película Widevine de prueba avanza. La captura de pantalla sale negra: Windows protege ese vídeo, así que el cristal no puede refractarlo.
- uBlock Origin original (MV2) y NOVA Dark (MV3) se cargan.

## Sin comprobar en A

- GPU integrada, batería, Windows 10, varias pantallas, táctil y gestos de touchpad.
- La versión sencilla se ha visto forzándola; no se ha probado su activación automática.
- Netflix, Disney+ y parecidos.
- Que uBlock Origin bloquee lo mismo en WebView2 que en NOVA.

## Riesgos de A

- **uBlock Origin**: Microsoft prevé retirar las extensiones MV2 de Edge a finales de 2026. No se ha encontrado si afecta a WebView2. Alternativas: uBlock Origin Lite o un bloqueador propio.
- **Chrome Web Store**: WebView2 no instala desde la tienda; solo carpetas ya descomprimidas, y sin los botones de las extensiones. Habría que hacerlo a mano.
- **Privacidad**: el motor pasa a ser el de Microsoft. Se pierden los cambios de Helium, como el ruido contra la huella digital. No se ha medido qué envía WebView2.
- **Windows 10 y Windows 11 anterior a 24H2**: el cristal se quedaría en 60 fps.

## WebKit para Windows

Solo se ha consultado documentación; no se ha compilado. No compensa como base:

| | WebView2 | WebKit para Windows |
|---|---|---|
| Vídeo | 1080p60 sin pérdidas (medido) | Usa Media Foundation; en noviembre de 2025 faltaba activar WebRTC |
| DRM | Widevine y PlayReady (medido) | Sin información de que lo tenga |
| Seguridad | Se actualiza solo con Microsoft | Habría que compilar y publicar cada corrección. Sin información sobre su sandbox |
| Mantenimiento | Ninguno del motor | Muy alto, con pocos colaboradores |

Imágenes en `native/capturas`. Vídeo: «Big Buck Bunny», Blender Foundation, CC BY 3.0. Foto: Wikimedia Commons.

# NOVA nativo: progreso

Rama `nativo`, sin subir a GitHub. La versión publicada (0.1.5, sobre Helium) sigue intacta en `main`.

**Estado (25 de diciembre de 2026):** paso 1, prototipo, terminado. **A la espera de aprobación.** No se ha empezado nada de lo demás.

## Orden acordado

1. [x] Prototipo: web real y cápsula de cristal
2. [ ] Navegación y pestañas
3. [ ] Cristal en todos los controles
4. [ ] Barra lateral
5. [ ] Inicio y extras

En cada parte: compilar, probar, capturar, medir y corregir.

## Cómo se usa

- Compilar: `native\build.cmd` (Visual Studio Build Tools 2022, SDK 22621 y Node; descarga el SDK de WebView2 y comprueba su hash).
- Abrir: `native\out\nova-prototype.exe [web…]`. Opciones: `--glass=live|full|simple|off`, `--light`, `--suspend`, `--extension=carpeta`, `--extensions`, `--slow`, `--stats=archivo`, `--data=carpeta`.
- La cápsula se arrastra con el ratón.
- Medir: `node native/test/compare.mjs <pages1|pages10|motion|video> <nova|proto|suspend|off>`, de una en una.

## Cómo funciona el cristal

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

## Medidas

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
- Con la página quieta, el cristal no dibuja nada. Pero si algo se mueve fuera de la cápsula, también se redibuja: por mejorar.
- El shader tarda entre 0,03 y 0,08 ms; el coste está en la captura y en el compositor.

## Comprobado

- Clic, rueda y arrastre llegan a la web; los clics en la cápsula, no.
- Doce arranques seguidos sin fallos, en menos de 1,1 s con una web local.
- Widevine y PlayReady responden, y una película Widevine de prueba avanza. La captura de pantalla sale negra: Windows protege ese vídeo, así que el cristal no puede refractarlo.
- uBlock Origin original (MV2) y NOVA Dark (MV3) se cargan.

## Sin comprobar

- GPU integrada, batería, Windows 10, varias pantallas, táctil y gestos de touchpad.
- La versión sencilla se ha visto forzándola; no se ha probado su activación automática.
- Netflix, Disney+ y parecidos.
- Que uBlock Origin bloquee lo mismo en WebView2 que en NOVA.

## Riesgos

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

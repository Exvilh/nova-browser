# Estado del desarrollo

Actualizado el 25 de diciembre de 2026. Versión 0.1.5, Chromium 159.0.8154.112.

**Resumen:** NOVA para Windows funciona, se instala y supera sus pruebas. Usa el motor compilado por Helium, con algunos números de dibujo cambiados en `chrome.dll`; **NOVA no ha compilado Chromium**. No hay aplicación para Android. El código, el instalador y el canal de actualizaciones están en [GitHub](https://github.com/Exvilh/nova-browser). El servidor de sincronización no está desplegado.

## Fases

| Fase | Estado | Detalle |
|---|---|---|
| 1. Windows funcional | Hecha | Sobre los binarios de Helium 0.23.4.1. Falta compilar desde el código |
| 2. Liquid Glass y NOVA Studio | Hecha en las páginas de NOVA; en la ventana, imitada | La barra y las pestañas tienen forma de cápsula, muestran solo el sitio y toman los colores del fondo. No desenfocan lo que hay detrás: eso, centrar los títulos de las pestañas y agrupar los botones de la derecha en una cápsula exige compilar Chromium |
| 3. uBlock Origin y NOVA Dark | Hecha | uBlock Origin 1.78.2 original y NOVA Dark propio |
| 4. Privacidad y optimización | Hecha | Ver límites |
| Vídeo protegido (DRM) | Hecho | Widevine se instala desde Google si el usuario lo acepta, y se reproduce un vídeo de prueba con licencia. No se ha probado con Netflix, Disney+ ni servicios parecidos |
| 5. Extensiones | Hecha en Windows | Instalación desde Chrome Web Store probada. Actualización automática de extensiones, sin comprobar |
| 6. NOVA Sync | Código hecho y probado en local | Falta desplegar el servidor. Sin contraseñas |
| 7. Android | Solo análisis | Base elegida y pasos en [docs/ANDROID.md](docs/ANDROID.md) |
| 8. Actualizaciones | Canal publicado | GitHub Actions ha publicado la 0.1.3 y la 0.1.4 al pedírselo, y busca versiones nuevas cada seis horas. Todavía no ha publicado ninguna por su cuenta |

## Barra flotante

Es opcional desde la 0.1.5. La barra flotante (`extensions/nova/src/bar.ts`) se dibuja dentro de cada página, porque el cristal solo puede deformar lo que está en la misma página. El motor esconde su barra con su modo «zen».

- Vive en un árbol cerrado. Lo que se escribe va en un marco de la extensión (`field.html`), así que la página no recibe las teclas. Lo comprueba `tests/browser/bar.test.mjs`.
- Una página puede dibujar una barra parecida. La dirección de fiar es la de la barra del motor, que sale en el borde de arriba.
- No aparece en las páginas `chrome://`, la tienda de extensiones ni las páginas de error: allí queda la barra del motor.
- Puede tapar algo que el sitio tenga fijo en ese borde. Por eso va abajo si no se elige otra cosa.

## Pruebas

Ejecutadas en un solo equipo (Windows 11 Pro, i5-12400F, 32 GB, RTX 4060 Ti). No se ha probado en Windows 10.

Última ejecución completa: `npm run package`, 25 de diciembre de 2026, sin fallos. La prueba del instalador se omite en este equipo porque NOVA ya está instalado; se hace en GitHub Actions.

| Conjunto | Resultado | Qué comprueba |
|---|---|---|
| Unidades (Node) | 35 de 35 | Cifrado y servidor de sincronización, fusión de marcadores, temas, NOVA Dark, cambio de marca, formas del motor, herramienta de actualización |
| Lanzador (Rust) | 31 de 31 | API local, tema de la ventana, Widevine, perfiles, versiones y vuelta atrás, firmas, accesos directos |
| Interfaz | 11 de 11 | Página de inicio, Studio, temas, ventana privada, reinicio |
| Privacidad | 6 de 6 | Bloqueo de anuncios, NOVA Dark, permisos, suspensión de pestañas |
| Arranque | 4 de 4 | Abrir con un enlace o en privado; reinicio de Chromium; poner y quitar la barra de cristal |
| Vídeo protegido | 2 de 2 y 4 de 4 | Nada se descarga sin permiso; con él, se instala Widevine y avanza un vídeo con licencia, también con los archivos originales del motor (`tests/drm.test.mjs`, aparte) |
| Barra flotante | 5 de 5 | Se activa, navega, abre pestañas, no enseña a la página lo que se escribe y se puede quitar |
| Tienda | 2 de 2 | Carga de sitios reales; instalar una extensión de Chrome Web Store |
| Sincronización | 5 de 5 | Dos navegadores reales con el código del servidor en local |
| Actualización | 2 de 2 | Firma y hash alterados, instalación, vuelta atrás si el motor falla, actualización automática |
| Instalador | 1 de 1 | Instalar, usar, reparar y desinstalar |

Aparte, a mano:

- **Versión publicada**: el instalador de la [0.1.5](https://github.com/Exvilh/nova-browser/releases/tag/v0.1.5) se descarga sin cuenta y coincide con el que pasó las pruebas. Una 0.1.4 publicada encontró la 0.1.5 en GitHub, la descargó, comprobó su firma y arrancó con ella; la descarga e instalación tardaron 12 segundos.
- **Windows limpio**: todos los grupos de pruebas pasan en GitHub Actions ([ejecución 51695183203](https://github.com/Exvilh/nova-browser/actions/runs/51695183203)), incluidos el instalador y el vídeo protegido. Esas máquinas no tienen WebGL, así que allí no se comprueba que la ventana tome los colores del fondo.
- **Ordenador sin bibliotecas de Visual C++**: la 0.1.1 no arrancaba en ellos por falta de `VCRUNTIME140.dll`. En una máquina a la que se le quitan, la 0.1.1 se detiene y la 0.1.2 se instala, se usa y se desinstala. `tests/dependencies.test.mjs` impide empaquetar un programa que necesite algo que Windows no trae.
- **Fallo sin explicar**: la prueba que cambia el tamaño de un widget falló una vez en este equipo, con seis navegadores a la vez. No se repitió en doce intentos seguidos. La prueba guarda ahora más datos por si vuelve.
- **Actualización completa de la base**: en una copia del proyecto con Helium 0.23.3.1, `tools/update.mjs --apply` encontró la 0.23.4.1, la verificó, construyó, pasó todas las pruebas y firmó NOVA 0.1.1 en 202 segundos.
- **Cambio desde versiones anteriores**: perfiles creados con la 0.1.2 y la 0.1.4 publicadas se abren con la 0.1.5 y reciben la barra nueva.
- **Primer arranque tras actualizar**: lo hace todavía el lanzador de la versión anterior, y los cambios de la ventana llegan en el segundo. Comprobado de la 0.1.4 a la 0.1.5: la barra flotante sigue en el primero y desaparece en el segundo.
- **Actualizador de Helium**: con el DRM activado, el registro del motor dice que está desactivado («WinSparkle: updates disabled for unsupported installation»). No se ha capturado el tráfico de red para confirmarlo.
- Las listas de uBlock Origin apartadas vuelven cuando su servidor responde.
- Bibliotecas incluidas: 131 consultadas en osv.dev, ninguna con fallos conocidos (se actualizaron `zip` y `ed25519-dalek`, que los tenían).

## Rendimiento medido

Con `node tools/measure.mjs`, en el mismo equipo. Son datos de una sola máquina, sin comparación con otros navegadores.

| Medida | Resultado |
|---|---|
| Primer arranque con perfil nuevo | 8,2 s. Unos 6 s son la espera a la lista de AdGuard que hoy no responde |
| Arranques siguientes, hasta poder escribir | 0,66 s (mediana de 5) |
| Reposo, 30 s después de arrancar | 0,1 % de un núcleo; 391 MB de memoria privada en 10 procesos |
| Primeros 20 s tras arrancar | Hasta un 15 % de un núcleo, mientras cargan extensiones y listas |
| Imagen | 163 fotogramas por segundo; composición, dibujo, vídeo y WebGL por GPU |
| Red | HTTP/3 activo |

## Límites conocidos

**Aspecto**

- El tinte de la barra cambia la siguiente vez que se abre NOVA, no al momento.
- Si un motor nuevo cambia el código que rodea a esos números, NOVA se construye con las formas de Helium hasta que se adapte.

**Seguridad y privacidad**

- Google ya distribuye Chromium 159.0.8154.113 y Helium sigue en la 159.0.8154.112. NOVA depende de que Helium publique cada corrección.
- Sin certificado de firma de código: SmartScreen puede avisar, y el cambio de marca invalida la firma original de los ejecutables. Los servicios de vídeo que exigen un navegador verificado por Google pueden rechazar NOVA o limitar la calidad. Para ellos se pueden usar los archivos originales del motor (Privacidad); no se ha comprobado con esos servicios.
- No hay Google Safe Browsing.
- uBlock Origin tarda en torno a un segundo en estar listo al abrir el navegador. NOVA retiene las páginas del arranque, pero las pestañas restauradas de la sesión anterior pueden empezar a cargar antes.
- Las consultas del lanzador (tienda, actualizaciones) usan el DNS del sistema, no el cifrado.
- El cifrado de NOVA Sync no tiene auditoría externa.

**Funciones**

- Las contraseñas no se guardan ni se sincronizan: Helium desactiva ese gestor.
- Las páginas internas muestran `helium://` en la barra de direcciones.
- Las extensiones de terceros que cambian la pestaña nueva no sustituyen a la de NOVA.
- El historial de otros equipos se consulta aparte; no se mezcla con el local.
- Las listas regionales de uBlock Origin cuyo servidor no responde se apartan hasta que vuelve. Hoy ocurre con la lista española de AdGuard (`filters.adtidy.org`).
- El bloqueo de anuncios no actúa sobre la propia Chrome Web Store, porque Chromium no permite extensiones allí.

## Qué falta, por orden

1. Desplegar el servidor de NOVA Sync.
2. Compilar Chromium: requiere instalar Visual Studio 2026 y su SDK con permisos de administrador. Permite el desenfoque real en la barra, menús propios y `nova://`.
3. Certificado de firma de código (de pago).
4. Android: requiere una máquina Linux con más memoria y un teléfono ARM.
5. Probar en Windows 10 y en más equipos.

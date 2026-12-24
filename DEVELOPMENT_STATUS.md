# Estado del desarrollo

Actualizado el 24 de diciembre de 2026. Versión 0.1.4, Chromium 159.0.8154.112.

**Resumen:** NOVA para Windows funciona, se instala y supera sus pruebas. Usa el motor compilado por Helium; **NOVA no ha compilado Chromium**. No hay aplicación para Android. El código, el instalador y el canal de actualizaciones están en [GitHub](https://github.com/Exvilh/nova-browser). El servidor de sincronización no está desplegado.

## Fases

| Fase | Estado | Detalle |
|---|---|---|
| 1. Windows funcional | Hecha | Sobre los binarios de Helium 0.23.4.1. Falta compilar desde el código |
| 2. Liquid Glass y NOVA Studio | Hecha en la página de inicio y las páginas de NOVA | En la 0.1.3 la ventana tiene cristal y cápsulas propias. Los menús siguen siendo los del motor, y el desenfoque real de lo que hay detrás de la barra exige compilar Chromium |
| 3. uBlock Origin y NOVA Dark | Hecha | uBlock Origin 1.78.2 original y NOVA Dark propio |
| 4. Privacidad y optimización | Hecha | Ver límites |
| 5. Extensiones | Hecha en Windows | Instalación desde Chrome Web Store probada. Actualización automática de extensiones, sin comprobar |
| 6. NOVA Sync | Código hecho y probado en local | Falta desplegar el servidor. Sin contraseñas |
| 7. Android | Solo análisis | Base elegida y pasos en [docs/ANDROID.md](docs/ANDROID.md) |
| 8. Actualizaciones | Canal publicado | La publicación automática en GitHub no se ha probado: necesita el secreto `NOVA_UPDATE_KEY` |

## 0.1.4

La barra flotante (`extensions/nova/src/bar.ts`) se dibuja dentro de cada página, porque el cristal solo puede deformar lo que está en la misma página. El motor esconde su barra con su modo «zen».

- Vive en un árbol cerrado. Lo que se escribe va en un marco de la extensión (`field.html`), así que la página no recibe las teclas. Lo comprueba `tests/browser/bar.test.mjs`.
- Una página puede dibujar una barra parecida. La dirección de fiar es la de la barra del motor, que sale en el borde de arriba.
- No aparece en las páginas `chrome://`, la tienda de extensiones ni las páginas de error: allí queda la barra del motor.
- Puede tapar algo que el sitio tenga fijo en ese borde. Por eso va abajo si no se elige otra cosa.

## 0.1.3

Probada en Windows con GitHub Actions, en máquinas virtuales sin tarjeta gráfica. No se ha probado en un equipo físico.

| Comprobado | Resultado |
|---|---|
| Unidades, lanzador, interfaz, privacidad, arranque, sincronización, tienda, actualización e instalador | Pasan |
| Cápsulas en la barra y las pestañas | Vistas en capturas de Windows, en claro; el modo oscuro solo se ha visto en Linux |
| Vídeo protegido (`tests/drm.test.mjs`) | Una película cifrada pública se reproduce con el aspecto de NOVA y con los archivos originales del motor |
| Archivos originales | Idénticos a los que publica Helium, con sus firmas de Widevine válidas |

Límites:

- La primera vez, tras aceptar Widevine, hay que recargar la página.
- No se han probado servicios de pago como Netflix o Disney+, que necesitan una cuenta.

## Pruebas

Las cifras siguientes son de la 0.1.2.

Ejecutadas en un solo equipo (Windows 11 Pro, i5-12400F, 32 GB, RTX 4060 Ti). No se ha probado en Windows 10.

Última ejecución completa: `npm run package`, 23 de diciembre de 2026, sin fallos.

| Conjunto | Resultado | Qué comprueba |
|---|---|---|
| Unidades (Node) | 33 de 33 | Cifrado y servidor de sincronización, fusión de marcadores, temas, NOVA Dark, cambio de marca, herramienta de actualización |
| Lanzador (Rust) | 19 de 19 | API local, perfiles, versiones y vuelta atrás, firmas, accesos directos |
| Interfaz | 11 de 11 | Página de inicio, Studio, temas, ventana privada, reinicio |
| Privacidad | 6 de 6 | Bloqueo de anuncios, NOVA Dark, permisos, suspensión de pestañas |
| Arranque | 2 de 2 | Abrir con un enlace; reinicio de Chromium |
| Tienda | 2 de 2 | Carga de sitios reales; instalar una extensión de Chrome Web Store |
| Sincronización | 5 de 5 | Dos navegadores reales con el código del servidor en local |
| Actualización | 2 de 2 | Firma y hash alterados, instalación, vuelta atrás si el motor falla, actualización automática |
| Instalador | 1 de 1 | Instalar, usar, reparar y desinstalar |

Aparte, a mano:

- **Versión publicada**: la [0.1.2](https://github.com/Exvilh/nova-browser/releases/tag/v0.1.2) se descarga sin cuenta y coincide con la que pasó las pruebas. Una copia marcada como 0.0.9 la encontró en GitHub, la descargó, comprobó su firma y arrancó con ella; la descarga e instalación tardaron 11 segundos.
- **Windows limpio**: los seis grupos de pruebas pasan en GitHub Actions ([ejecución 51604198191](https://github.com/Exvilh/nova-browser/actions/runs/51604198191)) con el código publicado.
- **Ordenador sin bibliotecas de Visual C++**: la 0.1.1 no arrancaba en ellos por falta de `VCRUNTIME140.dll`. En una máquina a la que se le quitan, la 0.1.1 se detiene y la 0.1.2 se instala, se usa y se desinstala. `tests/dependencies.test.mjs` impide empaquetar un programa que necesite algo que Windows no trae.
- **Fallo sin explicar**: la prueba que cambia el tamaño de un widget falló una vez en este equipo, con seis navegadores a la vez. No se repitió en doce intentos seguidos. La prueba guarda ahora más datos por si vuelve.
- **Actualización completa de la base**: en una copia del proyecto con Helium 0.23.3.1, `tools/update.mjs --apply` encontró la 0.23.4.1, la verificó, construyó, pasó todas las pruebas y firmó NOVA 0.1.1 en 202 segundos.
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

**Seguridad y privacidad**

- Google ya distribuye Chromium 159.0.8154.113 y Helium sigue en la 159.0.8154.112. NOVA depende de que Helium publique cada corrección.
- Mientras no se active la publicación automática en GitHub, cada versión nueva hay que publicarla a mano con `node tools/update.mjs --apply`.
- Sin certificado de firma de código: SmartScreen puede avisar, y el cambio de marca invalida la firma original de los ejecutables. Los servicios de vídeo que exigen Widevine verificado pueden rechazar NOVA; la 0.1.3 permite usar los archivos originales, sin comprobar aún con esos servicios.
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

1. Activar la publicación automática en GitHub: sin ella, las correcciones de seguridad dependen de publicarlas a mano.
2. Desplegar el servidor de NOVA Sync.
3. Compilar Chromium: requiere instalar Visual Studio 2026 y su SDK con permisos de administrador. Permite el desenfoque real en la barra, menús propios y `nova://`.
4. Certificado de firma de código (de pago).
5. Android: requiere una máquina Linux con más memoria y un teléfono ARM.
6. Probar en Windows 10 y en más equipos.

# Avisos y licencias

NOVA Browser se distribuye bajo la licencia GPL-3.0 (archivo `LICENSE`), sin garantía.

NOVA incluye y modifica trabajo de otros proyectos:

| Proyecto | Autores | Licencia | Uso en NOVA |
|---|---|---|---|
| [Chromium](https://www.chromium.org/) | The Chromium Authors | BSD-3-Clause y otras | Motor |
| [Helium](https://github.com/imputnet/helium) y [helium-windows](https://github.com/imputnet/helium-windows) | The Helium Authors (imput) | GPL-3.0 | Compilación del motor para Windows |
| [ungoogled-chromium](https://github.com/ungoogled-software/ungoogled-chromium) | The ungoogled-chromium Authors | BSD-3-Clause | Parches incluidos en Helium |
| [uBlock Origin](https://github.com/gorhill/uBlock) | Raymond Hill y colaboradores | GPL-3.0 | Extensión incluida |
| [Preact](https://preactjs.com/) | Jason Miller y colaboradores | MIT | Interfaz |

La lista completa de componentes de Chromium está en `chrome://credits`.

## Cambios respecto a Helium

NOVA parte de los binarios publicados por Helium (versión y hash en `engine.lock.json`) y cambia:

- El nombre y los iconos en los paquetes de recursos y en los ejecutables. Por eso estos dejan de llevar la firma digital de imput.
- Números de dibujo de `chrome.dll`: el radio de las esquinas de la barra de direcciones, las pestañas y los botones pasa de 8 a 16, y el ancho máximo de las pestañas, a 4000 (`tools/look.mjs`). El archivo cambiado no lleva la firma digital de imput ni la de Widevine. Los originales de `chrome.exe` y sus firmas viajan en `engine/look`, con lo necesario para rehacer `chrome.dll` tal como se publicó.
- Se retira el actualizador de Helium.
- La configuración inicial del perfil: NOVA no usa los servidores de Helium.
- Se añaden las extensiones NOVA y NOVA Dark y el uBlock Origin original.

Los cambios los hacen los programas de `tools/`, así que se pueden revisar y repetir. El código
fuente de la base está en las etiquetas `0.23.4` de `imputnet/helium` y `0.23.4.1` de `imputnet/helium-windows`.

## Widevine

NOVA no incluye ni redistribuye Widevine. Es un componente cerrado de Google, con sus propias condiciones. Si el usuario
lo acepta cuando un sitio lo pide, el motor lo descarga de los servidores de Google y comprueba su firma.

## Cambios respecto a uBlock Origin

Solo se añade una clave pública a `manifest.json` para que su identificador sea estable.

## Widevine

NOVA no incluye ni redistribuye Widevine, que es software cerrado de Google. Si el usuario lo acepta, el motor lo descarga de Google.

NOVA es independiente. No tiene relación con Google, Apple, imput ni Raymond Hill, y ninguno de ellos lo respalda.

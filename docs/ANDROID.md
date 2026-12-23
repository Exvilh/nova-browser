# NOVA para Android

**Aún no hay aplicación.** Este documento recoge la base elegida, el motivo y los pasos.

## Base

[Bare Browser](https://github.com/BareBrowser/bare-browser) 2.2.0, licencia BSD-3-Clause:

- la misma versión de Chromium que NOVA para Windows (159.0.8154.112);
- compila la variante de escritorio de Chromium para Android (`is_desktop_android`), que admite extensiones de escritorio, y trae uBlock Origin completo;
- Android 10 o posterior, en ARM de 64 y 32 bits. No hay versión para x86.

**No todas las extensiones de escritorio funcionan en Android.** Fallan las que dependen de programas del equipo o de partes de la interfaz que no existen en el móvil, y muchas no están pensadas para pantallas pequeñas.

## Por qué no está compilado

La [guía de Bare](https://github.com/BareBrowser/bare-browser/blob/main/docs/build-from-source.md) pide un contenedor de Linux x86-64 con **32 GB de memoria solo para él** (con 16 GB la compilación se interrumpe), unos 100 GB libres y horas de trabajo. El equipo donde se desarrolla NOVA tiene 32 GB en total y no tiene Docker ni WSL, y para probar hace falta un teléfono ARM. Hay que usar otra máquina o un servidor alquilado.

## Pasos previstos

1. Compilar Bare 2.2.0 sin cambios y comprobarlo con su herramienta de reproducibilidad.
2. Cambiar identificador, nombre e iconos (`chrome_public_manifest_package`, textos y recursos) y firmar con una clave propia. No se puede publicar con el nombre de Bare.
3. Incluir NOVA y NOVA Dark igual que Bare incluye uBlock Origin.
4. Llevar a la aplicación lo que en Windows hace `nova.exe`: DNS cifrado, solo HTTPS y actualizaciones. En Android, la clave de la sesión se guardaría con Android Keystore.
5. Adaptar la página de inicio y Studio a pantallas táctiles estrechas.
6. Probar en teléfonos reales.

## Mientras tanto

Bare permite cargar extensiones. `npm run package` genera `nova-dark-<versión>.zip`, que no depende de `nova.exe` y se puede cargar descomprimido. **No se ha probado en Android.** La extensión NOVA sí depende de `nova.exe` para varias funciones y no se ofrece suelta.

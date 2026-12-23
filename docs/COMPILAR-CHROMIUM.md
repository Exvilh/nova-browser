# Compilar Chromium desde el código

**No se ha hecho todavía en este proyecto.** NOVA usa hoy los binarios oficiales de Helium. Compilar el motor permite:

- cambiar la interfaz nativa: barra flotante, vidrio en las pestañas y menús, direcciones `nova://` en lugar de `helium://`;
- corregir un fallo de Chromium sin esperar a Helium;
- firmar los ejecutables con un certificado propio.

## Requisitos

Según [helium-windows](https://github.com/imputnet/helium-windows) 0.23.4.1:

- Windows 11 22H2 o posterior, permisos de administrador, modo de desarrollador y rutas largas activadas;
- Visual Studio 2026 (18.x) con C++, ATL, MFC y el SDK de Windows 11 28000;
- Git, Python 3.14 y 7-Zip;
- espacio y tiempo: el código y los objetos ocupan muchas decenas de GB y una compilación completa dura horas en un equipo de escritorio.

Instalar Visual Studio supone aceptar la licencia de Microsoft, así que debe hacerlo o autorizarlo la persona dueña del equipo.

## Pasos

Desde la copia de helium-windows en la etiqueta `0.23.4.1`, con sus submódulos:

```powershell
python build.py
```
```powershell
python package.py
```

El ZIP que queda en `build` sustituye al oficial: ponlo en `third_party\downloads`, actualiza `asset`, `folder` y `sha256` en `engine.lock.json`, quita `signer` si no lo firmas y ejecuta `npm run engine` y `npm run build`.

Los parches propios de NOVA irían en `patches/`, después de los de Helium. Aún no hay ninguno.

# NOVA Browser

Navegador para Windows 10 y 11 basado en Chromium: privado, muy personalizable, sin anuncios, sin telemetría propia y gratuito.

![Página de inicio de NOVA](docs/img/inicio.png)

Estado: primera versión funcional para Windows (0.1.5). Android todavía no está compilado. Lo que funciona, lo que se ha probado y lo que falta está en [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md).

## Qué incluye

- **Ventana inspirada en Safari**: dirección en cápsula que muestra solo el sitio, pestañas a todo lo ancho y cristal con los colores de tu fondo.
- **NOVA Studio**: mueve, redimensiona y ajusta fondo, vidrio, texto y widgets de la página de inicio viendo el resultado al momento. Exporta e importa temas.
- **uBlock Origin** original (Manifest V2) y **NOVA Dark**, un modo oscuro propio que se calcula en tu equipo.
- **Security Center**: versiones, protecciones, extensiones, actualizaciones y sincronización.
- **Privacidad**: solo HTTPS, DNS cifrado, cookies de terceros bloqueadas, ruido contra la huella digital y permisos por sitio.
- **Rendimiento**: suspensión de pestañas inactivas y gestión de memoria.
- **Extensiones** de Chrome Web Store.
- **Barra flotante de cristal**, si la prefieres: pestañas y dirección en una fila sobre la página.
- **Contenido protegido (DRM)** con Widevine, que se descarga de Google solo si aceptas.
- **NOVA Sync**: temas, fondos, widgets, ajustes, marcadores, pestañas e historial, cifrados de extremo a extremo en un servidor tuyo.
- **Actualizaciones firmadas** con vuelta atrás automática.

## Instalar

1. Descarga `NOVA-Setup` de la [última versión](https://github.com/Exvilh/nova-browser/releases/latest) y ejecútalo. Se instala para tu usuario, sin permisos de administrador, en `%LOCALAPPDATA%\Programs\NOVA`.
2. El instalador no tiene certificado de firma de código, así que Windows SmartScreen puede avisar. Puedes comparar su hash con `SHA256SUMS.txt`.
3. Para usarlo por defecto: Configuración de Windows › Aplicaciones › Aplicaciones predeterminadas › NOVA Browser.

NOVA busca actualizaciones al poco de abrirse y cada seis horas, y las aplica en el siguiente arranque.

Se desinstala desde Configuración › Aplicaciones. Pregunta aparte si quieres borrar también tu perfil.

Opciones: `NOVA-Setup.exe --silent --dir="D:\NOVA"` y `nova.exe --uninstall --silent`. Con un archivo `portable.flag` junto a `nova.exe`, el perfil se guarda en la carpeta `data` de al lado.

## Compilar

Hace falta Windows x64, [Node.js](https://nodejs.org/) 26, [Rust](https://rustup.rs/) y las herramientas de C++ de Visual Studio Build Tools (las usa Rust para enlazar).

```powershell
npm ci
```
```powershell
npm run engine
```
```powershell
npm run build
```

`npm run engine` descarga el motor y uBlock Origin y comprueba sus hashes. El resultado queda en `dist\NOVA`; ejecútalo con `dist\NOVA\nova.exe`.

> NOVA **no compila Chromium** en este proceso: usa los binarios oficiales de [Helium](https://github.com/imputnet/helium-windows) y les cambia la marca y algunos números de dibujo. Para compilar el motor desde el código, consulta [docs/COMPILAR-CHROMIUM.md](docs/COMPILAR-CHROMIUM.md).

## Probar y empaquetar

| Orden | Qué hace |
|---|---|
| `npm run typecheck` | Tipos de TypeScript |
| `npm test` | Cifrado, sincronización, marcadores, modo oscuro, temas, actualización |
| `npm run test:browser` | Abre el navegador real: interfaz, privacidad, tienda, vídeo protegido, sincronización entre dos equipos, reinicios, actualización y vuelta atrás. Necesita Internet |
| `npm run test:installer` | Instala, usa y desinstala. Se omite si NOVA ya está instalado |
| `npm run package` | Pasa todas las pruebas y solo entonces crea la versión en `dist\release`. Si hay canal configurado, la firma |
| `npm run update:check` | Busca versiones nuevas del motor y de uBlock Origin y fallos conocidos en las bibliotecas |

Las pruebas del lanzador se ejecutan con `cargo test --release` en `apps\launcher`.

## Publicar tu propio canal de actualizaciones

1. Ejecuta `node tools/keys.mjs` si no existe la carpeta `.secrets`. **Guarda una copia segura de `.secrets`**: sin esa clave no podrás publicar actualizaciones para las instalaciones existentes. Nunca la subas al repositorio.
2. En `nova.config.json`, pon la dirección del código en `sources` y la del canal en `updateFeed`. Con GitHub Releases: `https://github.com/USUARIO/REPO/releases/latest/download/stable.json`.
3. Crea en GitHub el secreto `NOVA_UPDATE_KEY` con el contenido de `.secrets\update-ed25519.pem`.
4. [release.yml](.github/workflows/release.yml) busca versiones cada seis horas y publica solo si todo pasa.

## Más documentación

- [Arquitectura y decisiones](docs/ARQUITECTURA.md)
- [Sincronización: cifrado y servidor](docs/SINCRONIZACION.md)
- [Android](docs/ANDROID.md)
- [Compilar Chromium](docs/COMPILAR-CHROMIUM.md)
- [Cambios](docs/CHANGELOG.md)

## Licencia

GPL-3.0. Los proyectos en los que se apoya y los cambios hechos sobre ellos están en [NOTICE.md](NOTICE.md). NOVA no tiene relación con Google, Apple, imput ni uBlock Origin.

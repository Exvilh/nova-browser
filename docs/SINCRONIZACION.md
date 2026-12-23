# NOVA Sync

## Qué se sincroniza

| Dato | Cómo |
|---|---|
| Temas, fondos, iconos, widgets y ajustes de NOVA | Apariencia y ajustes van por separado; en cada parte gana el cambio más reciente |
| Marcadores | Fusión a tres bandas: los cambios de dos equipos se conservan, y una edición gana a un borrado |
| Pestañas abiertas e historial (30 días, hasta 3000 páginas) | Cada equipo publica lo suyo y los demás lo consultan. No se mezcla con el historial local, porque Chromium no deja añadir visitas con su fecha |

No se incluyen las ventanas privadas. Marcadores, pestañas e historial se pueden desactivar por separado en cada equipo.

**No se sincronizan contraseñas**: Helium desactiva el gestor de contraseñas de Chromium. Usa la extensión de un gestor independiente.

## Cifrado

- Contraseña → PBKDF2-SHA-256 (600 000 iteraciones) → HKDF → dos secretos distintos: uno para entrar y otro para envolver la clave.
- La clave de la cuenta es aleatoria. El servidor la guarda cifrada con el segundo secreto, que nunca sale del equipo.
- Cada objeto se cifra con AES-256-GCM, y su identificador va autenticado: el servidor no puede cambiar uno por otro.
- En el equipo, la sesión se guarda cifrada con una clave protegida por Windows (DPAPI).

El servidor ve: un hash del nombre de usuario, la dirección IP de cada conexión, el número de objetos, su identificador interno, su tamaño y cuándo cambian. **No puede recuperar una contraseña olvidada**, y sin ella los datos no se pueden leer.

Es un diseño propio sobre primitivas estándar (WebCrypto). Tiene pruebas, pero no ha pasado una auditoría externa.

## Desplegar el servidor

Necesitas una cuenta de Cloudflare. El plan gratuito tiene [límites](https://developers.cloudflare.com/d1/platform/limits/); cada cuenta de NOVA puede ocupar 100 MB, valor que se cambia en `QUOTA_BYTES`.

Desde `cloud\sync-worker`:

```powershell
npx wrangler login
```
```powershell
npx wrangler d1 create nova-sync
```

Copia el `database_id` que muestra en `wrangler.toml` y continúa:

```powershell
npx wrangler d1 execute nova-sync --remote --file schema.sql
```
```powershell
npx wrangler secret put PEPPER
```
```powershell
npx wrangler secret put INVITE_CODE
```
```powershell
npx wrangler deploy
```

`PEPPER` es un texto largo al azar que no debe cambiar después. `INVITE_CODE` es el código que pedirá el registro; ponlo, o cualquiera podrá crear cuentas en tu servidor.

En NOVA: Sincronización › Crear una cuenta, con la dirección `nova-sync.<tu-cuenta>.workers.dev`.

El código del servidor se prueba en local con la misma base de datos (SQLite). **Todavía no se ha desplegado en Cloudflare.**

# Aegis

**Español** · [English](README.en.md)

Aegis es el servidor backend centralizado de [Zenith](https://github.com/Ubiufboeuf/zenith) y [Nova](https://github.com/Ubiufboeuf/nova). Expone una API REST modular y desacoplada que centraliza la lógica de negocio, la validación y la persistencia de datos.

El proyecto se encuentra en desarrollo activo.

## Funcionalidades

- Consulta, creación y búsqueda de productos por códigos y filtros.
- Registro y consulta de ventas con soporte multidivisa, impuestos, descuentos y pagos mixtos.
- Registro transaccional de ventas, detalles, pagos y movimientos de inventario.
- Idempotencia en el registro de ventas para evitar duplicados durante los reintentos.
- Validación de datos y reglas de negocio en el servidor.
- Indicadores comerciales para el panel principal.

## Stack tecnológico

- **Runtime:** Bun
- **Framework:** Express.js
- **Lenguaje:** TypeScript
- **Base de datos:** libSQL (Turso)
- **Validación:** Zod

## Arquitectura

Aegis organiza la API en rutas, controladores, servicios y esquemas de validación. Esto permite que los clientes evolucionen de forma independiente sin duplicar la lógica de negocio.

| Aplicación | Responsabilidad |
| --- | --- |
| [Zenith](https://github.com/Ubiufboeuf/zenith) | Gestión comercial, punto de venta e inventario. |
| [Nova](https://github.com/Ubiufboeuf/nova) | Plataforma de comercio electrónico. |
| Aegis | API, reglas de negocio y persistencia compartida. |

## Desarrollo local

### 1. Clonar e instalar dependencias

Requiere Bun.

```sh
git clone --depth 1 https://github.com/Ubiufboeuf/aegis
cd aegis
bun install
```

### 2. Configurar el entorno

Crea un archivo `.env` en la raíz del proyecto:

```dotenv
PORT=8080
DB=local
LOCAL_DATABASE_URL=file:zenith.db

ENV_ORIGINS=http://localhost:5173

TURSO_DATABASE_URL=
TURSO_AUTH_TOKEN=
```

Con `DB=local`, Aegis utiliza un archivo de base de datos local. Antes de iniciar el servidor, carga el esquema SQL vigente en `zenith.db`; Aegis no lo inicializa automáticamente. El esquema se mantiene por separado del repositorio.

Para utilizar Turso, establece `DB=prod` y completa `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN`.

`ENV_ORIGINS` admite varios orígenes separados por espacios.

### 3. Iniciar el servidor

```sh
bun run dev
```

La API estará disponible en `http://localhost:8080` con los módulos `/products`, `/sales` y `/dashboard`.

### 4. Pruebas

Para ejecutar las pruebas de registro de ventas, configura una base de datos local de pruebas con el esquema y productos de prueba:

```sh
bun test tests/sales
```

Estas pruebas modifican datos. No deben ejecutarse sobre una base de datos de producción.

## Despliegue

Aegis se despliega en Railway y utiliza Turso para la persistencia en producción. El comando de inicio es:

```sh
bun run start
```

## Licencia

Este proyecto está bajo la licencia [MIT](https://github.com/Ubiufboeuf/aegis/blob/main/LICENSE.md).

### Zenith Sync

Ejecutá `bun run sync:migrate` con las variables de conexión habituales antes de activar la sincronización. La migración crea un registro incremental de productos y ventas mediante triggers transaccionales. Las rutas de lectura son `GET /sync/v1/products` y `GET /sync/v1/sales`. Después de restaurar una BD, ejecutá `bun run sync:migrate -- --reset` para cambiar la generación y reconstruir las referencias. Consultá la documentación de Zenith Sync.

La sincronización en tiempo real utiliza el namespace Socket.IO `/sync-v1`. Después de confirmar una escritura, Aegis agrupa los avisos y publica las revisiones por recurso. Un chequeo compartido cada 30 segundos cubre escrituras de otras instancias si hay suscriptores. Si ya aplicaste la migración de Sync, no necesitas repetirla para estas notificaciones.

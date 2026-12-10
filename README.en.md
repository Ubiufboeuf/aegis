# Aegis

[Español](README.md) · **English**

Aegis is the centralized backend for [Zenith](https://github.com/Ubiufboeuf/zenith) and [Nova](https://github.com/Ubiufboeuf/nova). It exposes a modular, decoupled REST API that centralizes business logic, validation and data persistence.

The project is under active development.

## Features

- Product browsing, creation and search by codes and filters.
- Sales registration and history with support for multiple currencies, taxes, discounts and mixed payments.
- Transactional recording of sales, line items, payments and inventory movements.
- Idempotent sales registration to prevent duplicates during retries.
- Server-side data validation and business rules.
- Business indicators for the main dashboard.

## Technology stack

- **Runtime:** Bun
- **Framework:** Express.js
- **Language:** TypeScript
- **Database:** libSQL (Turso)
- **Validation:** Zod

## Architecture

Aegis organizes its API into routes, controllers, services and validation schemas. This allows client applications to evolve independently without duplicating business logic.

| Application | Responsibility |
| --- | --- |
| [Zenith](https://github.com/Ubiufboeuf/zenith) | Business management, point of sale and inventory. |
| [Nova](https://github.com/Ubiufboeuf/nova) | E-commerce platform. |
| Aegis | API, business rules and shared persistence. |

## Local development

### 1. Clone and install dependencies

Requires Bun.

```sh
git clone --depth 1 https://github.com/Ubiufboeuf/aegis
cd aegis
bun install
```

### 2. Configure the environment

Create an `.env` file in the project root:

```dotenv
PORT=8080
DB=local
LOCAL_DATABASE_URL=file:zenith.db

ENV_ORIGINS=http://localhost:5173

TURSO_DATABASE_URL=
TURSO_AUTH_TOKEN=
```

With `DB=local`, Aegis uses a local database file. Before starting the server, load the current SQL schema into `zenith.db`; Aegis does not initialize it automatically. The schema is maintained separately from the repository.

To use Turso, set `DB=prod` and provide `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.

`ENV_ORIGINS` accepts multiple origins separated by spaces.

### 3. Start the server

```sh
bun run dev
```

The API will be available at `http://localhost:8080` with the `/products`, `/sales` and `/dashboard` modules.

### 4. Tests

To run the sales registration tests, configure a local test database containing the schema and test products:

```sh
bun test tests/sales
```

These tests modify data. Do not run them against a production database.

## Deployment

Aegis is deployed on Railway and uses Turso for production data persistence. The start command is:

```sh
bun run start
```

## License

This project is licensed under the [MIT License](https://github.com/Ubiufboeuf/aegis/blob/main/LICENSE.md).

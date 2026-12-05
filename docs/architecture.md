# Arquitectura de `open-banking-cl`

## Visión general

`open-banking-cl` sigue una arquitectura modular por plugins donde cada banco implementa la interfaz `BankScraper` definida en `src/types.ts` y se registra en `src/index.ts`.

```text
CLI / Library caller
        │
        ▼
  src/index.ts (registry)
        │
        ▼
  src/banks/<bank>.ts
        │
        ├── src/infrastructure/scraper-runner.ts  (ciclo de vida: validar, abrir browser, logout, cerrar)
        ├── src/infrastructure/browser.ts         (configuración de Chrome/Chromium)
        ├── src/intercept.ts                      (captura de respuestas JSON fetch/XHR)
        ├── src/actions/*                         (login, 2FA, navegación, paginación, extracción)
        └── src/utils.ts                          (montos chilenos, fechas, deduplicación, RUT)
```

## Contrato de salida (`ScrapeResult` v3 estandarizado)

- `accounts`: array de cuentas bancarias (`AccountBalance`), cada una con `label`, `balance` y sus propios `movements` (`source: "account"`, con `balance` por movimiento).
- `creditCards`: array de tarjetas de crédito (`CreditCardBalance`), cada una con `label`, cupos (`national`, `international`), ciclo de facturación y sus propios `movements` (`source: "credit_card_unbilled" | "credit_card_billed"`).
- **Estandarización automática (`standardizeScrapeResult` en `src/utils.ts`):**
  - `date` siempre en formato `dd-mm-yyyy`.
  - En `creditCards[].movements` se omiten `balance: 0` y `card` (ya presente en `creditCards[].label`; el CLI reinyecta `card` al usar `--movements`).
  - `installments` y `totalAmount` solo se incluyen cuando es una compra en más de 1 cuota (se omiten `"01/01"` y `totalAmount === |amount|`).
- `movements` y `balance` en la raíz están `@deprecated` y solo se mantienen por compatibilidad temporal.

## Estrategia de extracción preferida

1. **Intercepción de APIs JSON internas (preferida):** El navegador maneja login, WAF/cookies e iframes, mientras `createInterceptor` (o listeners nativos de respuesta) captura el JSON estructurado que consume el frontend del banco. Es mucho más estable que parsear HTML y permite escribir parsers puros testeables con Vitest.
2. **Scraping de DOM / Descarga de cartolas (fallback):** Usado cuando el portal renderiza tablas server-side o exporta Excel/CSV (`src/infrastructure/downloader.ts`).

## Nota sobre motores de navegador

Actualmente la mayoría de los bancos usa `puppeteer-core` vía `runScraper`, mientras `falabella` usa `playwright-core`. A mediano plazo el objetivo es converger hacia una sola capa de navegador unificada y habilitar el sandbox de Chrome por defecto fuera de contenedores sin privilegios.

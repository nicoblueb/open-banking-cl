# open-banking-cl — Agent Guidelines & Guardrails

> Fuente única de verdad para agentes de IA y desarrolladores que trabajen en este repositorio.
> Basado en [kaihv/open-banking-chile](https://github.com/kaihv/open-banking-chile) (MIT).

## Qué hace este proyecto

Framework local en TypeScript para extraer cuentas, tarjetas de crédito, cupos y movimientos de bancos chilenos como JSON (`ScrapeResult`), usando automatización de navegador (`puppeteer-core` / `playwright-core`) e intercepción de respuestas JSON.

## Comandos clave

```bash
npm run typecheck   # tsc --noEmit
npm run check       # biome check src (lint + format + imports)
npm run check:fix   # biome check --write src
npm run build       # tsup -> dist/
npm test            # vitest run (tests unitarios con fixtures)
```

Ejecución local de un scraper (requiere `.env` con credenciales):

```bash
source .env && node dist/cli.js --bank santander --pretty
source .env && node dist/cli.js --bank santander --screenshots --headful
```

## Estructura del código

```text
src/
├── types.ts                  # Contratos: BankScraper, ScrapeResult, AccountBalance, CreditCardBalance, BankMovement
├── index.ts                  # Registro de bancos (getBank, listBanks)
├── cli.ts                    # CLI (--bank, --list, --movements, --screenshots, --headful, --pretty)
├── utils.ts                  # Utilidades compartidas (parseChileanAmount, normalizeDate, deduplicateMovements, findChrome)
├── intercept.ts              # Intercepción de respuestas fetch/XHR
├── infrastructure/
│   ├── browser.ts            # Arranque de Chrome/Chromium y sesión
│   ├── scraper-runner.ts     # Ciclo de vida (validación, launch, scrapeFn, logout, close)
│   └── downloader.ts         # Descarga de cartolas (XLSX/CSV/PDF)
├── actions/                  # Bloques reutilizables (login, navigation, extraction, balance, credit-card, pagination, two-factor)
└── banks/                    # Un archivo por banco implementando BankScraper (+ *.test.ts)
```

## Guardrails de seguridad (OBLIGATORIO)

1. **Nunca exponer credenciales ni datos personales reales:**
   - Jamás hardcodear RUTs, contraseñas, números de cuenta, tarjetas, nombres de titulares ni saldos reales en código, tests, commits, logs o issues.
   - Nunca leer ni incluir `.env`, `debug/`, `screenshots/` o cartolas descargadas en commits ni en ejemplos de documentación.
   - Si agregas fixtures para tests, **anonimiza** todos los identificadores, montos sensibles, descripciones personales y últimos 4 dígitos.
2. **Todo local, cero telemetría externa:**
   - El scraper solo debe comunicarse con el portal oficial del banco seleccionado.
   - Nunca enviar credenciales ni datos bancarios a servidores externos.
3. **No deshabilitar validaciones ni hooks:**
   - No usar `--no-verify` para saltarse `.husky/pre-commit`.
   - No ejecutar scrapers contra cuentas reales desde CI (GitHub Actions solo corre tests unitarios).

## Workflow obligatorio para desarrollar o corregir scrapers

Cuando modifiques o extiendas un banco (ej. Santander, Falabella, BChile, BCI):

1. **Reproducir hasta el punto objetivo** — Ejecuta el scraper con `--screenshots` (y `--headful` si es necesario) para llegar a la vista que falla o quieres extender.
2. **Capturar evidencia** — Inspecciona el HTML guardado en `debug/*.html` o los payloads JSON interceptados.
3. **Analizar primero, programar después** — Nunca adivines selectores, etiquetas de menú ni estructuras JSON sin haber verificado la captura real.
4. **Priorizar intercepción de API sobre scraping de DOM** — Si el portal consume APIs JSON internas, prefiere interceptarlas y escribir funciones puras de parseo (fáciles de testear en `*.test.ts`).
5. **Agregar tests unitarios** — Cada fix o nueva funcionalidad de parseo/normalización debe llevar un test en `src/banks/<banco>.test.ts` o `src/*.test.ts` usando fixtures anonimizados.
6. **Verificar antes de dar por terminado:**
   ```bash
   npm run typecheck && npm run check && npm run build && npm test
   ```

## Reglas de calidad y arquitectura

- **Contratos v3 (no romper compatibilidad):** Los movimientos viven dentro de `accounts[i].movements` y `creditCards[i].movements`. No romper ni renombrar campos existentes de `ScrapeResult` sin versionado explícito.
- **Funciones puras para parsers:** Separa la lógica de transformación/parseo del código de Puppeteer/Playwright para poder testearla en Vitest sin abrir Chrome.
- **Formato y lint:** Todo archivo tocado debe pasar `biome check` y `tsc --noEmit` sin errores.
- **Comentarios en código:**
  - Usar JSDoc en interfaces y funciones exportadas.
  - Los comentarios inline deben explicar el **por qué** (ej. peculiaridades del portal bancario, WAF o iframes), no repetir lo obvio del código.
  - No dejar código comentado muerto ni datos reales en comentarios.
- **Commits atómicos y Conventional Commits:**
  - Un cambio lógico por commit (no mezclar formateo/refactors con bugfixes o features). Cada commit debe compilar y pasar tests.
  - Primera línea en formato `<tipo>(<alcance opcional>): <descripción>` de máximo **72 caracteres** (validado automáticamente por `.husky/commit-msg` y en títulos de PR).
  - En cambios no triviales, explicar en el cuerpo del commit **qué fallaba y por qué se eligió esa solución**.
- **Documentación adicional:** Consulta `docs/architecture.md`, `docs/adding-a-bank.md` y `docs/testing.md`.

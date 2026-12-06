# Testing y fixtures anonimizados

## Estructura oficial de tests

Todos los tests unitarios viven **junto al módulo que prueban** dentro de `src/` y son descubiertos por `vitest.config.ts` (`src/**/*.test.ts`):

```text
vitest.config.ts
src/
├── utils.ts
├── utils.test.ts             # Fechas, montos, deduplicación, estandarización JSON
├── intercept.ts
├── intercept.test.ts         # Intercepción fetch/XHR
└── banks/
    ├── santander.ts
    ├── santander.test.ts     # Parsers de cuentas, TC, cupos y movimientos
    ├── falabella.ts
    ├── falabella.test.ts     # Parsers de cuenta y cupos CMR
    ├── bci.ts
    ├── bci.test.ts           # Parsers de movimientos API
    └── __fixtures__/         # (Opcional) Payloads JSON/HTML anonimizados extensos
```

## Dos niveles de verificación

1. **Tests unitarios (Vitest — locales y en GitHub CI):**
   Prueban funciones puras de parseo, normalización, intercepción y deduplicación en milisegundos sin abrir Chrome.
2. **Verificación en vivo (solo local con `.env`):**
   Se ejecuta mediante el CLI oficial (`node dist/cli.js --bank <id> --pretty`) usando tus propias credenciales. **Nunca** se corre contra bancos reales en CI.

## Comandos

```bash
npm test            # Ejecuta toda la suite (vitest run)
npm run test:watch  # Modo watch para desarrollo
```

## Convención por archivo `<banco>.test.ts`

Cada banco que modifiques o agregues debe exportar sus funciones puras de parseo y cubrir en `src/banks/<banco>.test.ts`:
- Múltiples cuentas y/o tarjetas de crédito (si el banco lo soporta).
- Movimientos facturados vs por facturar (`credit_card_billed` / `credit_card_unbilled`).
- Cuotas (`installments`, `totalAmount`) y montos negativos/positivos (CLP y USD si aplica).
- Cupos (`national` / `international`) y extracción de etiquetas (`label`).
- Casos borde: respuestas vacías, campos faltantes o texto inesperado.

## Qué NUNCA incluir en tests ni fixtures

- RUTs reales (usa `11111111-1` o `12345678-9`).
- Nombres reales de personas o comercios personalmente identificables (usa `COMERCIO EJEMPLO`, `TRANSFERENCIA EJEMPLO`).
- Números de cuenta o últimos 4 dígitos reales (usa `0-000-1234567-8`, `****1234`).
- Tokens de sesión, cookies o headers `Authorization`.

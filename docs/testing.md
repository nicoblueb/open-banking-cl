# Testing y fixtures anonimizados

## Filosofía de testing

Los scrapers bancarios tienen dos mitades:
1. **Orquestación de navegador** (login, 2FA, navegación): solo se valida **localmente** con tus propias credenciales y **nunca** en GitHub Actions.
2. **Parseo, normalización, intercepción y deduplicación**: 100% testeable con **Vitest** en milisegundos usando fixtures anonimizados.

## Comandos

```bash
npm test            # Ejecuta toda la suite (vitest run)
npm run test:watch  # Modo watch para desarrollo
```

## Cómo escribir buenos tests de banco

Toma como referencia `src/banks/santander.test.ts` y `src/intercept.test.ts`:
- Exporta las funciones puras de parseo desde `src/banks/<banco>.ts`.
- Construye payloads JSON o fragmentos HTML **mínimos y anonimizados** que representen casos reales:
  - Múltiples cuentas y múltiples tarjetas de crédito.
  - Movimientos facturados vs por facturar (`credit_card_billed` / `credit_card_unbilled`).
  - Compras en cuotas (`installments`, `totalAmount`).
  - Cargos negativos vs abonos positivos y montos con separadores chilenos o decimales USD.
  - Respuestas vacías, campos faltantes o cambios inesperados en el payload.

## Qué NUNCA incluir en fixtures

- RUTs reales (usa `11111111-1` o `12345678-9`).
- Nombres reales de personas o comercios identificables personalmente (usa `COMERCIO EJEMPLO`, `TRANSFERENCIA TERCERO`).
- Números de cuenta o tarjeta reales (usa `****1234`, `****5678`).
- Tokens de sesión, cookies o headers `Authorization`.

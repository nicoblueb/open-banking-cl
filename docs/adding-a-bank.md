# Guía para agregar o mantener un banco

## Principio clave: nunca adivinar

Antes de escribir o corregir un selector o parser, siempre captura el HTML o JSON real del portal bancario.

## Paso a paso

### 1. Crear o editar el módulo del banco
- Crea `src/banks/<id>.ts` exportando un objeto que implemente `BankScraper` (`src/types.ts`).
- Regístralo en `src/index.ts` y agrega las variables de entorno en `.env.example` (nunca con valores reales).

### 2. Inspeccionar el flujo real en local
Ejecuta con screenshots y ventana visible para observar el flujo paso a paso:

```bash
source .env && npm run build && node dist/cli.js --bank <id> --screenshots --headful
```

Revisa:
- `debug/*.html` (HTML capturado, ignorado por git).
- `screenshots/*.png` (capturas visuales, ignoradas por git).
- Pestaña Network / endpoints XHR/fetch del portal para evaluar si conviene usar `createInterceptor` (`src/intercept.ts`).

### 3. Separar automatización de parseo
- Mantén la interacción con el navegador (clicks, waits, iframes) separada de las funciones de transformación (`parse*`, `extract*`, `normalize*`).
- Exporta las funciones puras de parseo para poder testearlas en `src/banks/<id>.test.ts` sin levantar Chrome.

### 4. Reutilizar utilidades existentes
Antes de reimplementar helpers, revisa `src/utils.ts` y `src/actions/`:
- `parseChileanAmount` — montos chilenos (`$1.234.567`, cargos negativos, etc.).
- `normalizeDate` — normalización a `dd-mm-yyyy`.
- `deduplicateMovements` — eliminación de duplicados.
- `formatRut` — formateo de RUT.

### 5. Validar y testear
```bash
npm run typecheck
npm run check
npm run build
npm test
```

## Checklist de seguridad antes de abrir un PR
- [ ] Sin RUTs, contraseñas, números de cuenta ni tarjetas reales.
- [ ] Sin archivos de `debug/`, `screenshots/` ni `.env`.
- [ ] Fixtures de tests completamente anonimizados.
- [ ] `npm run typecheck`, `npm run check`, `npm run build` y `npm test` en verde.

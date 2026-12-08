import type { Page } from "puppeteer-core";
import { describe, expect, it, vi } from "vitest";
import { MOVEMENT_SOURCE } from "../types.js";
import {
  buildSantanderAccountBalance,
  isSaldoInicial,
  normalizeSantanderBilledApiMovements,
  normalizeSantanderCheckingApiMovements,
  normalizeSantanderUnbilledApiMovements,
  parseSantanderAccountSlideLabel,
  parseSantanderCreditCardLimits,
  parseSantanderUsdAmount,
  submitSantanderLogin,
} from "./santander.js";

describe("submitSantanderLogin", () => {
  it("submits the RUT before the password field becomes available", async () => {
    const actions: string[] = [];
    const page = {
      url: () => "https://mibanco.santander.cl/stc/login",
      waitForSelector: vi.fn(async (selector: string) => {
        actions.push(`wait ${selector}`);
        return { type: async (value: string) => actions.push(`type ${value}`) };
      }),
      locator: vi.fn((selector: string) => ({
        setTimeout: () => ({ click: async () => actions.push(`click ${selector}`) }),
      })),
    };

    await submitSantanderLogin(page as unknown as Page, "11.111.111-1", "clave-demo");

    expect(actions).toEqual([
      "wait #user",
      "type 111111111",
      'click ::-p-xpath(//button[normalize-space(.)="Continuar"])',
      'wait #password[type="password"]',
      "type clave-demo",
      'click ::-p-xpath(//button[normalize-space(.)="Ingresar"])',
    ]);
  });

  it("withholds the password if the second step redirects outside the login origin", async () => {
    const typeRut = vi.fn();
    const typePassword = vi.fn();
    const page = {
      url: vi
        .fn()
        .mockReturnValueOnce("https://mibanco.santander.cl/stc/login")
        .mockReturnValueOnce("https://example.com/login"),
      waitForSelector: vi
        .fn()
        .mockResolvedValueOnce({ type: typeRut })
        .mockResolvedValueOnce({ type: typePassword }),
      locator: () => ({ setTimeout: () => ({ click: vi.fn() }) }),
    };

    await expect(
      submitSantanderLogin(page as unknown as Page, "11111111-1", "clave-demo"),
    ).rejects.toThrow("No se pudo verificar el formulario de acceso de Santander.");
    expect(typeRut).toHaveBeenCalledOnce();
    expect(typePassword).not.toHaveBeenCalled();
  });
});

// ─── isSaldoInicial ──────────────────────────────────────────────

describe("isSaldoInicial", () => {
  it("matches exact casing", () => {
    expect(isSaldoInicial("Saldo Inicial")).toBe(true);
  });

  it("matches lower case", () => {
    expect(isSaldoInicial("saldo inicial")).toBe(true);
  });

  it("matches upper case", () => {
    expect(isSaldoInicial("SALDO INICIAL")).toBe(true);
  });

  it("matches with extra whitespace between words", () => {
    expect(isSaldoInicial("saldo  inicial")).toBe(true);
  });

  it("does not match regular transactions", () => {
    expect(isSaldoInicial("Compra supermercado")).toBe(false);
    expect(isSaldoInicial("Pago tarjeta")).toBe(false);
    expect(isSaldoInicial("saldo disponible")).toBe(false);
  });
});

// ─── normalizeSantanderCheckingApiMovements ──────────────────────

describe("normalizeSantanderCheckingApiMovements", () => {
  it("returns empty array for empty captures", () => {
    expect(normalizeSantanderCheckingApiMovements([])).toEqual([]);
  });

  it("skips captures without a movements array", () => {
    expect(normalizeSantanderCheckingApiMovements([{ other: "data" }])).toEqual([]);
    expect(normalizeSantanderCheckingApiMovements([null])).toEqual([]);
  });

  it("parses a debit movement (chargePaymentFlag=D)", () => {
    const capture = {
      movements: [
        {
          transactionDate: "2026-01-15",
          movementAmount: "00000300000",
          chargePaymentFlag: "D",
          observation: "Supermercado Lider",
          expandedCode: "",
        },
      ],
    };
    const result = normalizeSantanderCheckingApiMovements([capture]);
    expect(result).toHaveLength(1);
    expect(result[0].amount).toBeLessThan(0);
    expect(result[0].description).toBe("Supermercado Lider");
    expect(result[0].source).toBe(MOVEMENT_SOURCE.account);
    expect(result[0].date).toBe("15-01-2026");
  });

  it("parses a credit movement (chargePaymentFlag=H)", () => {
    const capture = {
      movements: [
        {
          transactionDate: "2026-02-10",
          movementAmount: "00000500000",
          chargePaymentFlag: "H",
          observation: "Depósito sueldo",
          expandedCode: "",
        },
      ],
    };
    const result = normalizeSantanderCheckingApiMovements([capture]);
    expect(result[0].amount).toBeGreaterThan(0);
  });

  it("detects debit from trailing minus sign when flag is missing", () => {
    const capture = {
      movements: [
        {
          transactionDate: "2026-03-01",
          movementAmount: "00000100000-",
          chargePaymentFlag: "H", // contradictory — trailing minus wins via original logic
          observation: "Cargo",
          expandedCode: "",
        },
      ],
    };
    const result = normalizeSantanderCheckingApiMovements([capture]);
    // The trailing '-' takes precedence in the original logic
    expect(result[0].amount).toBeLessThan(0);
  });

  it("converts centavos to pesos (divides by 100)", () => {
    const capture = {
      movements: [
        {
          transactionDate: "2026-01-01",
          movementAmount: "00000500000", // 500000 centavos = 5000 pesos
          chargePaymentFlag: "D",
          observation: "Test",
          expandedCode: "",
        },
      ],
    };
    const result = normalizeSantanderCheckingApiMovements([capture]);
    expect(result[0].amount).toBe(-5000);
  });

  it("extracts balance from newBalance field", () => {
    const capture = {
      movements: [
        {
          transactionDate: "2026-01-01",
          movementAmount: "00000100000",
          chargePaymentFlag: "D",
          observation: "Test",
          expandedCode: "",
          newBalance: "10000000", // 10_000_000 centavos = 100_000 pesos
        },
      ],
    };
    const result = normalizeSantanderCheckingApiMovements([capture]);
    // 10_000_000 centavos / 100 = 100_000 pesos
    expect(result[0].balance).toBe(100000);
  });

  it("falls back to expandedCode when observation is empty", () => {
    const capture = {
      movements: [
        {
          transactionDate: "2026-01-01",
          movementAmount: "00000100000",
          chargePaymentFlag: "D",
          observation: "",
          expandedCode: "Descripción expandida",
        },
      ],
    };
    const result = normalizeSantanderCheckingApiMovements([capture]);
    expect(result[0].description).toBe("Descripción expandida");
  });

  it("skips movements with zero or invalid amount", () => {
    const capture = {
      movements: [
        {
          transactionDate: "2026-01-01",
          movementAmount: "00000000000",
          chargePaymentFlag: "D",
          observation: "Zero",
          expandedCode: "",
        },
      ],
    };
    expect(normalizeSantanderCheckingApiMovements([capture])).toHaveLength(0);
  });

  it("accumulates movements across multiple captures", () => {
    const makeCapture = (obs: string) => ({
      movements: [
        {
          transactionDate: "2026-01-01",
          movementAmount: "00000100000",
          chargePaymentFlag: "D",
          observation: obs,
          expandedCode: "",
        },
      ],
    });
    const result = normalizeSantanderCheckingApiMovements([makeCapture("A"), makeCapture("B")]);
    expect(result).toHaveLength(2);
  });
});

// ─── normalizeSantanderUnbilledApiMovements ──────────────────────

describe("normalizeSantanderUnbilledApiMovements", () => {
  it("returns empty array for empty captures", () => {
    expect(normalizeSantanderUnbilledApiMovements([])).toEqual([]);
  });

  it("parses a debit CC movement (IndicadorDebeHaber=D)", () => {
    const capture = {
      DATA: {
        MatrizMovimientos: [
          {
            Fecha: "15/01/2026",
            Comercio: "Netflix",
            Descripcion: "",
            Importe: "15.990",
            IndicadorDebeHaber: "D",
          },
        ],
      },
    };
    const result = normalizeSantanderUnbilledApiMovements([capture]);
    expect(result).toHaveLength(1);
    expect(result[0].amount).toBe(-15990);
    expect(result[0].description).toBe("Netflix");
    expect(result[0].source).toBe(MOVEMENT_SOURCE.credit_card_unbilled);
    expect(result[0].date).toBe("15-01-2026");
    expect(result[0].balance).toBe(0);
  });

  it("parses a credit movement (IndicadorDebeHaber=H)", () => {
    const capture = {
      DATA: {
        MatrizMovimientos: [
          {
            Fecha: "20/01/2026",
            Comercio: "Nota crédito",
            Descripcion: "",
            Importe: "5.000",
            IndicadorDebeHaber: "H",
          },
        ],
      },
    };
    const result = normalizeSantanderUnbilledApiMovements([capture]);
    expect(result[0].amount).toBeGreaterThan(0);
  });

  it("falls back to Descripcion when Comercio is empty", () => {
    const capture = {
      DATA: {
        MatrizMovimientos: [
          {
            Fecha: "01/02/2026",
            Comercio: "",
            Descripcion: "Pago online",
            Importe: "1.000",
            IndicadorDebeHaber: "D",
          },
        ],
      },
    };
    const result = normalizeSantanderUnbilledApiMovements([capture]);
    expect(result[0].description).toBe("Pago online");
  });

  it("filters out Saldo Inicial rows", () => {
    const capture = {
      DATA: {
        MatrizMovimientos: [
          {
            Fecha: "01/01/2026",
            Comercio: "Saldo Inicial",
            Descripcion: "",
            Importe: "100.000",
            IndicadorDebeHaber: "D",
          },
          {
            Fecha: "02/01/2026",
            Comercio: "Tienda",
            Descripcion: "",
            Importe: "5.000",
            IndicadorDebeHaber: "D",
          },
        ],
      },
    };
    const result = normalizeSantanderUnbilledApiMovements([capture]);
    expect(result).toHaveLength(1);
    expect(result[0].description).toBe("Tienda");
  });

  it("skips captures with missing or malformed DATA path", () => {
    expect(normalizeSantanderUnbilledApiMovements([{}])).toEqual([]);
    expect(normalizeSantanderUnbilledApiMovements([{ DATA: {} }])).toEqual([]);
    expect(normalizeSantanderUnbilledApiMovements([{ DATA: { MatrizMovimientos: null } }])).toEqual(
      [],
    );
  });

  it("skips movements with zero amount", () => {
    const capture = {
      DATA: {
        MatrizMovimientos: [
          {
            Fecha: "01/01/2026",
            Comercio: "Zero",
            Descripcion: "",
            Importe: "0",
            IndicadorDebeHaber: "D",
          },
        ],
      },
    };
    expect(normalizeSantanderUnbilledApiMovements([capture])).toHaveLength(0);
  });
});

// ─── normalizeSantanderBilledApiMovements ────────────────────────

describe("normalizeSantanderBilledApiMovements", () => {
  const makeCapture = (overrides: object[]) => ({
    DATA: {
      AS_TIB_WM02_CONEstCtaNacional_Response: {
        OUTPUT: {
          Matriz: overrides,
        },
      },
    },
  });

  it("returns empty array for empty captures", () => {
    expect(normalizeSantanderBilledApiMovements([])).toEqual([]);
  });

  it("parses a regular purchase (negative amount)", () => {
    const capture = makeCapture([
      {
        FechaTxs: "2026-01-20",
        NombreComercio: "Farmacia Cruz Verde",
        MontoTxs: "0000025000",
        NumeroCuotas: "00",
        TotalCuotas: "00",
      },
    ]);
    const result = normalizeSantanderBilledApiMovements([capture]);
    expect(result).toHaveLength(1);
    expect(result[0].amount).toBe(-25000);
    expect(result[0].description).toBe("Farmacia Cruz Verde");
    expect(result[0].source).toBe(MOVEMENT_SOURCE.credit_card_billed);
    expect(result[0].date).toBe("20-01-2026");
    expect(result[0].balance).toBe(0);
  });

  it("treats 'Monto Cancelado' as a positive payment", () => {
    const capture = makeCapture([
      {
        FechaTxs: "2026-01-25",
        NombreComercio: "Monto Cancelado",
        MontoTxs: "0000200000",
        NumeroCuotas: "00",
        TotalCuotas: "00",
      },
    ]);
    const result = normalizeSantanderBilledApiMovements([capture]);
    expect(result[0].amount).toBeGreaterThan(0);
    expect(result[0].amount).toBe(200000);
  });

  it("parses Chilean thousands format (dots as separators)", () => {
    const capture = makeCapture([
      {
        FechaTxs: "2026-02-01",
        NombreComercio: "Compra",
        MontoTxs: "50.000",
        NumeroCuotas: "00",
        TotalCuotas: "00",
      },
    ]);
    const result = normalizeSantanderBilledApiMovements([capture]);
    expect(result[0].amount).toBe(-50000);
  });

  it("includes installments field when TotalCuotas > 0", () => {
    const capture = makeCapture([
      {
        FechaTxs: "2026-01-10",
        NombreComercio: "Notebook",
        MontoTxs: "0000100000",
        NumeroCuotas: "01",
        TotalCuotas: "06",
      },
    ]);
    const result = normalizeSantanderBilledApiMovements([capture]);
    expect(result[0].installments).toBe("01/06");
  });

  it("omits installments field when TotalCuotas is 0", () => {
    const capture = makeCapture([
      {
        FechaTxs: "2026-01-10",
        NombreComercio: "Café",
        MontoTxs: "0000003500",
        NumeroCuotas: "00",
        TotalCuotas: "00",
      },
    ]);
    const result = normalizeSantanderBilledApiMovements([capture]);
    expect(result[0].installments).toBeUndefined();
  });

  it("filters out Saldo Inicial rows", () => {
    const capture = makeCapture([
      {
        FechaTxs: "2026-01-01",
        NombreComercio: "Saldo Inicial",
        MontoTxs: "0000050000",
        NumeroCuotas: "00",
        TotalCuotas: "00",
      },
      {
        FechaTxs: "2026-01-05",
        NombreComercio: "Amazon",
        MontoTxs: "0000029990",
        NumeroCuotas: "00",
        TotalCuotas: "00",
      },
    ]);
    const result = normalizeSantanderBilledApiMovements([capture]);
    expect(result).toHaveLength(1);
    expect(result[0].description).toBe("Amazon");
  });

  it("skips movements with zero amount", () => {
    const capture = makeCapture([
      {
        FechaTxs: "2026-01-01",
        NombreComercio: "Zero",
        MontoTxs: "0000000000",
        NumeroCuotas: "00",
        TotalCuotas: "00",
      },
    ]);
    expect(normalizeSantanderBilledApiMovements([capture])).toHaveLength(0);
  });

  it("skips captures with missing nested path", () => {
    expect(normalizeSantanderBilledApiMovements([{}])).toEqual([]);
    expect(normalizeSantanderBilledApiMovements([{ DATA: {} }])).toEqual([]);
  });
});

// ─── Multi-account helpers ───────────────────────────────────────

describe("parseSantanderAccountSlideLabel", () => {
  it("extracts Cuenta Corriente and account number", () => {
    expect(
      parseSantanderAccountSlideLabel("Cuenta Corriente\n0-000-1234567-8\nSaldo $100.000", 0),
    ).toBe("Cuenta Corriente 0-000-1234567-8");
  });

  it("extracts Cuenta Vista and Cuenta Dólar labels", () => {
    expect(parseSantanderAccountSlideLabel("Cuenta Vista 0-000-7654321-0", 1)).toBe(
      "Cuenta Vista 0-000-7654321-0",
    );
    expect(parseSantanderAccountSlideLabel("Cuenta Dólar 0-000-9988776-1", 2)).toBe(
      "Cuenta Dólar 0-000-9988776-1",
    );
  });

  it("falls back to index when type or number is missing", () => {
    expect(parseSantanderAccountSlideLabel("Producto Bancario", 1)).toBe("Cuenta #2");
  });
});

describe("buildSantanderAccountBalance", () => {
  it("builds separate AccountBalance entries with deduplicated movements and own balances", () => {
    const acct1 = buildSantanderAccountBalance("Cuenta Corriente 0-000-1111111-1", [
      {
        date: "15-01-2026",
        description: "COMERCIO A",
        amount: -10000,
        balance: 500000,
        source: MOVEMENT_SOURCE.account,
      },
      {
        date: "15-01-2026",
        description: "COMERCIO A",
        amount: -10000,
        balance: 500000,
        source: MOVEMENT_SOURCE.account,
      },
    ]);

    const acct2 = buildSantanderAccountBalance("Cuenta Corriente 0-000-2222222-2", [
      {
        date: "16-01-2026",
        description: "TRANSFERENCIA EJEMPLO",
        amount: 250000,
        balance: 1200000,
        source: MOVEMENT_SOURCE.account,
      },
    ]);

    expect(acct1.label).toBe("Cuenta Corriente 0-000-1111111-1");
    expect(acct1.balance).toBe(500000);
    expect(acct1.movements).toHaveLength(1);

    expect(acct2.label).toBe("Cuenta Corriente 0-000-2222222-2");
    expect(acct2.balance).toBe(1200000);
    expect(acct2.movements).toHaveLength(1);
  });

  it("uses fallbackBalance when movements have zero balance", () => {
    const acct = buildSantanderAccountBalance(
      "Cuenta Vista 0-000-3333333-3",
      [
        {
          date: "18-01-2026",
          description: "CARGO EJEMPLO",
          amount: -5000,
          balance: 0,
          source: MOVEMENT_SOURCE.account,
        },
      ],
      45000,
    );

    expect(acct.balance).toBe(45000);
  });

  it("omits label and balance when neither is available", () => {
    const acct = buildSantanderAccountBalance(undefined, [], undefined);
    expect(acct).toEqual({ movements: [] });
  });
});

// ─── Credit card limits helpers ──────────────────────────────────

describe("parseSantanderUsdAmount", () => {
  it("parses Chilean-formatted USD amounts with decimal comma", () => {
    expect(parseSantanderUsdAmount("1.250,50")).toBe(1250.5);
    expect(parseSantanderUsdAmount("USD 3.000,00")).toBe(3000);
    expect(parseSantanderUsdAmount("0,00")).toBe(0);
  });

  it("returns 0 for empty or invalid strings", () => {
    expect(parseSantanderUsdAmount("")).toBe(0);
    expect(parseSantanderUsdAmount(null)).toBe(0);
    expect(parseSantanderUsdAmount("N/A")).toBe(0);
  });
});

describe("parseSantanderCreditCardLimits", () => {
  it("parses national (CLP) and international (USD) cupos", () => {
    const result = parseSantanderCreditCardLimits([
      {
        header: "Cupo Nacional",
        available: "1.500.000",
        used: "500.000",
        total: "2.000.000",
        currency: "CLP",
      },
      {
        header: "Cupo Dólar",
        available: "1.800,50",
        used: "199,50",
        total: "2.000,00",
        currency: "USD",
      },
    ]);

    expect(result).toEqual({
      national: { available: 1500000, used: 500000, total: 2000000 },
      international: { available: 1800.5, used: 199.5, total: 2000, currency: "USD" },
    });
  });

  it("skips empty sections and returns empty object when nothing matches", () => {
    expect(
      parseSantanderCreditCardLimits([
        { header: "Cupo Nacional", available: null, used: null, total: null, currency: "CLP" },
      ]),
    ).toEqual({});
  });
});

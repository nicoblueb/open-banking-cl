import { describe, expect, it, vi } from "vitest";
import type { BankMovement } from "./types.js";
import { MOVEMENT_SOURCE } from "./types.js";
import {
  DebugLog,
  deduplicateMovements,
  normalizeDate,
  normalizeInstallments,
  standardizeCreditCardMovement,
  standardizeScrapeResult,
} from "./utils.js";

// ─── DebugLog ────────────────────────────────────────────────────

describe("DebugLog", () => {
  it("behaves as a regular array when no callback is given", () => {
    const log = new DebugLog();
    log.push("line 1");
    log.push("line 2");
    expect(log).toEqual(["line 1", "line 2"]);
    expect(log.length).toBe(2);
  });

  it("calls onDebug for each pushed item", () => {
    const onDebug = vi.fn();
    const log = new DebugLog(onDebug);
    log.push("a");
    log.push("b");
    expect(onDebug).toHaveBeenCalledTimes(2);
    expect(onDebug).toHaveBeenNthCalledWith(1, "a");
    expect(onDebug).toHaveBeenNthCalledWith(2, "b");
  });

  it("calls onDebug for each item in a multi-argument push", () => {
    const onDebug = vi.fn();
    const log = new DebugLog(onDebug);
    log.push("x", "y", "z");
    expect(onDebug).toHaveBeenCalledTimes(3);
    // Array.from avoids comparison quirks with Array subclasses
    expect(Array.from(log)).toEqual(["x", "y", "z"]);
  });

  it("stores items in the array regardless of callback", () => {
    const onDebug = vi.fn();
    const log = new DebugLog(onDebug);
    log.push("stored");
    expect(log[0]).toBe("stored");
    expect([...log]).toEqual(["stored"]);
  });

  it("join() works as a plain string array", () => {
    const log = new DebugLog();
    log.push("step 1");
    log.push("step 2");
    expect(log.join("\n")).toBe("step 1\nstep 2");
  });
});

// ─── deduplicateMovements ────────────────────────────────────────

function movement(overrides: Partial<BankMovement> = {}): BankMovement {
  return {
    date: "01-01-2026",
    description: "Pago supermercado",
    amount: -15000,
    balance: 100000,
    source: MOVEMENT_SOURCE.account,
    ...overrides,
  };
}

describe("deduplicateMovements", () => {
  it("removes exact duplicates from HTML-scraped movements (balance > 0)", () => {
    const m = movement({ balance: 100000 });
    const result = deduplicateMovements([m, m, m]);
    expect(result).toHaveLength(1);
  });

  it("keeps all API-sourced movements with balance=0, even if identical", () => {
    // Two identical toll charges on the same day are both real transactions
    const m = movement({ balance: 0, description: "Peaje autopista", amount: -1800 });
    const result = deduplicateMovements([m, m]);
    expect(result).toHaveLength(2);
  });

  it("does not deduplicate when amount differs", () => {
    const a = movement({ amount: -1000, balance: 99000 });
    const b = movement({ amount: -2000, balance: 97000 });
    expect(deduplicateMovements([a, b])).toHaveLength(2);
  });

  it("does not deduplicate when date differs", () => {
    const a = movement({ date: "01-01-2026", balance: 99000 });
    const b = movement({ date: "02-01-2026", balance: 98000 });
    expect(deduplicateMovements([a, b])).toHaveLength(2);
  });

  it("does not deduplicate when description differs", () => {
    const a = movement({ description: "Comercio A", balance: 99000 });
    const b = movement({ description: "Comercio B", balance: 99000 });
    expect(deduplicateMovements([a, b])).toHaveLength(2);
  });

  it("deduplicates movements from paginated HTML (same balance key)", () => {
    // When the same page is fetched twice, the balance is identical
    const m = movement({ balance: 87500 });
    expect(deduplicateMovements([m, m])).toHaveLength(1);
  });

  it("keeps legitimately repeated transactions with different balances", () => {
    // Two coffees at $3000 each produce different running balances
    const first = movement({ description: "Café", amount: -3000, balance: 97000 });
    const second = movement({ description: "Café", amount: -3000, balance: 94000 });
    expect(deduplicateMovements([first, second])).toHaveLength(2);
  });

  it("handles an empty array", () => {
    expect(deduplicateMovements([])).toEqual([]);
  });

  it("preserves order of first occurrences", () => {
    const a = movement({ description: "A", balance: 100 });
    const b = movement({ description: "B", balance: 200 });
    const result = deduplicateMovements([a, b, a]);
    expect(result.map((m) => m.description)).toEqual(["A", "B"]);
  });
});

// ─── normalizeDate ───────────────────────────────────────────────

describe("normalizeDate", () => {
  it("converts ISO yyyy-mm-dd dates to dd-mm-yyyy", () => {
    expect(normalizeDate("2026-03-19")).toBe("19-03-2026");
    expect(normalizeDate("2026-1-5")).toBe("05-01-2026");
  });

  it("converts ISO timestamps and yyyy/mm/dd dates to dd-mm-yyyy", () => {
    expect(normalizeDate("2026-03-22T14:30:00Z")).toBe("22-03-2026");
    expect(normalizeDate("2026/04/09")).toBe("09-04-2026");
  });

  it("normalizes dd/mm/yyyy, dd.mm.yyyy, and 2-digit years", () => {
    expect(normalizeDate("18/01/2026")).toBe("18-01-2026");
    expect(normalizeDate("5.2.26")).toBe("05-02-2026");
    expect(normalizeDate("09-03-2026")).toBe("09-03-2026");
  });

  it("normalizes Spanish text month dates", () => {
    expect(normalizeDate("9 mar 2026")).toBe("09-03-2026");
  });
});

// ─── normalizeInstallments & standardizeScrapeResult ─────────────

describe("normalizeInstallments", () => {
  it("keeps multi-installment values formatted as NN/NN", () => {
    expect(normalizeInstallments("2/6")).toBe("02/06");
    expect(normalizeInstallments("01/12")).toBe("01/12");
  });

  it("omits single-installment and zero-installment values", () => {
    expect(normalizeInstallments("01/01")).toBeUndefined();
    expect(normalizeInstallments("1/1")).toBeUndefined();
    expect(normalizeInstallments("00/00")).toBeUndefined();
    expect(normalizeInstallments(undefined)).toBeUndefined();
  });
});

describe("standardizeCreditCardMovement", () => {
  it("strips balance=0, card, 01/01 installments, and redundant totalAmount", () => {
    const raw: BankMovement = {
      date: "2026-11-27",
      description: "PAGO TARJETA",
      amount: 420000,
      balance: 0,
      source: MOVEMENT_SOURCE.credit_card_unbilled,
      owner: "titular",
      installments: "01/01",
      totalAmount: 420000,
      card: "****1234",
    };

    expect(standardizeCreditCardMovement(raw)).toEqual({
      date: "27-11-2026",
      description: "PAGO TARJETA",
      amount: 420000,
      source: MOVEMENT_SOURCE.credit_card_unbilled,
      owner: "titular",
    });
  });

  it("keeps installments and totalAmount for real multi-installment purchases", () => {
    const raw: BankMovement = {
      date: "30/10/2026",
      description: "COMPRA EN CUOTAS",
      amount: -113331,
      balance: 0,
      source: MOVEMENT_SOURCE.credit_card_unbilled,
      installments: "2/6",
      totalAmount: 679990,
      card: "****1234",
    };

    expect(standardizeCreditCardMovement(raw)).toEqual({
      date: "30-10-2026",
      description: "COMPRA EN CUOTAS",
      amount: -113331,
      source: MOVEMENT_SOURCE.credit_card_unbilled,
      installments: "02/06",
      totalAmount: 679990,
    });
  });
});

describe("standardizeScrapeResult", () => {
  it("keeps account balance while cleaning credit card movements", () => {
    const res = standardizeScrapeResult({
      success: true,
      bank: "falabella",
      accounts: [
        {
          label: "Cuenta Corriente 1234",
          balance: 500000,
          movements: [
            {
              date: "2026-11-27",
              description: "CARGO",
              amount: -10000,
              balance: 500000,
              source: MOVEMENT_SOURCE.account,
            },
          ],
        },
      ],
      creditCards: [
        {
          label: "CMR ****1234",
          movements: [
            {
              date: "2026-11-27",
              description: "COMPRA",
              amount: -25000,
              balance: 0,
              source: MOVEMENT_SOURCE.credit_card_unbilled,
              installments: "01/01",
              totalAmount: 25000,
              card: "****1234",
            },
          ],
        },
      ],
    });

    expect(res.accounts?.[0].movements[0]).toEqual({
      date: "27-11-2026",
      description: "CARGO",
      amount: -10000,
      balance: 500000,
      source: MOVEMENT_SOURCE.account,
    });
    expect(res.creditCards?.[0].movements?.[0]).toEqual({
      date: "27-11-2026",
      description: "COMPRA",
      amount: -25000,
      source: MOVEMENT_SOURCE.credit_card_unbilled,
    });
  });

  it("guarantees accounts and creditCards arrays and collapses extra whitespace on successful results", () => {
    const res = standardizeScrapeResult({
      success: true,
      bank: "bestado",
      accounts: [
        {
          label: "CuentaRUT",
          balance: 10000,
          movements: [
            {
              date: "2026-12-01",
              description: "  COMPRA   LOCAL  ",
              amount: -2500,
              balance: 10000,
              source: MOVEMENT_SOURCE.account,
            },
          ],
        },
      ],
    });

    expect(res.accounts).toHaveLength(1);
    expect(res.creditCards).toEqual([]);
    expect(res.accounts?.[0].movements[0].description).toBe("COMPRA LOCAL");
  });
});

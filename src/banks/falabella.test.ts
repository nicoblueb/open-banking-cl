import { describe, expect, it } from "vitest";
import { parseFalabellaAccountLabel, parseFalabellaCupos } from "./falabella.js";

describe("parseFalabellaAccountLabel", () => {
  it("extracts Cuenta Corriente with account number", () => {
    expect(parseFalabellaAccountLabel("Cuenta Corriente 1-234-567890-1\nSaldo $500.000")).toBe(
      "Cuenta Corriente 1-234-567890-1",
    );
    expect(parseFalabellaAccountLabel("Cuenta Corriente 1 234 567890 1\nSaldo $500.000")).toBe(
      "Cuenta Corriente 1 234 567890 1",
    );
    expect(parseFalabellaAccountLabel("Cuenta Vista N° 987654321")).toBe("Cuenta Vista 987654321");
  });

  it("falls back to account type when number is absent", () => {
    expect(parseFalabellaAccountLabel("Cuenta Corriente")).toBe("Cuenta Corriente");
  });

  it("returns undefined for empty or unrelated text", () => {
    expect(parseFalabellaAccountLabel("")).toBeUndefined();
    expect(parseFalabellaAccountLabel("Resumen de productos")).toBeUndefined();
  });
});

describe("parseFalabellaCupos", () => {
  it("extracts CMR label and national cupos from dashboard text", () => {
    const dashboard = `
      CMR Mastercard Premium
      •••• 1234
      $3.000.000
      Cupo de compras
      $450.000
      Cupo utilizado
      $2.550.000
      Cupo disponible
    `;
    expect(parseFalabellaCupos(dashboard)).toEqual({
      label: "CMR Mastercard Premium ****1234",
      national: {
        total: 3000000,
        used: 450000,
        available: 2550000,
      },
    });
  });

  it("falls back to generic CMR label when card name is absent", () => {
    const dashboard = `
      $1.000.000 Cupo de compras
      $200.000 Cupo utilizado
      $800.000 Cupo disponible
    `;
    expect(parseFalabellaCupos(dashboard)).toEqual({
      label: "CMR",
      national: {
        total: 1000000,
        used: 200000,
        available: 800000,
      },
    });
  });

  it("returns null when no cupo info is present", () => {
    expect(parseFalabellaCupos("Bienvenido a Banco Falabella")).toBeNull();
  });
});

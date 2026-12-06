import * as fs from "node:fs";
import * as path from "node:path";
import type { Browser, Page } from "playwright-core";
import { launchPlaywrightBrowser } from "../infrastructure/playwright-browser.js";
import type { BankMovement, BankScraper, ScrapeResult, ScraperOptions } from "../types.js";
import { MOVEMENT_SOURCE } from "../types.js";
import {
  deduplicateMovements,
  delay,
  normalizeDate,
  parseChileanAmount,
  standardizeScrapeResult,
} from "../utils.js";

// ─── Bestado-specific constants ──────────────────────────────────

const LOGIN_URL =
  "https://www.bancoestado.cl/content/bancoestado-public/cl/es/home/home.html#/login";

// ─── Bestado-specific helpers ────────────────────────────────────

async function saveShot(
  page: Page,
  name: string,
  enabled: boolean,
  debugLog: string[],
): Promise<void> {
  if (!enabled) return;
  const safeName = name.replace(/[/\\:*?"<>|]/g, "_");
  const dir = path.resolve("screenshots");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${safeName}.png`), fullPage: true });
  debugLog.push(`  Screenshot saved: screenshots/${safeName}.png`);
}

async function dismissHomeModals(page: Page): Promise<void> {
  const selectors = [
    ".msd-modalhome--container-content-close",
    ".msd-modalhome--container .close",
    ".msd-sideBar__container button.close",
  ];
  for (const selector of selectors) {
    const loc = page.locator(selector).first();
    if (await loc.isVisible({ timeout: 1000 }).catch(() => false)) {
      await loc.click({ force: true }).catch(() => {});
      await delay(500);
    }
  }
}

async function clickByText(page: Page, texts: string[]): Promise<boolean> {
  for (const text of texts) {
    const loc = page
      .locator("a, button")
      .filter({ hasText: new RegExp(text, "i") })
      .first();
    if (await loc.isVisible({ timeout: 1500 }).catch(() => false)) {
      await loc.click().catch(() => {});
      return true;
    }
  }
  return false;
}

async function fillRut(page: Page, rut: string): Promise<boolean> {
  const rutInput = page.locator("input#rut").first();
  if (!(await rutInput.isVisible({ timeout: 5000 }).catch(() => false))) return false;

  // Remove readonly before typing so Angular accepts keyboard input reliably
  await page.evaluate(() => {
    const input = document.getElementById("rut") as HTMLInputElement | null;
    if (input?.hasAttribute("readonly")) {
      input.removeAttribute("readonly");
    }
  });
  await delay(300);

  const cleanRut = rut.replace(/[.-]/g, "");
  await rutInput.click();
  await rutInput.pressSequentially(cleanRut, { delay: 110 });
  return true;
}

async function fillPassword(page: Page, password: string): Promise<boolean> {
  const passInput = page.locator("input#pass").first();
  if (!(await passInput.isVisible({ timeout: 5000 }).catch(() => false))) return false;

  await passInput.click();
  await passInput.pressSequentially(password, { delay: 110 });
  return true;
}

async function extractBalanceFromDashboard(
  page: Page,
  debugLog: string[],
): Promise<number | undefined> {
  const balance = await page.evaluate(() => {
    const productCards = document.querySelectorAll(
      '[class*="product"], [class*="card"], [class*="cuenta"]',
    );
    for (const card of productCards) {
      const text = (card as HTMLElement).innerText || "";
      if (text.toLowerCase().includes("cuentarut") || text.toLowerCase().includes("cuenta rut")) {
        const amountMatch = text.match(/\$\s*([\d.,]+)/);
        if (amountMatch) return amountMatch[1];
      }
    }
    const bodyText = document.body?.innerText || "";
    const patterns = [
      /cuentarut[^$]*\$\s*([\d.,]+)/i,
      /cuenta\s*rut[^$]*\$\s*([\d.,]+)/i,
      /saldo\s*disponible[:\s]*\$?\s*([\d.,]+)/i,
    ];
    for (const pattern of patterns) {
      const match = bodyText.match(pattern);
      if (match) return match[1];
    }
    return null;
  });

  if (balance) {
    const parsed = parseChileanAmount(balance);
    debugLog.push(`  CuentaRUT balance: $${parsed.toLocaleString("es-CL")}`);
    return parsed;
  }
  return undefined;
}

async function extractMovements(page: Page): Promise<BankMovement[]> {
  const raw = await page.evaluate(() => {
    const results: Array<{ date: string; description: string; amount: string; balance: string }> =
      [];

    // Strategy 1: Table with headers
    const tables = document.querySelectorAll("table");
    for (const table of tables) {
      const rows = Array.from(table.querySelectorAll("tr"));
      if (rows.length < 2) continue;

      let dateIdx = -1;
      let descIdx = -1;
      let amountIdx = -1;
      let saldoIdx = -1;
      let cargoIdx = -1;
      let abonoIdx = -1;
      for (const row of rows) {
        const ths = row.querySelectorAll("th");
        if (ths.length >= 3) {
          const headers = Array.from(ths).map((h) =>
            (h as HTMLElement).innerText?.trim().toLowerCase(),
          );
          dateIdx = headers.findIndex((h) => h.includes("fecha"));
          descIdx = headers.findIndex(
            (h) => h.includes("descripci") || h.includes("detalle") || h.includes("glosa"),
          );
          saldoIdx = headers.findIndex((h) => h.includes("saldo"));
          amountIdx = headers.findIndex(
            (h) =>
              (h.includes("abono") && h.includes("cargo")) ||
              h.includes("monto") ||
              h.includes("importe"),
          );
          if (amountIdx < 0) {
            cargoIdx = headers.findIndex(
              (h) => h === "cargo" || h === "cargos" || h.includes("débito"),
            );
            abonoIdx = headers.findIndex(
              (h) =>
                h === "abono" || h === "abonos" || h.includes("crédito") || h.includes("depósito"),
            );
          }
          if (dateIdx >= 0) break;
        }
      }

      if (dateIdx < 0) continue;

      for (const row of rows) {
        const cells = row.querySelectorAll("td");
        if (cells.length < 3) continue;
        const texts = Array.from(cells).map((c) => (c as HTMLElement).innerText?.trim());
        const dateText = texts[dateIdx] || "";
        if (!/\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(dateText)) continue;

        let amount = "";
        if (amountIdx >= 0) {
          amount = texts[amountIdx] || "";
        } else if (cargoIdx >= 0 || abonoIdx >= 0) {
          const cargo = cargoIdx >= 0 ? texts[cargoIdx] || "" : "";
          const abono = abonoIdx >= 0 ? texts[abonoIdx] || "" : "";
          if (cargo && cargo !== "$0" && cargo !== "0") amount = `-${cargo}`;
          else if (abono) amount = abono;
        }

        results.push({
          date: dateText,
          description: texts[descIdx >= 0 ? descIdx : 1] || "",
          amount,
          balance: saldoIdx >= 0 ? texts[saldoIdx] || "" : "",
        });
      }
    }

    // Strategy 2: Dashboard movement cards
    if (results.length === 0) {
      const movRows = document.querySelectorAll(
        '[class*="movimiento"], [class*="movement"], [class*="transaction"]',
      );
      for (const el of movRows) {
        const text = (el as HTMLElement).innerText || "";
        const dateMatch = text.match(/(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/);
        const amountMatch = text.match(/[+-]?\$[\d.,]+/g);
        if (dateMatch && amountMatch) {
          const lines = text
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);
          const descLine = lines.find(
            (l) => !l.match(/^[+-]?\$/) && !l.match(/^\d{1,2}[/.-]/) && l.length > 2,
          );
          results.push({
            date: dateMatch[1],
            description: descLine || "",
            amount: amountMatch[0],
            balance: amountMatch.length > 1 ? amountMatch[amountMatch.length - 1] : "",
          });
        }
      }
    }

    return results;
  });

  return raw
    .map((r) => {
      const amount = parseChileanAmount(r.amount);
      if (amount === 0) return null;
      return {
        date: normalizeDate(r.date),
        description: r.description,
        amount,
        balance: r.balance ? parseChileanAmount(r.balance) : 0,
        source: MOVEMENT_SOURCE.account,
      } as BankMovement;
    })
    .filter(Boolean) as BankMovement[];
}

// ─── Main scrape function ────────────────────────────────────────

async function scrapeBestado(options: ScraperOptions): Promise<ScrapeResult> {
  const { rut, password, saveScreenshots: doScreenshots = false, onProgress } = options;
  const bank = "bestado";
  const progress = onProgress || (() => {});

  if (!rut || !password) {
    return { success: false, bank, accounts: [], error: "Debes proveer RUT y clave." };
  }

  let browser: Browser | undefined;

  try {
    // Use native Chrome User-Agent and visible window to avoid UA/platform mismatch
    const session = await launchPlaywrightBrowser(options, {
      forceHeadful: true,
      nativeUserAgent: true,
    });
    browser = session.browser;
    const { page, debugLog } = session;

    // 1. Navigate
    debugLog.push("1. Navigating to BancoEstado login...");
    progress("Abriendo sitio del banco...");
    await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await delay(3000);
    await saveShot(page, "01-homepage", doScreenshots, debugLog);

    // 2. Wait for login form
    debugLog.push("2. Waiting for login offcanvas...");
    try {
      await page.locator("input#rut").first().waitFor({ state: "visible", timeout: 20000 });
    } catch {
      await clickByText(page, ["ingresar", "banca en línea", "login"]);
      await delay(3000);
      await page.locator("input#rut").first().waitFor({ state: "visible", timeout: 10000 });
    }
    await saveShot(page, "02-login-form", doScreenshots, debugLog);

    // 3-4. Fill credentials
    debugLog.push("3. Filling RUT...");
    progress("Ingresando RUT...");
    if (!(await fillRut(page, rut))) {
      const ss = (await page.screenshot()).toString("base64");
      return {
        success: false,
        bank,
        accounts: [],
        error: "No se pudo llenar el RUT",
        screenshot: ss,
        debug: debugLog.join("\n"),
      };
    }

    debugLog.push("4. Filling password...");
    progress("Ingresando clave...");
    if (!(await fillPassword(page, password))) {
      const ss = (await page.screenshot()).toString("base64");
      return {
        success: false,
        bank,
        accounts: [],
        error: "No se pudo llenar la clave",
        screenshot: ss,
        debug: debugLog.join("\n"),
      };
    }
    await saveShot(page, "03-credentials", doScreenshots, debugLog);

    // Monitor /loginbff status to detect WAF (403) or backend rejection explicitly
    let loginBffStatus: number | null = null;
    page.on("response", (res) => {
      if (res.url().includes("/loginbff")) {
        loginBffStatus = res.status();
      }
    });

    // 5. Submit
    await delay(1000);
    await dismissHomeModals(page);
    debugLog.push("5. Submitting login...");
    progress("Iniciando sesión...");
    const submitBtn = page.locator("button#btnLogin").first();
    if (await submitBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
      await submitBtn.click();
    } else {
      await page.keyboard.press("Enter");
    }

    // Wait for login offcanvas to close or navigation to private portal
    const panelClosed = await page
      .waitForFunction(
        () => {
          const panel = document.getElementById("sidenavLoginApp");
          const onPublic = window.location.pathname.includes("bancoestado-public");
          return !onPublic || !panel || !panel.classList.contains("open-sidenav");
        },
        { timeout: 25000 },
      )
      .then(() => true)
      .catch(() => false);

    await delay(3000);
    await saveShot(page, "04-post-login", doScreenshots, debugLog);

    // Check visible login errors
    const loginError = await page.evaluate(() => {
      const errorKeywords = [
        "contraseña",
        "clave incorrecta",
        "rut inválido",
        "credenciales",
        "bloqueado",
        "intente nuevamente",
        "reintente",
      ];
      const errorEls = document.querySelectorAll(
        '[class*="error"], [class*="alert"], .input-messages',
      );
      for (const el of errorEls) {
        const text = (el as HTMLElement).innerText?.trim().toLowerCase();
        if (text && errorKeywords.some((kw) => text.includes(kw))) {
          return (el as HTMLElement).innerText?.trim();
        }
      }
      return null;
    });
    if (loginError) {
      const ss = (await page.screenshot()).toString("base64");
      return {
        success: false,
        bank,
        accounts: [],
        error: `Login fallido: ${loginError}`,
        screenshot: ss,
        debug: debugLog.join("\n"),
      };
    }

    const stillOnPublicHome = page.url().includes("bancoestado-public");
    if (!panelClosed || stillOnPublicHome || loginBffStatus === 403) {
      const ss = (await page.screenshot()).toString("base64");
      const reason =
        loginBffStatus === 403
          ? "BancoEstado bloqueó el login con HTTP 403 (Akamai WAF)."
          : "No se pudo completar el inicio de sesión en BancoEstado (la sesión permaneció en el portal público).";
      debugLog.push(`  Login failed: status=${loginBffStatus ?? "unknown"}, url=${page.url()}`);
      return {
        success: false,
        bank,
        accounts: [],
        error: reason,
        screenshot: ss,
        debug: debugLog.join("\n"),
      };
    }

    // Dismiss post-login promo modals
    await dismissHomeModals(page);
    await delay(1000);

    const postLoginUrl = new URL(page.url());
    debugLog.push(`  Login OK! URL: ${postLoginUrl.origin}${postLoginUrl.pathname}`);
    progress("Sesión iniciada correctamente");

    // 6. Balance
    debugLog.push("6. Extracting CuentaRUT balance...");
    progress("Extrayendo saldo CuentaRUT...");
    const balance = await extractBalanceFromDashboard(page, debugLog);
    await saveShot(page, "05-dashboard", doScreenshots, debugLog);

    // 7. Navigate to movements
    debugLog.push("7. Navigating to CuentaRUT movements...");
    progress("Navegando a movimientos CuentaRUT...");
    const navigated = await page.evaluate(() => {
      const links = document.querySelectorAll("a, button");
      for (const el of links) {
        const text = (el as HTMLElement).innerText?.trim().toLowerCase();
        if (
          text === "ir a movimientos" ||
          text === "ver movimientos" ||
          text === "ver más movimientos"
        ) {
          (el as HTMLElement).click();
          return text;
        }
      }
      return null;
    });

    if (navigated) {
      debugLog.push(`  Clicked: "${navigated}"`);
      await delay(5000);
      await dismissHomeModals(page);
    } else if (await clickByText(page, ["cuentas"])) {
      await delay(2000);
      await clickByText(page, ["cuentarut", "cuenta rut", "movimientos", "cartola"]);
      await delay(5000);
      await dismissHomeModals(page);
    }

    await saveShot(page, "06-movements-page", doScreenshots, debugLog);

    // 8. Extract movements with pagination
    debugLog.push("8. Extracting movements...");
    progress("Extrayendo movimientos...");
    const movements = await extractMovements(page);

    for (let i = 0; i < 10; i++) {
      const hasMore = await page.evaluate(() => {
        const btns = document.querySelectorAll("button, a");
        for (const btn of btns) {
          const text = (btn as HTMLElement).innerText?.trim().toLowerCase();
          const el = btn as HTMLButtonElement;
          if (
            (text === "siguiente" ||
              text === "ver más" ||
              text === "cargar más" ||
              text.includes("›")) &&
            !el.disabled
          ) {
            el.click();
            return true;
          }
        }
        return false;
      });
      if (!hasMore) break;
      debugLog.push(`  Pagination: page ${i + 2}`);
      await delay(3000);
      const more = await extractMovements(page);
      if (more.length === 0) break;
      movements.push(...more);
    }

    const deduplicated = deduplicateMovements(movements);
    debugLog.push(`  Total: ${deduplicated.length} unique movements`);
    progress(`Listo — ${deduplicated.length} movimientos totales`);

    await saveShot(page, "07-final", doScreenshots, debugLog);
    const ss = doScreenshots
      ? (await page.screenshot({ fullPage: true })).toString("base64")
      : undefined;

    return standardizeScrapeResult({
      success: true,
      bank,
      accounts: [{ label: "CuentaRUT", balance, movements: deduplicated }],
      creditCards: [],
      screenshot: ss,
      debug: debugLog.join("\n"),
    });
  } catch (error) {
    return {
      success: false,
      bank,
      accounts: [],
      error: `Error del scraper: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

// ─── Export ──────────────────────────────────────────────────────

const bestado: BankScraper = {
  id: "bestado",
  name: "Banco Estado",
  url: "https://www.bancoestado.cl",
  scrape: scrapeBestado,
};

export default bestado;

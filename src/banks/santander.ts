import type { Frame, Page } from "puppeteer-core";
import { extractBalance } from "../actions/balance.js";
import { clickTcTab, extractCreditCardMovements } from "../actions/credit-card.js";
import { extractAccountMovements } from "../actions/extraction.js";
import { clickSubmit, detectLoginError, fillPassword, fillRut } from "../actions/login.js";
import {
  clickByText,
  clickSidebarItem,
  clickWidget,
  dismissBanners,
} from "../actions/navigation.js";
import { paginateAndExtract } from "../actions/pagination.js";
import { detect2FA, waitFor2FA } from "../actions/two-factor.js";
import type { BrowserSession } from "../infrastructure/browser.js";
import { runScraper } from "../infrastructure/scraper-runner.js";
import { createInterceptor } from "../intercept.js";
import type {
  AccountBalance,
  BankMovement,
  BankScraper,
  CreditCardBalance,
  ScrapeResult,
  ScraperOptions,
} from "../types.js";
import { MOVEMENT_SOURCE } from "../types.js";
import {
  closePopups,
  deduplicateMovements,
  delay,
  normalizeDate,
  parseChileanAmount,
} from "../utils.js";

// ─── Santander-specific constants ────────────────────────────────────

const BANK_URL = "https://banco.santander.cl/personas";

// ─── API endpoint prefixes ───────────────────────────────────────
const SANTANDER_CHECKING_API_PREFIX =
  "https://openbanking.santander.cl/account_balances_transactions_and_withholdings_retail/v1/current-accounts/transactions";
const SANTANDER_CC_API_PREFIX =
  "https://api-dsk.santander.cl/perdsk/tarjetasDeCredito/consultaUltimosMovimientos";
const SANTANDER_CC_BILLED_API_PREFIX =
  "https://api-dsk.santander.cl/perdsk/tarjetasDeCredito/estadoCuentaNacional";

// ─── API response normalizers ────────────────────────────────────

interface SantanderCheckingApiMovement {
  transactionDate: string; // "2026-03-19"
  movementAmount: string; // "00000010000000-" (centavos, trailing - = debit)
  chargePaymentFlag: string; // "D" = debit, "H" = haber/credit
  observation: string;
  expandedCode: string;
  newBalance?: string;
}

export function normalizeSantanderCheckingApiMovements(captures: unknown[]): BankMovement[] {
  const movements: BankMovement[] = [];
  for (const capture of captures) {
    const obj = capture as { movements?: SantanderCheckingApiMovement[] };
    const list = obj?.movements;
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      const digits = m.movementAmount.replace(/[^0-9]/g, "");
      const raw = parseInt(digits, 10);
      if (!raw || isNaN(raw)) continue;
      const clp = raw / 100;
      const isDebit = m.chargePaymentFlag === "D" || m.movementAmount.endsWith("-");
      const amount = isDebit ? -clp : clp;
      const description = (m.observation?.trim() || m.expandedCode?.trim() || "").trim();
      let balance = 0;
      if (m.newBalance) {
        const balDigits = m.newBalance.replace(/[^0-9]/g, "");
        balance = Math.round(parseInt(balDigits, 10) / 100);
      }
      movements.push({
        date: normalizeDate(m.transactionDate),
        description,
        amount,
        balance,
        source: MOVEMENT_SOURCE.account,
      });
    }
  }
  return movements;
}

interface SantanderCcApiMovement {
  Fecha: string; // "18/01/2026"
  Comercio: string;
  Descripcion: string;
  Importe: string; // "3.990" (Chilean thousands)
  IndicadorDebeHaber: string; // "D" = debit, "H" = credit
}

export function isSaldoInicial(description: string): boolean {
  return /saldo\s+inicial/i.test(description);
}

export function normalizeSantanderUnbilledApiMovements(captures: unknown[]): BankMovement[] {
  const movements: BankMovement[] = [];
  for (const capture of captures) {
    const obj = capture as { DATA?: { MatrizMovimientos?: SantanderCcApiMovement[] } };
    const list = obj?.DATA?.MatrizMovimientos;
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      const raw = parseChileanAmount(m.Importe);
      if (!raw || isNaN(raw)) continue;
      const isDebit = m.IndicadorDebeHaber === "D";
      const amount = isDebit ? -raw : raw;
      const description = (m.Comercio?.trim() || m.Descripcion?.trim() || "").trim();
      if (isSaldoInicial(description)) continue;
      movements.push({
        date: normalizeDate(m.Fecha),
        description,
        amount,
        balance: 0,
        source: MOVEMENT_SOURCE.credit_card_unbilled,
      });
    }
  }
  return movements;
}

interface SantanderBilledApiMovement {
  FechaTxs: string; // "2026-01-28"
  NombreComercio: string;
  MontoTxs: string; // "0000833685" or "50.000" (Chilean thousands, leading zeros)
  NumeroCuotas: string; // "00"
  TotalCuotas: string; // "00"
}

export function normalizeSantanderBilledApiMovements(captures: unknown[]): BankMovement[] {
  const movements: BankMovement[] = [];
  for (const capture of captures) {
    const path = (capture as Record<string, unknown>)?.DATA as Record<string, unknown> | undefined;
    const response = path?.AS_TIB_WM02_CONEstCtaNacional_Response as
      | Record<string, unknown>
      | undefined;
    const output = response?.OUTPUT as Record<string, unknown> | undefined;
    const list = output?.Matriz as SantanderBilledApiMovement[] | undefined;
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      // Strip leading zeros + dots (Chilean thousands separator), parse as integer pesos
      const cleaned = m.MontoTxs.replace(/^0+/, "").replace(/\./g, "") || "0";
      const raw = parseInt(cleaned, 10);
      if (!raw || isNaN(raw)) continue;
      if (isSaldoInicial(m.NombreComercio)) continue;
      const isPayment = m.NombreComercio.toLowerCase().includes("monto cancelado");
      const amount = isPayment ? raw : -raw;
      const totalCuotas = parseInt(m.TotalCuotas.replace(/^0+/, "") || "0", 10);
      const currentCuota = parseInt(m.NumeroCuotas.replace(/^0+/, "") || "0", 10);
      const installments =
        totalCuotas > 0
          ? `${String(currentCuota).padStart(2, "0")}/${String(totalCuotas).padStart(2, "0")}`
          : undefined;
      movements.push({
        date: normalizeDate(m.FechaTxs),
        description: m.NombreComercio,
        amount,
        balance: 0,
        source: MOVEMENT_SOURCE.credit_card_billed,
        ...(installments ? { installments } : {}),
      });
    }
  }
  return movements;
}

// Sidebar menu IDs — generated by Santander's Angular framework, may change
const SIDEBAR = {
  cuentas: "#menu-uid-0410",
  movimientos: "#menu-uid-0413",
  tarjetas: "#menu-uid-0420",
  misTc: ["#menu-uid-0421", "#menu-uid-042182"],
  maxX: 300,
};

const LOGIN_SELECTORS = {
  rutSelectors: ["#rut"],
  passwordSelectors: ["#pass"],
  rutFormat: "clean" as const,
};

const TWO_FACTOR_CONFIG = {
  timeoutEnvVar: "SANTANDER_2FA_TIMEOUT_SEC",
  frameFn: async (page: Page) => {
    const handle = await page.$("iframe#login-frame");
    return handle ? await handle.contentFrame() : null;
  },
};

const CREDIT_CARD_SLIDES = "lib-carousel .swiper-slide";

// ─── Santander-specific helpers ──────────────────────────────────────

type MovementAccount = { index: number; label: string };

async function getLoginFrame(page: Page): Promise<Frame | null> {
  const handle = await page.$("iframe#login-frame");
  return handle ? await handle.contentFrame() : null;
}

/**
 * Parses a Santander account carousel slide text into a readable label.
 */
export function parseSantanderAccountSlideLabel(text: string, index: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  const typeMatch = cleaned.match(/Cuenta\s+(Corriente|Vista|Ahorro|D[óo]lar(?:es)?)/i);
  const numberMatch = cleaned.match(/\d(?:[\s.-]\d+){2,}/);
  const type = typeMatch ? `Cuenta ${typeMatch[1]}` : "Cuenta";
  const number = numberMatch ? numberMatch[0].replace(/\s+/g, " ").trim() : `#${index + 1}`;
  return `${type} ${number}`.trim();
}

/**
 * Builds a single AccountBalance entry with deduplicated movements and resolved balance.
 */
export function buildSantanderAccountBalance(
  label: string | undefined,
  rawMovements: BankMovement[],
  fallbackBalance?: number,
): AccountBalance {
  const movements = deduplicateMovements(rawMovements);
  const withBalance = movements.find((m) => (m.balance ?? 0) > 0);
  const balance = withBalance?.balance ?? fallbackBalance;
  return {
    ...(label ? { label } : {}),
    ...(balance !== undefined ? { balance } : {}),
    movements,
  };
}

export interface RawSantanderLimitSection {
  header: string;
  available: string | null;
  used: string | null;
  total: string | null;
  currency: "CLP" | "USD";
}

/**
 * Parses a USD amount formatted in Santander's Chilean locale ("." thousands, "," decimals).
 */
export function parseSantanderUsdAmount(text?: string | null): number {
  const raw = (text ?? "").trim();
  if (!raw) return 0;
  const clean = raw.replace(/[^0-9.,-]/g, "");
  const normalized = clean.replace(/\./g, "").replace(",", ".");
  const amount = Number.parseFloat(normalized);
  return Number.isNaN(amount) ? 0 : amount;
}

/**
 * Pure transform from scraped `.balance__container` sections into national/international limits.
 */
export function parseSantanderCreditCardLimits(
  sections: RawSantanderLimitSection[],
): Pick<CreditCardBalance, "national" | "international"> {
  const result: Pick<CreditCardBalance, "national" | "international"> = {};

  for (const section of sections) {
    if (!section.available && !section.used && !section.total) continue;

    if (section.currency === "USD") {
      result.international = {
        used: Math.abs(parseSantanderUsdAmount(section.used)),
        available: parseSantanderUsdAmount(section.available),
        total: parseSantanderUsdAmount(section.total),
        currency: "USD",
      };
      continue;
    }

    result.national = {
      used: Math.abs(parseChileanAmount(section.used || "0")),
      available: parseChileanAmount(section.available || "0"),
      total: parseChileanAmount(section.total || "0"),
    };
  }

  return result;
}

async function extractActiveCreditCardLimits(
  page: Page,
): Promise<Pick<CreditCardBalance, "national" | "international">> {
  const sections = await page.evaluate((): RawSantanderLimitSection[] => {
    const normalizeText = (value?: string | null) => value?.replace(/\s+/g, " ").trim() || "";
    return Array.from(document.querySelectorAll(".card-detail .balance__container")).map(
      (section) => {
        const header = normalizeText(
          (section.querySelector(".header .big") as HTMLElement | null)?.innerText ||
            (section.querySelector(".header") as HTMLElement | null)?.innerText,
        );
        const text = normalizeText((section as HTMLElement).innerText);
        const available = text.match(/Disponible\s+(?:USD|\$)?\s*([\d.,]+)/i)?.[1] || null;
        const used = text.match(/Utilizado\s+(?:USD|\$)?\s*([\d.,]+)/i)?.[1] || null;
        const total = text.match(/Autorizado\s+(?:USD|\$)?\s*([\d.,]+)/i)?.[1] || null;
        const currency: "CLP" | "USD" =
          header.toLowerCase().includes("dólar") || header.toLowerCase().includes("dolar")
            ? "USD"
            : "CLP";
        return { header, available, used, total, currency };
      },
    );
  });

  return parseSantanderCreditCardLimits(sections);
}

async function listMovementAccounts(page: Page): Promise<MovementAccount[]> {
  const slideTexts = await page.evaluate(() => {
    const slides = Array.from(document.querySelectorAll("#tabs-carousel-movs .swiper-slide"));
    return slides.map(
      (slide) => (slide as HTMLElement).innerText?.replace(/\s+/g, " ").trim() || "",
    );
  });
  const out: MovementAccount[] = [];
  for (let i = 0; i < slideTexts.length; i++) {
    if (!slideTexts[i]) continue;
    out.push({ index: i, label: parseSantanderAccountSlideLabel(slideTexts[i], i) });
  }
  return out;
}

async function getActiveMovementAccountIndex(page: Page): Promise<number> {
  return await page.evaluate(() => {
    const slides = Array.from(document.querySelectorAll("#tabs-carousel-movs .swiper-slide"));
    return slides.findIndex((s) => (s as HTMLElement).className.includes("swiper-slide-active"));
  });
}

async function selectMovementAccount(page: Page, index: number): Promise<boolean> {
  const clicked = await page.evaluate((targetIndex: number) => {
    const byAria = document.querySelector(
      `#tabs-carousel-movs [aria-label='Go to slide ${targetIndex + 1}']`,
    ) as HTMLElement | null;
    if (byAria) {
      byAria.click();
      return true;
    }

    const dots = Array.from(
      document.querySelectorAll("#tabs-carousel-movs .swiper-pagination-bullet"),
    );
    if (dots[targetIndex]) {
      (dots[targetIndex] as HTMLElement).click();
      return true;
    }

    const slides = Array.from(document.querySelectorAll("#tabs-carousel-movs .swiper-slide"));
    if (slides[targetIndex]) {
      const slide = slides[targetIndex] as HTMLElement;
      const clickable =
        (slide.querySelector(
          ".container-account, .container-account-ccc, .container-image",
        ) as HTMLElement | null) || slide;
      clickable.click();
      return true;
    }
    return false;
  }, index);

  if (!clicked) return false;
  await delay(1200);

  // Verify the correct slide activated
  const verify = async () =>
    page.evaluate(() => {
      const slides = Array.from(document.querySelectorAll("#tabs-carousel-movs .swiper-slide"));
      return slides.findIndex((s) => (s as HTMLElement).className.includes("swiper-slide-active"));
    });

  if ((await verify()) === index) return true;
  await delay(1800);
  return (await verify()) === index;
}

async function navigateToMovements(page: Page, debugLog: string[]): Promise<void> {
  // Try sidebar: Cuentas → Movimientos
  const cuentasClicked = await clickSidebarItem(page, [SIDEBAR.cuentas], ["cuentas"], SIDEBAR.maxX);
  if (cuentasClicked) {
    debugLog.push("  Sidebar: Cuentas");
    await delay(2000);
  }

  const movClicked = await clickSidebarItem(
    page,
    [SIDEBAR.movimientos],
    ["movimientos"],
    SIDEBAR.maxX,
  );
  if (movClicked) {
    debugLog.push("  Sidebar: Movimientos");
    await delay(4500);
    return;
  }

  // Fallback: click account widget on dashboard
  const widgetSel = await clickWidget(
    page,
    [
      "#cuentas .box-product",
      "#cuentas .mat-ripple.box-product",
      "#cuentas .datos",
      "#cuentas .product-container .mat-ripple",
    ],
    4500,
  );
  if (widgetSel) {
    debugLog.push(`  Account widget: ${widgetSel}`);
    return;
  }

  // Last resort: TC movements widget
  const tcWidget = await clickWidget(
    page,
    [
      "#tarjetas-creditos .movement",
      "#tarjetas-creditos .menu-popup .movement",
      "#tarjetas-creditos .container-hover .movement",
    ],
    4500,
  );
  if (tcWidget) {
    debugLog.push(`  TC widget: ${tcWidget}`);
  } else {
    debugLog.push("  No direct movement entry point found from dashboard.");
  }
}

async function navigateToCreditCardSection(page: Page, debugLog: string[]): Promise<boolean> {
  // Open Tarjetas submenu
  const tarjetasClicked = await clickSidebarItem(
    page,
    [SIDEBAR.tarjetas],
    ["tarjetas"],
    SIDEBAR.maxX,
  );
  if (tarjetasClicked) {
    debugLog.push("  Tarjetas menu opened");
    await delay(1500);
  }

  // Click "Mis Tarjetas de Crédito"
  const tcClicked = await clickSidebarItem(
    page,
    SIDEBAR.misTc,
    ["mis tarjetas de crédito", "mis tarjetas de credito"],
    SIDEBAR.maxX,
  );
  if (tcClicked) {
    debugLog.push("  Opened 'Mis Tarjetas de Credito'");
    await delay(3500);
  }

  if (page.url().toLowerCase().includes("saldos_tc")) return true;

  // Fallback: dashboard TC widget
  const widget = await clickWidget(page, [
    "#tarjetas-creditos .movement",
    "#tarjetas-creditos .container-hover .movement",
    "#tarjetas-creditos .menu-popup .movement",
  ]);
  if (widget) {
    debugLog.push("  Opened TC from dashboard widget");
  }

  return page.url().toLowerCase().includes("saldos_tc");
}

// ─── Main scrape function ────────────────────────────────────────────

async function scrapeSantander(
  session: BrowserSession,
  options: ScraperOptions,
): Promise<ScrapeResult> {
  const { rut, password, saveScreenshots: doScreenshots, onProgress } = options;
  const { page, debugLog, screenshot: doSave } = session;
  const bank = "santander";
  const progress = onProgress || (() => {});

  // Install API interceptor before first page.goto()
  const interceptor = await createInterceptor(page, [
    { id: "santander-checking", urlPrefix: SANTANDER_CHECKING_API_PREFIX },
    { id: "santander-credit-card-unbilled", urlPrefix: SANTANDER_CC_API_PREFIX },
    { id: "santander-credit-card-billed", urlPrefix: SANTANDER_CC_BILLED_API_PREFIX },
  ]);

  // 1. Navigate
  debugLog.push("1. Navigating to Santander...");
  progress("Abriendo sitio del banco...");
  await page.goto(BANK_URL, { waitUntil: "networkidle2", timeout: 30000 });
  await delay(2000);
  await dismissBanners(page);
  await doSave(page, "01-homepage");

  // 2. Open login
  debugLog.push("2. Opening login form...");
  const loginOpened =
    (await page
      .$eval("#btnIngresar", (el) => {
        (el as HTMLElement).click();
        return true;
      })
      .catch(() => false)) ||
    (await clickByText(page, [
      "ingresar",
      "acceso clientes",
      "banco en linea",
      "iniciar sesión",
      "iniciar sesion",
    ]));

  if (!loginOpened) {
    const ss = await page.screenshot({ encoding: "base64" });
    return {
      success: false,
      bank,
      accounts: [],
      error: "No se encontró el botón de ingreso.",
      screenshot: ss as string,
      debug: debugLog.join("\n"),
    };
  }

  await delay(3500);
  await doSave(page, "02-login");

  // Detect login iframe
  const loginFrame = await getLoginFrame(page);
  const ctx = loginFrame || page;
  if (loginFrame) {
    debugLog.push("  Login iframe detectado.");
  }

  // Wait for login inputs
  try {
    await ctx.waitForSelector("#rut", { timeout: 15000 });
    await ctx.waitForSelector("#pass", { timeout: 15000 });
  } catch {
    const ss = await page.screenshot({ encoding: "base64" });
    return {
      success: false,
      bank,
      accounts: [],
      error: "No cargaron los campos de login (#rut/#pass).",
      screenshot: ss as string,
      debug: debugLog.join("\n"),
    };
  }

  // 3-5. Login
  debugLog.push("3. Filling RUT...");
  progress("Ingresando RUT...");
  const rutOk = await fillRut(ctx, rut, LOGIN_SELECTORS);
  if (!rutOk) {
    const ss = await page.screenshot({ encoding: "base64" });
    return {
      success: false,
      bank,
      accounts: [],
      error: "No se encontró campo de RUT.",
      screenshot: ss as string,
      debug: debugLog.join("\n"),
    };
  }
  await delay(3500);

  debugLog.push("4. Filling password...");
  const passOk = await fillPassword(ctx, password, LOGIN_SELECTORS);
  if (!passOk) {
    const ss = await page.screenshot({ encoding: "base64" });
    return {
      success: false,
      bank,
      accounts: [],
      error: "No se encontró campo de clave.",
      screenshot: ss as string,
      debug: debugLog.join("\n"),
    };
  }
  await delay(700);

  debugLog.push("5. Submitting login...");
  progress("Iniciando sesión...");
  await clickSubmit(ctx, page, LOGIN_SELECTORS);
  await delay(7000);
  await doSave(page, "03-post-login");

  // 2FA check
  if (await detect2FA(page, TWO_FACTOR_CONFIG)) {
    const approved = await waitFor2FA(page, debugLog, TWO_FACTOR_CONFIG);
    await doSave(page, "03b-after-2fa");
    if (!approved) {
      const ss = await page.screenshot({ encoding: "base64" });
      return {
        success: false,
        bank,
        accounts: [],
        error: "Timeout esperando aprobación de 2FA.",
        screenshot: ss as string,
        debug: debugLog.join("\n"),
      };
    }
  }

  // Login error check
  const loginError = await detectLoginError(page, await getLoginFrame(page));
  if (loginError) {
    const ss = await page.screenshot({ encoding: "base64" });
    return {
      success: false,
      bank,
      accounts: [],
      error: `Error del banco: ${loginError}`,
      screenshot: ss as string,
      debug: debugLog.join("\n"),
    };
  }

  debugLog.push("6. Login OK.");
  progress("Sesión iniciada correctamente");
  await closePopups(page);

  // 7. Navigate to movements
  debugLog.push("7. Navigating to movements...");
  progress("Extrayendo movimientos de cuenta...");
  await navigateToMovements(page, debugLog);
  await delay(4000);
  await doSave(page, "04-movements");

  // Multi-account handling: extract API (or HTML fallback) per account slide
  const detectedAccounts = await listMovementAccounts(page);
  if (detectedAccounts.length > 0) {
    debugLog.push(`  Accounts: ${detectedAccounts.map((a) => a.label).join(" | ")}`);
  }

  const accountTargets: MovementAccount[] =
    detectedAccounts.length > 0 ? detectedAccounts : [{ index: 0, label: "" }];
  const accountResults: AccountBalance[] = [];
  let initialCheckingConsumed = false;

  for (const account of accountTargets) {
    const accountName = account.label || `Cuenta #${account.index + 1}`;
    const activeIndex =
      detectedAccounts.length > 1 ? await getActiveMovementAccountIndex(page) : account.index;

    let checkingCaptures: unknown[];
    if (detectedAccounts.length > 1 && activeIndex !== account.index) {
      const after = interceptor.getAll("santander-checking").length;
      const switched = await selectMovementAccount(page, account.index);
      if (!switched) {
        debugLog.push(`  Could not switch to ${accountName}`);
        continue;
      }
      checkingCaptures = await interceptor.waitFor("santander-checking", 10_000, after);
    } else {
      const after = initialCheckingConsumed ? interceptor.getAll("santander-checking").length : 0;
      checkingCaptures = await interceptor.waitFor("santander-checking", 10_000, after);
      initialCheckingConsumed = true;
    }

    let acctMovements: BankMovement[] = [];
    if (checkingCaptures.length > 0) {
      debugLog.push(`  ${accountName} API: ${checkingCaptures.length} response(s) captured`);
      acctMovements = normalizeSantanderCheckingApiMovements(checkingCaptures);
    }

    if (acctMovements.length === 0) {
      debugLog.push(`  ${accountName}: no API data, falling back to HTML extraction`);
      acctMovements = await paginateAndExtract(page, extractAccountMovements, debugLog);
    }

    const hasMovementBalance = acctMovements.some((m) => (m.balance ?? 0) > 0);
    const fallbackBalance = hasMovementBalance ? undefined : await extractBalance(page);
    const accountEntry = buildSantanderAccountBalance(
      account.label || undefined,
      acctMovements,
      fallbackBalance,
    );
    accountResults.push(accountEntry);

    const balStr =
      accountEntry.balance !== undefined
        ? `$${accountEntry.balance.toLocaleString("es-CL")}`
        : "not found";
    debugLog.push(
      `  ${accountName}: ${accountEntry.movements.length} movement(s), balance ${balStr}`,
    );
  }

  // 7b. Credit card movements
  debugLog.push("7b. Navigating to credit card movements...");
  progress("Extrayendo movimientos de tarjeta de crédito...");
  const creditCards: CreditCardBalance[] = [];
  const tcReady = await navigateToCreditCardSection(page, debugLog);
  if (tcReady) {
    const cards = await page.$$eval(CREDIT_CARD_SLIDES, (slides) =>
      slides.flatMap((slide, index) => {
        const product = slide.querySelector("lib-slide-tcr .container-tcr");
        if (!product) return [];
        const name = product.querySelector("p")?.textContent?.trim() || "Tarjeta de crédito";
        const suffix = product
          .querySelector(".product")
          ?.textContent?.match(/\d{4}\s*$/)?.[0]
          .trim();
        const card = suffix ? `****${suffix}` : undefined;
        return [{ index, card, label: card ? `${name} ${card}` : `${name} #${index + 1}` }];
      }),
    );
    const tabs = [
      {
        tab: "unbilled",
        title: "movimientos por facturar",
        normalize: normalizeSantanderUnbilledApiMovements,
      },
      {
        tab: "billed",
        title: "movimientos facturados",
        normalize: normalizeSantanderBilledApiMovements,
      },
    ] as const;

    const selectCardSlide = async (index: number, label: string): Promise<boolean> => {
      const isActive = await page.$$eval(
        CREDIT_CARD_SLIDES,
        (slides, i) => slides[i]?.classList.contains("swiper-slide-active"),
        index,
      );
      if (isActive) return true;

      const bullet = `lib-carousel .swiper-pagination-bullet[aria-label="Go to slide ${index + 1}"]`;
      const selected = await page
        .$eval(bullet, (el) => (el as HTMLElement).click())
        .then(() =>
          page.waitForFunction(
            (selector, i) =>
              document.querySelectorAll(selector)[i]?.classList.contains("swiper-slide-active"),
            { timeout: 5000 },
            CREDIT_CARD_SLIDES,
            index,
          ),
        )
        .catch(() => null);
      if (!selected) {
        debugLog.push(`  Could not select credit card: ${label}`);
        return false;
      }
      await selected.dispose();
      await delay(1000);
      return true;
    };

    const cardEntries: Array<{
      index: number;
      card?: string;
      label: string;
      entry: CreditCardBalance;
      movements: BankMovement[];
    }> = cards.map(({ index, card, label }) => {
      const movements: BankMovement[] = [];
      const entry: CreditCardBalance = { label, movements };
      creditCards.push(entry);
      return { index, card, label, entry, movements };
    });

    // Pass 1: read national/international limits while still on the saldos_tc summary view
    for (const item of cardEntries) {
      if (!(await selectCardSlide(item.index, item.label))) continue;
      const limits = await extractActiveCreditCardLimits(page);
      if (limits.national) item.entry.national = limits.national;
      if (limits.international) item.entry.international = limits.international;
      if (limits.national || limits.international) {
        const natStr = limits.national
          ? `CLP avail=$${limits.national.available.toLocaleString("es-CL")}/total=$${limits.national.total.toLocaleString("es-CL")}`
          : "no CLP";
        const intStr = limits.international
          ? `USD avail=${limits.international.available}/total=${limits.international.total}`
          : "no USD";
        debugLog.push(`  Credit card ${item.label} limits: ${natStr}; ${intStr}`);
      }
    }

    // Pass 2: extract unbilled and billed movements per card (reverse order reuses last active slide)
    for (const item of [...cardEntries].reverse()) {
      if (!(await selectCardSlide(item.index, item.label))) continue;

      for (const { tab, title, normalize } of tabs) {
        const endpoint = `santander-credit-card-${tab}`;
        const after = interceptor.getAll(endpoint).length;
        if (!(await clickTcTab(page, title))) {
          debugLog.push(`  Credit card ${item.label}: could not open ${title}`);
          continue;
        }
        const captures = await interceptor.waitFor(endpoint, 10_000, after);
        const rows = captures.length
          ? normalize(captures)
          : await extractCreditCardMovements(page, tab);
        item.movements.push(
          ...rows.map((row) => ({ ...row, ...(item.card ? { card: item.card } : {}) })),
        );
        debugLog.push(
          `  Credit card ${item.label} (${tab}, ${captures.length ? "API" : "HTML"}): ${rows.length} movement(s)`,
        );
      }
    }
    if (!cards.length) debugLog.push("  No credit cards found in the carousel.");
  } else {
    debugLog.push("  Could not open credit card section.");
  }

  const accountMovementCount = accountResults.reduce((sum, acct) => sum + acct.movements.length, 0);
  const cardMovementCount = creditCards.reduce(
    (sum, card) => sum + (card.movements?.length ?? 0),
    0,
  );
  const movementCount = accountMovementCount + cardMovementCount;
  debugLog.push(
    `8. Extracted ${movementCount} movement(s) across ${accountResults.length} account(s) and ${creditCards.length} card(s)`,
  );
  progress(`Listo — ${movementCount} movimientos totales`);

  await doSave(page, "05-final");
  const ss = doScreenshots
    ? ((await page.screenshot({ encoding: "base64", fullPage: true })) as string)
    : undefined;

  return {
    success: true,
    bank,
    accounts: accountResults,
    creditCards,
    screenshot: ss,
    debug: debugLog.join("\n"),
  };
}

// ─── Export ──────────────────────────────────────────────────────────

const santander: BankScraper = {
  id: "santander",
  name: "Banco Santander",
  url: BANK_URL,
  scrape: (options) => runScraper("santander", options, {}, scrapeSantander),
};

export default santander;

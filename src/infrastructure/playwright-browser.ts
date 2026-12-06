import { type Browser, chromium, type Page } from "playwright-core";
import type { ScraperOptions } from "../types.js";
import { DebugLog, findChrome } from "../utils.js";
import { buildChromeArgs, DEFAULT_UA } from "./browser.js";

export interface PlaywrightSession {
  browser: Browser;
  page: Page;
  debugLog: string[];
}

/**
 * Launches a Playwright Chromium session sharing the same Chrome discovery,
 * sandbox defaults, and anti-automation setup as Puppeteer scrapers.
 */
export async function launchPlaywrightBrowser(
  options: Pick<ScraperOptions, "chromePath" | "headful" | "onDebug">,
  extraArgs: string[] = [],
): Promise<PlaywrightSession> {
  const { chromePath, headful, onDebug } = options;
  const debugLog: string[] = onDebug ? new DebugLog(onDebug) : [];

  const execPath = findChrome(chromePath);
  if (!execPath) {
    throw new Error(
      "No se encontró Chrome/Chromium. Instala Google Chrome o pasa chromePath.\n" +
        "  Ubuntu/Debian: sudo apt install google-chrome-stable\n" +
        "  macOS: brew install --cask google-chrome",
    );
  }

  const browser = await chromium.launch({
    executablePath: execPath,
    headless: !headful,
    args: buildChromeArgs(extraArgs),
  });

  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    userAgent: DEFAULT_UA,
  });

  // Hide automation signals
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
  });

  const page = await context.newPage();
  return { browser, page, debugLog };
}

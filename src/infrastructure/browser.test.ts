import { describe, expect, it } from "vitest";
import { buildChromeArgs } from "./browser.js";

describe("buildChromeArgs", () => {
  it("enables Chrome sandbox by default (no --no-sandbox flags)", () => {
    const args = buildChromeArgs([], {});
    expect(args).not.toContain("--no-sandbox");
    expect(args).not.toContain("--disable-setuid-sandbox");
    expect(args).toContain("--disable-blink-features=AutomationControlled");
  });

  it("includes --no-sandbox flags only when CHROME_NO_SANDBOX is 1 or true", () => {
    expect(buildChromeArgs([], { CHROME_NO_SANDBOX: "1" })).toEqual(
      expect.arrayContaining(["--no-sandbox", "--disable-setuid-sandbox"]),
    );
    expect(buildChromeArgs([], { CHROME_NO_SANDBOX: "true" })).toEqual(
      expect.arrayContaining(["--no-sandbox", "--disable-setuid-sandbox"]),
    );
    expect(buildChromeArgs([], { CHROME_NO_SANDBOX: "0" })).not.toContain("--no-sandbox");
  });

  it("appends bank-specific extra arguments", () => {
    const args = buildChromeArgs(["--disable-notifications"], {});
    expect(args).toContain("--disable-notifications");
  });
});

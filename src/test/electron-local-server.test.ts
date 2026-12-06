import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { resolveClientAsset, wrapClientHtml } = require("../../electron/local-server.cjs") as {
  resolveClientAsset: (clientDirectory: string, requestPath: string) => string | null;
  wrapClientHtml: (html: string, stylesheetPath: string) => string;
};
const { normalizePropertyId } = require("../../electron/property-code.cjs") as {
  normalizePropertyId: (propertyId: unknown) => string;
};

describe("Electron local asset server", () => {
  it("resolves client assets beneath the bundled client directory", () => {
    const root = path.resolve("release-test", "client");

    expect(resolveClientAsset(root, "/assets/app.js")).toBe(path.join(root, "assets", "app.js"));
  });

  it("rejects encoded path traversal and malformed paths", () => {
    const root = path.resolve("release-test", "client");

    expect(resolveClientAsset(root, "/%2e%2e/private.json")).toBeNull();
    expect(resolveClientAsset(root, "/assets/%E0%A4%A")).toBeNull();
  });

  it("wraps client-only router state in a complete HTML document", () => {
    const routerHtml =
      '<script>self.$_TSR={};self.$_TSR.router={scripts:[{attrs:{src:"/assets/index-main.js"}}]}</script>';
    const shell = wrapClientHtml(routerHtml, "/assets/styles-main.css");

    expect(shell).toMatch(/^<!doctype html><html lang="en">/);
    expect(shell).toContain('<link rel="stylesheet" href="/assets/styles-main.css"/>');
    expect(shell).toContain(routerHtml);
    expect(shell).toContain('<script type="module" async src="/assets/index-main.js"></script>');
  });

  it("leaves complete HTML documents unchanged", () => {
    const document = "<!doctype html><html><body>ready</body></html>";

    expect(wrapClientHtml(document, "")).toBe(document);
  });

  it("accepts readable property codes with spaces but rejects path separators", () => {
    expect(normalizePropertyId(" sample lodge property ")).toBe("SAMPLE LODGE PROPERTY");
    expect(() => normalizePropertyId("../other-property")).toThrow("property code is invalid");
  });
});

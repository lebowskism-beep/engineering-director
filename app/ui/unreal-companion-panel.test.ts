import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UnrealCompanionPanel } from "./unreal-companion-panel";

describe("UnrealCompanionPanel", () => {
  it("renders the owner/admin pairing and device-management controls", () => {
    const html = renderToStaticMarkup(createElement(UnrealCompanionPanel, {
      tenantId: "10000000-0000-4000-8000-000000000001",
      canManage: true,
    }));

    expect(html).toContain("Unreal companion devices");
    expect(html).toContain("New companion name");
    expect(html).toContain("Start pairing");
    expect(html).toContain("Registered Unreal projects");
    expect(html).toContain("Loading registered projects…");
    expect(html).toContain("Loading registered projects…");
    expect(html).toContain("Loading registered devices…");
    expect(html).toContain("live connection and Unreal Editor integration are still under development");
  });

  it("renders nothing for a tenant member without device-management privileges", () => {
    const html = renderToStaticMarkup(createElement(UnrealCompanionPanel, {
      tenantId: "10000000-0000-4000-8000-000000000001",
      canManage: false,
    }));

    expect(html).toBe("");
  });
});

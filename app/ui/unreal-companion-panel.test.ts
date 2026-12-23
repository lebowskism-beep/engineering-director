import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isCompanionCommandCancellable, UnrealCompanionPanel } from "./unreal-companion-panel";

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
    expect(html).toContain("Loading registered devices…");
    expect(html).toContain("continuous Editor automation is still under development");
    expect(html).toContain("Commands expire after two minutes");
  });

  it("allows cancellation only while a command is pending or claimed", () => {
    expect(isCompanionCommandCancellable({ state: "pending" })).toBe(true);
    expect(isCompanionCommandCancellable({ state: "claimed" })).toBe(true);
    expect(isCompanionCommandCancellable({ state: "completed" })).toBe(false);
    expect(isCompanionCommandCancellable({ state: "failed" })).toBe(false);
    expect(isCompanionCommandCancellable({ state: "cancelled" })).toBe(false);
    expect(isCompanionCommandCancellable({ state: "expired" })).toBe(false);
  });

  it("renders nothing for a tenant member without device-management privileges", () => {
    const html = renderToStaticMarkup(createElement(UnrealCompanionPanel, {
      tenantId: "10000000-0000-4000-8000-000000000001",
      canManage: false,
    }));

    expect(html).toBe("");
  });
});

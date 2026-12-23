import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UnrealCompanionPanel } from "./unreal-companion-panel";

describe("UnrealCompanionPanel", () => {
  it("renders the admin device inventory and accurately labels unfinished companion transport", () => {
    const html = renderToStaticMarkup(createElement(UnrealCompanionPanel, {
      tenantId: "10000000-0000-4000-8000-000000000001",
      canManage: true,
    }));
    expect(html).toContain("Unreal companion devices");
    expect(html).toContain("Review paired local companions");
    expect(html).toContain("desktop companion and secure live connection are still under development");
    expect(html).toContain("No paired companions");
  });

  it("renders nothing for members without device-management privileges", () => {
    const html = renderToStaticMarkup(createElement(UnrealCompanionPanel, {
      tenantId: "10000000-0000-4000-8000-000000000001",
      canManage: false,
    }));
    expect(html).toBe("");
  });
});

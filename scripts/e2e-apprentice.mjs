import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseURL = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const browser = await chromium.launch({ headless: true });
const failures = [];

async function installAuthAndAppMocks(page, signedIn) {
  const chatConversations = [];
  const chatMessages = [];
  let nextConversationId = 1;
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const known = pathname.startsWith("/api/auth/")
      || pathname === "/api/tenants"
      || pathname === "/api/workspaces"
      || pathname.startsWith("/api/workspaces/")
      || pathname === "/api/local-model/status"
      || pathname === "/api/preferences/model";
    if (known) {
      await route.fallback();
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
  });

  await page.route("**/api/chat/conversations**", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ conversations: chatConversations }) });
      return;
    }
    if (route.request().method() === "POST") {
      const now = new Date().toISOString();
      const conversation = {
        id: `66000000-0000-4000-8000-${String(nextConversationId++).padStart(12, "0")}`,
        title: "New conversation",
        status: "active",
        nextSequence: 1,
        createdAt: now,
        updatedAt: now,
      };
      chatConversations.unshift(conversation);
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ conversation }) });
      return;
    }
    await route.fulfill({ status: 405, contentType: "application/json", body: JSON.stringify({ error: "Unsupported method" }) });
  });
  await page.route("**/api/chat/messages**", async (route) => {
    const conversationId = new URL(route.request().url()).searchParams.get("conversationId");
    const messages = chatMessages.filter((message) => message.conversationId === conversationId);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ messages }) });
  });
  await page.route("**/api/chat/handoff**", async (route) => {
    if (route.request().method() === "DELETE") {
      const assignmentId = new URL(route.request().url()).searchParams.get("assignmentId");
      const pendingMessage = [...chatMessages].reverse().find((message) =>
        message.role === "user" && message.provenance?.assignmentId === assignmentId);
      if (!pendingMessage) {
        await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "Assignment not found" }) });
        return;
      }
      chatMessages.push({
        id: "77000000-0000-4000-8000-000000000008",
        conversationId: pendingMessage.conversationId,
        sequence: chatMessages.length + 1,
        turnId: pendingMessage.turnId,
        role: "assistant",
        content: "You cancelled this Nova handoff.",
        provenance: { source: "nova-chat-handoff", outcome: "cancelled", assignmentId },
        createdAt: new Date().toISOString(),
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ assignmentId, status: "cancelled", cancelled: true }),
      });
      return;
    }
    const request = route.request().postDataJSON();
    chatMessages.push({
      id: "77000000-0000-4000-8000-000000000007",
      conversationId: request.conversationId,
      sequence: chatMessages.length + 1,
      turnId: request.turnId,
      role: "user",
      content: request.userMessage,
      provenance: { source: "nova-chat-handoff", assignmentId: request.assignmentId, expiresAt: request.expiresAt },
      createdAt: new Date().toISOString(),
    });
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ assignmentId: request.assignmentId, status: "pending", transport: "interactive-handoff", billingPolicy: "free-only" }),
    });
  });

  await page.route("**/api/auth/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/get-session")) {
      const now = new Date().toISOString();
      const user = signedIn ? {
        id: "e2e-user",
        email: "apprentice-e2e@example.test",
        name: "Apprentice Tester",
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      } : null;
      const session = signedIn ? {
        id: "e2e-session",
        userId: "e2e-user",
        token: "e2e-session-token",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        createdAt: now,
        updatedAt: now,
      } : null;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ session, user }) });
      return;
    }
    if (pathname.endsWith("/token")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ token: "e2e-bearer-token" }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });

  await page.route("**/api/tenants**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tenants: [{ tenantId: "tenant-e2e", name: "Personal workspace", role: "owner" }] }),
    });
  });
  const externalAgentGrants = [];
  const localWorkers = [{ workerId: "55000000-0000-4000-8000-000000000006", label: "WSL2 test worker", keyId: "e2e-key-01", publicKeyFingerprint: "0123456789abcdef".repeat(4), capabilities: ["node_builtin_tests"], status: "active", pairedAt: new Date().toISOString(), lastSeenAt: null, revokedAt: null }];
  await page.route("**/api/workspaces**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/workers/pairing-challenges") && route.request().method() === "POST") {
      const request = route.request().postDataJSON();
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ challenge: {
        challengeId: "55000000-0000-4000-8000-000000000007",
        tenantId: "tenant-e2e",
        workspaceId: "workspace-e2e",
        actorSubject: "e2e-owner",
        keyId: "e2e-paired-key",
        challenge: "A".repeat(43),
        expiresAt: Date.now() + 5 * 60 * 1000,
      } }) });
      return;
    }
    if (pathname.includes("/workers/pairing-challenges/") && route.request().method() === "POST") {
      const worker = { workerId: "55000000-0000-4000-8000-000000000008", label: "New WSL2 machine", keyId: "e2e-paired-key", publicKeyFingerprint: "fedcba9876543210".repeat(4), capabilities: ["node_builtin_tests"], status: "active", pairedAt: new Date().toISOString(), lastSeenAt: null, revokedAt: null };
      localWorkers.push(worker);
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ worker }) });
      return;
    }
    if (pathname.endsWith("/workers") && route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ workers: localWorkers }) });
      return;
    }
    if (pathname.includes("/workers/") && route.request().method() === "PATCH") {
      const worker = localWorkers.find((item) => pathname.endsWith(item.workerId));
      if (worker) worker.status = route.request().postDataJSON().status;
      await route.fulfill({ status: worker ? 200 : 404, contentType: "application/json", body: JSON.stringify(worker ? { workerId: worker.workerId, status: worker.status } : { error: "Not found" }) });
      return;
    }
    if (pathname.includes("/workers/") && route.request().method() === "DELETE") {
      const worker = localWorkers.find((item) => pathname.endsWith(item.workerId));
      if (worker) { worker.status = "revoked"; worker.revokedAt = new Date().toISOString(); }
      await route.fulfill({ status: worker ? 200 : 404, contentType: "application/json", body: JSON.stringify(worker ? { workerId: worker.workerId, status: "revoked" } : { error: "Not found" }) });
      return;
    }
    if (pathname.endsWith("/external-agent-grants")) {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ grants: externalAgentGrants }) });
        return;
      }
      if (route.request().method() === "POST") {
        const request = route.request().postDataJSON();
        const grant = { grantId: "55000000-0000-4000-8000-000000000005", oauthClientId: request.oauthClientId, capabilities: request.capabilities, expiresAt: Date.now() + request.expiresInMs, revokedAt: null };
        externalAgentGrants.unshift(grant);
        await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ grant }) });
        return;
      }
    }
    if (pathname.includes("/external-agent-grants/") && route.request().method() === "DELETE") {
      const grant = externalAgentGrants.find((item) => pathname.endsWith(item.grantId));
      if (grant) grant.revokedAt = Date.now();
      await route.fulfill({ status: grant ? 200 : 404, contentType: "application/json", body: JSON.stringify(grant ? { revoked: true } : { error: "Not found" }) });
      return;
    }
    if (route.request().method() === "GET" && pathname.endsWith("/orchestrations")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ orchestrations: [] }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ workspaces: [
        {
          tenantId: "tenant-e2e",
          workspaceId: "workspace-e2e",
          repositoryUrl: "https://github.com/example/apprentice-demo",
          status: "active",
          role: "owner",
        },
        {
          tenantId: "tenant-e2e",
          workspaceId: "workspace-e2e-two",
          repositoryUrl: "https://github.com/example/apprentice-notes",
          status: "active",
          role: "owner",
        },
      ] }),
    });
  });
  await page.route("**/api/local-model/status**", route => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ mode: "off", available: false }),
  }));
  await page.route("**/api/preferences/model**", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ modelId: "openai/gpt-5.4-mini", paidModelsEnabled: false }),
  }));
  // Mock Eve's documented HTTP session contract rather than returning a
  // generic empty object. useEveAgent creates a new server session at
  // POST /eve/v1/session and retires the prior session through its /end route.
  // The UI's durable-chat test must exercise that lifecycle without inference.
  let nextEveSessionId = 1;
  await page.route("**/eve/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === "POST" && pathname === "/eve/v1/session") {
      const sessionId = `eve-e2e-session-${nextEveSessionId++}`;
      // Eve's documented POST /session contract returns 202 with the
      // sessionId in the JSON body and x-eve-session-id response header.
      await route.fulfill({
        status: 202,
        headers: { "content-type": "application/json", "x-eve-session-id": sessionId },
        body: JSON.stringify({ ok: true, sessionId }),
      });
      return;
    }
    if (request.method() === "POST" && /^\/eve\/v1\/session\/[^/]+\/(end|reset)$/.test(pathname)) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true }),
      });
      return;
    }
    if (request.method() === "GET" && pathname === "/eve/v1/health") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, status: "ready", workflowId: "e2e" }),
      });
      return;
    }
    if (request.method() === "GET" && /^\/eve\/v1\/session\/[^/]+\/stream$/.test(pathname)) {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
        body: "",
      });
      return;
    }
    await route.fulfill({
      status: 501,
      contentType: "application/json",
      body: JSON.stringify({ error: "Unexpected Eve request in E2E mock", method: request.method(), pathname }),
    });
  });
}

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push({ name, error: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL ${name}: ${failures.at(-1).error}`);
  }
}

try {
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  desktop.on("pageerror", (error) => console.error(`BROWSER PAGEERROR: ${error.message}`));
  desktop.on("console", (message) => console.error(`BROWSER CONSOLE ${message.type()}: ${message.text()}`));
  desktop.on("requestfailed", (request) => console.error(`BROWSER REQUEST FAILED: ${request.method()} ${request.url()} :: ${request.failure()?.errorText ?? "unknown"}`));
  desktop.on("response", (response) => {
    if (response.status() >= 400) console.error(`BROWSER HTTP ${response.status()}: ${response.request().method()} ${response.url()}`);
  });
  await installAuthAndAppMocks(desktop, true);
  await desktop.goto(baseURL, { waitUntil: "networkidle" });
  await desktop.locator(".app-sidebar").waitFor({ state: "visible" });
  await desktop.getByRole("button", { name: "Settings", exact: true }).click();
  const desktopProject = desktop.locator(".settings-project-row").first();
  await desktopProject.getByRole("button", { name: "Use project" }).click();
  // Connected-agent controls are intentionally disclosure-gated under
  // Advanced tools & activity. Open the disclosure before asserting visibility.
  await desktop.locator(".settings-advanced > details > summary").click();
  await desktop.locator(".external-agent-access").waitFor({ state: "visible" });
  await desktop.getByRole("region", { name: "Paired local workers" }).waitFor({ state: "visible" });

  await check("proof-of-possession local worker pairing wizard", async () => {
    const panel = desktop.getByRole("region", { name: "Paired local workers" });
    await panel.getByText("Pair a machine you control").click();
    const form = panel.locator(".local-worker-pairing-form");
    await form.getByLabel("Machine label").fill("New WSL2 machine");
    await form.getByLabel("Ed25519 public key").fill("-----BEGIN PUBLIC KEY-----\\nE2E-PUBLIC-KEY\\n-----END PUBLIC KEY-----");
    await form.getByRole("button", { name: "Create pairing challenge" }).click();
    const challenge = panel.getByLabel("Pairing challenge JSON");
    await challenge.waitFor();
    assert.match(await challenge.inputValue(), /55000000-0000-4000-8000-000000000007/);
    await panel.getByLabel("Signature from the local operator command").fill("A".repeat(86));
    await panel.getByRole("button", { name: "Complete pairing" }).click();
    await panel.getByRole("status").filter({ hasText: "Worker paired" }).waitFor();
    await panel.getByText("New WSL2 machine").waitFor();
  });

  await check("local worker status controls and permanent revocation", async () => {
    const panel = desktop.getByRole("region", { name: "Paired local workers" });
    const worker = panel.locator(".local-worker-row").first();
    await worker.getByText("WSL2 test worker").waitFor();
    await worker.getByText(/SHA-256/).waitFor();
    await worker.getByRole("button", { name: "Pause" }).click();
    await worker.getByText("paused", { exact: true }).waitFor();
    await worker.getByRole("button", { name: "Resume" }).click();
    await worker.getByText("active", { exact: true }).waitFor();
    desktop.once("dialog", (dialog) => dialog.accept());
    await worker.getByRole("button", { name: "Revoke" }).click();
    await worker.getByText("revoked", { exact: true }).waitFor();
    assert.equal(await worker.getByRole("button", { name: "Revoke" }).count(), 0);
  });

  await check("workspace-scoped external-agent grant and revocation", async () => {
    const panel = desktop.locator(".external-agent-access");
    await panel.waitFor({ state: "visible" });
    await panel.getByLabel("Approved OAuth client ID").fill("approved-client-e2e");
    await panel.locator('input[type="checkbox"]').nth(2).check();
    await panel.getByLabel("Grant duration").selectOption("7");
    await panel.getByRole("button", { name: "Grant access" }).click();
    const grant = panel.locator(".external-agent-grant").first();
    await grant.getByText("approved-client-e2e").waitFor();
    await grant.getByRole("button", { name: "Revoke" }).click();
    await grant.getByText(/Revoked · expires/).waitFor();
  });

  await check("Axiom artwork and visual alignment", async () => {
    await desktop.getByRole("button", { name: "Home" }).click();
    await desktop.locator("#chat").waitFor({ state: "visible" });
    const composition = await desktop.evaluate(() => {
      const heading = document.querySelector(".home-heading");
      const hero = document.querySelector(".home-hero-art");
      const celestial = document.querySelector(".hero-celestial-events");
      const chat = document.querySelector(".chat-panel");
      const brand = document.querySelector(".sidebar-brand");
      const headingRect = heading?.getBoundingClientRect();
      const chatRect = chat?.getBoundingClientRect();
      return {
        headingCentered: getComputedStyle(heading).textAlign === "center",
        heroVisible: hero instanceof SVGElement && hero.getBoundingClientRect().width > 0,
        heroHasReference: hero?.querySelector("use")?.getAttribute("href") === "/axiom-visuals.svg#hero",
        meteorLayerVisible: celestial instanceof HTMLElement && celestial.querySelectorAll(".hero-meteor").length === 8,
        idleMeteorAnimation: getComputedStyle(celestial.querySelector(".hero-meteor-idle")).animationName,
        chatCentered: !!headingRect && !!chatRect && Math.abs((headingRect.left + headingRect.right) / 2 - (chatRect.left + chatRect.right) / 2) < 2,
        brandLabel: brand?.textContent?.trim(),
      };
    });
    assert.equal(composition.headingCentered, true);
    assert.equal(composition.heroVisible, true);
    assert.equal(composition.heroHasReference, true);
    assert.equal(composition.meteorLayerVisible, true);
    assert.equal(composition.idleMeteorAnimation, "axiom-idle-shooting-star");
    assert.equal(composition.chatCentered, true);
    assert.equal(composition.brandLabel, "Axiom");
    await check("meteor shower activates during agent work and respects reduced motion", async () => {
      const chat = desktop.locator(".chat-panel");
      await chat.evaluate(element => element.classList.add("agent-working"));
      const active = await desktop.locator(".hero-meteor-shower").first().evaluate(element => ({
        display: getComputedStyle(element).display,
        animation: getComputedStyle(element).animationName,
      }));
      assert.equal(active.display, "block");
      assert.equal(active.animation, "axiom-meteor-flight");
      await desktop.emulateMedia({ reducedMotion: "reduce" });
      const reduced = await desktop.locator(".hero-meteor-shower").first().evaluate(element => getComputedStyle(element).display);
      assert.equal(reduced, "none");
      await desktop.emulateMedia({ reducedMotion: "no-preference" });
      await chat.evaluate(element => element.classList.remove("agent-working"));
    });
  });

  await check("desktop product identity and navigation", async () => {
    await desktop.getByRole("link", { name: "Axiom home" }).waitFor();
    await desktop.getByRole("button", { name: /New chat/ }).waitFor();
    await desktop.getByRole("button", { name: "Settings", exact: true }).waitFor();
    await desktop.getByRole("button", { name: "Home" }).waitFor();
  });

  await check("desktop chat workspace and composer", async () => {
    await desktop.locator("#chat").waitFor({ state: "visible" });
    await desktop.locator(".composer textarea").waitFor({ state: "visible" });
    await desktop.getByRole("button", { name: /Send message/ }).waitFor();
    await desktop.getByRole("heading", { name: "What would you like to work on?" }).waitFor();
    await desktop.getByText("AXIOM", { exact: true }).waitFor();
  });


  await check("durable Nova handoff saves the user turn and shows pending state", async () => {
    const composer = desktop.locator(".composer textarea");
    await composer.fill("Help me reason through the next project milestone.");
    const askNova = desktop.getByRole("button", { name: "Ask Nova (ChatGPT)" });
    await desktop.waitForFunction(() => {
      const button = [...document.querySelectorAll("button")].find(item => item.textContent?.includes("Ask Nova"));
      return button instanceof HTMLButtonElement && !button.disabled;
    }, null, { timeout: 5_000 });
    await askNova.click();
    await desktop.getByText("Help me reason through the next project milestone.", { exact: true }).waitFor();
    await desktop.getByText(/waiting for an explicitly approved ChatGPT MCP connection/i).waitFor();
    await desktop.getByRole("button", { name: "Cancel Nova request" }).click();
    await desktop.getByText("You cancelled this Nova handoff.", { exact: true }).waitFor();
  });

  await check("sidebar new chat creates a second durable conversation and history restores the prior transcript", async () => {
    await desktop.getByRole("button", { name: /New chat/ }).click();
    await desktop.waitForFunction(() => {
      const composer = document.querySelector(".composer textarea");
      return composer instanceof HTMLTextAreaElement && document.activeElement === composer;
    }, null, { timeout: 5_000 });
    await desktop.locator("button.chat-history-toggle").click();
    const historyItems = desktop.locator(".chat-history-item");
    await desktop.waitForFunction(() => document.querySelectorAll(".chat-history-item").length === 2, null, { timeout: 5_000 });
    assert.equal(await historyItems.count(), 2, "new chat should add exactly one durable conversation");
    assert.equal(await desktop.locator('[data-conversation-id="66000000-0000-4000-8000-000000000002"]').count(), 1);
    await desktop.locator('[data-conversation-id="66000000-0000-4000-8000-000000000001"]').click();
    await desktop.getByText("Help me reason through the next project milestone.", { exact: true }).waitFor();
    await desktop.getByText("You cancelled this Nova handoff.", { exact: true }).waitFor();
    assert.equal(await desktop.locator('[data-conversation-id="66000000-0000-4000-8000-000000000001"]').count(), 0, "history drawer should close after selecting a conversation");
  });
  await check("settings navigation preserves the selected project", async () => {
    await desktop.getByRole("button", { name: "Settings", exact: true }).click();
    await desktop.locator(".settings-project-row").first().getByText("Current project").waitFor();
    await desktop.getByRole("button", { name: "Home" }).click();
    await desktop.locator("#chat").waitFor({ state: "visible" });
  });

  const museum = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const museumErrors = [];
  museum.on("pageerror", error => museumErrors.push(error.message));
  await museum.goto(`${baseURL}/museum`, { waitUntil: "networkidle" });
  await check("Universal Museum renders a live WebGL atrium and its visitor interface", async () => {
    const canvas = museum.locator("canvas.museum-world");
    await canvas.waitFor({ state: "visible" });
    const renderer = await canvas.evaluate(element => {
      const canvasElement = element;
      return { width: canvasElement.width, height: canvasElement.height, webgl: Boolean(canvasElement.getContext("webgl")) };
    });
    assert.ok(renderer.width > 0 && renderer.height > 0, `museum canvas has no drawing buffer: ${JSON.stringify(renderer)}`);
    assert.equal(renderer.webgl, true, "museum must create a real WebGL context");
    await museum.getByRole("navigation", { name: "Featured collection areas" }).getByRole("button", { name: /Natural History/ }).click();
    await museum.getByText("Natural History collection area selected. Its dedicated galleries and exhibits are part of the museum build-out.").waitFor();
    await museum.getByRole("button", { name: /Take a Tour/ }).click();
    await museum.getByText(/Curated Museum Tour · 1 of 5/).waitFor();
    await museum.getByRole("button", { name: "Next stop" }).click();
    await museum.getByText(/Curated Museum Tour · 2 of 5/).waitFor();
    await museum.getByText(/Aviation & Space wing arrival/).waitFor();
    await museum.getByRole("button", { name: "Previous stop" }).click();
    await museum.getByText(/Curated Museum Tour · 1 of 5/).waitFor();
    await museum.getByText(/Natural History wing arrival/).waitFor();
    await museum.getByRole("button", { name: "End tour" }).click();
    const destination = museum.getByRole("search").getByLabel("Where would you like to go?");
    await destination.fill("take me to the aviation exhibit about aerobatics");
    await museum.getByRole("search").getByRole("button", { name: "GO" }).click();
    await museum.getByText("Route identified (2 wayfinding points). Preview moved to the Aviation & Space wing arrival for Aerobatics & Precision Flight. This gallery route and exhibit are planned, not yet open for traversal.").waitFor();
    await destination.fill("Let's go to the Fabergé egg exhibit");
    await museum.getByRole("search").getByRole("button", { name: "GO" }).click();
    await museum.getByText("Route identified (2 wayfinding points). Preview moved to the Arts & Design wing arrival for The Fabergé Eggs. This gallery route and exhibit are planned, not yet open for traversal.").waitFor();
    await destination.fill("Let's see the egyptology exhibit");
    await museum.getByRole("search").getByRole("button", { name: "GO" }).click();
    await museum.getByText("Route identified (2 wayfinding points). Preview moved to the Human History & Archaeology wing arrival for Ancient Egypt & Egyptology. This gallery route and exhibit are planned, not yet open for traversal.").waitFor();
    await museum.getByRole("button", { name: "MUSEUM MAP", exact: true }).click();
    const mapPanel = museum.getByRole("dialog", { name: "Universal Museum · Destination Map" });
    await mapPanel.waitFor();
    await mapPanel.getByText(/conceptual orientation map/).waitFor();
    await mapPanel.press("Escape");
    await mapPanel.waitFor({ state: "detached" });
    await museum.getByRole("button", { name: "MUSEUM MAP", exact: true }).click();
    await mapPanel.getByRole("button", { name: /Gems & Minerals/ }).click();
    await museum.getByText(/Route identified .* Gems & Minerals wing arrival/).waitFor();
    await mapPanel.waitFor({ state: "detached" });

    await museum.getByRole("button", { name: "BROWSE MUSEUM", exact: true }).click();
    const browserPanel = museum.getByRole("region", { name: "Browse the museum" });
    await browserPanel.waitFor();
    await browserPanel.getByText("Mathematics & Computing", { exact: true }).waitFor();
    await browserPanel.getByLabel("Find a collection or subject").fill("mineral");
    await browserPanel.getByText("Gems & Minerals", { exact: true }).waitFor();
    await browserPanel.getByRole("button", { name: "Browse this collection" }).click();
    await museum.getByText(/Gems & Minerals collection area selected/).waitFor();
    await museum.getByRole("button", { name: "BROWSE MUSEUM", exact: true }).click();
    await museum.getByRole("region", { name: "Browse the museum" }).getByRole("button", { name: /Aerobatics & Precision Flight/ }).click();
    await museum.getByText(/Route identified .* Aviation & Space wing arrival/).waitFor();
    await museum.getByRole("button", { name: "BROWSE MUSEUM", exact: true }).click();
    await museum.getByRole("button", { name: "Close museum browser" }).click();
    await museum.getByRole("button", { name: /ACCESSIBLE TEXT VIEW/ }).click();
    const directory = museum.getByRole("region", { name: "Accessible museum collection directory" });
    await directory.waitFor();
    const museumShell = museum.locator(".museum-shell");
    await directory.getByRole("button", { name: "Larger text" }).click();
    assert.match(await museumShell.getAttribute("class"), /museum-large-text/);
    await directory.getByRole("button", { name: "High contrast" }).click();
    assert.match(await museumShell.getAttribute("class"), /museum-high-contrast/);
    await directory.getByRole("button", { name: "Reduce motion" }).click();
    assert.match(await museumShell.getAttribute("class"), /museum-reduced-motion/);
    await directory.getByRole("button", { name: /Human History & Archaeology/ }).click();
    await museum.getByText("Human History & Archaeology collection area selected. Its dedicated galleries and exhibits are part of the museum build-out.").waitFor();
    assert.equal(await directory.count(), 0, "selecting a gallery should close the text-first directory");

    assert.deepEqual(museumErrors, [], "museum must not throw browser runtime errors");
    await museum.screenshot({ path: "artifacts/axiom-museum-desktop.png", fullPage: true });
  });

  const museumMobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await museumMobile.goto(`${baseURL}/museum`, { waitUntil: "networkidle" });
  await check("Universal Museum remains usable on a mobile viewport", async () => {
    await museumMobile.locator("canvas.museum-world").waitFor({ state: "visible" });
    await museumMobile.getByRole("navigation", { name: "Featured collection areas" }).getByRole("button", { name: /Gems & Minerals/ }).click();
    await museumMobile.getByText("Gems & Minerals collection area selected. Its dedicated galleries and exhibits are part of the museum build-out.").waitFor();
    const dimensions = await museumMobile.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }));
    assert.ok(dimensions.document <= dimensions.viewport, `museum mobile horizontal overflow: ${JSON.stringify(dimensions)}`);
    await museumMobile.screenshot({ path: "artifacts/axiom-museum-mobile.png", fullPage: true });
  });

  await check("desktop screenshot evidence", async () => {
    await desktop.screenshot({ path: "artifacts/apprentice-desktop.png", fullPage: true });
    const width = await desktop.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 1440, `horizontal overflow: ${width}px`);
  });

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await installAuthAndAppMocks(mobile, true);
  await mobile.goto(baseURL, { waitUntil: "networkidle" });
  await mobile.locator(".app-sidebar").waitFor({ state: "visible" });
  await mobile.getByRole("button", { name: "Settings", exact: true }).click();
  await mobile.locator(".settings-project-row").first().getByRole("button", { name: "Use project" }).click();
  await mobile.getByRole("button", { name: "Home" }).click();
  await mobile.locator("#chat").waitFor({ state: "visible" });

  await check("mobile navigation and chat remain usable", async () => {
    await mobile.getByRole("button", { name: "Settings", exact: true }).waitFor({ state: "visible" });
    await mobile.locator(".composer textarea").waitFor({ state: "visible" });
    const metrics = await mobile.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      composer: document.querySelector(".composer")?.getBoundingClientRect().width ?? 0,
      viewportPolicy: document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "",
    }));
    assert.ok(metrics.document <= metrics.viewport, `mobile horizontal overflow: ${JSON.stringify(metrics)}`);
    assert.ok(metrics.composer > 300, `composer too narrow: ${JSON.stringify(metrics)}`);
    assert.match(metrics.viewportPolicy, /interactive-widget=resizes-content/i);
  });

  await check("mobile composer remains reachable in a reduced keyboard-height viewport", async () => {
    await mobile.setViewportSize({ width: 390, height: 420 });
    const composer = mobile.locator(".composer textarea");
    await composer.focus();
    await composer.scrollIntoViewIfNeeded();
    const bounds = await composer.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, viewport: window.innerHeight };
    });
    assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.viewport, `composer obscured in reduced viewport: ${JSON.stringify(bounds)}`);
  });
  await mobile.screenshot({ path: "artifacts/apprentice-mobile.png", fullPage: true });

  const auth = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true });
  await installAuthAndAppMocks(auth, false);
  await auth.goto(baseURL, { waitUntil: "networkidle" });
  await auth.locator(".auth-card").waitFor({ state: "visible" });
  await check("sign-up and sign-in states are responsive and branded", async () => {
    await auth.getByText("AXIOM", { exact: true }).waitFor();
    await auth.getByRole("button", { name: "Create account" }).click();
    await auth.getByLabel("Name").waitFor({ state: "visible" });
    await auth.getByLabel("Email").waitFor({ state: "visible" });
    const password = auth.getByLabel("Password");
    await password.waitFor({ state: "visible" });
    await auth.setViewportSize({ width: 390, height: 420 });
    await password.focus();
    await password.scrollIntoViewIfNeeded();
    const bounds = await password.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, viewport: window.innerHeight };
    });
    assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.viewport, `password field obscured in reduced viewport: ${JSON.stringify(bounds)}`);
    await auth.screenshot({ path: "artifacts/apprentice-auth-mobile.png", fullPage: true });
  });

  console.log(`E2E SUMMARY: ${failures.length === 0 ? "PASS" : "FAIL"}; checks completed`);
} finally {
  await browser.close();
}
if (failures.length) {
  console.error(JSON.stringify(failures, null, 2));
  process.exitCode = 1;
}

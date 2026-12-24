#!/usr/bin/env node

/**
 * Live Ollama compatibility smoke test for Engineering Director's local model adapter.
 *
 * Required:
 *   ED_LOCAL_MODEL_ID=qwen3.5:9b node scripts/eval-local-ollama.mjs
 *
 * Optional:
 *   ED_LOCAL_MODEL_BASE_URL=http://127.0.0.1:11434
 *   ED_LOCAL_MODEL_API_KEY=...
 *
 * This script sends prompts to the configured model and executes only a
 * deterministic, in-process test tool. It never calls a hosted model provider.
 */

const model = process.env.ED_LOCAL_MODEL_ID?.trim();
const rawBaseUrl = process.env.ED_LOCAL_MODEL_BASE_URL?.trim() || "http://127.0.0.1:11434";
const apiKey = process.env.ED_LOCAL_MODEL_API_KEY?.trim();

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exitCode = 1;
}

function resolveEndpoints(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("ED_LOCAL_MODEL_BASE_URL must be an absolute URL.");
  }

  const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === "http:" && !loopback.has(url.hostname)) ||
    !["", "/", "/v1", "/v1/"].includes(url.pathname)
  ) {
    throw new Error("Use HTTPS, or HTTP on loopback, with no credentials, query, fragment, or custom path.");
  }

  return {
    show: new URL("/api/show", url.origin),
    chat: new URL("/v1/chat/completions", url.origin),
  };
}

function headers() {
  return {
    "content-type": "application/json",
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
}

async function post(url, body, signal) {
  const response = await fetch(url, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(body),
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`HTTP ${response.status} from local runtime: ${detail}`);
  }
  return response;
}

async function testToolRoundTrip(endpoints) {
  const tool = {
    type: "function",
    function: {
      name: "lookup_weather",
      description: "Return a fixed synthetic weather result for a city.",
      parameters: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"],
        additionalProperties: false,
      },
    },
  };

  const first = await post(endpoints.chat, {
    model,
    messages: [{
      role: "user",
      content: "You must call lookup_weather exactly once for Houston. Do not answer from prior knowledge.",
    }],
    tools: [tool],
    tool_choice: "required",
    stream: false,
    max_tokens: 128,
  });

  const firstPayload = await first.json();
  const calls = firstPayload?.choices?.[0]?.message?.tool_calls;
  if (!Array.isArray(calls) || calls.length !== 1) {
    throw new Error("The model did not return exactly one tool call.");
  }

  const call = calls[0];
  if (
    call?.type !== "function" ||
    call?.function?.name !== "lookup_weather" ||
    typeof call?.id !== "string"
  ) {
    throw new Error("The model returned an invalid tool-call envelope.");
  }

  let args;
  try {
    args = JSON.parse(call.function.arguments);
  } catch {
    throw new Error("The model returned malformed tool arguments.");
  }
  if (args?.city !== "Houston") {
    throw new Error("The model's tool arguments did not match the requested city.");
  }

  const syntheticResult = { city: "Houston", condition: "sunny", temperatureF: 72 };
  const second = await post(endpoints.chat, {
    model,
    messages: [
      { role: "user", content: "You must call lookup_weather exactly once for Houston. Do not answer from prior knowledge." },
      { role: "assistant", content: null, tool_calls: calls },
      { role: "tool", tool_call_id: call.id, name: "lookup_weather", content: JSON.stringify(syntheticResult) },
    ],
    tools: [tool],
    stream: false,
    max_tokens: 128,
  });

  const finalPayload = await second.json();
  const answer = finalPayload?.choices?.[0]?.message?.content;
  if (typeof answer !== "string" || !/sunny/i.test(answer) || !/Houston/i.test(answer)) {
    throw new Error("The model did not incorporate the deterministic tool result into its final answer.");
  }

  console.log("PASS: native tool-call round trip and tool-result incorporation");
}

async function testStreaming(endpoints) {
  const response = await post(endpoints.chat, {
    model,
    messages: [{ role: "user", content: "Reply with the short phrase: local stream works." }],
    stream: true,
    max_tokens: 64,
  });

  if (!response.body) throw new Error("The local runtime returned no streaming response body.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let doneMarker = false;

  const consumeLine = (line) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      doneMarker = true;
      return;
    }
    try {
      const event = JSON.parse(data);
      const delta = event?.choices?.[0]?.delta?.content;
      if (typeof delta === "string") text += delta;
    } catch {
      throw new Error("The local runtime emitted malformed streaming JSON.");
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) consumeLine(line);
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeLine(buffer.trim());

  if (typeof text !== "string" || text.trim().length === 0) {
    throw new Error("The local runtime produced no streamed assistant text.");
  }
  if (!doneMarker) {
    throw new Error("The streaming response ended without the [DONE] marker.");
  }

  console.log("PASS: streamed assistant text");
}

async function testVision(endpoints) {
  // A deterministic 32x32 image split into solid red (left) and blue (right) halves.
  // This checks actual image input, not only the model's advertised capability flag.
  const image = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NsQkAAAzDsPz/dHpDpi4CjwalydS4d90BAAAAAAAAAADAG3A2h/wuHtDxTwAAAABJRU5ErkJggg==";
  const response = await post(endpoints.chat, {
    model,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: "The image has two solid vertical halves. Identify the color on the left and the color on the right." },
        { type: "image_url", image_url: { url: \`data:image/png;base64,\${image}\` } },
      ],
    }],
    stream: false,
    max_tokens: 128,
  });
  const payload = await response.json();
  const answer = payload?.choices?.[0]?.message?.content;
  if (typeof answer !== "string" || !/red/i.test(answer) || !/blue/i.test(answer)) {
    throw new Error("The model did not correctly identify both colors in the test image.");
  }
  console.log("PASS: image input and visual color identification");
}

async function main() {
  if (!model || model.length > 200 || /[\r\n\0]/.test(model)) {
    throw new Error("Set ED_LOCAL_MODEL_ID to an installed Ollama model identifier.");
  }
  const endpoints = resolveEndpoints(rawBaseUrl);

  const show = await post(endpoints.show, { model, verbose: false });
  const metadata = await show.json();
  if (
    !Array.isArray(metadata?.capabilities) ||
    !metadata.capabilities.includes("tools") ||
    !metadata.capabilities.includes("vision")
  ) {
    throw new Error("Ollama must report both tools and vision capabilities for screenshot support.");
  }
  console.log(`PASS: model installed and advertises tools + vision (${model})`);

  await testToolRoundTrip(endpoints);
  await testVision(endpoints);
  await testStreaming(endpoints);
  console.log("PASS: local Ollama compatibility smoke test complete");
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : "Unexpected local runtime error.");
});

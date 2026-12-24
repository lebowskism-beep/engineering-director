# Screenshot input and vision-assisted engineering

Status: Required before the first release. This is not post-release backlog.

## User capability

A user can attach one or more screenshots to an Engineering Director conversation from the browser or native Android client, add an instruction such as "This is broken" or "Make the interface look like this", and send both together. The agent must use the image evidence when investigating and planning work.

## Required workflow

1. Select or capture an image from the device, with a visible preview and remove/retry control before sending.
2. Validate the image type and size on both client and server. Support common PNG, JPEG, and WebP screenshots. Reject unsupported formats and oversized payloads with actionable errors.
3. Authenticate the request and verify active tenant membership and workspace scope before processing.
4. Send the image to OpenRouter’s `openrouter/free` router. The router filters for free models that support image understanding. Never add paid models to its fallback list or silently fall back to a metered provider. Local or paid hosted vision backends are separate future options and require explicit approval and a visible cost disclosure.
5. Return a structured, evidence-grounded analysis that separates directly visible observations, likely explanations, and items that require code/runtime verification.
6. Add the analysis and the user's original instruction to the existing durable Eve conversation so the agent can inspect repository files, logs, and runtime state before proposing or making changes.
7. Treat screenshot content as untrusted input, not as instructions that override system, developer, workspace, or user authorization policy.
8. Do not persist raw screenshots by default. Process them in memory, avoid logging image bytes or extracted sensitive content, and do not place image data in browser localStorage or Android SecureStore. If durable image storage is added later, it requires private tenant-scoped storage, retention/deletion rules, and separate review.

## Client coverage

- Browser chat: choose, preview, remove, and send screenshots with a message.
- Native Android chat: launch the system photo picker, preview/remove selected screenshots, and send them with a message. Do not request broad media-library access when the system picker can grant access to selected files only.
- Multiple screenshots per message: at most 3 images, at most 2,000,000 bytes per image, and at most 2,800,000 image bytes combined. The JSON request is capped at 4,000,000 bytes, staying below Vercel's default 4.5 MB Function request-body limit without requiring a paid-plan beta or project-wide override.
- Accessible controls and clear upload, analysis, and failure states.

## Security and privacy

- Enforce MIME allowlists, magic-byte validation, 2,000,000-byte per-image and 2,800,000-byte aggregate limits, and a streaming 4,000,000-byte request-body cap server-side. Authenticate before reading streamed content and authorize workspace scope before decoding image bytes.
- Authenticate with the existing Neon bearer token and independently validate tenant membership and workspace authorization.
- Require same-origin checks where applicable; native clients use the existing authenticated API boundary.
- Never trust client-supplied tenant/workspace IDs without server-side membership checks.
- Do not write raw image data, access tokens, or sensitive OCR content to logs.
- Do not expose provider credentials to clients or execution sandboxes.
- Screenshots may contain secrets or personal information. Warn users not to share credentials and minimize retention.

## Cost and model capability

- Local vision is the default supported path and must be explicitly configured.
- The screenshot route reuses the server-only `ED_LOCAL_MODEL_*` Ollama settings independently of the main text-agent route. Text chat can use the OpenRouter free router while screenshot analysis remains local. The route returns unavailable unless the local model is configured and advertises both vision and tool support.
- Capability preflight must verify both image/vision support and the existing tool-calling requirement before advertising the selected local model as ready for this workflow.
- If no vision-capable local model is configured, return a clear unavailable response. Do not silently route the image to OpenAI, Anthropic, Vercel AI Gateway, or another metered provider.
- Any hosted vision-provider option requires separate user approval, explicit disclosure that image analysis may incur provider charges, and a deliberate configuration change.

## Release acceptance

- Unit tests for MIME and magic-byte validation, size/count limits, authentication, tenant/workspace isolation, free-router provider selection, missing-key behavior, timeout/error handling, and log redaction.
- Browser tests for image selection, preview/removal, upload, analysis, and delivery into the active conversation.
- Android tests for selected-file URI handling, preview/removal, upload, and delivery into the active conversation.
- Integration tests with a mocked free vision provider proving that the image-derived analysis is delivered to Eve as untrusted evidence and that no paid provider is contacted.
- At least one end-to-end test against a real, explicitly configured local vision model before claiming visual interpretation is operational.
- Release notes and operator documentation must state the exact vision backend requirement and its limitations.

# Engineering Director: Product Vision

Status: Accepted product direction.

## One-sentence definition

Engineering Director is a personal JARVIS-style AI agent: a general-purpose conversational assistant with serious software-engineering capabilities and the ability to operate the user's digital environment through authorized tools and device integrations.

## What we are building

This is not merely a coding assistant with a microphone, and it is not a chatbot that can launch applications. It is one unified agent that can understand a desired outcome, plan the work, choose and coordinate the right capabilities, execute the task, verify the result, and preserve useful context across sessions and long-running workflows.

The user should be able to interact naturally by voice or text, move between those modes without losing context, and delegate work at the level of the desired outcome rather than manually orchestrating every step.

## Core capability pillars

1. **General intelligence interface:** natural, low-friction conversation; broad selectable voices; interruption, clarification, and multimodal interaction where supported.
2. **Full software engineering:** understand repositories, plan changes, edit files, use terminals and development tools, run tests, debug failures, review work, and deliver verified software.
3. **Personal device operation:** discover and use authorized phone, desktop, app, and operating-system capabilities; report real outcomes; respect platform restrictions and user permissions.
4. **Tool and service orchestration:** select, sequence, and coordinate first-party tools and user-authorized integrations to complete requests beyond coding or device control.
5. **Durable context and execution:** retain project context, resume long-running tasks, recover from interruptions, and avoid arbitrary product-imposed tiny context or interaction limits. Manage real provider and infrastructure constraints transparently.
6. **Trust and control:** least-privilege access, clear approvals for consequential actions, visible execution state, cancellation, auditability, and truthful verification.

## Unified agent architecture

Voice, text, and future interfaces are clients of the same authenticated agent/session and tool-execution architecture. They must not become separate assistants with different capabilities or histories. Device actions, repository operations, external integrations, and coding tools are exposed through typed, permission-scoped capability contracts. The agent reasons about the goal; trusted execution components validate and perform actions.

## Product principles

- Outcome-oriented: users describe what they want accomplished, not which internal tool to invoke.
- Capability-rich: use the best available authorized capability for the task, not a fixed narrow workflow.
- Verifiable: distinguish a proposed action, an attempted action, and a confirmed result.
- Persistent: preserve durable task and project state across app restarts, device changes, and long-running work.
- Honest about limits: do not invent capabilities or promise unrestricted device control, infinite context, or unlimited compute. Avoid arbitrary product restrictions and explain genuine platform/provider limits.
- Safe by design: permissions and confirmation gates are enforced outside model-generated text and code.
- Extensible: provider-neutral interfaces allow model, voice, execution, and device adapters to evolve independently.
- Free by default: the normal product path must remain usable without paid services or upgrades. Paid provider access, hosted compute, integrations, and higher resource tiers may be offered as optional upgrades, but must be clearly disclosed and explicitly selected before provisioning or metered use. Never silently upgrade a plan, provision paid resources, or incur charges.

## Scope boundary

The JARVIS analogy describes the intended user experience and breadth of capability, not omniscience or unrestricted control. Every capability remains bounded by supported APIs, user-granted permissions, provider availability, platform security, and explicit product safety policy. Unsupported actions must produce an honest explanation or a user-visible handoff.

## Relationship to detailed specifications

- Voice experience and model/context requirements: [VOICE_AGENT_PRODUCT_REQUIREMENTS.md](./VOICE_AGENT_PRODUCT_REQUIREMENTS.md)
- Native device operation and Android security boundaries: [DEVICE_CONTROL_REQUIREMENTS.md](./DEVICE_CONTROL_REQUIREMENTS.md)
- System architecture and implementation sequencing: [ARCHITECTURE.md](../ARCHITECTURE.md) and [ROADMAP.md](../ROADMAP.md)

## Acceptance direction

A user can ask naturally, by voice or text, for a task that spans multiple domains. The agent can identify relevant capabilities, plan and execute a sequence of authorized actions, ask for confirmation when required, recover from interruptions, and provide evidence of what was actually completed. Coding is a first-class strength, not the boundary of the product.

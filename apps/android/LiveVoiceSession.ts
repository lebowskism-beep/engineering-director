import { PermissionsAndroid, Platform } from "react-native";
import { mediaDevices, RTCPeerConnection } from "react-native-webrtc";
import type { LiveVoiceId } from "../../src/voice/voice-catalog";
import {
  createLiveContextAppend,
  createLiveSessionContextAppend,
  createLiveSessionHistory,
  formatLiveVoiceTranscriptContext,
  LiveVoiceTranscriptLedger,
  parseLiveServerEvent,
  type LiveServerEvent,
  type LiveTranscriptDelta,
} from "../../src/mobile/live-voice-protocol";

export type LiveVoiceStatus =
  | "idle" | "connecting" | "listening" | "speaking" | "reconnecting" | "closing" | "error";
export interface LiveVoiceTaskResult { text: string; }
export interface LiveVoiceController {
  sendCommentary(delegationId: string, content: string): void;
  sendProgress(delegationId: string, content: string): void;
  sendSessionContext(content: string): void;
}
export interface LiveVoiceSessionOptions {
  baseUrl: string;
  tenantId: string;
  voice: LiveVoiceId;
  getAccessToken: () => Promise<string | null>;
  fetch: typeof globalThis.fetch;
  initialTranscript?: readonly LiveTranscriptDelta[];
  onTask: (message: string, delegationId: string, onProgress: (content: string) => void) => Promise<LiveVoiceTaskResult>;
  onTranscript: (fragment: LiveTranscriptDelta) => void;
  onStatus: (status: LiveVoiceStatus) => void;
  onError: (message: string) => void;
}

function waitForIceGathering(peer: RTCPeerConnection, timeoutMs = 12_000): Promise<void> {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      peer.onicegatheringstatechange = null;
      reject(new Error("The secure audio connection could not gather network candidates."));
    }, timeoutMs);
    peer.onicegatheringstatechange = () => {
      if (peer.iceGatheringState === "complete") {
        clearTimeout(timeout);
        peer.onicegatheringstatechange = null;
        resolve();
      }
    };
  });
}

export class LiveVoiceSession implements LiveVoiceController {
  private static readonly MAX_QUEUED_DELEGATIONS = 5;
  private peer: RTCPeerConnection | null = null;
  private channel: ReturnType<RTCPeerConnection["createDataChannel"]> | null = null;
  private localStream: Awaited<ReturnType<typeof mediaDevices.getUserMedia>> | null = null;
  private readonly transcriptLedger = new LiveVoiceTranscriptLedger();
  private readonly seenDelegations = new Set<string>();
  private readonly pendingDelegations: LiveServerEvent[] = [];
  private taskQueue: Promise<void> = Promise.resolve();
  private queuedDelegations = 0;
  private pendingDelegationTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDelegationStartedAt: number | null = null;
  private eventCounter = 0;
  private resolveStarted: (() => void) | null = null;
  private rejectStarted: ((error: Error) => void) | null = null;
  private resolveClosed: (() => void) | null = null;
  private stopping = false;

  constructor(private readonly options: LiveVoiceSessionOptions) {}

  async start(): Promise<void> {
    if (this.peer) throw new Error("A voice session is already active.");
    this.stopping = false;
    this.options.onStatus("connecting");

    const token = await this.options.getAccessToken();
    if (!token) throw new Error("Sign in again before starting a voice session.");
    if (this.stopping) throw new Error("The voice session start was cancelled.");

    if (Platform.OS === "android") {
      const permission = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      );
      if (permission !== PermissionsAndroid.RESULTS.GRANTED) {
        throw new Error("Microphone permission is required for voice conversations.");
      }
    }
    if (this.stopping) throw new Error("The voice session start was cancelled.");

    try {
      this.localStream = await mediaDevices.getUserMedia({ audio: true, video: false });
      if (this.stopping) throw new Error("The voice session start was cancelled.");

      const peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      this.peer = peer;
      for (const track of this.localStream.getAudioTracks()) peer.addTrack(track, this.localStream);

      const channel = peer.createDataChannel("oai-events");
      this.channel = channel;
      channel.onmessage = (event) => {
        this.handleMessage((event as unknown as { data: unknown }).data);
      };
      channel.onerror = () => this.options.onError("The voice event channel encountered an error.");
      channel.onclose = () => {
        if (this.stopping) return;
        this.stopping = true;
        this.flushPendingDelegations();
        this.options.onStatus("error");
        this.options.onError("The voice event channel closed unexpectedly. The agent workspace remains available.");
        this.rejectStarted?.(new Error("The voice event channel closed unexpectedly."));
        void this.releaseResources();
      };

      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "connected") this.options.onStatus("listening");
        else if (peer.connectionState === "disconnected") this.options.onStatus("reconnecting");
        else if (peer.connectionState === "failed") {
          this.stopping = true;
          this.flushPendingDelegations();
          this.options.onStatus("error");
          this.options.onError("The secure voice connection failed. The agent workspace remains available.");
          this.rejectStarted?.(new Error("The secure voice connection failed."));
          void this.releaseResources();
        } else if (peer.connectionState === "closed" && !this.stopping) {
          this.stopping = true;
          this.flushPendingDelegations();
          this.options.onStatus("idle");
          this.rejectStarted?.(new Error("The live voice session closed unexpectedly."));
          void this.releaseResources();
        }
      };

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await waitForIceGathering(peer);
      if (this.stopping) throw new Error("The voice session start was cancelled.");

      const sdp = peer.localDescription?.sdp;
      if (!sdp) throw new Error("The device did not produce a WebRTC audio offer.");
      const response = await this.options.fetch(
        `${this.options.baseUrl.replace(/\/+$/, "")}/api/live/session`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "x-engineering-director-tenant": this.options.tenantId,
          },
          body: JSON.stringify({
            sdp,
            voice: this.options.voice,
            history: createLiveSessionHistory(this.options.initialTranscript ?? []),
          }),
        },
      );

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error("The voice service returned an unreadable response.");
      }
      if (!response.ok) {
        const message = typeof payload === "object" && payload !== null &&
          typeof (payload as Record<string, unknown>).error === "string"
          ? (payload as Record<string, unknown>).error as string
          : "The voice service could not start a session.";
        throw new Error(message);
      }
      if (
        typeof payload !== "object" ||
        payload === null ||
        typeof (payload as Record<string, unknown>).sdp !== "string"
      ) {
        throw new Error("The voice service returned an invalid WebRTC answer.");
      }
      if (this.stopping) throw new Error("The voice session start was cancelled.");

      const started = this.waitForSessionStarted();
      await peer.setRemoteDescription({
        type: "answer",
        sdp: (payload as Record<string, unknown>).sdp as string,
      });
      await started;
    } catch (error) {
      await this.releaseResources();
      if (!this.stopping) this.options.onStatus("error");
      throw error instanceof Error ? error : new Error("The voice session could not be started.");
    }
  }

  sendCommentary(delegationId: string, content: string): void {
    const channel = this.channel;
    if (!channel || channel.readyState !== "open" || !delegationId) return;
    channel.send(JSON.stringify(createLiveContextAppend(
      "session.commentary.append", delegationId, content, this.nextEventId(),
    )));
  }

  sendProgress(delegationId: string, content: string): void {
    const channel = this.channel;
    if (!channel || channel.readyState !== "open" || !delegationId || !content.trim()) return;
    channel.send(JSON.stringify(createLiveContextAppend(
      "session.thinking.append", delegationId, content, this.nextEventId(),
    )));
  }

  sendSessionContext(content: string): void {
    const channel = this.channel;
    if (!channel || channel.readyState !== "open" || !content.trim()) return;
    channel.send(JSON.stringify(createLiveSessionContextAppend(content, this.nextEventId())));
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.options.onStatus("closing");
    this.rejectStarted?.(new Error("The voice session was closed while connecting."));
    this.flushPendingDelegations();

    const channel = this.channel;
    if (channel?.readyState === "open") {
      const closed = new Promise<void>((resolve) => { this.resolveClosed = resolve; });
      channel.send(JSON.stringify({ type: "session.close", event_id: this.nextEventId() }));
      await Promise.race([closed, new Promise<void>((resolve) => setTimeout(resolve, 1_500))]);
    }
    await this.releaseResources();
    this.options.onStatus("idle");
  }

  private waitForSessionStarted(timeoutMs = 20_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.resolveStarted = null;
        this.rejectStarted = null;
        reject(new Error("The live voice session did not become ready in time."));
      }, timeoutMs);
      this.resolveStarted = () => {
        clearTimeout(timeout);
        this.resolveStarted = null;
        this.rejectStarted = null;
        resolve();
      };
      this.rejectStarted = (error) => {
        clearTimeout(timeout);
        this.resolveStarted = null;
        this.rejectStarted = null;
        reject(error);
      };
    });
  }

  private handleMessage(raw: unknown): void {
    const event = parseLiveServerEvent(raw);
    if (!event) return;

    if (event.type === "session.started") {
      this.options.onStatus("listening");
      this.resolveStarted?.();
      return;
    }
    if (event.type === "response.created") {
      this.options.onStatus("speaking");
      return;
    }
    if (event.type === "response.done") {
      if (!this.stopping) this.options.onStatus("listening");
      return;
    }
    if (event.type === "input_audio_buffer.speech_started") {
      this.options.onStatus("listening");
      return;
    }
    if (event.type === "session.closed") {
      this.resolveClosed?.();
      if (!this.stopping) {
        this.stopping = true;
        this.flushPendingDelegations();
        this.options.onStatus("idle");
        this.rejectStarted?.(new Error("The live voice session closed before it became ready."));
        void this.releaseResources();
      }
      return;
    }
    if (event.type === "error") {
      this.options.onError("The live voice service reported an error.");
      this.rejectStarted?.(new Error("The live voice service reported an error."));
      return;
    }
    if (event.type === "session.input_transcript.delta") {
      const fragment = this.transcriptLedger.record(event);
      if (fragment) this.options.onTranscript(fragment);
      if (this.pendingDelegations.length > 0) this.schedulePendingDelegation(700);
      return;
    }
    if (event.type === "session.output_transcript.delta") {
      const fragment = this.transcriptLedger.record(event);
      if (fragment) this.options.onTranscript(fragment);
      return;
    }
    if (event.type !== "session.delegation.created") return;

    const metadata = typeof event.delegation === "object" && event.delegation !== null
      ? event.delegation as Record<string, unknown>
      : null;
    const delegationId = metadata?.id;
    if (
      metadata?.target !== "client" ||
      typeof delegationId !== "string" ||
      !delegationId ||
      this.seenDelegations.has(delegationId)
    ) return;
    this.seenDelegations.add(delegationId);
    if (this.seenDelegations.size > 512) {
      const oldest = this.seenDelegations.values().next().value;
      if (oldest) this.seenDelegations.delete(oldest);
    }

    if (this.queuedDelegations >= LiveVoiceSession.MAX_QUEUED_DELEGATIONS) {
      this.sendCommentary(
        delegationId,
        "The agent already has several requests queued. Wait for them to finish before sending another.",
      );
      return;
    }

    const queuedBehindExistingTask = this.queuedDelegations > 0;
    this.queuedDelegations += 1;
    this.pendingDelegations.push(event);
    const channel = this.channel;
    if (channel?.readyState === "open") {
      channel.send(JSON.stringify(createLiveContextAppend(
        "session.thinking.append",
        delegationId,
        queuedBehindExistingTask
          ? "An earlier agent task is still running. This request is queued and has not started yet."
          : "",
        this.nextEventId(),
      )));
    }

    if (this.pendingDelegations.length === 1) {
      this.pendingDelegationStartedAt = Date.now();
      this.schedulePendingDelegation(
        this.transcriptLedger.hasPendingUserText() ? 700 : 2_500,
      );
    }
  }

  private schedulePendingDelegation(quietMs: number): void {
    if (this.pendingDelegations.length === 0) return;
    if (this.pendingDelegationTimer) clearTimeout(this.pendingDelegationTimer);
    const startedAt = this.pendingDelegationStartedAt ?? Date.now();
    const remaining = Math.max(0, 2_500 - (Date.now() - startedAt));
    this.pendingDelegationTimer = setTimeout(
      () => this.dispatchPendingDelegation(),
      Math.min(quietMs, remaining),
    );
  }

  private dispatchPendingDelegation(): void {
    this.pendingDelegationTimer = null;
    const event = this.pendingDelegations.shift();
    this.pendingDelegationStartedAt = null;
    if (!event) return;

    const delegation = this.transcriptLedger.takeDelegation(event);
    if (!delegation) {
      this.queuedDelegations = Math.max(0, this.queuedDelegations - 1);
      this.scheduleNextPendingDelegation();
      return;
    }
    if (!delegation.message) {
      this.sendCommentary(
        delegation.delegationId,
        "I did not capture that request clearly. Please say it again.",
      );
      this.queuedDelegations = Math.max(0, this.queuedDelegations - 1);
      this.scheduleNextPendingDelegation();
      return;
    }

    const priorTranscript = formatLiveVoiceTranscriptContext(this.options.initialTranscript ?? []);
    const contextParts = [priorTranscript, delegation.context].filter((part) => part.length > 0);
    const contextualMessage = contextParts.length > 0
      ? [
          ...contextParts,
          "",
          "Latest user request:",
          delegation.message,
        ].join("\n\n")
      : delegation.message;

    this.taskQueue = this.taskQueue.then(async () => {
      try {
        const result = await this.options.onTask(
          contextualMessage,
          delegation.delegationId,
          (progress) => this.sendProgress(delegation.delegationId, progress),
        );
        this.sendCommentary(
          delegation.delegationId,
          result.text || "The agent has not confirmed completion. Check the workspace for the current status.",
        );
      } catch {
        this.sendCommentary(
          delegation.delegationId,
          "I could not complete that request. The workspace shows the latest agent status.",
        );
      } finally {
        this.queuedDelegations = Math.max(0, this.queuedDelegations - 1);
      }
    }).catch(() => {
      this.queuedDelegations = Math.max(0, this.queuedDelegations - 1);
    });

    this.scheduleNextPendingDelegation();
  }

  private scheduleNextPendingDelegation(): void {
    if (this.pendingDelegations.length === 0) return;
    this.pendingDelegationStartedAt = Date.now();
    this.schedulePendingDelegation(
      this.transcriptLedger.hasPendingUserText() ? 700 : 2_500,
    );
  }

  private flushPendingDelegations(): void {
    if (this.pendingDelegationTimer) clearTimeout(this.pendingDelegationTimer);
    this.pendingDelegationTimer = null;
    while (this.pendingDelegations.length > 0) {
      this.pendingDelegationStartedAt = null;
      this.dispatchPendingDelegation();
      if (this.pendingDelegationTimer) clearTimeout(this.pendingDelegationTimer);
      this.pendingDelegationTimer = null;
    }
  }

  private nextEventId(): string {
    this.eventCounter += 1;
    return `ed_voice_${Date.now()}_${this.eventCounter}`;
  }

  private async releaseResources(): Promise<void> {
    this.flushPendingDelegations();
    this.channel?.close();
    this.channel = null;
    this.peer?.close();
    this.peer = null;
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.localStream = null;
  }
}

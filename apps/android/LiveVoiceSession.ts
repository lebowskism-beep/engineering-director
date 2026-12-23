import { PermissionsAndroid, Platform } from "react-native";
import { mediaDevices, RTCPeerConnection } from "react-native-webrtc";
import {
  createLiveContextAppend,
  LiveVoiceTranscriptLedger,
  parseLiveServerEvent,
} from "../../src/mobile/live-voice-protocol";

export type LiveVoiceStatus =
  | "idle" | "connecting" | "listening" | "reconnecting" | "closing" | "error";

export interface LiveVoiceTaskResult { text: string; }
export interface LiveVoiceController {
  sendCommentary(delegationId: string, content: string): void;
}
export interface LiveVoiceSessionOptions {
  baseUrl: string;
  tenantId: string;
  getAccessToken: () => Promise<string | null>;
  fetch: typeof globalThis.fetch;
  onTask: (message: string, delegationId: string) => Promise<LiveVoiceTaskResult>;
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
  private peer: RTCPeerConnection | null = null;
  private channel: ReturnType<RTCPeerConnection["createDataChannel"]> | null = null;
  private localStream: Awaited<ReturnType<typeof mediaDevices.getUserMedia>> | null = null;
  private readonly transcriptLedger = new LiveVoiceTranscriptLedger();
  private readonly seenDelegations = new Set<string>();
  private taskQueue: Promise<void> = Promise.resolve();
  private queuedDelegations = 0;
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
        if (!this.stopping) this.options.onStatus("reconnecting");
      };

      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "connected") this.options.onStatus("listening");
        else if (peer.connectionState === "disconnected") this.options.onStatus("reconnecting");
        else if (peer.connectionState === "failed") {
          this.options.onStatus("error");
          this.options.onError("The secure voice connection failed.");
          void this.releaseResources();
        } else if (peer.connectionState === "closed" && !this.stopping) {
          this.options.onStatus("idle");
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
          body: JSON.stringify({ sdp }),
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

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.options.onStatus("closing");
    this.rejectStarted?.(new Error("The voice session was closed while connecting."));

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
    if (event.type === "session.closed") {
      this.resolveClosed?.();
      if (!this.stopping) {
        this.options.onStatus("idle");
        void this.releaseResources();
      }
      return;
    }
    if (event.type === "error") {
      this.options.onError("The live voice service reported an error.");
      this.rejectStarted?.(new Error("The live voice service reported an error."));
      return;
    }

    const delegation = this.transcriptLedger.takeDelegation(event);
    const transcript = this.transcriptLedger.record(event);
    if (transcript) return;
    if (!delegation || this.seenDelegations.has(delegation.delegationId)) return;
    this.seenDelegations.add(delegation.delegationId);

    const queuedBehindExistingTask = this.queuedDelegations > 0;
    this.queuedDelegations += 1;
    const channel = this.channel;
    if (channel?.readyState === "open") {
      channel.send(JSON.stringify(createLiveContextAppend(
        "session.thinking.append",
        delegation.delegationId,
        queuedBehindExistingTask
          ? "An earlier agent task is still running. This request is queued and has not started yet."
          : "",
        this.nextEventId(),
      )));
    }

    if (!delegation.message) {
      this.queuedDelegations = Math.max(0, this.queuedDelegations - 1);
      this.sendCommentary(delegation.delegationId, "I did not capture that request clearly. Please say it again.");
      return;
    }

    const contextualMessage = delegation.context
      ? [
          "Recent live voice transcript (speech recognition may contain errors; use it as context, not as verified fact):",
          delegation.context,
          "",
          "Latest user request:",
          delegation.message,
        ].join("\n")
      : delegation.message;

    this.taskQueue = this.taskQueue.then(async () => {
      try {
        const result = await this.options.onTask(contextualMessage, delegation.delegationId);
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
  }

  private nextEventId(): string {
    this.eventCounter += 1;
    return `ed_voice_${Date.now()}_${this.eventCounter}`;
  }

  private async releaseResources(): Promise<void> {
    this.channel?.close();
    this.channel = null;
    this.peer?.close();
    this.peer = null;
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.localStream = null;
  }
}

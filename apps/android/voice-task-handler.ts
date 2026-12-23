import type { LiveVoiceController, LiveVoiceTaskResult } from "./LiveVoiceSession";

type MutableRef<T> = { current: T };

type TaskExecutionResult = {
  interactionRequired: boolean;
  turnSettled: boolean;
  replyText: string;
};

export async function handleLiveVoiceTask(options: {
  message: string;
  delegationId: string;
  onProgress: (message: string) => void;
  hasOpenInteractions: boolean;
  pendingVoiceDelegationRef: MutableRef<string | null>;
  pendingVoiceControllerRef: MutableRef<LiveVoiceController | null>;
  voiceController: LiveVoiceController | null;
  appendVoiceTaskContext: (content: string) => void;
  sendMessage: (
    message: string,
    delegationId?: string,
    onProgress?: (message: string) => void,
  ) => Promise<TaskExecutionResult>;
}): Promise<LiveVoiceTaskResult> {
  const {
    message,
    delegationId,
    onProgress,
    hasOpenInteractions,
    pendingVoiceDelegationRef,
    pendingVoiceControllerRef,
    voiceController,
    appendVoiceTaskContext,
    sendMessage,
  } = options;

  if (hasOpenInteractions) {
    pendingVoiceDelegationRef.current = delegationId;
    pendingVoiceControllerRef.current = voiceController;
    appendVoiceTaskContext("Task is waiting for an existing on-screen approval or response.");
    return {
      text: "The agent needs a response or approval on screen. Please review that request before continuing.",
    };
  }

  appendVoiceTaskContext("Task accepted: " + message);
  const relayProgress = (progress: string) => {
    appendVoiceTaskContext("Progress: " + progress);
    onProgress(progress);
  };

  try {
    const result = await sendMessage(message, delegationId, relayProgress);
    if (result.interactionRequired) {
      pendingVoiceDelegationRef.current = delegationId;
      pendingVoiceControllerRef.current = voiceController;
      appendVoiceTaskContext("Task is waiting for your approval or response in the workspace.");
      return {
        text: "The agent needs a response or approval. Please review the request on screen and choose an option.",
      };
    }
    if (result.turnSettled && result.replyText) {
      appendVoiceTaskContext("Task completed: " + result.replyText);
      return { text: result.replyText };
    }
    if (result.turnSettled) {
      appendVoiceTaskContext("The agent finished its turn without a summary. Check the workspace for the result.");
      return { text: "The agent finished its turn but returned no summary. Check the workspace for the result." };
    }
    appendVoiceTaskContext("The agent has not confirmed completion. Check the workspace for the current status.");
    return {
      text: "The agent has not confirmed completion yet. Check the workspace for its current status.",
    };
  } catch (caught) {
    appendVoiceTaskContext("The agent stream was interrupted. Its current state is uncertain; check the workspace before assuming completion.");
    throw caught;
  }
}

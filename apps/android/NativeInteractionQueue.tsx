import { useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { Answer, Interaction } from "eve/events";
import { APPROVE_OPTION_ID, DENY_OPTION_ID } from "eve/events";

type Props = {
  interactions: readonly Interaction[];
  awaitingSettlementIds: readonly string[];
  submittingInteractionId: string | null;
  onAnswer: (answer: Answer) => Promise<void>;
};

export function NativeInteractionQueue({
  interactions,
  awaitingSettlementIds,
  submittingInteractionId,
  onAnswer,
}: Props) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const awaiting = new Set(awaitingSettlementIds);

  if (interactions.length === 0) return null;

  return (
    <View style={styles.queue} accessibilityLabel="Agent requests awaiting your response">
      <Text style={styles.heading}>YOUR INPUT IS NEEDED</Text>
      {interactions.map((item) => {
        const request = item.request;
        const isSubmitting = submittingInteractionId === item.interactionId;
        const answerPending = item.answer !== undefined || awaiting.has(item.interactionId);
        const controlsDisabled = submittingInteractionId !== null || answerPending;
        const options = request.options?.length
          ? request.options
          : request.kind === "approval"
            ? [
                { id: APPROVE_OPTION_ID, label: "Approve", style: "primary" as const },
                { id: DENY_OPTION_ID, label: "Deny", style: "danger" as const },
              ]
            : [];
        const allowText = request.allowFreeform === true ||
          (request.kind === "question" && options.length === 0);
        const title = request.title ??
          (request.kind === "approval" ? "Approval required" :
            request.kind === "question" ? "The agent has a question" : "Agent request");

        return (
          <View key={item.interactionId} style={styles.card}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.prompt}>{request.prompt}</Text>
            {item.call?.name ? (
              <Text style={styles.subject}>Requested operation: {item.call.name}</Text>
            ) : null}
            {!answerPending ? options.map((option) => (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityLabel={option.label}
                disabled={controlsDisabled}
                onPress={() => void onAnswer({
                  interactionId: item.interactionId,
                  optionId: option.id,
                })}
                style={[
                  styles.option,
                  option.style === "primary" ? styles.primaryOption : null,
                  option.style === "danger" ? styles.dangerOption : null,
                  controlsDisabled ? styles.disabled : null,
                ]}
              >
                <Text style={[
                  styles.optionText,
                  option.style === "primary" ? styles.primaryText : null,
                  option.style === "danger" ? styles.dangerText : null,
                ]}>{option.label}</Text>
                {option.description ? (
                  <Text style={styles.optionDescription}>{option.description}</Text>
                ) : null}
              </Pressable>
            )) : null}
            {!answerPending && allowText ? (
              <View style={styles.answerRow}>
                <TextInput
                  accessibilityLabel={`Your answer to ${title}`}
                  editable={!controlsDisabled}
                  multiline
                  placeholder="Type your answer…"
                  placeholderTextColor="#78879B"
                  value={drafts[item.interactionId] ?? ""}
                  onChangeText={(value) => setDrafts((current) => ({
                    ...current,
                    [item.interactionId]: value,
                  }))}
                  style={styles.answerInput}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={controlsDisabled || !(drafts[item.interactionId] ?? "").trim()}
                  onPress={() => {
                    const text = (drafts[item.interactionId] ?? "").trim();
                    if (text) void onAnswer({ interactionId: item.interactionId, text });
                  }}
                  style={[
                    styles.submit,
                    (controlsDisabled || !(drafts[item.interactionId] ?? "").trim()) && styles.disabled,
                  ]}
                >
                  <Text style={styles.submitText}>
                    {isSubmitting ? "Sending…" : "Send answer"}
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {answerPending || isSubmitting ? (
              <Text style={styles.waiting}>
                {isSubmitting
                  ? "Sending response. Waiting for the agent service to confirm it…"
                  : "Response submitted. Waiting for the agent service to confirm the decision…"}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  queue: { marginTop: 12, marginBottom: 8, gap: 10 },
  heading: { color: "#74899B", fontSize: 10, fontWeight: "900", letterSpacing: 1.1 },
  card: { backgroundColor: "#FBFCFD", borderColor: "#CAD4DC", borderWidth: 1, borderRadius: 17, padding: 14, gap: 9, shadowColor: "#536879", shadowOffset: { width: 0, height: 5 }, shadowOpacity: 0.07, shadowRadius: 12, elevation: 2 },
  title: { color: "#293743", fontSize: 14, fontWeight: "800" },
  prompt: { color: "#4A5864", fontSize: 13, lineHeight: 19 },
  subject: { color: "#71808C", fontSize: 11 },
  option: { backgroundColor: "#F7F9FA", borderColor: "#D1DAE1", borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 11 },
  primaryOption: { backgroundColor: "#718BA2", borderColor: "#637D94" },
  dangerOption: { backgroundColor: "#F9ECEC" },
  optionText: { color: "#35434F", fontSize: 12, fontWeight: "800" },
  primaryText: { color: "#FFFFFF" },
  dangerText: { color: "#A8494F" },
  optionDescription: { color: "#7B8791", fontSize: 11, marginTop: 3 },
  answerRow: { gap: 8 },
  answerInput: { color: "#26333E", backgroundColor: "#FFFFFF", borderColor: "#C8D1D9", borderWidth: 1, borderRadius: 9, minHeight: 68, padding: 10, textAlignVertical: "top", fontSize: 13 },
  submit: { backgroundColor: "#F2F6F8", borderColor: "#D0D9E0", borderWidth: 1, borderRadius: 9, minHeight: 40, alignItems: "center", justifyContent: "center" },
  submitText: { color: "#35434F", fontSize: 12, fontWeight: "900" },
  waiting: { color: "#74818C", fontSize: 11, lineHeight: 16 },
  disabled: { opacity: 0.45 },
});

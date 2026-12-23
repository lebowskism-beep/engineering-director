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
  heading: { color: "#F4C77B", fontSize: 10, fontWeight: "900", letterSpacing: 1.1 },
  card: { backgroundColor: "#302B25", borderColor: "#705A39", borderWidth: 1, borderRadius: 13, padding: 13, gap: 9 },
  title: { color: "#FFF1D6", fontSize: 14, fontWeight: "800" },
  prompt: { color: "#F3E8D5", fontSize: 13, lineHeight: 19 },
  subject: { color: "#D0B88F", fontSize: 11 },
  option: { backgroundColor: "#3B414B", borderRadius: 9, paddingHorizontal: 12, paddingVertical: 11 },
  primaryOption: { backgroundColor: "#8FB9FF" },
  dangerOption: { backgroundColor: "#57343A" },
  optionText: { color: "#E5EDF8", fontSize: 12, fontWeight: "800" },
  primaryText: { color: "#101722" },
  dangerText: { color: "#FFD7D7" },
  optionDescription: { color: "#B8C5D6", fontSize: 11, marginTop: 3 },
  answerRow: { gap: 8 },
  answerInput: { color: "#F4F7FC", backgroundColor: "#101722", borderColor: "#66543B", borderWidth: 1, borderRadius: 9, minHeight: 68, padding: 10, textAlignVertical: "top", fontSize: 13 },
  submit: { backgroundColor: "#D7B67D", borderRadius: 9, minHeight: 40, alignItems: "center", justifyContent: "center" },
  submitText: { color: "#211B12", fontSize: 12, fontWeight: "900" },
  waiting: { color: "#E9C98F", fontSize: 11, lineHeight: 16 },
  disabled: { opacity: 0.45 },
});

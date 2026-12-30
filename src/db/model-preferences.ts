import type { DatabaseTransactionClient } from "./transaction.js";
import {
  DEFAULT_AGENT_MODEL,
  isSupportedAgentModel,
  type AgentModelId,
} from "../ai/model-catalog.js";

export async function getUserModelPreference(
  client: DatabaseTransactionClient,
  userSubject: string,
): Promise<AgentModelId> {
  const result = await client.query(
    `SELECT model_id AS "modelId"
     FROM app.user_preferences
     WHERE user_subject = $1
     LIMIT 1`,
    [userSubject],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return DEFAULT_AGENT_MODEL;
  if (!isSupportedAgentModel(row.modelId)) {
    throw new Error("The stored user model preference is not supported.");
  }
  return row.modelId;
}

export async function setUserModelPreference(
  client: DatabaseTransactionClient,
  input: { userSubject: string; modelId: string },
): Promise<AgentModelId> {
  if (!isSupportedAgentModel(input.modelId)) {
    throw new Error("The selected model is not supported.");
  }
  await client.query(
    `INSERT INTO app.user_preferences (user_subject, model_id)
     VALUES ($1, $2)
     ON CONFLICT (user_subject)
     DO UPDATE SET model_id = EXCLUDED.model_id, updated_at = now()`,
    [input.userSubject, input.modelId],
  );
  return input.modelId;
}

export type VoiceExecutionMode = "off" | "local" | "hosted";

export interface VoiceModeEnvironment {
  ENGINEERING_DIRECTOR_VOICE_MODE?: string;
  ENGINEERING_DIRECTOR_VOICE_ENABLED?: string;
  OPENAI_API_KEY?: string;
}

function getProcessVoiceEnvironment(): VoiceModeEnvironment {
  return {
    ENGINEERING_DIRECTOR_VOICE_MODE: process.env.ENGINEERING_DIRECTOR_VOICE_MODE,
    ENGINEERING_DIRECTOR_VOICE_ENABLED: process.env.ENGINEERING_DIRECTOR_VOICE_ENABLED,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };
}

/**
 * Voice is off unless an operator explicitly selects a mode.
 * Local mode uses on-device speech components and an explicitly configured
 * local reasoning runtime; it never grants permission to contact a hosted provider.
 */
export function resolveVoiceExecutionMode(
  environment: VoiceModeEnvironment = getProcessVoiceEnvironment(),
): VoiceExecutionMode {
  const value = environment.ENGINEERING_DIRECTOR_VOICE_MODE;
  return value === "local" || value === "hosted" ? value : "off";
}

export function isHostedVoiceAvailable(
  environment: VoiceModeEnvironment = getProcessVoiceEnvironment(),
): boolean {
  return (
    resolveVoiceExecutionMode(environment) === "hosted" &&
    environment.ENGINEERING_DIRECTOR_VOICE_ENABLED === "true" &&
    typeof environment.OPENAI_API_KEY === "string" &&
    environment.OPENAI_API_KEY.trim().length > 0
  );
}

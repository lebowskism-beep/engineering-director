/** Central no-cost execution policy for Apprentice. */
export const ALLOW_METERED_EXECUTION = false as const;

export function denyMeteredExecution(provider: string) {
  return {
    type: "denied" as const,
    reason: `${provider} is disabled by Apprentice's zero-spend policy. No metered execution or paid fallback is permitted.`,
  };
}

export function assertMeteredExecutionAllowed(provider: string): void {
  if (!ALLOW_METERED_EXECUTION) {
    throw new Error(
      `${provider} is disabled by Apprentice's zero-spend policy. No metered execution or paid fallback is permitted.`,
    );
  }
}

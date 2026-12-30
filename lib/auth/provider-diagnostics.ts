export async function getSafeProviderErrorDetails(response: Response): Promise<{ providerCode: string | null }> {
  let payload: unknown;
  try {
    payload = await response.clone().json();
  } catch {
    return { providerCode: null };
  }

  if (!payload || typeof payload !== "object") return { providerCode: null };
  const record = payload as Record<string, unknown>;
  const candidate = typeof record.code === "string"
    ? record.code
    : typeof record.error === "string"
      ? record.error
      : null;

  // Codes are useful for diagnosis; free-form provider messages can contain PII.
  if (!candidate || candidate.length > 80 || !/^[A-Za-z0-9_.-]+$/.test(candidate)) {
    return { providerCode: null };
  }
  return { providerCode: candidate };
}

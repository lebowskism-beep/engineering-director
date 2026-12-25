export function getRedirectDestination(uri: string): string {
  try {
    const parsed = new URL(uri);
    return parsed.host || parsed.protocol.replace(/:$/, "");
  } catch {
    return "Invalid redirect URI";
  }
}

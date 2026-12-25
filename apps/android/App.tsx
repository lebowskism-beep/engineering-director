import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Pressable,
  TextInput,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { fetch as expoFetch } from "expo/fetch";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import {
  createNeonMobileAuthClient,
  type MobileAuthorizationResult,
} from "../../src/mobile/neon-oauth";
import {
  createMobileApiClient,
  type MobileTenant,
  type MobileWorkspace,
} from "../../src/mobile/api-client";
import { createEngineeringDirectorMobileClient } from "../../src/mobile/eve-client";
import { AgentWorkspace } from "./AgentWorkspace";
import { withTimeout } from "../../src/mobile/session-restore";

WebBrowser.maybeCompleteAuthSession();

function encodeBase64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    output += alphabet[first >> 2];
    output += alphabet[((first & 3) << 4) | (second >> 4)];
    if (index + 1 < bytes.length) output += alphabet[((second & 15) << 2) | (third >> 6)];
    if (index + 2 < bytes.length) output += alphabet[third & 63];
  }
  return output;
}

const authUrl = process.env.EXPO_PUBLIC_NEON_AUTH_URL ?? "";
const oauthClientId = process.env.EXPO_PUBLIC_NEON_OAUTH_CLIENT_ID ?? "";
const oauthResource = process.env.EXPO_PUBLIC_NEON_OAUTH_RESOURCE ?? "";
const oauthRedirectUri = process.env.EXPO_PUBLIC_NEON_OAUTH_REDIRECT_URI ?? "";
const oauthPageOrigin = process.env.EXPO_PUBLIC_NEON_OAUTH_PAGE_ORIGIN ?? "";
const apiBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL ?? "";
const appCallbackUri = "engineeringdirector://oauth/callback";
// Expo's Android fetch currently advertises Brotli although its bundled
// OkHttp decoder can fail to initialize it on some devices. Keep API traffic
// uncompressed until the native Brotli path is validated across supported phones.
const expoFetchWithoutBrotli: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set("Accept-Encoding", "identity");
  return expoFetch(input, { ...init, headers });
};

const mobileChatStorage = {
  getItemAsync: SecureStore.getItemAsync,
  setItemAsync: SecureStore.setItemAsync,
  deleteItemAsync: SecureStore.deleteItemAsync,
};

let authClient: ReturnType<typeof createNeonMobileAuthClient> | null = null;
let authConfigurationError: string | null = null;

if (authUrl && oauthClientId && oauthResource && oauthRedirectUri && oauthPageOrigin) {
  try {
    authClient = createNeonMobileAuthClient({
      authBaseUrl: authUrl,
      clientId: oauthClientId,
      resource: oauthResource,
      redirectUri: oauthRedirectUri,
      pageOrigin: oauthPageOrigin,
      appCallbackUri,
      secureStore: {
        getItemAsync: SecureStore.getItemAsync,
        setItemAsync: SecureStore.setItemAsync,
        deleteItemAsync: SecureStore.deleteItemAsync,
      },
      crypto: {
        randomBase64Url: async () => encodeBase64Url(await Crypto.getRandomBytesAsync(32)),
        sha256Base64Url: async (value) => {
          const digest = await Crypto.digestStringAsync(
            Crypto.CryptoDigestAlgorithm.SHA256,
            value,
            { encoding: Crypto.CryptoEncoding.BASE64 },
          );
          return digest.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
        },
      },
      fetch: expoFetchWithoutBrotli,
      openAuthorizationSession: async (
        authorizationUrl: string,
        returnUrl: string,
      ): Promise<MobileAuthorizationResult> => {
        const result = await WebBrowser.openAuthSessionAsync(authorizationUrl, returnUrl);
        if (result.type === "success") return { type: "success", url: result.url };
        if (result.type === "cancel" || result.type === "dismiss") return { type: result.type };
        return { type: "error" };
      },
    });
  } catch {
    authConfigurationError = "The Preview sign-in configuration is invalid.";
  }
} else {
  authConfigurationError = "Preview sign-in settings have not been configured for this build.";
}

const apiClient = apiBaseUrl && authClient
  ? createMobileApiClient({
      baseUrl: apiBaseUrl,
      getAccessToken: () => authClient!.getAccessToken(),
      fetch: expoFetchWithoutBrotli,
    })
  : null;

type ScreenState = "checking" | "signed-out" | "signed-in" | "session-error";

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : "The request could not be completed.";
}

function ActionButton(props: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        props.secondary && styles.secondaryButton,
        props.disabled && styles.disabledButton,
        pressed && !props.disabled && styles.pressedButton,
      ]}
    >
      <Text style={[styles.buttonText, props.secondary && styles.secondaryButtonText]}>
        {props.title}
      </Text>
    </Pressable>
  );
}

function AppContent() {
  const [screen, setScreen] = useState<ScreenState>("checking");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tenants, setTenants] = useState<MobileTenant[]>([]);
  const [workspaces, setWorkspaces] = useState<MobileWorkspace[]>([]);
  const [selectedTenant, setSelectedTenant] = useState<MobileTenant | null>(null);
  const [selectedWorkspace, setSelectedWorkspace] = useState<MobileWorkspace | null>(null);
  const [agentStatus, setAgentStatus] = useState<string | null>(null);
  const [repositoryInput, setRepositoryInput] = useState("");
  const tenantRequestRef = useRef(0);
  const workspaceRequestRef = useRef(0);

  const getMobileAccessToken = useCallback(async () => authClient?.getAccessToken() ?? null, []);

  const loadTenants = useCallback(async () => {
    if (!apiClient) return;
    const requestId = ++tenantRequestRef.current;
    ++workspaceRequestRef.current;
    const result = await apiClient.listTenants();
    if (requestId !== tenantRequestRef.current) return;
    setTenants(result);
    const onlyTenant = result.length === 1 ? result[0]! : null;
    setSelectedTenant(onlyTenant);
    setWorkspaces([]);
    setSelectedWorkspace(null);
    if (result.length === 0) {
      setNotice("Your account is signed in, but no organization is available yet.");
    } else if (result.length > 1) {
      setNotice("Choose an organization to continue.");
    } else if (onlyTenant) {
      const workspaceRequestId = ++workspaceRequestRef.current;
      const available = await apiClient.listWorkspaces(onlyTenant.tenantId);
      if (requestId !== tenantRequestRef.current || workspaceRequestId !== workspaceRequestRef.current) return;
      if (available.some((workspace) => workspace.tenantId !== onlyTenant.tenantId)) {
        throw new Error("The server returned a workspace outside the selected organization.");
      }
      setWorkspaces(available);
      setNotice(available.length === 0
        ? "Your personal organization is ready. Add a GitHub repository below to create your first workspace."
        : "Your workspaces are ready. Choose one to continue.");
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      if (!authClient) {
        if (active) setScreen("signed-out");
        return;
      }
      let token: string | null;
      try {
        token = await withTimeout(authClient.getAccessToken(), 8_000, "Session restoration timed out. Check your connection and retry.");
      } catch (caught) {
        if (active) {
          setError(messageFor(caught));
          // A failed token read is an unknown session state. Do not perform a second
          // SecureStore read or clear credentials based on an inconclusive failure.
          setScreen("session-error");
        }
        return;
      }
      if (!active) return;
      if (!token) {
        setScreen("signed-out");
        return;
      }
      setScreen("signed-in");
      if (apiClient) {
        try {
          await loadTenants();
        } catch (caught) {
          if (active) setError(messageFor(caught));
        }
      }
    }
    void restoreSession().finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [loadTenants]);

  const retrySavedSession = useCallback(async () => {
    if (!authClient) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const token = await withTimeout(authClient.getAccessToken(), 8_000, "Session restoration timed out. Check your connection and retry.");
      if (!token) {
        setScreen("signed-out");
        setNotice("Your saved sign-in has expired. Sign in again to continue.");
        return;
      }
      setScreen("signed-in");
      await loadTenants();
    } catch (caught) {
      setError(messageFor(caught));
    } finally {
      setBusy(false);
    }
  }, [loadTenants]);

  const signIn = useCallback(async () => {
    if (!authClient) {
      setError(authConfigurationError ?? "Sign-in is not configured.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await authClient.signIn();
      setScreen("signed-in");
      await loadTenants();
    } catch (caught) {
      setError(messageFor(caught));
    } finally {
      setBusy(false);
    }
  }, [loadTenants]);

  const signOut = useCallback(async () => {
    if (!authClient) return;
    setBusy(true);
    setError(null);
    try {
      await authClient.signOut();
      setScreen("signed-out");
      ++tenantRequestRef.current;
      ++workspaceRequestRef.current;
      setTenants([]);
      setSelectedTenant(null);
      setWorkspaces([]);
      setSelectedWorkspace(null);
      setAgentStatus(null);
      setNotice("Your local sign-in session has been cleared.");
    } catch (caught) {
      setError(messageFor(caught));
    } finally {
      setBusy(false);
    }
  }, []);

  const selectTenant = useCallback(async (tenant: MobileTenant) => {
    if (!apiClient) return;
    const requestId = ++tenantRequestRef.current;
    const workspaceRequestId = ++workspaceRequestRef.current;
    setBusy(true);
    setError(null);
    setNotice(null);
    setSelectedTenant(tenant);
    setSelectedWorkspace(null);
    setWorkspaces([]);
    setAgentStatus(null);
    try {
      const result = await apiClient.listWorkspaces(tenant.tenantId);
      if (requestId !== tenantRequestRef.current || workspaceRequestId !== workspaceRequestRef.current) return;
      if (result.some((workspace) => workspace.tenantId !== tenant.tenantId)) {
        throw new Error("The server returned a workspace outside the selected organization.");
      }
      setWorkspaces(result);
      setNotice(result.length === 0
        ? "This organization has no active workspaces yet."
        : "Choose a workspace to check the agent connection.");
    } catch (caught) {
      if (requestId === tenantRequestRef.current) setError(messageFor(caught));
    } finally {
      if (requestId === tenantRequestRef.current) setBusy(false);
    }
  }, []);

  const createWorkspace = useCallback(async () => {
    if (!apiClient || !selectedTenant) return;
    const repository = repositoryInput.trim();
    if (!repository) {
      setError("Enter a GitHub repository as owner/repository.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const workspace = await apiClient.createWorkspace(
        selectedTenant.tenantId,
        repository,
        Crypto.randomUUID(),
      );
      if (workspace.tenantId !== selectedTenant.tenantId) {
        throw new Error("The server returned a workspace outside the selected organization.");
      }
      setWorkspaces((current) => [
        ...current.filter((item) => item.workspaceId !== workspace.workspaceId),
        workspace,
      ]);
      setRepositoryInput("");
      setNotice("Workspace created. Select it below to connect the agent.");
    } catch (caught) {
      setError(messageFor(caught));
    } finally {
      setBusy(false);
    }
  }, [selectedTenant, repositoryInput]);

  const deleteWorkspace = useCallback((workspace: MobileWorkspace) => {
    if (!apiClient || !selectedTenant || (selectedTenant.role !== "owner" && selectedTenant.role !== "admin")) return;
    Alert.alert(
      "Delete workspace?",
      `Archive ${workspace.repositoryUrl.replace("https://github.com/", "")}? Saved history and audit records will be retained, but the workspace will no longer accept new work.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete workspace",
          style: "destructive",
          onPress: () => {
            setBusy(true);
            setError(null);
            void apiClient.deleteWorkspace(selectedTenant.tenantId, workspace.workspaceId)
              .then(() => {
                setWorkspaces((current) => current.filter((item) => item.workspaceId !== workspace.workspaceId));
                if (selectedWorkspace?.workspaceId === workspace.workspaceId) setSelectedWorkspace(null);
                setAgentStatus(null);
                setNotice("Workspace archived. Its saved history and audit records were retained.");
              })
              .catch((caught) => setError(messageFor(caught)))
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  }, [apiClient, selectedTenant, selectedWorkspace]);

  const selectWorkspace = useCallback(async (workspace: MobileWorkspace) => {
    if (!authClient || !selectedTenant || !apiBaseUrl) return;
    if (workspace.tenantId !== selectedTenant.tenantId || !workspaces.some((item) => item.workspaceId === workspace.workspaceId && item.tenantId === selectedTenant.tenantId)) {
      setError("This workspace does not belong to the selected organization. Reload the organization and try again.");
      return;
    }
    const requestId = ++workspaceRequestRef.current;
    setBusy(true);
    setError(null);
    setSelectedWorkspace(workspace);
    setAgentStatus("Checking the agent service…");
    try {
      const agent = createEngineeringDirectorMobileClient({
        baseUrl: apiBaseUrl,
        getAccessToken: () => authClient!.getAccessToken(),
        getScope: async () => ({
          tenantId: selectedTenant.tenantId,
          workspaceId: workspace.workspaceId,
        }),
        fetch: expoFetchWithoutBrotli,
      });
      await agent.health();
      if (requestId === workspaceRequestRef.current) {
        setAgentStatus("Connected. The server accepted the authenticated workspace scope.");
      }
    } catch (caught) {
      if (requestId === workspaceRequestRef.current) {
        setSelectedWorkspace(null);
        setAgentStatus(null);
        setError(messageFor(caught));
      }
    } finally {
      if (requestId === workspaceRequestRef.current) setBusy(false);
    }
  }, [selectedTenant, workspaces]);

  const subtitle = useMemo(() => {
    if (screen === "checking") return "Restoring secure session";
    if (screen === "signed-out") return "Your native workspace for building software";
    if (screen === "session-error") return "Your saved sign-in is waiting to reconnect";
    return "Signed in to AutoDev";
  }, [screen]);

  if (screen === "signed-in" && selectedWorkspace && selectedTenant && authClient && apiBaseUrl) {
    return (
      <SafeAreaView style={styles.chatScreen}>
        <StatusBar barStyle="dark-content" />
        <View style={styles.chatTopbar}>
          <Pressable accessibilityRole="button" onPress={() => { setSelectedWorkspace(null); setAgentStatus(null); }} style={styles.chatBack}>
            <Text style={styles.chatBackText}>‹ Workspaces</Text>
          </Pressable>
          <View style={styles.chatTopbarCopy}>
            <View style={styles.chatBrand}><View style={styles.chatBrandMark}><Text style={styles.chatBrandMarkText}>A</Text></View><Text style={styles.chatTopbarTitle}>AutoDev</Text></View>
            <Text style={styles.chatTopbarSubtitle} numberOfLines={1}>{selectedWorkspace.repositoryUrl.replace("https://github.com/", "")}</Text>
          </View>
          <ActionButton title="Sign out" secondary onPress={() => void signOut()} disabled={busy} />
        </View>
        <KeyboardAvoidingView style={styles.chatKeyboardArea} behavior="height">
          <View style={styles.chatBody}>
          <AgentWorkspace
            key={`${selectedTenant.tenantId}:${selectedWorkspace.workspaceId}`}
            baseUrl={apiBaseUrl}
            getAccessToken={getMobileAccessToken}
            tenantId={selectedTenant.tenantId}
            workspaceId={selectedWorkspace.workspaceId}
            fetch={expoFetchWithoutBrotli}
            storage={mobileChatStorage}
          />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View style={styles.mark}><Text style={styles.markText}>A</Text><View style={styles.markAccent} /></View>
          <View style={styles.headerCopy}>
            <Text style={styles.brand}>AUTODEV</Text>
            <Text style={styles.subtitle}>{subtitle}</Text>
          </View>
        </View>

        <View style={styles.hero}>
          <Text style={styles.eyebrow}>NATIVE ANDROID PREVIEW</Text>
          <Text style={styles.title}>Build with an agent that does the engineering work.</Text>
          <Text style={styles.body}>
            {apiClient
              ? "Connect your account, choose an organization and workspace, then verify the secure agent connection."
              : "Sign in to verify secure account access. Organization, workspace, and agent features will be enabled when a verified application API is configured."}
          </Text>
        </View>

        {screen === "checking" ? (
          <View style={styles.panel}>
            <ActivityIndicator color="#6F879B" />
            <Text style={styles.panelText}>Checking your saved sign-in…</Text>
          </View>
        ) : screen === "signed-out" ? (
          <View style={styles.panel}>
            <Text style={styles.panelTitle}>Sign in securely</Text>
            <Text style={styles.panelText}>
              Sign-in opens the hosted Neon authorization page. After sign-in, this device securely saves the rotating session tokens so you can return without entering your credentials each time. Your password is never stored by the app.
            </Text>
            {authConfigurationError ? <Text style={styles.warning}>{authConfigurationError}</Text> : null}
            <ActionButton title={busy ? "Opening secure sign-in…" : "Sign in"} onPress={() => void signIn()} disabled={busy || !authClient} />
          </View>
        ) : screen === "session-error" ? (
          <View style={styles.panel}>
            <Text style={styles.panelTitle}>Saved sign-in is available</Text>
            <Text style={styles.panelText}>
              Your saved sign-in has not been erased. AutoDev could not confirm the session state or refresh it right now. Check your connection and retry.
            </Text>
            <ActionButton title={busy ? "Restoring session…" : "Retry saved sign-in"} onPress={() => void retrySavedSession()} disabled={busy || !authClient} />
            <ActionButton title="Sign out" secondary onPress={() => void signOut()} disabled={busy} />
          </View>
        ) : (
          <>
            <View style={styles.panel}>
              <View style={styles.panelHeader}>
                <Text style={styles.panelTitle}>{apiClient ? "Your organizations" : "Sign-in test complete"}</Text>
                <ActionButton title="Sign out" secondary onPress={() => void signOut()} disabled={busy} />
              </View>
              {!apiClient ? (
                <Text style={styles.warning}>Your account is signed in. This Preview build is intentionally limited to authentication testing. Organization, workspace, and agent features are unavailable until a verified application API is configured.</Text>
              ) : tenants.length === 0 ? (
                <Text style={styles.panelText}>No organizations loaded yet.</Text>
              ) : tenants.map((tenant) => (
                <Pressable
                  key={tenant.tenantId}
                  disabled={busy}
                  onPress={() => void selectTenant(tenant)}
                  style={[styles.listItem, selectedTenant?.tenantId === tenant.tenantId && styles.selectedItem]}
                >
                  <View style={styles.listCopy}>
                    <Text style={styles.listTitle}>{tenant.name}</Text>
                    <Text style={styles.listMeta}>{tenant.role}</Text>
                  </View>
                  <Text style={styles.chevron}>›</Text>
                </Pressable>
              ))}
            </View>

            {selectedTenant ? (
              <View style={styles.panel}>
                <Text style={styles.panelTitle}>Workspaces</Text>
                {workspaces.length === 0 ? (
                  <Text style={styles.panelText}>No active workspaces yet. Add a GitHub repository to create your first workspace.</Text>
                ) : workspaces.map((workspace) => (
                  <View key={workspace.workspaceId} style={styles.workspaceRow}>
                    <Pressable
                      disabled={busy}
                      onPress={() => void selectWorkspace(workspace)}
                      style={[styles.listItem, styles.workspaceSelect, selectedWorkspace?.workspaceId === workspace.workspaceId && styles.selectedItem]}
                    >
                      <View style={styles.listCopy}>
                        <Text style={styles.listTitle}>{workspace.repositoryUrl || "Workspace"}</Text>
                        <Text style={styles.listMeta}>{workspace.role} · active</Text>
                      </View>
                      <Text style={styles.chevron}>›</Text>
                    </Pressable>
                    {(selectedTenant.role === "owner" || selectedTenant.role === "admin") ? (
                      <Pressable accessibilityRole="button" accessibilityLabel={`Delete workspace ${workspace.repositoryUrl}`} disabled={busy} onPress={() => deleteWorkspace(workspace)} style={styles.deleteWorkspaceButton}>
                        <Text style={styles.deleteWorkspaceText}>Delete</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ))}
                <Text style={styles.inputLabel}>GitHub repository</Text>
                <TextInput
                  accessibilityLabel="GitHub repository"
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  onChangeText={setRepositoryInput}
                  placeholder="owner/repository"
                  placeholderTextColor="#8A959E"
                  value={repositoryInput}
                  style={styles.input}
                />
                <ActionButton
                  title={busy ? "Creating workspace…" : "Create workspace"}
                  onPress={() => void createWorkspace()}
                  disabled={busy || !repositoryInput.trim()}
                />
                {agentStatus ? <Text style={styles.success}>{agentStatus}</Text> : null}
              </View>
            ) : null}
          </>
        )}

        {busy ? <ActivityIndicator style={styles.activity} color="#6F879B" /> : null}
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
        {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
        <Text style={styles.footer}>
          Preview client only. This build uses Preview authentication settings and contains no production credentials or signing keys.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: "#EDF1F4" },
  chatScreen: { flex: 1, backgroundColor: "#EDF1F4" },
  chatTopbar: { minHeight: 64, paddingHorizontal: 14, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 10, borderBottomWidth: 1, borderBottomColor: "#D7E0E6", backgroundColor: "#FBFCFD" },
  chatBack: { minHeight: 42, justifyContent: "center", paddingHorizontal: 4 },
  chatBackText: { color: "#526B80", fontSize: 13, fontWeight: "700" },
  chatTopbarCopy: { flex: 1, minWidth: 0 },
  chatTopbarTitle: { color: "#26333E", fontFamily: "sans-serif-condensed", fontSize: 17, fontWeight: "900", letterSpacing: 1.1 },
  chatTopbarSubtitle: { color: "#77848F", fontSize: 10, marginTop: 3 },
  chatKeyboardArea: { flex: 1, minHeight: 0 },
  chatBody: { flex: 1, minHeight: 0, padding: 10 },
  content: { flexGrow: 1, padding: 22, paddingBottom: 44 },
  header: { flexDirection: "row", alignItems: "center", marginBottom: 34 },
  mark: { width: 48, height: 48, borderRadius: 15, backgroundColor: "#0B0D11", borderWidth: 1, borderColor: "#9FE870", alignItems: "center", justifyContent: "center", shadowColor: "#536879", shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.14, shadowRadius: 7, elevation: 3 },
  markText: { color: "#9FE870", fontFamily: "sans-serif-condensed", fontSize: 29, fontWeight: "900", letterSpacing: -2, lineHeight: 34 },
  markAccent: { position: "absolute", width: 17, height: 3, borderRadius: 2, backgroundColor: "#D2FFB7", bottom: 11 },
  chatBrand: { flexDirection: "row", alignItems: "center", gap: 8 },
  chatBrandMark: { width: 28, height: 28, borderRadius: 8, backgroundColor: "#0B0D11", borderWidth: 1, borderColor: "#9FE870", alignItems: "center", justifyContent: "center" },
  chatBrandMarkText: { color: "#9FE870", fontFamily: "sans-serif-condensed", fontSize: 18, fontWeight: "900" },
  headerCopy: { marginLeft: 13, flex: 1 },
  brand: { color: "#273541", fontFamily: "sans-serif-condensed", fontSize: 15, fontWeight: "900", letterSpacing: 2.2 },
  subtitle: { color: "#77848F", fontSize: 12, marginTop: 4 },
  hero: { marginBottom: 24 },
  eyebrow: { color: "#6F879B", fontSize: 10, fontWeight: "800", letterSpacing: 2, marginBottom: 12 },
  title: { color: "#202B35", fontFamily: "sans-serif-condensed", fontSize: 34, lineHeight: 38, fontWeight: "900", letterSpacing: -0.8, maxWidth: 420 },
  body: { color: "#687681", fontSize: 15, lineHeight: 23, marginTop: 14, maxWidth: 520 },
  panel: { backgroundColor: "#FBFCFD", borderColor: "#CAD4DC", borderWidth: 1, borderRadius: 20, padding: 18, marginBottom: 14, shadowColor: "#536879", shadowOffset: { width: 0, height: 7 }, shadowOpacity: 0.075, shadowRadius: 16, elevation: 2 },
  panelHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 },
  panelTitle: { color: "#202B35", fontSize: 17, fontWeight: "700", marginBottom: 10 },
  panelText: { color: "#687681", fontSize: 13, lineHeight: 20, marginBottom: 16 },
  button: { backgroundColor: "#718BA2", borderColor: "#637D94", borderWidth: 1, minHeight: 48, borderRadius: 13, alignItems: "center", justifyContent: "center", paddingHorizontal: 18, marginTop: 10 },
  secondaryButton: { backgroundColor: "#F7F9FA", borderColor: "#D0D9E0", borderWidth: 1, minHeight: 38, marginTop: 0 },
  disabledButton: { opacity: 0.55 },
  pressedButton: { opacity: 0.8 },
  buttonText: { color: "#EEF1F4", fontSize: 14, fontWeight: "800" },
  secondaryButtonText: { color: "#40515F" },
  warning: { color: "#8A7755", fontSize: 12, lineHeight: 18, marginBottom: 12 },
  inputLabel: { color: "#40515F", fontSize: 12, fontWeight: "700", marginTop: 14, marginBottom: 6 },
  input: { minHeight: 48, borderWidth: 1, borderColor: "#CAD4DC", borderRadius: 12, paddingHorizontal: 12, color: "#273541", backgroundColor: "#FFFFFF", fontSize: 14 },
  workspaceRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  workspaceSelect: { flex: 1 },
  deleteWorkspaceButton: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 9, borderWidth: 1, borderColor: "#D8A2A2" },
  deleteWorkspaceText: { color: "#A33B3B", fontSize: 12, fontWeight: "700" },
  listItem: { flexDirection: "row", alignItems: "center", paddingVertical: 14, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: "#D3DAE0", marginTop: 8 },
  selectedItem: { borderColor: "#91A6B8", backgroundColor: "#F0F5F8", shadowColor: "#536879", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.07, shadowRadius: 5, elevation: 1 },
  listCopy: { flex: 1 },
  listTitle: { color: "#273541", fontSize: 14, fontWeight: "700" },
  listMeta: { color: "#7B8791", fontSize: 11, marginTop: 4 },
  chevron: { color: "#6F879B", fontSize: 25, marginLeft: 10 },
  success: { color: "#4F7A60", fontSize: 12, lineHeight: 18, marginTop: 12 },
  activity: { marginTop: 14 },
  notice: { color: "#71808C", fontSize: 12, lineHeight: 18, marginTop: 8 },
  error: { color: "#B64C52", backgroundColor: "#FCEEEF", borderRadius: 10, padding: 12, fontSize: 12, lineHeight: 18, marginTop: 12 },
  footer: { color: "#8A959E", fontSize: 10, lineHeight: 16, marginTop: "auto", paddingTop: 28 },
});
export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}

import Constants from "expo-constants";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as Haptics from "expo-haptics";
import * as Sharing from "expo-sharing";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { uploadForm } from "@/src/utils/upload";
import { storage } from "@/src/utils/storage";
import { makeStyles, useTheme } from "@/src/theme";

const TOKEN_KEY = "github_token";
const BACKEND_URL = String(Constants.expoConfig?.extra?.backendUrl ?? process.env.EXPO_BACKEND_URL ?? process.env.EXPO_PUBLIC_BACKEND_URL ?? "").replace(/\/$/, "");
const API_URL = `${BACKEND_URL}/api`;

type ArchiveAsset = DocumentPicker.DocumentPickerAsset;
type ProgressState = "idle" | "working" | "success" | "error";
type ConflictInfo = { conflicts: string[]; conflict_count?: number };

const useStyles = makeStyles((colors) => ({
  root: { flex: 1, backgroundColor: colors.surface },
  content: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 32, gap: 18 },
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 16 },
  eyebrow: { color: colors.brandPrimary, fontSize: 12, fontWeight: "800", letterSpacing: 1.4 },
  title: { color: colors.onSurface, fontSize: 30, fontWeight: "800", letterSpacing: -0.8, marginTop: 5 },
  subtitle: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 8, maxWidth: 310 },
  headerMark: { borderWidth: 1, borderColor: colors.brandPrimary, backgroundColor: colors.brandTertiary, padding: 12, marginTop: 3 },
  card: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSecondary, padding: 16, gap: 14 },
  cardHeading: { flexDirection: "row", alignItems: "center", gap: 9, marginBottom: 1 },
  cardIndex: { color: colors.brandPrimary, fontSize: 12, fontWeight: "800", fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  cardTitle: { color: colors.onSurfaceSecondary, fontSize: 15, fontWeight: "800", letterSpacing: 0.3 },
  field: { gap: 7 },
  label: { color: colors.muted, fontSize: 11, fontWeight: "800", letterSpacing: 0.7, textTransform: "uppercase" },
  input: { minHeight: 48, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceTertiary, color: colors.onSurface, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  inputFocused: { borderColor: colors.brandPrimary },
  hint: { color: colors.muted, fontSize: 11, lineHeight: 16 },
  pickerButton: { minHeight: 64, borderWidth: 1, borderStyle: "dashed", borderColor: colors.brandPrimary, backgroundColor: colors.brandTertiary, padding: 13, flexDirection: "row", alignItems: "center", gap: 12 },
  pickerTitle: { color: colors.onSurface, fontSize: 13, fontWeight: "800", flex: 1 },
  pickerMeta: { color: colors.muted, fontSize: 11, marginTop: 4 },
  primaryButton: { minHeight: 54, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 10, paddingHorizontal: 18 },
  primaryPressed: { opacity: 0.78, transform: [{ scale: 0.99 }] },
  primaryDisabled: { opacity: 0.45 },
  primaryText: { color: colors.onBrandPrimary, fontSize: 14, fontWeight: "900", letterSpacing: 0.7 },
  status: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSecondary, padding: 14, gap: 10 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 9 },
  statusText: { color: colors.onSurfaceSecondary, fontSize: 13, flex: 1, lineHeight: 19 },
  statusError: { borderColor: colors.error },
  statusSuccess: { borderColor: colors.success },
  resultLabel: { color: colors.success, fontSize: 11, fontWeight: "900", letterSpacing: 1 },
  sha: { color: colors.onSurface, fontSize: 13, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  linkButton: { minHeight: 44, alignSelf: "flex-start", borderWidth: 1, borderColor: colors.success, paddingHorizontal: 12, justifyContent: "center" },
  linkText: { color: colors.success, fontSize: 12, fontWeight: "800" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.72)", justifyContent: "flex-end" },
  modal: { backgroundColor: colors.surfaceSecondary, borderTopWidth: 2, borderColor: colors.brandPrimary, padding: 20, gap: 14 },
  modalTitle: { color: colors.onSurface, fontSize: 21, fontWeight: "900" },
  modalBody: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  conflictBox: { maxHeight: 150, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceTertiary, padding: 12 },
  conflictText: { color: colors.warning, fontSize: 12, lineHeight: 19, fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
  modalActions: { flexDirection: "row", gap: 10 },
  secondaryButton: { minHeight: 48, borderWidth: 1, borderColor: colors.borderStrong, alignItems: "center", justifyContent: "center", paddingHorizontal: 14, flex: 1 },
  secondaryText: { color: colors.onSurface, fontSize: 12, fontWeight: "800" },
  sourceButton: { minHeight: 50, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceSecondary, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 10 },
  sourceText: { color: colors.onSurfaceSecondary, fontSize: 12, fontWeight: "800", letterSpacing: 0.5 },
}));

function Field({ label, value, onChangeText, placeholder, secureTextEntry, autoCapitalize = "none", keyboardType = "default", testID }: { label: string; value: string; onChangeText: (value: string) => void; placeholder: string; secureTextEntry?: boolean; autoCapitalize?: "none" | "sentences"; keyboardType?: "default" | "email-address"; testID: string }) {
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        value={value}
        testID={testID}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={useTheme().colors.muted}
        secureTextEntry={secureTextEntry}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        keyboardType={keyboardType}
        style={[styles.input, focused && styles.inputFocused]}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
    </View>
  );
}

export default function Index() {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [repository, setRepository] = useState("");
  const [branch, setBranch] = useState("main");
  const [message, setMessage] = useState("Update project");
  const [archive, setArchive] = useState<ArchiveAsset | null>(null);
  const [progress, setProgress] = useState<ProgressState>("idle");
  const [statusMessage, setStatusMessage] = useState("Ready for a ZIP archive.");
  const [result, setResult] = useState<{ sha: string; url: string } | null>(null);
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [downloadingSource, setDownloadingSource] = useState(false);

  useEffect(() => {
    storage.secureGet(TOKEN_KEY, "").then((savedToken) => {
      if (savedToken) setToken(savedToken);
    });
  }, []);

  const canCommit = Boolean(username.trim() && token.trim() && repository.trim() && branch.trim() && message.trim() && archive && progress !== "working");
  const statusColor = progress === "success" ? colors.success : progress === "error" ? colors.error : colors.border;

  const pickArchive = async () => {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const picked = await DocumentPicker.getDocumentAsync({ type: "application/zip", copyToCacheDirectory: true, multiple: false });
    if (!picked.canceled && picked.assets[0]) {
      setArchive(picked.assets[0]);
      setProgress("idle");
      setStatusMessage("ZIP selected and ready to send.");
      setResult(null);
    }
  };

  const handleCommit = async (forceConflicts = false) => {
    if (!canCommit && !forceConflicts) {
      setProgress("error");
      setStatusMessage("Complete every field and select a ZIP first.");
      return;
    }
    if (!archive) return;
    setConflict(null);
    setResult(null);
    setProgress("working");
    setStatusMessage(forceConflicts ? "Overriding listed paths, then pushing..." : "Uploading ZIP and running Git operations...");
    await storage.secureSet(TOKEN_KEY, token);
    try {
      const response = await uploadForm(`${API_URL}/commit`, {
        fields: { github_username: username.trim(), github_token: token, repository: repository.trim(), branch: branch.trim(), commit_message: message.trim(), force_conflicts: String(forceConflicts) },
        files: { archive: { uri: archive.uri, name: archive.name || "project.zip", mimeType: archive.mimeType || "application/zip" } },
      });
      const body = await response.json();
      if (response.status === 409 && body.detail?.code === "CONFLICTS") {
        setProgress("error");
        setStatusMessage("Existing paths need your confirmation before overwrite.");
        setConflict({ conflicts: body.detail.conflicts ?? [], conflict_count: body.detail.conflict_count });
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        return;
      }
      if (!response.ok) throw new Error(body.detail?.message || body.message || "The commit could not be completed.");
      setProgress("success");
      setStatusMessage(`Pushed ${body.changed_files} changed file${body.changed_files === 1 ? "" : "s"} to ${repository.trim()}.`);
      setResult({ sha: body.sha, url: body.commit_url });
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (error) {
      setProgress("error");
      setStatusMessage(error instanceof Error ? error.message : "The commit could not be completed.");
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
  };

  const downloadSource = async () => {
    setDownloadingSource(true);
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const sourceUrl = `${API_URL}/source-archive`;
      if (Platform.OS === "web") {
        await Linking.openURL(sourceUrl);
      } else {
        const destination = `${FileSystem.cacheDirectory}zip-git-commit-source.zip`;
        const download = await FileSystem.downloadAsync(sourceUrl, destination);
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(download.uri, { mimeType: "application/zip", dialogTitle: "Salvează codul ZIP Git Commit" });
        } else {
          setStatusMessage("ZIP-ul a fost descărcat în memoria temporară a dispozitivului.");
        }
      }
      setStatusMessage("Codul aplicației este pregătit pentru salvare.");
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : "Descărcarea codului a eșuat.");
    } finally {
      setDownloadingSource(false);
    }
  };

  const progressLabel = useMemo(() => progress === "working" ? "RUNNING GIT" : progress === "success" ? "COMMIT COMPLETE" : progress === "error" ? "ACTION NEEDED" : "READY TO COMMIT", [progress]);

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + 18, paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.eyebrow}>GIT UTILITY / 01</Text>
            <Text style={styles.title}>ZIP Git Commit</Text>
            <Text style={styles.subtitle}>Send a project archive to an existing GitHub branch without touching unrelated files.</Text>
          </View>
          <View style={styles.headerMark}><MaterialCommunityIcons name="source-commit" size={27} color={colors.brandPrimary} /></View>
        </View>

        <View style={styles.card}>
          <View style={styles.cardHeading}><Text style={styles.cardIndex}>01</Text><Text style={styles.cardTitle}>GITHUB ACCESS</Text></View>
          <Field testID="github-username" label="Username" value={username} onChangeText={setUsername} placeholder="octocat" />
          <Field testID="github-token" label="Personal access token" value={token} onChangeText={setToken} placeholder="Token stays in secure storage" secureTextEntry />
          <Text style={styles.hint}>Saved securely on this device for your next commit. It is sent only to the backend.</Text>
        </View>

        <View style={styles.card}>
          <View style={styles.cardHeading}><Text style={styles.cardIndex}>02</Text><Text style={styles.cardTitle}>REPOSITORY TARGET</Text></View>
          <Field testID="repository" label="Repository" value={repository} onChangeText={setRepository} placeholder="owner/repository" />
          <Field testID="branch" label="Branch" value={branch} onChangeText={setBranch} placeholder="main" />
          <Field testID="commit-message" label="Commit message" value={message} onChangeText={setMessage} placeholder="Update project" autoCapitalize="sentences" />
        </View>

        <View style={styles.card}>
          <View style={styles.cardHeading}><Text style={styles.cardIndex}>03</Text><Text style={styles.cardTitle}>PROJECT ARCHIVE</Text></View>
          <Pressable onPress={pickArchive} accessibilityRole="button" testID="pick-zip" style={({ pressed }) => [styles.pickerButton, pressed && styles.primaryPressed]}>
            <MaterialCommunityIcons name="zip-box-outline" size={28} color={colors.brandPrimary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.pickerTitle}>{archive?.name || "Choose a .zip archive"}</Text>
              <Text style={styles.pickerMeta}>{archive ? `${Math.max(1, Math.round((archive.size || 0) / 1024))} KB · ready to upload` : "Nested folders are preserved"}</Text>
            </View>
            <MaterialCommunityIcons name="chevron-right" size={21} color={colors.muted} />
          </Pressable>
        </View>

        <View style={[styles.status, { borderColor: statusColor }, progress === "error" && styles.statusError, progress === "success" && styles.statusSuccess]} testID="commit-status">
          <View style={styles.statusRow}>
            {progress === "working" ? <ActivityIndicator color={colors.brandPrimary} size="small" /> : <MaterialCommunityIcons name={progress === "success" ? "check-circle-outline" : progress === "error" ? "alert-circle-outline" : "console-line"} size={19} color={progress === "success" ? colors.success : progress === "error" ? colors.error : colors.brandPrimary} />}
            <Text style={[styles.resultLabel, { color: progress === "error" ? colors.error : progress === "success" ? colors.success : colors.brandPrimary }]}>{progressLabel}</Text>
          </View>
          <Text style={styles.statusText}>{statusMessage}</Text>
          {result ? <><Text style={styles.sha}>SHA {result.sha}</Text><Pressable onPress={() => Linking.openURL(result.url)} style={({ pressed }) => [styles.linkButton, pressed && styles.primaryPressed]}><Text style={styles.linkText}>VIEW COMMIT ON GITHUB ↗</Text></Pressable></> : null}
        </View>

        <Pressable onPress={() => handleCommit()} disabled={!canCommit} accessibilityRole="button" testID="commit-button" style={({ pressed }) => [styles.primaryButton, (!canCommit || progress === "working") && styles.primaryDisabled, pressed && canCommit && styles.primaryPressed]}>
          {progress === "working" ? <ActivityIndicator color={colors.onBrandPrimary} /> : <MaterialCommunityIcons name="source-commit" size={21} color={colors.onBrandPrimary} />}
          <Text style={styles.primaryText}>{progress === "working" ? "COMMITTING..." : "COMMIT TO GITHUB"}</Text>
        </Pressable>
        <Pressable onPress={downloadSource} disabled={downloadingSource} accessibilityRole="button" testID="download-source-button" style={({ pressed }) => [styles.sourceButton, pressed && styles.primaryPressed, downloadingSource && styles.primaryDisabled]}>
          {downloadingSource ? <ActivityIndicator color={colors.brandPrimary} /> : <MaterialCommunityIcons name="download-box-outline" size={21} color={colors.brandPrimary} />}
          <Text style={styles.sourceText}>{downloadingSource ? "PREPARING ZIP..." : "DOWNLOAD APP SOURCE ZIP"}</Text>
        </Pressable>
      </ScrollView>

      <Modal visible={Boolean(conflict)} transparent animationType="slide" onRequestClose={() => setConflict(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modal, { paddingBottom: insets.bottom + 20 }]}>
            <Text style={styles.modalTitle}>Existing paths detected</Text>
            <Text style={styles.modalBody}>The backend stopped before pushing. These ZIP paths already exist on {repository.trim()}. Stop safely or explicitly let the ZIP replace them.</Text>
            <ScrollView style={styles.conflictBox}><Text style={styles.conflictText}>{conflict?.conflicts.join("\n")}{(conflict?.conflict_count || 0) > (conflict?.conflicts.length || 0) ? `\n… and ${(conflict?.conflict_count || 0) - (conflict?.conflicts.length || 0)} more` : ""}</Text></ScrollView>
            <View style={styles.modalActions}>
              <Pressable onPress={() => setConflict(null)} style={({ pressed }) => [styles.secondaryButton, pressed && styles.primaryPressed]}><Text style={styles.secondaryText}>STOP SAFELY</Text></Pressable>
              <Pressable onPress={() => handleCommit(true)} style={({ pressed }) => [styles.primaryButton, styles.secondaryButton, pressed && styles.primaryPressed]}><Text style={styles.primaryText}>USE ZIP CONTENTS</Text></Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

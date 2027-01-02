import { useEffect, useRef, useState } from "react";
import {
  Alert,
  DevSettings,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { deleteAsync, readDirectoryAsync } from "expo-file-system/legacy";
import { appCacheRoot, appDataRoot, appWorkspaceRoot, deviceWorkspaceRoot } from "../storage/app-paths";
import { getICloudStatus, type ICloudStatus } from "../../modules/clacko-icloud";
import {
  applyICloudDownload,
  downloadFromICloud,
  getICloudDownloadRecords,
  getICloudSyncInfo,
  readICloudSyncConfig,
  syncLocalToICloud,
  type ICloudDownloadProgress,
  type ICloudDownloadRecordView,
  type ICloudSyncConfig,
} from "../storage/icloud-sync";
import * as Clipboard from "expo-clipboard";
import Constants from "expo-constants";
import { Icon } from "../components/Icon";
import { HalfSheet } from "../components/HalfSheet";
import {
  DEFAULT_COMMENT_PROMPT,
  usePreferencesStore,
} from "../stores/preferences-store";
import { COMMENT_PROMPT_PLACEHOLDERS } from "../editor/comment-prompt";
import { exportConfig, importConfig } from "./config-transfer";
import { refreshWorkspaceDocLanguage } from "../backend/local/files";
import { workspaceReadme } from "../backend/local/workspace-readme";
import { PRIVACY_URL, SUPPORT_URL } from "./about-links";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { THEME, THEMES, THEME_NAMES, isThemeName } from "../styles/theme";
import { useI18n } from "../i18n";
import { MarkdownText } from "../components/MarkdownText";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// Import replaces every connection and preference in one tap, and the exported
// format is still settling. Keep the transfer code wired but out of the UI.
const CONFIG_TRANSFER_VISIBLE: boolean = false;
/**
 * Hidden for now: the files prompt is rarely tuned, so its Settings entry stays
 * out of the way. The preference, its editor and the comment pipeline are kept.
 */
const PROMPTS_VISIBLE: boolean = false;

// A dev reset is a first install: every app-owned byte goes, including the
// workspace files. The double confirmation is the only guard.
async function clearDirectoryContents(uri: string): Promise<void> {
  try {
    const names = await readDirectoryAsync(uri);
    await Promise.all(names.map((name) => deleteAsync(`${uri}/${name}`, { idempotent: true })));
  } catch {
    // A missing directory is already empty.
  }
}

/**
 * App-level settings: connections, prompts, about. Config transfer stays behind
 * `CONFIG_TRANSFER_VISIBLE` until importing is safe to hand to anyone.
 */
export function SettingsPane() {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t, language, preference: languagePreference } = useI18n();
  const setLanguage = usePreferencesStore((state) => state.setLanguage);
  const globalQuietProcess = usePreferencesStore((state) => state.globalQuietProcess);
  const setGlobalQuietProcess = usePreferencesStore((state) => state.setGlobalQuietProcess);
  const commentPrompt = usePreferencesStore((state) => state.commentPrompt);
  const setCommentPrompt = usePreferencesStore((state) => state.setCommentPrompt);
  // Where the caret sits in the files prompt editor, so a placeholder lands there.
  const filesCaretRef = useRef<{ start: number; end: number } | null>(null);
  const [promptEditor, setPromptEditor] = useState<"files" | null>(null);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const appearance = usePreferencesStore((state) => state.appearance);
  const setAppearance = usePreferencesStore((state) => state.setAppearance);
  const readingMode = usePreferencesStore((state) => state.readingMode);
  const setReadingMode = usePreferencesStore((state) => state.setReadingMode);
  const [readingModeOpen, setReadingModeOpen] = useState(false);
  const epubTypography = usePreferencesStore((state) => state.epubTypography);
  const setEpubTypography = usePreferencesStore((state) => state.setEpubTypography);
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [importVisible, setImportVisible] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  const handleExport = async () => {
    try {
      const json = exportConfig();
      await Clipboard.setStringAsync(json);
      if (Platform.OS === "web") {
        // eslint-disable-next-line no-alert
        alert(t("settings.exportedBody"));
      } else {
        Alert.alert(t("settings.exportedTitle"), t("settings.exportedBody"));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : t("settings.exportFailed");
      if (Platform.OS === "web") {
        // eslint-disable-next-line no-alert
        alert(message);
      } else {
        Alert.alert(t("settings.exportFailed"), message);
      }
    }
  };

  const handleImport = () => {
    const result = importConfig(importText);
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    setImportVisible(false);
    setImportText("");
    setImportError(null);
    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      alert(t("settings.importedBody"));
    } else {
      Alert.alert(t("settings.importedTitle"), t("settings.importedBody"));
    }
  };

  const insertPlaceholder = (token: string) => {
    const caret = filesCaretRef.current;
    const current = commentPrompt;
    if (caret && caret.start <= current.length) {
      setCommentPrompt(current.slice(0, caret.start) + token + current.slice(caret.end));
      return;
    }
    setCommentPrompt(current.trim().length > 0 ? `${current.trimEnd()} ${token}` : token);
  };

  async function performDevReset() {
    try {
      await AsyncStorage.clear();
    } catch {
      // Even a partial clear is worth the reload; the screen reports nothing.
    }
    if (Platform.OS !== "web") {
      try {
        // The workspace itself is kept as an empty folder: deleting the
        // Documents container while the app runs is not worth the risk.
        const [workspace] = await Promise.all([
          deviceWorkspaceRoot(),
          deleteAsync(appDataRoot(), { idempotent: true }),
          deleteAsync(appCacheRoot(), { idempotent: true }),
        ]);
        await clearDirectoryContents(workspace);
      } catch {
        // Paths are unavailable on some runtimes; the reload still applies.
      }
    }
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.location.reload();
      return;
    }
    DevSettings.reload();
  }

  function confirmDevReset() {
    if (Platform.OS === "web" && typeof window !== "undefined") {
      if (window.confirm(t("dev.resetBody")) && window.confirm(t("dev.resetConfirmBody"))) {
        void performDevReset();
      }
      return;
    }
    Alert.alert(t("dev.resetTitle"), t("dev.resetBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("dev.continue"),
        style: "destructive",
        onPress: () => {
          Alert.alert(t("dev.resetConfirmTitle"), t("dev.resetConfirmBody"), [
            { text: t("common.cancel"), style: "cancel" },
            {
              text: t("dev.resetNow"),
              style: "destructive",
              onPress: () => void performDevReset(),
            },
          ]);
        },
      },
    ]);
  }

  const filesCustomized = commentPrompt.trim() !== DEFAULT_COMMENT_PROMPT.trim();
  const version = Constants.expoConfig?.version ?? "";
  const [iCloud, setICloud] = useState<ICloudStatus | null>(null);
  const [iCloudConfig, setICloudConfig] = useState<ICloudSyncConfig>({});
  const [iCloudBusy, setICloudBusy] = useState<"upload" | "download" | "apply" | null>(null);
  const [iCloudProgress, setICloudProgress] = useState<ICloudDownloadProgress | null>(null);
  const [downloadRecords, setDownloadRecords] = useState<ICloudDownloadRecordView[]>([]);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    let cancelled = false;
    void Promise.all([getICloudSyncInfo(), getICloudDownloadRecords()]).then(([{ status, config }, records]) => {
      if (cancelled) return;
      setICloud(status);
      setICloudConfig(config);
      setDownloadRecords(records);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  function formatSyncTime(iso?: string): string | null {
    if (!iso) return null;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString();
  }

  async function runICloudUpload() {
    if (iCloudBusy) return;
    setICloudBusy("upload");
    console.log("[icloud] upload start");
    try {
      const result = await syncLocalToICloud();
      console.log("[icloud] upload done", result);
      const next = await readICloudSyncConfig();
      setICloudConfig(next);
      Alert.alert(
        t("settings.icloudUploadDoneTitle"),
        t("settings.icloudUploadDoneBody", {
          workspace: result.workspaceFiles,
          state: result.stateFiles,
        }),
      );
    } catch (error) {
      console.log("[icloud] upload failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      Alert.alert(
        t("settings.icloudFailedTitle"),
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setICloudBusy(null);
    }
  }

  function confirmICloudUpload() {
    if (iCloudBusy) return;
    if (iCloud && !iCloud.available) {
      Alert.alert(t("settings.icloudUnavailableTitle"), t("settings.icloudUnavailableBody"));
      return;
    }
    Alert.alert(t("settings.icloudUploadTitle"), t("settings.icloudUploadBody"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("settings.icloudUploadConfirm"), onPress: () => void runICloudUpload() },
    ]);
  }

  async function runICloudDownload() {
    if (iCloudBusy) return;
    setICloudBusy("download");
    setICloudProgress({ phase: "preparing", completed: 0, total: 0 });
    console.log("[icloud] download start");
    try {
      const result = await downloadFromICloud((progress) => setICloudProgress(progress));
      console.log("[icloud] download staged", result);
      const next = await readICloudSyncConfig();
      setICloudConfig(next);
      setDownloadRecords(await getICloudDownloadRecords());
    } catch (error) {
      console.log("[icloud] download failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      setDownloadRecords(await getICloudDownloadRecords().catch(() => []));
      Alert.alert(
        t("settings.icloudFailedTitle"),
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setICloudBusy(null);
      setICloudProgress(null);
    }
  }

  async function runICloudApply(id: string) {
    if (iCloudBusy) return;
    setICloudBusy("apply");
    setApplyingId(id);
    try {
      const result = await applyICloudDownload(id);
      console.log("[icloud] apply done", result);
      const next = await readICloudSyncConfig();
      setICloudConfig(next);
      setDownloadRecords(await getICloudDownloadRecords());
      Alert.alert(
        t("settings.icloudApplyDoneTitle"),
        t("settings.icloudApplyDoneBody", {
          workspace: result.workspaceFiles,
          state: result.stateFiles,
        }),
      );
    } catch (error) {
      console.log("[icloud] apply failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      setDownloadRecords(await getICloudDownloadRecords().catch(() => []));
      Alert.alert(
        t("settings.icloudFailedTitle"),
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setICloudBusy(null);
      setApplyingId(null);
    }
  }

  function confirmICloudApply(record: ICloudDownloadRecordView) {
    if (iCloudBusy) return;
    Alert.alert(t("settings.icloudApplyTitle"), t("settings.icloudApplyBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("settings.icloudApplyConfirm"),
        style: "destructive",
        onPress: () => void runICloudApply(record.id),
      },
    ]);
  }

  function confirmICloudDownload() {
    if (iCloudBusy) return;
    if (iCloud && !iCloud.available) {
      Alert.alert(t("settings.icloudUnavailableTitle"), t("settings.icloudUnavailableBody"));
      return;
    }
    Alert.alert(t("settings.icloudDownloadTitle"), t("settings.icloudDownloadBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("settings.icloudDownloadConfirm"),
        style: "destructive",
        onPress: () => void runICloudDownload(),
      },
    ]);
  }

  return (
    <>
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {PROMPTS_VISIBLE ? (
        <>
          <Text style={styles.sectionLabel}>{t("settings.prompts")}</Text>
          <View style={styles.card}>
            <PressableRow
              style={styles.actionRow}
              haptic="light"
              scale={false}
              pressTint={false}
              onPress={() => setPromptEditor("files")}
              accessibilityRole="button"
              accessibilityLabel={t("settings.editFilesPrompt")}
            >
              <View style={styles.rowGlyph}>
                <Icon name="file" size={16} color={theme.colors.textSecondary} />
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>{t("settings.filesPrompt")}</Text>
                <Text style={styles.rowHint}>{t("settings.filesPromptHint")}</Text>
              </View>
              <View style={styles.rowTrailing}>
                <Text style={[styles.rowValue, filesCustomized && styles.rowValueCustom]}>
                  {filesCustomized ? t("common.custom") : t("common.default")}
                </Text>
                <Icon name="chevron-right" size={16} color={theme.colors.textMuted} />
              </View>
            </PressableRow>
          </View>
        </>
      ) : null}

      {CONFIG_TRANSFER_VISIBLE ? (
        <>
          <Text style={styles.sectionLabel}>{t("settings.config")}</Text>
          <View style={styles.card}>
            <PressableRow
              style={styles.actionRow}
              haptic="light"
              scale={false}
              pressTint={false}
              onPress={() => void handleExport()}
              accessibilityRole="button"
              accessibilityLabel={t("settings.exportConfig")}
            >
              <View style={styles.rowGlyph}>
                <Icon name="copy" size={16} color={theme.colors.textSecondary} />
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>{t("settings.exportConfig")}</Text>
                <Text style={styles.rowHint}>{t("settings.exportHint")}</Text>
              </View>
            </PressableRow>
            <View style={styles.divider} />
            <PressableRow
              style={styles.actionRow}
              haptic="light"
              scale={false}
              pressTint={false}
              onPress={() => {
                setImportError(null);
                setImportText("");
                setImportVisible(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={t("settings.importConfig")}
            >
              <View style={styles.rowGlyph}>
                <Icon name="file" size={16} color={theme.colors.textSecondary} />
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>{t("settings.importConfig")}</Text>
                <Text style={styles.rowHint}>{t("settings.importRowHint")}</Text>
              </View>
            </PressableRow>
          </View>
        </>
      ) : null}

      <Text style={styles.sectionLabel}>{t("settings.appearance")}</Text>
      <View style={styles.card}>
        <PressableRow
          style={styles.actionRow}
          haptic="light"
          scale={false}
          pressTint={false}
          onPress={() => {
            hapticTap("light");
            setLanguageOpen(false);
            setAppearanceOpen((open) => !open);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: appearanceOpen }}
        >
          <View style={styles.rowGlyph}>
            <Icon name="sliders" size={16} color={theme.colors.textSecondary} />
          </View>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle}>{t("settings.appearanceTitle")}</Text>
            <Text style={styles.rowHint}>{t("settings.appearanceHint")}</Text>
          </View>
          <View style={styles.rowTrailing}>
            <Text style={styles.rowValue}>
              {appearance === "system"
                ? t("settings.appearanceSystem")
                : t(THEMES[isThemeName(appearance) ? appearance : "light"].labelKey)}
            </Text>
            <Icon name={appearanceOpen ? "chevron-up" : "chevron-down"} size={16} color={theme.colors.textMuted} />
          </View>
        </PressableRow>
        {appearanceOpen ? (
          <View style={styles.dropdown}>
            {([
              ["system", t("settings.appearanceSystem")],
              ...THEME_NAMES.map((name) => [name, t(THEMES[name].labelKey)] as const),
            ] as const).map(([value, label]) => {
              const active = appearance === value;
              return (
                <PressableRow
                  key={value}
                  style={styles.dropdownOption}
                  haptic="light"
                  scale={false}
                  pressTint={false}
                  onPress={() => {
                    hapticTap("selection");
                    setAppearance(value);
                    setAppearanceOpen(false);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.dropdownOptionText, active && styles.dropdownOptionTextActive]}>
                    {label}
                  </Text>
                  {active ? <Icon name="check" size={16} color={theme.colors.text} /> : null}
                </PressableRow>
              );
            })}
          </View>
        ) : null}
        <View style={styles.divider} />
        <PressableRow
          style={styles.actionRow}
          haptic="light"
          scale={false}
          pressTint={false}
          onPress={() => {
            hapticTap("light");
            setAppearanceOpen(false);
            setLanguageOpen((open) => !open);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: languageOpen }}
        >
          <View style={styles.rowGlyph}>
            <Icon name="list" size={16} color={theme.colors.textSecondary} />
          </View>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle}>{t("settings.languageTitle")}</Text>
            <Text style={styles.rowHint}>{t("settings.languageHint")}</Text>
          </View>
          <View style={styles.rowTrailing}>
            <Text style={styles.rowValue}>
              {languagePreference === "system"
                ? t("settings.languageSystem")
                : languagePreference === "en"
                  ? t("settings.languageEnglish")
                  : t("settings.languageChinese")}
            </Text>
            <Icon name={languageOpen ? "chevron-up" : "chevron-down"} size={16} color={theme.colors.textMuted} />
          </View>
        </PressableRow>
        {languageOpen ? (
          <View style={styles.dropdown}>
            {([
              ["system", t("settings.languageSystem")],
              ["en", t("settings.languageEnglish")],
              ["zh", t("settings.languageChinese")],
            ] as const).map(([value, label]) => {
              const active = languagePreference === value;
              return (
                <PressableRow
                  key={value}
                  style={styles.dropdownOption}
                  haptic="light"
                  scale={false}
                  pressTint={false}
                  onPress={() => {
                    hapticTap("selection");
                    setLanguage(value);
                    setLanguageOpen(false);
                    // CLACKO.md follows the interface language while it is
                    // still the copy this app wrote.
                    void refreshWorkspaceDocLanguage();
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.dropdownOptionText, active && styles.dropdownOptionTextActive]}>
                    {label}
                  </Text>
                  {active ? <Icon name="check" size={16} color={theme.colors.text} /> : null}
                </PressableRow>
              );
            })}
          </View>
        ) : null}
      </View>

      <Text style={styles.sectionLabel}>{t("settings.chat")}</Text>
      <View style={styles.card}>
        <View style={styles.actionRow}>
          <View style={styles.rowGlyph}>
            <Icon name="eye-off" size={16} color={theme.colors.textSecondary} />
          </View>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle}>{t("settings.hideProcessTitle")}</Text>
            <Text style={styles.rowHint}>{t("settings.hideProcessHint")}</Text>
          </View>
          <Switch
            value={globalQuietProcess}
            onValueChange={(quiet) => {
              hapticTap("selection");
              setGlobalQuietProcess(quiet);
            }}
            trackColor={{ true: theme.colors.primary, false: theme.colors.border }}
            thumbColor={theme.colors.onPrimary}
          />
        </View>
      </View>

      {Platform.OS === "ios" ? (
        <>
          <View style={styles.icloudHeader}>
            <Text style={styles.sectionLabel}>{t("settings.icloud")}</Text>
            <Text style={styles.icloudDescription}>
              {iCloud && !iCloud.available
                ? t("settings.icloudUnavailableShort", { reason: iCloud.reason ?? "unavailable" })
                : t("settings.icloudManualHint")}
            </Text>
          </View>

          <View style={styles.card}>
            <PressableRow
              style={styles.actionRow}
              haptic="light"
              scale={false}
              pressTint={false}
              onPress={confirmICloudUpload}
              accessibilityRole="button"
              accessibilityState={{ disabled: Boolean(iCloudBusy) }}
              accessibilityLabel={t("settings.icloudUpload")}
            >
              <View style={styles.rowGlyph}>
                <Icon name="cloud" size={16} color={theme.colors.textSecondary} />
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>
                  {iCloudBusy === "upload" ? t("settings.icloudBusy") : t("settings.icloudUpload")}
                </Text>
                <Text style={styles.rowHint}>{t("settings.icloudUploadHint")}</Text>
              </View>
              <View style={styles.rowTrailing}>
                <Icon name="chevron-right" size={16} color={theme.colors.textMuted} />
              </View>
            </PressableRow>
            {(iCloudConfig.uploads ?? []).length > 0 ? (
              <>
                <View style={styles.divider} />
                <View style={styles.icloudRecords}>
                  {(iCloudConfig.uploads ?? []).slice(0, 5).map((record, index) => (
                    <View key={`${record.at}-${index}`} style={styles.icloudRecordRow}>
                      <Text style={styles.icloudRecordTime}>
                        {formatSyncTime(record.at) ?? record.at}
                      </Text>
                      <Text style={styles.icloudRecordMeta}>
                        {record.workspaceFiles || record.stateFiles
                          ? t("settings.icloudRecordFiles", {
                              workspace: record.workspaceFiles,
                              state: record.stateFiles,
                            })
                          : ""}
                      </Text>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
          </View>

          <View style={styles.card}>
            <PressableRow
              style={styles.actionRow}
              haptic="light"
              scale={false}
              pressTint={false}
              onPress={confirmICloudDownload}
              accessibilityRole="button"
              accessibilityState={{ disabled: Boolean(iCloudBusy) }}
              accessibilityLabel={t("settings.icloudDownload")}
            >
              <View style={styles.rowGlyph}>
                <Icon name="arrow-down" size={16} color={theme.colors.textSecondary} />
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>
                  {iCloudBusy === "download" ? t("settings.icloudBusy") : t("settings.icloudDownload")}
                </Text>
                <Text style={styles.rowHint}>{t("settings.icloudDownloadHint")}</Text>
              </View>
              <View style={styles.rowTrailing}>
                <Icon name="chevron-right" size={16} color={theme.colors.textMuted} />
              </View>
            </PressableRow>
            {iCloudBusy === "download" && iCloudProgress ? (
              <View style={styles.icloudProgressBlock}>
                <View style={styles.icloudProgressTrack}>
                  <View
                    style={[
                      styles.icloudProgressFill,
                      {
                        width: `${Math.round(
                          iCloudProgress.total > 0
                            ? Math.min(1, iCloudProgress.completed / iCloudProgress.total) * 100
                            : 0,
                        )}%`,
                      },
                    ]}
                  />
                </View>
                <Text style={styles.rowHint}>
                  {iCloudProgress.phase === "applying"
                    ? t("settings.icloudProgressApplying")
                    : iCloudProgress.total > 0
                      ? t(
                          iCloudProgress.phase === "preparing"
                            ? "settings.icloudProgressPreparing"
                            : "settings.icloudProgressStaging",
                          {
                            done: iCloudProgress.completed,
                            total: iCloudProgress.total,
                          },
                        )
                      : t("settings.icloudBusy")}
                </Text>
              </View>
            ) : null}
            {downloadRecords.length > 0 ? (
              <>
                <View style={styles.divider} />
                <View style={styles.icloudRecords}>
                  {downloadRecords.map((record) => (
                    <View key={record.id} style={styles.icloudRecordRow}>
                      <View style={styles.icloudRecordBody}>
                        <Text style={styles.icloudRecordTime}>
                          {formatSyncTime(record.at) ?? record.at}
                        </Text>
                        <Text style={styles.icloudRecordMeta}>
                          {[
                            record.workspaceFiles || record.stateFiles
                              ? t("settings.icloudRecordFiles", {
                                  workspace: record.workspaceFiles,
                                  state: record.stateFiles,
                                })
                              : "",
                            record.lastAppliedAt
                              ? t("settings.icloudRecordLastApplied", {
                                  time: formatSyncTime(record.lastAppliedAt) ?? record.lastAppliedAt,
                                })
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      </View>
                      <PressableRow
                        style={[
                          styles.icloudRecordApply,
                          iCloudBusy && styles.icloudRecordApplyDisabled,
                        ]}
                        haptic="light"
                        scale={false}
                        pressTint={false}
                        onPress={() => confirmICloudApply(record)}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: Boolean(iCloudBusy) }}
                        accessibilityLabel={t("settings.icloudApplyShort")}
                      >
                        <Text style={styles.icloudRecordApplyText}>
                          {iCloudBusy === "apply" && applyingId === record.id
                            ? t("settings.icloudBusy")
                            : t("settings.icloudApplyShort")}
                        </Text>
                      </PressableRow>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
          </View>
        </>
      ) : null}

      <Text style={styles.sectionLabel}>{t("settings.reading")}</Text>
      <View style={styles.card}>
        <PressableRow
          style={styles.actionRow}
          haptic="light"
          scale={false}
          pressTint={false}
          onPress={() => {
            hapticTap("light");
            setReadingModeOpen((open) => !open);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: readingModeOpen }}
        >
          <View style={styles.rowGlyph}>
            <Icon name="rows" size={16} color={theme.colors.textSecondary} />
          </View>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle}>{t("settings.readingModeTitle")}</Text>
            <Text style={styles.rowHint}>{t("settings.readingModeHint")}</Text>
          </View>
          <View style={styles.rowTrailing}>
            <Text style={styles.rowValue}>
              {readingMode === "paged"
                ? t("settings.readingModePaged")
                : t("settings.readingModeScroll")}
            </Text>
            <Icon name={readingModeOpen ? "chevron-up" : "chevron-down"} size={16} color={theme.colors.textMuted} />
          </View>
        </PressableRow>
        {readingModeOpen ? (
          <View style={styles.dropdown}>
            {([
              ["paged", t("settings.readingModePaged")],
              ["scroll", t("settings.readingModeScroll")],
            ] as const).map(([value, label]) => {
              const active = readingMode === value;
              return (
                <PressableRow
                  key={value}
                  style={styles.dropdownOption}
                  haptic="light"
                  scale={false}
                  pressTint={false}
                  onPress={() => {
                    hapticTap("selection");
                    setReadingMode(value);
                    setReadingModeOpen(false);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.dropdownOptionText, active && styles.dropdownOptionTextActive]}>
                    {label}
                  </Text>
                  {active ? <Icon name="check" size={16} color={theme.colors.text} /> : null}
                </PressableRow>
              );
            })}
          </View>
        ) : null}
      </View>

      <View style={styles.card}>
        <PressableRow
          style={styles.actionRow}
          haptic="light"
          scale={false}
          pressTint={false}
          onPress={() => {
            hapticTap("light");
            setTypographyOpen((open) => !open);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: typographyOpen }}
        >
          <View style={styles.rowGlyph}>
            <Icon name="sliders" size={16} color={theme.colors.textSecondary} />
          </View>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle}>{t("settings.epubTitle")}</Text>
            <Text style={styles.rowHint}>{t("settings.epubHint")}</Text>
          </View>
          <View style={styles.rowTrailing}>
            <Text style={styles.rowValue}>
              {`${epubTypography.fontSize} · ${epubTypography.lineHeight} · ${
                epubTypography.align === "justify"
                  ? t("settings.epubAlignJustify")
                  : t("settings.epubAlignLeft")
              }`}
            </Text>
            <Icon name={typographyOpen ? "chevron-up" : "chevron-down"} size={16} color={theme.colors.textMuted} />
          </View>
        </PressableRow>
        {typographyOpen ? (
          <View style={styles.typographyPanel}>
            <Text style={styles.typographyLabel}>{t("settings.epubSize")}</Text>
            <View style={styles.chipRow}>
              {[15, 17, 19, 21].map((size) => {
                const active = epubTypography.fontSize === size;
                return (
                  <PressableRow
                    key={size}
                    style={[styles.chip, active && styles.chipActive]}
                    haptic="selection"
                    scale={false}
                    onPress={() => setEpubTypography({ fontSize: size })}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{size}</Text>
                  </PressableRow>
                );
              })}
            </View>

            <Text style={styles.typographyLabel}>{t("settings.epubLeading")}</Text>
            <View style={styles.chipRow}>
              {([
                [1.45, t("settings.epubLeadingCompact")],
                [1.65, t("settings.epubLeadingNormal")],
                [1.85, t("settings.epubLeadingLoose")],
              ] as const).map(([value, label]) => {
                const active = epubTypography.lineHeight === value;
                return (
                  <PressableRow
                    key={value}
                    style={[styles.chip, active && styles.chipActive]}
                    haptic="selection"
                    scale={false}
                    onPress={() => setEpubTypography({ lineHeight: value })}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
                  </PressableRow>
                );
              })}
            </View>

            <Text style={styles.typographyLabel}>{t("settings.epubSpacing")}</Text>
            <View style={styles.chipRow}>
              {([
                [0, t("settings.epubSpacingCompact")],
                [0.04, t("settings.epubSpacingNormal")],
                [0.08, t("settings.epubSpacingLoose")],
              ] as const).map(([value, label]) => {
                const active = epubTypography.letterSpacing === value;
                return (
                  <PressableRow
                    key={value}
                    style={[styles.chip, active && styles.chipActive]}
                    haptic="selection"
                    scale={false}
                    onPress={() => setEpubTypography({ letterSpacing: value })}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
                  </PressableRow>
                );
              })}
            </View>

            <Text style={styles.typographyLabel}>{t("settings.epubAlign")}</Text>
            <View style={styles.chipRow}>
              {([
                ["left", t("settings.epubAlignLeft")],
                ["justify", t("settings.epubAlignJustify")],
              ] as const).map(([value, label]) => {
                const active = epubTypography.align === value;
                return (
                  <PressableRow
                    key={value}
                    style={[styles.chip, active && styles.chipActive]}
                    haptic="selection"
                    scale={false}
                    onPress={() => setEpubTypography({ align: value })}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
                  </PressableRow>
                );
              })}
            </View>

            <Text style={styles.typographyLabel}>{t("settings.epubMargin")}</Text>
            <View style={styles.chipRow}>
              {([
                [12, t("settings.epubMarginNarrow")],
                [20, t("settings.epubMarginNormal")],
                [28, t("settings.epubMarginWide")],
              ] as const).map(([value, label]) => {
                const active = epubTypography.margin === value;
                return (
                  <PressableRow
                    key={value}
                    style={[styles.chip, active && styles.chipActive]}
                    haptic="selection"
                    scale={false}
                    onPress={() => setEpubTypography({ margin: value })}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
                  </PressableRow>
                );
              })}
            </View>
          </View>
        ) : null}
      </View>

      <View style={styles.legalRow}>
        <Pressable
          onPress={() => void Linking.openURL(PRIVACY_URL)}
          accessibilityRole="link"
          accessibilityLabel={t("settings.privacy")}
          hitSlop={8}
        >
          <Text style={styles.legalLink}>{t("settings.privacy")}</Text>
        </Pressable>
        <Text style={styles.legalDot}>·</Text>
        <Pressable
          onPress={() => void Linking.openURL(SUPPORT_URL)}
          accessibilityRole="link"
          accessibilityLabel={t("settings.support")}
          hitSlop={8}
        >
          <Text style={styles.legalLink}>{t("settings.support")}</Text>
        </Pressable>
      </View>

      <Pressable
        style={({ pressed }) => [styles.footerButton, pressed && styles.footerButtonPressed]}
        onPress={() => {
          hapticTap("light");
          setAboutOpen(true);
        }}
        accessibilityRole="button"
        accessibilityLabel={version ? `Clacko ${version}` : "Clacko"}
        hitSlop={8}
      >
        <Text style={styles.footer}>{version ? `Clacko ${version}` : "Clacko"}</Text>
      </Pressable>

      {__DEV__ ? (
        <View style={styles.devSection}>
          <Text style={styles.sectionLabel}>{t("dev.section")}</Text>
          <Text style={styles.rowHint}>
            {iCloud === null
              ? "iCloud: checking…"
              : iCloud.available
                ? `iCloud: available · ${iCloud.containerIdentifier ?? ""}`
                : `iCloud: ${iCloud.reason ?? "unavailable"}`}
          </Text>
          <PressableRow
            style={styles.devResetButton}
            onPress={() => {
              hapticTap("warning");
              confirmDevReset();
            }}
            haptic="warning"
            scale={false}
            accessibilityRole="button"
            accessibilityLabel={t("dev.reset")}
          >
            <Icon name="refresh" size={15} color={theme.colors.errorText} />
            <Text style={styles.devResetText}>{t("dev.reset")}</Text>
          </PressableRow>
        </View>
      ) : null}

      <HalfSheet
        visible={aboutOpen}
        title={version ? `Clacko ${version}` : "Clacko"}
        onClose={() => setAboutOpen(false)}
        heightRatio={0.8}
      >
        <View style={styles.aboutBody}>
          <MarkdownText text={workspaceReadme(language)} />
        </View>
      </HalfSheet>

      <Modal visible={CONFIG_TRANSFER_VISIBLE && importVisible} transparent animationType="fade" onRequestClose={() => setImportVisible(false)}>
        <View style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setImportVisible(false)} />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{t("settings.importConfig")}</Text>
            <Text style={styles.rowHint}>{t("settings.importDescription")}</Text>
            <TextInput
              style={styles.importInput}
              value={importText}
              onChangeText={(text) => {
                setImportText(text);
                if (importError) setImportError(null);
              }}
              placeholder='{"format":"clacko-config", ...}'
              placeholderTextColor={theme.colors.textMuted}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              textAlignVertical="top"
            />
            {importError ? <Text style={styles.importError}>{importError}</Text> : null}
            <View style={styles.modalActions}>
              <Pressable
                style={({ pressed }) => [styles.modalAction, pressed && styles.modalActionPressed]}
                onPress={() => setImportVisible(false)}
                accessibilityRole="button"
              >
                <Text style={styles.modalCancelText}>{t("common.cancel")}</Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [styles.modalAction, styles.modalConfirm, pressed && styles.modalActionPressed]}
                onPress={handleImport}
                accessibilityRole="button"
              >
                <Text style={styles.modalConfirmText}>{t("settings.importButton")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>

    <HalfSheet
      visible={promptEditor === "files"}
      title={t("settings.promptEditor.filesTitle")}
      onClose={() => {
        filesCaretRef.current = null;
        setPromptEditor(null);
      }}
      headerActions={
        commentPrompt.trim() !== DEFAULT_COMMENT_PROMPT.trim() ? (
          <PressableRow
            style={styles.sheetAction}
            haptic="light"
            scale={false}
            onPress={() => setCommentPrompt(DEFAULT_COMMENT_PROMPT)}
            accessibilityRole="button"
            accessibilityLabel={t("settings.promptEditor.resetFiles")}
          >
            <Text style={styles.resetText}>{t("settings.promptEditor.reset")}</Text>
          </PressableRow>
        ) : undefined
      }
    >
      <Text style={[styles.rowHint, styles.sheetHint]}>
        {t("settings.promptEditor.filesHint")}
      </Text>
      <TextInput
        style={styles.sheetPromptInput}
        value={commentPrompt}
        onChangeText={setCommentPrompt}
        onSelectionChange={(event) => {
          filesCaretRef.current = event.nativeEvent.selection;
        }}
        placeholder={DEFAULT_COMMENT_PROMPT}
        placeholderTextColor={theme.colors.textMuted}
        multiline
        autoCapitalize="sentences"
        autoCorrect={false}
        textAlignVertical="top"
      />
      <View style={styles.placeholders}>
        <Text style={styles.placeholderLead}>{t("settings.promptEditor.insert")}</Text>
        {COMMENT_PROMPT_PLACEHOLDERS.map((token) => (
          <PressableRow
            key={token}
            style={styles.placeholderChip}
            haptic="light"
            scale={false}
            onPress={() => insertPlaceholder(token)}
            accessibilityRole="button"
            accessibilityLabel={t("settings.promptEditor.insertToken", { token })}
          >
            <Text style={styles.placeholderChipText}>{token}</Text>
          </PressableRow>
        ))}
      </View>
    </HalfSheet>
    </>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  content: {
    padding: THEME.spacing.lg,
    gap: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xxl,
  },
  typographyPanel: {
    gap: THEME.spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.md,
  },
  typographyLabel: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textMuted,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  chipActive: {
    backgroundColor: theme.colors.backgroundSecondary,
  },
  chipText: {
    fontSize: 13,
    color: theme.colors.textSecondary,
  },
  chipTextActive: {
    color: theme.colors.text,
    fontWeight: "600",
  },
  dropdown: {
    marginBottom: THEME.spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
  },
  dropdownOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 10,
    paddingHorizontal: THEME.spacing.xs,
  },
  dropdownOptionText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  dropdownOptionTextActive: {
    fontWeight: "600",
    color: theme.colors.text,
  },
  sectionLabel: {
    marginTop: THEME.spacing.md,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: theme.colors.textSecondary,
  },
  card: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.xs,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.md,
    paddingVertical: THEME.spacing.sm,
  },
  rowGlyph: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface,
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: "500",
    color: theme.colors.text,
  },
  rowTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rowValue: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  rowValueCustom: {
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  resetText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  sheetAction: {
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  sheetPromptInput: {
    minHeight: 220,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.md,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
    fontSize: 15,
    lineHeight: 22,
    letterSpacing: 0.2,
    color: theme.colors.text,
  },
  placeholders: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: THEME.spacing.sm,
  },
  placeholderLead: {
    fontSize: 12,
    color: theme.colors.textMuted,
    marginRight: 2,
  },
  placeholderChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: theme.colors.surface,
  },
  placeholderChipText: {
    fontFamily: THEME.fonts.mono,
    fontSize: 11,
    color: theme.colors.textSecondary,
  },
  icloudProgressBlock: {
    gap: 6,
    paddingHorizontal: THEME.spacing.md,
    paddingBottom: THEME.spacing.md,
  },
  icloudProgressTrack: {
    height: 4,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: theme.colors.borderSoft,
  },
  icloudProgressFill: {
    height: 4,
    borderRadius: 999,
    backgroundColor: theme.colors.primary,
  },
  icloudRecords: {
    gap: 0,
    paddingVertical: 2,
  },
  icloudRecordRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: THEME.spacing.sm,
    paddingVertical: 7,
  },
  icloudRecordBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  icloudRecordApply: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.primary,
  },
  icloudRecordApplyDisabled: {
    opacity: 0.4,
  },
  icloudRecordApplyText: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.primary,
  },
  icloudRecordTime: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textSecondary,
  },
  icloudRecordMeta: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  icloudHeader: {
    gap: 3,
  },
  icloudDescription: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textSecondary,
  },
  icloudMetaText: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  rowHint: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.textMuted,
  },
  // The sheet title sits directly above its description; this keeps them from
  // reading as one block.
  sheetHint: {
    marginTop: THEME.spacing.md,
    marginBottom: THEME.spacing.sm,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.md,
    paddingVertical: 10,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 42,
    backgroundColor: theme.colors.border,
  },
  legalRow: {
    marginTop: THEME.spacing.xl,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  legalLink: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  legalDot: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  footerButton: {
    alignSelf: "center",
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  footerButtonPressed: {
    opacity: 0.7,
  },
  devSection: {
    marginTop: THEME.spacing.xl,
    gap: THEME.spacing.sm,
  },
  devResetButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 40,
    borderRadius: THEME.radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.errorBorder,
    backgroundColor: theme.colors.errorSoft,
  },
  devResetText: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.errorText,
  },
  aboutBody: {
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.lg,
  },
  footerNotice: {
    marginTop: THEME.spacing.xs,
    fontSize: 11,
    textAlign: "center",
    color: theme.colors.textMuted,
  },
  footer: {
    marginTop: 0,
    fontSize: 11,
    letterSpacing: 0.3,
    textAlign: "center",
    color: theme.colors.textMuted,
  },
  modalOverlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: THEME.spacing.xl,
    backgroundColor: theme.colors.overlay,
  },
  modalCard: {
    width: "100%",
    maxWidth: 420,
    gap: THEME.spacing.md,
    padding: THEME.spacing.lg,
    borderRadius: THEME.radii.xl,
    backgroundColor: theme.colors.background,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: "600",
    color: theme.colors.text,
  },
  importInput: {
    minHeight: 180,
    maxHeight: 320,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.md,
    borderRadius: THEME.radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    fontFamily: THEME.fonts.mono,
    fontSize: 13,
    lineHeight: 18,
    color: theme.colors.text,
  },
  importError: {
    fontSize: 13,
    lineHeight: 18,
    color: theme.colors.error,
  },
  modalActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: THEME.spacing.sm,
  },
  modalAction: {
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: 9,
    borderRadius: THEME.radii.lg,
  },
  modalActionPressed: {
    opacity: 0.6,
  },
  modalConfirm: {
    backgroundColor: theme.colors.primary,
  },
  modalCancelText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  modalConfirmText: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.onPrimary,
  },
});

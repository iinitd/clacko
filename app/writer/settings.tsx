import { useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter, useLocalSearchParams } from "expo-router";
import { SettingsTabsPane } from "../../src/settings/SettingsTabsPane";
import { ConnectionForm } from "../../src/settings/ConnectionForm";
import { Icon } from "../../src/components/Icon";
import { THEME } from "../../src/styles/theme";
import { useI18n } from "../../src/i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../../src/styles/use-appearance";

// Dedicated Settings screen. The FileTree sidebar footer and the desktop file
// pane gear both route here with `router.push("/writer/settings")`. It hosts the
// same app settings as the workspace sheet's Settings tab, plus the full-page
// connection form so desktop has one entry for both.
export default function WriterSettingsScreen() {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  // The empty workspace list sends people straight to the form with ?add=1, so
  // its "Add connection" button lands on the fields rather than this list.
  const { add } = useLocalSearchParams<{ add?: string }>();
  const [addingConnection, setAddingConnection] = useState(add === "1");

  function goBack() {
    if (addingConnection) {
      setAddingConnection(false);
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace("/writer/session");
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={goBack}
          hitSlop={8}
          accessibilityLabel={addingConnection ? t("workspace.backToSettings") : t("common.back")}
          style={styles.backBtn}
        >
          <Text style={styles.backGlyph}>‹</Text>
        </TouchableOpacity>
        <View style={styles.titleWrap}>
          {addingConnection ? null : (
            <Icon name="settings" size={16} color={theme.colors.textSecondary} />
          )}
          <Text style={styles.title}>{addingConnection ? t("workspace.addConnection") : t("common.settings")}</Text>
        </View>
        <View style={styles.backBtn} />
      </View>
      <View style={[styles.body, { paddingBottom: insets.bottom }]}>
        {addingConnection ? (
          <ScrollView
            contentContainerStyle={styles.formContent}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <ConnectionForm
              onConnected={() => {
                setAddingConnection(false);
                router.replace("/writer/session");
              }}
            />
          </ScrollView>
        ) : (
          <SettingsTabsPane
            onSessionOpened={() => {
              if (router.canGoBack()) router.back();
              else router.replace("/writer/session");
            }}
          />
        )}
      </View>
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
  },
  header: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: THEME.spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  backBtn: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  backGlyph: {
    fontSize: 30,
    lineHeight: 28,
    color: theme.colors.text,
    marginTop: -2,
  },
  titleWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: THEME.spacing.sm,
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
    color: theme.colors.text,
  },
  body: {
    flex: 1,
  },
  formContent: {
    flexGrow: 1,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.lg,
    paddingBottom: THEME.spacing.xxl,
    backgroundColor: theme.colors.surface,
  },
});

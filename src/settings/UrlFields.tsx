import { useState } from "react";
import {
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Icon } from "../components/Icon";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

interface UrlFieldsProps {
  value: string;
  onChange: (value: string) => void;
  /** Scheme pair for the insecure and secure forms, e.g. ws / wss. */
  schemes: { plain: string; secure: string };
  defaultPort: string;
  /** Appended when the URL carries no path of its own (Paseo's /ws). */
  pathSuffix?: string;
  username?: string;
  onUsernameChange?: (value: string) => void;
  password?: string;
  onPasswordChange?: (value: string) => void;
  passwordLabel?: string;
  passwordPlaceholder?: string;
  /** Shown under the switch whenever SSL is off. */
  insecureHint?: string;
}

interface ParsedUrl {
  host: string;
  port: string;
  secure: boolean;
  path: string;
}

function parseUrl(
  value: string,
  schemes: UrlFieldsProps["schemes"],
  defaultPort: string,
  pathSuffix: string,
): ParsedUrl {
  // A regex rather than `new URL`: the RN polyfill is picky about ws:// and
  // other non-http schemes, and this only needs the four pieces.
  const match = /^([a-z][a-z\d+.-]*):\/\/([^/:?#]+)(?::(\d+))?(\/[^?#]*)?/i.exec(
    value.trim(),
  );
  if (!match) {
    return {
      host: "",
      port: defaultPort,
      secure: false,
      path: pathSuffix.replace(/^\/+/, ""),
    };
  }
  return {
    host: match[2] ?? "",
    port: match[3] ?? defaultPort,
    secure: (match[1] ?? "").toLowerCase() === schemes.secure,
    path: (match[4] ?? "").replace(/^\/+/, ""),
  };
}

function composeUrl(
  parts: ParsedUrl,
  schemes: UrlFieldsProps["schemes"],
  pathSuffix: string,
): string {
  const host = parts.host.trim();
  if (!host) return "";
  const scheme = parts.secure ? schemes.secure : schemes.plain;
  const port = parts.port.trim();
  const path = parts.path || pathSuffix.replace(/^\/+/, "");
  return `${scheme}://${host}${port ? `:${port}` : ""}${path ? `/${path}` : ""}`;
}

/**
 * Server address rows for the flat connection table: host, port, TLS, and the
 * assembled URL are all ordinary rows instead of boxes nested inside a card.
 */
export function UrlFields({
  value,
  onChange,
  schemes,
  defaultPort,
  pathSuffix = "",
  username,
  onUsernameChange,
  password,
  onPasswordChange,
  passwordLabel,
  passwordPlaceholder,
  insecureHint,
}: UrlFieldsProps) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [reveal, setReveal] = useState(false);
  const parts = parseUrl(value, schemes, defaultPort, pathSuffix);
  const setPart = (next: Partial<ParsedUrl>) =>
    onChange(composeUrl({ ...parts, ...next }, schemes, pathSuffix));

  return (
    <>
      <View style={styles.row}>
        <Text style={styles.label}>{t("connection.host")}</Text>
        <TextInput
          style={styles.valueInput}
          value={parts.host}
          onChangeText={(host) => setPart({ host })}
          placeholder="localhost"
          placeholderTextColor={theme.colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>

      <View style={styles.separator} />

      <View style={styles.row}>
        <Text style={styles.label}>{t("connection.port")}</Text>
        <TextInput
          style={styles.valueInput}
          value={parts.port}
          onChangeText={(port) => setPart({ port: port.replace(/[^0-9]/g, "") })}
          placeholder={defaultPort}
          placeholderTextColor={theme.colors.textMuted}
          keyboardType="number-pad"
        />
      </View>

      <View style={styles.separator} />

      <View style={styles.switchRow}>
        <View style={styles.switchText}>
          <Text style={styles.switchLabel}>{t("connection.useSsl")}</Text>
          {!parts.secure ? (
            <Text style={styles.warningText}>{insecureHint ?? t("connection.insecureDefault")}</Text>
          ) : null}
        </View>
        <Switch
          value={parts.secure}
          onValueChange={(secure) => setPart({ secure })}
          trackColor={{ true: theme.colors.primary, false: theme.colors.border }}
          thumbColor={theme.colors.onPrimary}
        />
      </View>

      {onUsernameChange ? (
        <>
          <View style={styles.separator} />
          <View style={styles.row}>
            <Text style={styles.label}>{t("connection.username")}</Text>
            <TextInput
              style={styles.valueInput}
              value={username ?? ""}
              onChangeText={onUsernameChange}
              placeholder={t("common.optional")}
              placeholderTextColor={theme.colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
        </>
      ) : null}

      {onPasswordChange ? (
        <>
          <View style={styles.separator} />
          <View style={styles.row}>
            <Text style={styles.label}>{passwordLabel ?? t("connection.password")}</Text>
            <TextInput
              style={styles.valueInput}
              value={password ?? ""}
              onChangeText={onPasswordChange}
              placeholder={passwordPlaceholder ?? t("connection.optional")}
              placeholderTextColor={theme.colors.textMuted}
              secureTextEntry={!reveal}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity
              style={styles.revealButton}
              onPress={() => setReveal((current) => !current)}
              accessibilityRole="button"
              accessibilityLabel={reveal ? t("connection.hidePassword") : t("connection.showPassword")}
            >
              <Icon
                name={reveal ? "eye-off" : "eye"}
                size={17}
                color={theme.colors.textMuted}
              />
            </TouchableOpacity>
          </View>
        </>
      ) : null}

      <View style={styles.separator} />
      <View style={styles.row}>
        <Text style={styles.label}>{t("connection.serverUrl")}</Text>
        <TextInput
          style={[styles.valueInput, styles.urlInput]}
          value={value}
          onChangeText={onChange}
          placeholder={`${schemes.plain}://${parts.host || "localhost"}:${defaultPort}${pathSuffix}`}
          placeholderTextColor={theme.colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>
    </>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    paddingHorizontal: THEME.spacing.md,
    gap: THEME.spacing.sm,
  },
  label: {
    fontSize: 15,
    color: theme.colors.text,
  },
  valueInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 12,
    paddingHorizontal: 0,
    fontSize: 15,
    color: theme.colors.text,
    textAlign: "right",
  },
  urlInput: {
    fontSize: 13,
    color: theme.colors.textSecondary,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: THEME.spacing.md,
    backgroundColor: theme.colors.borderSoft,
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 12,
    gap: THEME.spacing.sm,
  },
  switchText: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  switchLabel: {
    fontSize: 15,
    lineHeight: 21,
    color: theme.colors.text,
  },
  warningText: {
    fontSize: 12,
    lineHeight: 17,
    color: theme.colors.warningText,
  },
  revealButton: {
    width: 28,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
});

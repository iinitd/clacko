import { FlatList, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { THEME } from "../styles/theme";

export interface ContentsItem {
  label: string;
  level: number;
}

/**
 * The outline sheet shared by the document viewer and the EPUB reader: a bottom
 * sheet listing chapters, indented by depth. Tapping one jumps to it.
 */
export function ContentsSheet({
  visible,
  title,
  items,
  onSelect,
  onClose,
}: {
  visible: boolean;
  title: string;
  items: ContentsItem[];
  onSelect: (index: number) => void;
  onClose: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Text style={styles.title}>{title}</Text>
          <FlatList
            data={items}
            keyExtractor={(item, index) => `${index}-${item.label}`}
            renderItem={({ item, index }) => (
              <Pressable
                style={[styles.row, { paddingLeft: 18 + Math.min(item.level - 1, 4) * 14 }]}
                onPress={() => onSelect(index)}
              >
                <Text style={styles.label} numberOfLines={2}>
                  {item.label}
                </Text>
              </Pressable>
            )}
          />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.35)",
    justifyContent: "flex-end",
  },
  sheet: {
    maxHeight: "70%",
    backgroundColor: THEME.colors.background,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingTop: 16,
    paddingBottom: 24,
  },
  title: {
    fontSize: 15,
    fontWeight: "600",
    color: THEME.colors.text,
    paddingHorizontal: 18,
    paddingBottom: 8,
  },
  row: { paddingVertical: 11, paddingRight: 18 },
  label: { fontSize: 15, color: THEME.colors.textSecondary },
});

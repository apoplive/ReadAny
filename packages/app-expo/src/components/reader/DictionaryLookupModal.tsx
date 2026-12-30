import { XIcon } from "@/components/ui/Icon";
import { useColors } from "@/styles/theme";
import type { DictionaryLookupResult } from "@readany/core/types/dictionary";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useTranslation } from "react-i18next";

interface Props {
  visible: boolean;
  query: string;
  result: DictionaryLookupResult | null;
  loading: boolean;
  onClose: () => void;
}

export function DictionaryLookupModal({ visible, query, result, loading, onClose }: Props) {
  const colors = useColors();
  const { t } = useTranslation();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}> 
        <View style={styles.header}>
          <Text style={[styles.title, { color: colors.foreground }]} numberOfLines={1}>
            {result?.matchedWord || query}
          </Text>
          <TouchableOpacity onPress={onClose} style={styles.close}>
            <XIcon size={20} color={colors.mutedForeground} />
          </TouchableOpacity>
        </View>
        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.primary} />
              <Text style={{ color: colors.mutedForeground, marginTop: 10 }}>
                {t("dictionary.searching", "正在查词…")}
              </Text>
            </View>
          ) : result ? (
            result.entries.map((entry, index) => (
              <View key={`${entry.word}-${index}`} style={styles.entry}>
                <Text style={[styles.word, { color: colors.foreground }]}>{entry.word}</Text>
                {entry.phonetic ? (
                  <Text style={[styles.phonetic, { color: colors.mutedForeground }]}>{entry.phonetic}</Text>
                ) : null}
                <Text style={[styles.definition, { color: colors.foreground }]}>{entry.definition}</Text>
              </View>
            ))
          ) : (
            <Text style={[styles.empty, { color: colors.mutedForeground }]}> 
              {t("dictionary.notFound", "导入的词典中没有找到“{{word}}”", { word: query })}
            </Text>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  card: {
    position: "absolute",
    left: 16,
    right: 16,
    top: "18%",
    maxHeight: "64%",
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  title: {
    flex: 1,
    fontSize: 17,
    fontWeight: "600",
  },
  close: {
    padding: 4,
    marginLeft: 10,
  },
  body: {
    maxHeight: 360,
  },
  bodyContent: {
    paddingHorizontal: 18,
    paddingBottom: 20,
  },
  center: {
    alignItems: "center",
    paddingVertical: 28,
  },
  entry: {
    paddingVertical: 10,
  },
  word: {
    fontSize: 16,
    fontWeight: "700",
  },
  phonetic: {
    fontSize: 12,
    marginTop: 2,
  },
  definition: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: 6,
  },
  empty: {
    fontSize: 14,
    lineHeight: 21,
    paddingVertical: 20,
  },
});

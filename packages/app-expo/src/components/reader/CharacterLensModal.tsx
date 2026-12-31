import { XIcon } from "@/components/ui/Icon";
import { useColors } from "@/styles/theme";
import { isCharacterAppearanceVerified } from "@readany/core/services/character-lens-service";
import type { CharacterLensProfile } from "@readany/core/types";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useTranslation } from "react-i18next";

interface Props {
  visible: boolean;
  profile: CharacterLensProfile | null;
  maxChapterIndex?: number;
  onClose: () => void;
  onNavigate: (chapterIndex: number) => void;
}

export function CharacterLensModal({
  visible,
  profile,
  maxChapterIndex,
  onClose,
  onNavigate,
}: Props) {
  const colors = useColors();
  const { t } = useTranslation();
  const appearances = (profile?.appearances ?? []).filter(
    (appearance) =>
      (!profile || isCharacterAppearanceVerified(profile, appearance)) &&
      (maxChapterIndex === undefined || appearance.chapterIndex <= maxChapterIndex),
  );
  const getChapterLabel = (index: number, title: string) => {
    const fallback = t("characterLens.chapter", "第 {{index}} 章", { index: index + 1 });
    const normalizedTitle = title.trim();
    if (!normalizedTitle) return fallback;
    if (/^第\s*[0-9一二三四五六七八九十百零〇两]+\s*章|^chapter\s*\d+/i.test(normalizedTitle)) {
      return normalizedTitle;
    }
    return `${fallback} · ${normalizedTitle}`;
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}> 
        <View style={styles.header}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.name, { color: colors.foreground }]} numberOfLines={1}>
              {profile?.name || ""}
            </Text>
            {profile?.aliases.length ? (
              <Text style={[styles.aliases, { color: colors.mutedForeground }]} numberOfLines={1}>
                {profile.aliases.join(" · ")}
              </Text>
            ) : null}
          </View>
          <TouchableOpacity onPress={onClose} style={styles.close}>
            <XIcon size={20} color={colors.mutedForeground} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          <Text style={[styles.identity, { color: colors.foreground }]}> 
            {profile?.identity || t("characterLens.noIdentity", "AI 尚未生成身份说明")}
          </Text>
          <Text style={[styles.sectionTitle, { color: colors.mutedForeground }]}> 
            {t("characterLens.appearances", "出现章节")}
          </Text>
          {appearances.length ? (
            appearances.map((appearance) => (
              <TouchableOpacity
                key={appearance.chapterIndex}
                style={[styles.chapterBtn, { backgroundColor: colors.muted }]}
                onPress={() => {
                  onNavigate(appearance.chapterIndex);
                  onClose();
                }}
              >
                <Text style={[styles.chapterText, { color: colors.foreground }]} numberOfLines={1}>
                  {getChapterLabel(appearance.chapterIndex, appearance.chapterTitle)}
                </Text>
                {appearance.excerpt ? (
                  <Text
                    style={[styles.excerptText, { color: colors.mutedForeground }]}
                    numberOfLines={3}
                  >
                    {appearance.excerpt}
                  </Text>
                ) : null}
              </TouchableOpacity>
            ))
          ) : (
            <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
              {t("characterLens.noAppearances", "暂无章节记录")}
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
    maxHeight: "66%",
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  name: {
    fontSize: 18,
    fontWeight: "700",
  },
  aliases: {
    fontSize: 11,
    marginTop: 3,
  },
  close: {
    padding: 4,
    marginLeft: 10,
  },
  body: {
    paddingHorizontal: 18,
    paddingBottom: 20,
  },
  identity: {
    fontSize: 15,
    lineHeight: 23,
    marginBottom: 18,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
    marginBottom: 8,
  },
  chapterBtn: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 7,
  },
  chapterText: {
    fontSize: 14,
  },
  excerptText: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
});

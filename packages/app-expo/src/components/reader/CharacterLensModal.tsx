import { XIcon } from "@/components/ui/Icon";
import { useColors } from "@/styles/theme";
import { isCharacterAppearanceVerified } from "@readany/core/services/character-lens-service";
import type {
  CharacterLensCardClue,
  CharacterLensCardDetails,
  CharacterLensCardSummary,
  CharacterLensProfile,
} from "@readany/core/types";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

interface Props {
  visible: boolean;
  profile: CharacterLensProfile | null;
  summary?: CharacterLensCardSummary;
  details?: CharacterLensCardDetails;
  maxChapterIndex?: number;
  onClose: () => void;
  onNavigate: (chapterIndex: number) => void;
}

export function CharacterLensModal({
  visible,
  profile,
  summary,
  details,
  maxChapterIndex,
  onClose,
  onNavigate,
}: Props) {
  const colors = useColors();
  const { t } = useTranslation();
  const [showHistory, setShowHistory] = useState(false);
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
  const clueList = (clues: CharacterLensCardClue[]) =>
    clues.map((clue) => (
      <Text
        key={clue.id}
        style={[styles.summaryLine, { color: colors.mutedForeground }]}
        numberOfLines={2}
      >
        第 {clue.sectionIndex + 1} 章 · {clue.text}
      </Text>
    ));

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
          {summary ? (
            <View style={styles.summary}>
              <Text style={[styles.summaryTitle, { color: colors.foreground }]}>
                {summary.resolutionLine}
              </Text>
              {summary.identityLine ? (
                <Text
                  style={[styles.summaryLine, { color: colors.mutedForeground }]}
                  numberOfLines={2}
                >
                  {summary.identityLine}
                </Text>
              ) : null}
              {summary.relationLine ? (
                <Text
                  style={[styles.summaryLine, { color: colors.mutedForeground }]}
                  numberOfLines={2}
                >
                  {summary.relationLine}
                </Text>
              ) : null}
              {summary.candidates.length > 0 && summary.status !== "confirmed" ? (
                <Text style={[styles.summaryLine, { color: colors.mutedForeground }]}>
                  {summary.candidates.map((candidate) => candidate.name).join(" / ")}
                </Text>
              ) : null}
              {summary.oldClues.slice(0, 2).map((clue) => (
                <Text
                  key={clue.id}
                  style={[styles.summaryLine, { color: colors.mutedForeground }]}
                  numberOfLines={2}
                >
                  {clue.text}
                </Text>
              ))}
            </View>
          ) : null}
          <Text style={[styles.sectionTitle, { color: colors.mutedForeground }]}>
            {t("characterLens.details", "人物详情")}
          </Text>
          {details &&
          (details.aliases.length > 0 ||
            details.identityClues.length > 0 ||
            details.relationClues.length > 0 ||
            details.historyClues.length > 0) ? (
            <View style={styles.details}>
              {(details.aliases.length > 0 ||
                details.identityClues.length > 0 ||
                !!profile?.identity) && (
                <View style={styles.group}>
                  <Text style={[styles.groupTitle, { color: colors.mutedForeground }]}>
                    {t("characterLens.identityAndAliases", "身份与别名")}
                  </Text>
                  {details.aliases.length > 0 ? (
                    <Text style={[styles.identity, { color: colors.foreground }]}>
                      {details.aliases.join(" · ")}
                    </Text>
                  ) : null}
                  {details.identityClues.length > 0
                    ? clueList(details.identityClues)
                    : profile?.identity
                      ? (
                          <Text style={[styles.identity, { color: colors.foreground }]}>
                            {profile.identity}
                          </Text>
                        )
                      : null}
                </View>
              )}
              {details.relationClues.length > 0 ? (
                <View style={styles.group}>
                  <Text style={[styles.groupTitle, { color: colors.mutedForeground }]}>
                    {t("characterLens.relations", "关系")}
                  </Text>
                  {clueList(details.relationClues)}
                </View>
              ) : null}
              {details.historyClues.length > 0 ? (
                <View style={styles.group}>
                  <TouchableOpacity onPress={() => setShowHistory((value) => !value)}>
                    <Text style={[styles.groupTitle, { color: colors.mutedForeground }]}>
                      {t("characterLens.history", "历史说法与更正")} {showHistory ? "▾" : "▸"}
                    </Text>
                  </TouchableOpacity>
                  {showHistory ? clueList(details.historyClues) : null}
                </View>
              ) : null}
            </View>
          ) : (
            <Text style={[styles.identity, { color: colors.foreground }]}>
              {profile?.identity || t("characterLens.noIdentity", "暂无身份说明")}
            </Text>
          )}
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
  details: {
    gap: 14,
    marginBottom: 18,
  },
  group: {
    gap: 4,
  },
  groupTitle: {
    fontSize: 11,
    fontWeight: "600",
    marginBottom: 2,
  },
  summary: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#8884",
    paddingBottom: 12,
    marginBottom: 14,
    gap: 4,
  },
  summaryTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  summaryLine: {
    fontSize: 12,
    lineHeight: 18,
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

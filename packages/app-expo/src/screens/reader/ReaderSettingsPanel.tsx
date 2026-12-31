/**
 * ReaderSettingsPanel — bottom-sheet modal for reading display settings.
 */
import { XIcon } from "@/components/ui/Icon";
import { useResponsiveLayout } from "@/hooks/use-responsive-layout";
import { useColors } from "@/styles/theme";
import {
  getPlatformService,
  installDictionaryDirectory,
  installDictionaryFiles,
  removeInstalledDictionary,
} from "@readany/core/services";
import { useCharacterLensStore, useDictionaryStore, useFontStore } from "@readany/core/stores";
import { type RubyMode, useRubyStore } from "@readany/core/stores/ruby-store";
import type { ReadSettings } from "@readany/core/types";
import type { WordLensLevel } from "@readany/core/types";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { makeStyles } from "./reader-styles";

interface Props {
  visible: boolean;
  readSettings: ReadSettings;
  bookId?: string;
  onClose: () => void;
  onUpdateSetting: <K extends keyof ReadSettings>(key: K, value: ReadSettings[K]) => void;
  onRubyModeChange?: (mode: RubyMode) => void;
}

export function ReaderSettingsPanel({ visible, readSettings, bookId, onClose, onUpdateSetting, onRubyModeChange }: Props) {
  const colors = useColors();
  const s = makeStyles(colors);
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const { t } = useTranslation();

  const customFonts = useFontStore((s) => s.fonts);
  const selectedFontId = useFontStore((s) => s.selectedFontId);
  const setSelectedFont = useFontStore((s) => s.setSelectedFont);

  const {
    fontSize: settingFontSize,
    fontWeight: settingFontWeight = 400,
    lineHeight: settingLineHeight,
    paragraphSpacing: settingParagraphSpacing,
    pageMargin: settingPageMargin,
    viewMode: settingViewMode,
    volumeButtonsPageTurn,
    smoothReading,
    showTopTitleProgress,
    showBottomTimeBattery,
    followSystemFontScale,
  } = readSettings;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable style={s.modalBackdrop} onPress={onClose} />
      <View
        style={[
          s.bottomSheet,
          { paddingBottom: insets.bottom || 16 },
          layout.isTablet && {
            width: "100%",
          },
        ]}
      >
        <View style={s.sheetHeader}>
          <Text style={s.sheetTitle}>{t("reader.settings", "阅读设置")}</Text>
          <TouchableOpacity onPress={onClose}>
            <XIcon size={18} color={colors.mutedForeground} />
          </TouchableOpacity>
        </View>
        <ScrollView showsVerticalScrollIndicator={false} style={s.sheetScroll}>
          {/* Font Size */}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("reader.fontSize", "字号")}</Text>
            <View style={s.settingControl}>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() => onUpdateSetting("fontSize", Math.max(12, settingFontSize - 1))}
              >
                <Text style={s.stepBtnText}>A-</Text>
              </TouchableOpacity>
              <Text style={s.settingValue}>{settingFontSize}</Text>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() => onUpdateSetting("fontSize", Math.min(64, settingFontSize + 1))}
              >
                <Text style={s.stepBtnText}>A+</Text>
              </TouchableOpacity>
            </View>
          </View>
          {/* Font Weight */}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("reader.fontWeight", "字重")}</Text>
            <View style={s.settingControl}>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() =>
                  onUpdateSetting("fontWeight", Math.max(300, settingFontWeight - 100))
                }
              >
                <Text style={s.stepBtnText}>-</Text>
              </TouchableOpacity>
              <Text style={s.settingValue}>{settingFontWeight}</Text>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() =>
                  onUpdateSetting("fontWeight", Math.min(800, settingFontWeight + 100))
                }
              >
                <Text style={s.stepBtnText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>
          {/* Line Height */}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("reader.lineHeight", "行高")}</Text>
            <View style={s.settingControl}>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() =>
                  onUpdateSetting(
                    "lineHeight",
                    Math.round(Math.max(1.2, settingLineHeight - 0.1) * 10) / 10,
                  )
                }
              >
                <Text style={s.stepBtnText}>-</Text>
              </TouchableOpacity>
              <Text style={s.settingValue}>{settingLineHeight.toFixed(1)}</Text>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() =>
                  onUpdateSetting(
                    "lineHeight",
                    Math.round(Math.min(2.5, settingLineHeight + 0.1) * 10) / 10,
                  )
                }
              >
                <Text style={s.stepBtnText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>
          {/* Paragraph Spacing */}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("reader.paragraphSpacing", "段间距")}</Text>
            <View style={s.settingControl}>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() =>
                  onUpdateSetting("paragraphSpacing", Math.max(0, settingParagraphSpacing - 2))
                }
              >
                <Text style={s.stepBtnText}>-</Text>
              </TouchableOpacity>
              <Text style={s.settingValue}>{settingParagraphSpacing}</Text>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() =>
                  onUpdateSetting("paragraphSpacing", Math.min(24, settingParagraphSpacing + 2))
                }
              >
                <Text style={s.stepBtnText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>
          {/* Body Text Justification */}
          <View style={s.settingRow}>
            <View style={s.settingLabelBlock}>
              <Text style={s.settingLabel}>
                {t("reader.justifyBodyText", "Justify body text")}
              </Text>
              <Text style={s.settingHint}>
                {t(
                  "reader.justifyBodyTextDesc",
                  "Align ordinary prose to both page edges",
                )}
              </Text>
            </View>
            <TouchableOpacity
              style={[
                s.settingToggleBtn,
                readSettings.justifyBodyText !== false && s.settingToggleBtnActive,
              ]}
              onPress={() =>
                onUpdateSetting("justifyBodyText", readSettings.justifyBodyText === false)
              }
            >
              <Text
                style={[
                  s.settingToggleText,
                  readSettings.justifyBodyText !== false && s.settingToggleTextActive,
                ]}
              >
                {readSettings.justifyBodyText !== false
                  ? t("settings.enabled")
                  : t("settings.disabled")}
              </Text>
            </TouchableOpacity>
          </View>
          {/* Page Margin */}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("reader.pageMargin", "页边距")}</Text>
            <View style={s.settingControl}>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() => onUpdateSetting("pageMargin", Math.max(0, settingPageMargin - 4))}
              >
                <Text style={s.stepBtnText}>-</Text>
              </TouchableOpacity>
              <Text style={s.settingValue}>{settingPageMargin}</Text>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={() => onUpdateSetting("pageMargin", Math.min(48, settingPageMargin + 4))}
              >
                <Text style={s.stepBtnText}>+</Text>
              </TouchableOpacity>
            </View>
          </View>
          {/* Font */}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("fonts.title", "字体")}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.themeScroll}>
              <View style={s.themeRow}>
                <TouchableOpacity
                  style={[s.themeBtn, !selectedFontId && s.themeBtnActive]}
                  onPress={() => setSelectedFont(null)}
                >
                  <Text style={[s.themeBtnText, !selectedFontId && s.themeBtnTextActive]}>
                    {t("fonts.systemDefault", "系统默认")}
                  </Text>
                </TouchableOpacity>
                {customFonts.map((font) => (
                  <TouchableOpacity
                    key={font.id}
                    style={[s.themeBtn, selectedFontId === font.id && s.themeBtnActive]}
                    onPress={() => setSelectedFont(font.id)}
                  >
                    <Text style={[s.themeBtnText, selectedFontId === font.id && s.themeBtnTextActive]}>
                      {font.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>
          </View>
          {/* Use book fonts */}
          <View style={s.settingRow}>
            <View style={s.settingLabelBlock}>
              <Text style={s.settingLabel}>{t("reader.useBookFonts")}</Text>
              <Text style={s.settingHint}>{t("reader.useBookFontsDesc")}</Text>
            </View>
            <TouchableOpacity
              style={[s.settingToggleBtn, readSettings.useBookFonts !== false && s.settingToggleBtnActive]}
              onPress={() => onUpdateSetting("useBookFonts", readSettings.useBookFonts === false)}
            >
              <Text style={[s.settingToggleText, readSettings.useBookFonts !== false && s.settingToggleTextActive]}>
                {readSettings.useBookFonts !== false ? t("settings.enabled") : t("settings.disabled")}
              </Text>
            </TouchableOpacity>
          </View>
          {/* View Mode */}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("reader.viewMode", "阅读模式")}</Text>
            <View style={s.viewModeRow}>
              <TouchableOpacity
                style={[s.viewModeBtn, settingViewMode === "paginated" && s.viewModeBtnActive]}
                onPress={() => onUpdateSetting("viewMode", "paginated")}
              >
                <Text
                  style={[s.viewModeBtnText, settingViewMode === "paginated" && s.viewModeBtnTextActive]}
                >
                  {t("reader.paginated", "翻页")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[s.viewModeBtn, settingViewMode === "scroll" && s.viewModeBtnActive]}
                onPress={() => onUpdateSetting("viewMode", "scroll")}
              >
                <Text
                  style={[s.viewModeBtnText, settingViewMode === "scroll" && s.viewModeBtnTextActive]}
                >
                  {t("reader.scrollMode", "滚动")}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
          {/* Smooth reading: animated page turns + scroll inertia */}
          <View style={s.settingRow}>
            <View style={s.settingLabelBlock}>
              <Text style={s.settingLabel}>{t("settings.smoothReading")}</Text>
              <Text style={s.settingHint}>
                {t("settings.smoothReadingDesc", "开启翻页过渡动画与滚动惯性，关闭可提升低性能设备流畅度")}
              </Text>
            </View>
            <TouchableOpacity
              style={[s.settingToggleBtn, !!smoothReading && s.settingToggleBtnActive]}
              onPress={() => onUpdateSetting("smoothReading", !smoothReading)}
            >
              <Text style={[s.settingToggleText, !!smoothReading && s.settingToggleTextActive]}>
                {smoothReading ? t("settings.enabled") : t("settings.disabled")}
              </Text>
            </TouchableOpacity>
          </View>
          {Platform.OS === "android" && (
            <View style={s.settingRow}>
              <View style={s.settingLabelBlock}>
                <Text style={s.settingLabel}>{t("settings.volumeButtonsPageTurn")}</Text>
                <Text style={s.settingHint}>
                  {t("settings.volumeButtonsPageTurnDesc", "开启后阅读时音量键用于上下翻页")}
                </Text>
              </View>
              <TouchableOpacity
                style={[s.settingToggleBtn, !!volumeButtonsPageTurn && s.settingToggleBtnActive]}
                onPress={() => onUpdateSetting("volumeButtonsPageTurn", !volumeButtonsPageTurn)}
              >
                <Text style={[s.settingToggleText, !!volumeButtonsPageTurn && s.settingToggleTextActive]}>
                  {volumeButtonsPageTurn ? t("settings.enabled") : t("settings.disabled")}
                </Text>
              </TouchableOpacity>
            </View>
          )}
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("settings.showTopTitleProgress")}</Text>
            <TouchableOpacity
              style={[s.settingToggleBtn, showTopTitleProgress !== false && s.settingToggleBtnActive]}
              onPress={() => onUpdateSetting("showTopTitleProgress", !(showTopTitleProgress !== false))}
            >
              <Text style={[s.settingToggleText, showTopTitleProgress !== false && s.settingToggleTextActive]}>
                {showTopTitleProgress !== false ? t("settings.enabled") : t("settings.disabled")}
              </Text>
            </TouchableOpacity>
          </View>
          <View style={s.settingRow}>
            <Text style={s.settingLabel}>{t("settings.showBottomTimeBattery")}</Text>
            <TouchableOpacity
              style={[s.settingToggleBtn, showBottomTimeBattery !== false && s.settingToggleBtnActive]}
              onPress={() => onUpdateSetting("showBottomTimeBattery", !(showBottomTimeBattery !== false))}
            >
              <Text style={[s.settingToggleText, showBottomTimeBattery !== false && s.settingToggleTextActive]}>
                {showBottomTimeBattery !== false ? t("settings.enabled") : t("settings.disabled")}
              </Text>
            </TouchableOpacity>
          </View>
          <View style={s.settingRow}>
            <View style={{ flex: 1 }}>
              <Text style={s.settingLabel}>
                {t("settings.followSystemFontScale", "跟随系统字号")}
              </Text>
              <Text style={[s.settingLabel, { fontSize: 11, opacity: 0.6, marginTop: 2 }]}>
                {t("settings.followSystemFontScaleDesc", "按系统辅助功能字号自动放大")}
              </Text>
            </View>
            <TouchableOpacity
              style={[s.settingToggleBtn, !!followSystemFontScale && s.settingToggleBtnActive]}
              onPress={() => onUpdateSetting("followSystemFontScale", !followSystemFontScale)}
            >
              <Text
                style={[s.settingToggleText, !!followSystemFontScale && s.settingToggleTextActive]}
              >
                {followSystemFontScale ? t("settings.enabled") : t("settings.disabled")}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Ruby Annotation */}
          {bookId && (
            <RubySettingsRow
              bookId={bookId}
              colors={colors}
              styles={s}
              onModeChange={onRubyModeChange}
            />
          )}
          {bookId && (
            <DictionarySettingsRow
              bookId={bookId}
              colors={colors}
              styles={s}
            />
          )}
          {bookId && (
            <CharacterLensSettingsRow bookId={bookId} colors={colors} styles={s} />
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

/** Ruby annotation settings row */
function RubySettingsRow({
  bookId,
  colors,
  styles: s,
  onModeChange,
}: {
  bookId: string;
  colors: ReturnType<typeof useColors>;
  styles: ReturnType<typeof makeStyles>;
  onModeChange?: (mode: RubyMode) => void;
}) {
  const { t } = useTranslation();
  const dictStatus = useRubyStore((st) => st.dictStates.zh.status);
  const dictProgress = useRubyStore((st) => st.dictStates.zh.progress);
  const currentMode = useRubyStore((st) => st.bookRubySettings[bookId] ?? null);
  const setBookRuby = useRubyStore((st) => st.setBookRuby);
  const [downloading, setDownloading] = useState(false);

  const zhReady = dictStatus === "ready";

  const handleDownload = useCallback(async () => {
    setDownloading(true);
    try {
      const { downloadChineseDictMobile } = await import("@/lib/ruby/dict-service-mobile");
      await downloadChineseDictMobile();
    } catch (err) {
      console.error("[Ruby] Download failed:", err);
    } finally {
      setDownloading(false);
    }
  }, []);

  const handleDelete = useCallback(async () => {
    try {
      const { deleteChineseDictMobile } = await import("@/lib/ruby/dict-service-mobile");
      await deleteChineseDictMobile();
    } catch (err) {
      console.error("[Ruby] Delete failed:", err);
    }
  }, []);

  const handleModeChange = useCallback(
    (mode: RubyMode) => {
      setBookRuby(bookId, mode);
      onModeChange?.(mode);
    },
    [bookId, setBookRuby, onModeChange],
  );

  const modes: Array<{ value: RubyMode; label: string }> = [
    { value: null, label: t("ruby.off", "关闭") },
    { value: "zh-pinyin", label: t("ruby.pinyin", "拼音") },
    { value: "zh-zhuyin", label: t("ruby.zhuyin", "注音") },
  ];

  return (
    <View style={[s.settingRow, { flexDirection: "column", alignItems: "stretch", gap: 10 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Text style={s.settingLabel}>{t("ruby.title", "注音")}</Text>
          <Text style={[s.settingLabel, { fontSize: 11, opacity: 0.6, marginTop: 2 }]}>
            {t("ruby.desc", "在汉字上方显示拼音读音")}
          </Text>
        </View>
        {!zhReady ? (
          <TouchableOpacity
            style={[s.settingToggleBtn, s.settingToggleBtnActive]}
            disabled={downloading || dictStatus === "downloading"}
            onPress={handleDownload}
          >
            {downloading || dictStatus === "downloading" ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <ActivityIndicator size="small" color={colors.primaryForeground} />
                <Text style={s.settingToggleTextActive}>
                  {dictProgress ? `${dictProgress}%` : "..."}
                </Text>
              </View>
            ) : (
              <Text style={s.settingToggleTextActive}>{t("ruby.download", "下载")}</Text>
            )}
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={s.settingToggleBtn}
            onPress={handleDelete}
          >
            <Text style={s.settingToggleText}>{t("common.delete", "删除")}</Text>
          </TouchableOpacity>
        )}
      </View>
      {zhReady && (
        <View style={s.viewModeRow}>
          {modes.map((m) => (
            <TouchableOpacity
              key={m.value ?? "off"}
              style={[s.viewModeBtn, currentMode === m.value && s.viewModeBtnActive]}
              onPress={() => handleModeChange(m.value)}
            >
              <Text
                style={[s.viewModeBtnText, currentMode === m.value && s.viewModeBtnTextActive]}
              >
                {m.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}

function getDictionaryFileName(uri: string): string {
  const clean = uri.split(/[?#]/)[0].replace(/\\/g, "/");
  const name = clean.slice(clean.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function DictionarySettingsRow({
  bookId,
  colors,
  styles: s,
}: {
  bookId: string;
  colors: ReturnType<typeof useColors>;
  styles: ReturnType<typeof makeStyles>;
}) {
  const { t } = useTranslation();
  const dictionaries = useDictionaryStore((state) => state.dictionaries);
  const globalEnabled = useDictionaryStore((state) => state.wordLensEnabled);
  const level = useDictionaryStore((state) => state.wordLensLevel);
  const bookEnabled = useDictionaryStore((state) => state.bookWordLensSettings[bookId]);
  const setBookWordLens = useDictionaryStore((state) => state.setBookWordLens);
  const setWordLensLevel = useDictionaryStore((state) => state.setWordLensLevel);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const enabled = bookEnabled ?? globalEnabled;

  const handleImport = useCallback(async () => {
    setMessage(null);
    setImporting(true);
    try {
      const platform = getPlatformService();
      const picked = await platform.pickFile({
        multiple: true,
        filters: [
          {
            name: t("dictionary.fileFilter", "词典文件"),
            extensions: ["ifo", "idx", "dict", "dz", "syn", "mdx", "json", "tsv", "txt"],
          },
        ],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      const files = await Promise.all(
        paths.map(async (path) => ({
          name: getDictionaryFileName(path),
          data: await platform.readFile(path),
        })),
      );
      const installed = await installDictionaryFiles(files);
      setMessage(
        t("dictionary.imported", "已导入 {{count}} 部词典：{{names}}", {
          count: installed.length,
          names: installed.map((item) => item.name).join("、"),
        }),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }, [t]);

  const handleImportDirectory = useCallback(async () => {
    setMessage(null);
    setImporting(true);
    try {
      const platform = getPlatformService();
      if (!platform.pickDirectory || !platform.listDirectory) {
        throw new Error(t("dictionary.directoryUnsupported", "当前平台不支持选择词典目录"));
      }
      const root = await platform.pickDirectory();
      if (!root) return;
      const installed = await installDictionaryDirectory(root);
      setMessage(
        t("dictionary.imported", "已导入 {{count}} 部词典：{{names}}", {
          count: installed.length,
          names: installed.map((item) => item.name).join("、"),
        }),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }, [t]);

  const handleRemove = useCallback(async (id: string) => {
    try {
      await removeInstalledDictionary(id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const levels: WordLensLevel[] = ["A1", "A2", "B1", "B2", "C1", "C2"];

  return (
    <View style={[s.settingRow, { flexDirection: "column", alignItems: "stretch", gap: 10 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Text style={s.settingLabel}>{t("dictionary.title", "词典与单词透镜")}</Text>
          <Text style={[s.settingLabel, { fontSize: 11, opacity: 0.6, marginTop: 2 }]}>
            {t("dictionary.desc", "在难词上方显示释义，点击可查看完整词典")}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TouchableOpacity
            style={[s.settingToggleBtn, s.settingToggleBtnActive]}
            disabled={importing}
            onPress={() => void handleImport()}
          >
            <Text style={s.settingToggleTextActive}>{t("dictionary.import", "导入文件")}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[s.settingToggleBtn, s.settingToggleBtnActive]}
            disabled={importing}
            onPress={() => void handleImportDirectory()}
          >
            {importing ? (
              <ActivityIndicator size="small" color={colors.primaryForeground} />
            ) : (
              <Text style={s.settingToggleTextActive}>{t("dictionary.importDirectory", "导入目录")}</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>

      {dictionaries.map((dictionary) => (
        <View
          key={dictionary.id}
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
        >
          <View style={{ flex: 1 }}>
            <Text style={[s.settingLabel, { fontSize: 13 }]} numberOfLines={1}>
              {dictionary.name}
            </Text>
            <Text style={[s.settingLabel, { fontSize: 10, opacity: 0.55 }]}>
              {dictionary.entryCount.toLocaleString()} {t("dictionary.entries", "词条")} · {dictionary.format.toUpperCase()}
            </Text>
          </View>
          <TouchableOpacity onPress={() => void handleRemove(dictionary.id)} style={{ padding: 6 }}>
            <Text style={{ color: colors.destructive, fontSize: 12 }}>{t("common.delete", "删除")}</Text>
          </TouchableOpacity>
        </View>
      ))}

      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Text style={s.settingLabel}>{t("dictionary.wordLens", "启用单词透镜")}</Text>
          <Text style={[s.settingLabel, { fontSize: 11, opacity: 0.6 }]}>
            {t("dictionary.bookToggle", "仅对当前书籍生效")}
          </Text>
        </View>
        <TouchableOpacity
          disabled={dictionaries.length === 0}
          style={[s.settingToggleBtn, enabled && s.settingToggleBtnActive, dictionaries.length === 0 && { opacity: 0.4 }]}
          onPress={() => setBookWordLens(bookId, !enabled)}
        >
          <Text style={[s.settingToggleText, enabled && s.settingToggleTextActive]}>
            {enabled ? t("settings.enabled", "开启") : t("settings.disabled", "关闭")}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {levels.map((item) => (
          <TouchableOpacity
            key={item}
            style={[s.viewModeBtn, level === item && s.viewModeBtnActive]}
            onPress={() => setWordLensLevel(item)}
          >
            <Text style={[s.viewModeBtnText, level === item && s.viewModeBtnTextActive]}>{item}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <Text style={[s.settingLabel, { fontSize: 10, opacity: 0.55 }]}>
        {t("dictionary.formatsShort", "StarDict（多选同名 ifo / idx / dict 或 dict.dz）、MDX、JSON、TSV")}
      </Text>
      {message ? (
        <Text style={[s.settingLabel, { fontSize: 11, opacity: 0.7 }]}>{message}</Text>
      ) : null}
    </View>
  );
}

function CharacterLensSettingsRow({
  bookId,
  colors,
  styles: s,
}: {
  bookId: string;
  colors: ReturnType<typeof useColors>;
  styles: ReturnType<typeof makeStyles>;
}) {
  const { t } = useTranslation();
  const globalEnabled = useCharacterLensStore((state) => state.enabled);
  const bookEnabled = useCharacterLensStore(
    (state) => state.bookCharacterLensSettings[bookId],
  );
  const profileCount = useCharacterLensStore(
    (state) => Object.keys(state.books[bookId]?.profiles ?? {}).length,
  );
  const scannedSectionCount = useCharacterLensStore(
    (state) => Object.keys(state.books[bookId]?.scannedSections ?? {}).length,
  );
  const setBookEnabled = useCharacterLensStore((state) => state.setBookEnabled);
  const clearBook = useCharacterLensStore((state) => state.clearBook);
  const enabled = bookEnabled ?? globalEnabled;

  return (
    <View style={[s.settingRow, { flexDirection: "column", alignItems: "stretch", gap: 8 }]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1 }}>
          <Text style={s.settingLabel}>{t("characterLens.autoTitle", "自动人物透镜")}</Text>
          <Text style={[s.settingLabel, { fontSize: 11, opacity: 0.6, marginTop: 2 }]}>
            {t("characterLens.autoDescShort", "自动预分析当前及后续章节，显示人物身份与出现位置")}
          </Text>
        </View>
        <TouchableOpacity
          style={[s.settingToggleBtn, enabled && s.settingToggleBtnActive]}
          onPress={() => setBookEnabled(bookId, !enabled)}
        >
          <Text style={[s.settingToggleText, enabled && s.settingToggleTextActive]}>
            {enabled ? t("settings.enabled", "开启") : t("settings.disabled", "关闭")}
          </Text>
        </TouchableOpacity>
      </View>
      <Text style={[s.settingLabel, { fontSize: 10, opacity: 0.55 }]}>
        {t("characterLens.aiHint", "自动或手动分析章节时会调用“设置 → AI”中当前启用的模型与 API。")}
      </Text>
      {profileCount > 0 || scannedSectionCount > 0 ? (
        <TouchableOpacity onPress={() => clearBook(bookId)}>
          <Text style={{ color: colors.mutedForeground, fontSize: 11, textDecorationLine: "underline" }}>
            {t("characterLens.clearWithCount", "清除人物缓存（{{count}}）", { count: profileCount })}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

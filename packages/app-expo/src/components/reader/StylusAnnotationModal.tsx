import { CheckIcon, Trash2Icon, Undo2Icon, XIcon } from "@/components/ui/Icon";
import { useColors } from "@/styles/theme";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  type GestureResponderEvent,
  Modal,
  PanResponder,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Rect } from "react-native-svg";
import { captureRef } from "react-native-view-shot";

interface DrawingPoint {
  x: number;
  y: number;
}

interface DrawingStroke {
  color: string;
  width: number;
  points: DrawingPoint[];
}

interface SurfaceSize {
  width: number;
  height: number;
}

interface StylusAnnotationModalProps {
  visible: boolean;
  chapterTitle?: string;
  onClose: () => void;
  onSave: (comment: string, imageBase64: string) => void;
}

const PEN_COLORS = ["#1f2937", "#dc2626", "#2563eb", "#16a34a"];

function clampCoordinate(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function buildSvgPath(stroke: DrawingStroke, size: SurfaceSize): string {
  return stroke.points
    .map((point, index) => {
      const x = point.x * size.width;
      const y = point.y * size.height;
      return `${index === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

function DrawingSurface({
  strokes,
  size,
}: {
  strokes: DrawingStroke[];
  size: SurfaceSize;
}) {
  return (
    <Svg
      pointerEvents="none"
      width={size.width}
      height={size.height}
      viewBox={`0 0 ${size.width} ${size.height}`}
    >
      {strokes.map((stroke, strokeIndex) => (
        <Path
          key={`${strokeIndex}-${stroke.color}-${stroke.width}`}
          d={buildSvgPath(stroke, size)}
          fill="none"
          stroke={stroke.color}
          strokeWidth={stroke.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </Svg>
  );
}

export function StylusAnnotationModal({
  visible,
  chapterTitle,
  onClose,
  onSave,
}: StylusAnnotationModalProps) {
  const { t } = useTranslation();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const captureViewRef = useRef<View>(null);
  const strokesRef = useRef<DrawingStroke[]>([]);
  const drawingRef = useRef(false);
  const sizeRef = useRef<SurfaceSize>({ width: 1, height: 1 });
  const [strokes, setStrokes] = useState<DrawingStroke[]>([]);
  const [surfaceSize, setSurfaceSize] = useState<SurfaceSize>({ width: 1, height: 1 });
  const [comment, setComment] = useState("");
  const [penColor, setPenColor] = useState(PEN_COLORS[2]);
  const penWidth = 4;
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!visible) return;
    strokesRef.current = [];
    setStrokes([]);
    setComment("");
    setSaving(false);
  }, [visible]);

  const pointFromEvent = useCallback((event: GestureResponderEvent): DrawingPoint => {
    const size = sizeRef.current;
    return {
      x: clampCoordinate(event.nativeEvent.locationX / Math.max(1, size.width)),
      y: clampCoordinate(event.nativeEvent.locationY / Math.max(1, size.height)),
    };
  }, []);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (event) => {
          drawingRef.current = true;
          const nextStroke: DrawingStroke = {
            color: penColor,
            width: penWidth,
            points: [pointFromEvent(event)],
          };
          strokesRef.current = [...strokesRef.current, nextStroke];
          setStrokes(strokesRef.current);
        },
        onPanResponderMove: (event) => {
          if (!drawingRef.current) return;
          const nextStrokes = [...strokesRef.current];
          const lastStroke = nextStrokes[nextStrokes.length - 1];
          if (!lastStroke) return;
          nextStrokes[nextStrokes.length - 1] = {
            ...lastStroke,
            points: [...lastStroke.points, pointFromEvent(event)],
          };
          strokesRef.current = nextStrokes;
          setStrokes(nextStrokes);
        },
        onPanResponderRelease: () => {
          drawingRef.current = false;
        },
        onPanResponderTerminate: () => {
          drawingRef.current = false;
        },
      }),
    [penColor, pointFromEvent],
  );

  const handleUndo = () => {
    const nextStrokes = strokesRef.current.slice(0, -1);
    strokesRef.current = nextStrokes;
    setStrokes(nextStrokes);
  };

  const handleClear = () => {
    strokesRef.current = [];
    setStrokes([]);
  };

  const handleSave = async () => {
    if (saving || strokesRef.current.length === 0 || !captureViewRef.current) return;
    setSaving(true);
    try {
      const imageBase64 = await captureRef(captureViewRef, {
        format: "png",
        quality: 1,
        result: "base64",
      });
      onSave(comment, imageBase64);
    } catch (error) {
      console.error("[StylusAnnotationModal] Failed to export drawing", error);
      Alert.alert(t("reader.stylusSaveFailed"), t("reader.stylusExportFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <View
          ref={captureViewRef}
          collapsable={false}
          pointerEvents="none"
          style={[styles.captureSurface, { width: surfaceSize.width, height: surfaceSize.height }]}
        >
          <Svg
            width={surfaceSize.width}
            height={surfaceSize.height}
            viewBox={`0 0 ${surfaceSize.width} ${surfaceSize.height}`}
          >
            <Rect width="100%" height="100%" fill="#ffffff" />
            {strokes.map((stroke, strokeIndex) => (
              <Path
                key={`capture-${strokeIndex}-${stroke.color}-${stroke.width}`}
                d={buildSvgPath(stroke, surfaceSize)}
                fill="none"
                stroke={stroke.color}
                strokeWidth={stroke.width}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </Svg>
        </View>

        <View
          style={[
            styles.topBar,
            {
              paddingTop: insets.top + 8,
              backgroundColor: colors.background,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <View style={styles.topTitleWrap}>
            <Text style={[styles.title, { color: colors.foreground }]}>
              {t("reader.stylusAnnotation", "手写批注")}
            </Text>
            {chapterTitle ? (
              <Text style={[styles.chapter, { color: colors.mutedForeground }]} numberOfLines={1}>
                {chapterTitle}
              </Text>
            ) : null}
          </View>

          <View style={styles.topActions}>
            {PEN_COLORS.map((color) => (
              <TouchableOpacity
                key={color}
                activeOpacity={0.8}
                onPress={() => setPenColor(color)}
                style={[
                  styles.colorButton,
                  { backgroundColor: color },
                  penColor === color && {
                    borderColor: colors.foreground,
                    transform: [{ scale: 1.12 }],
                  },
                ]}
              />
            ))}
            <TouchableOpacity
              style={styles.iconButton}
              onPress={handleUndo}
              disabled={strokes.length === 0}
            >
              <Undo2Icon
                size={20}
                color={strokes.length === 0 ? colors.mutedForeground : colors.foreground}
              />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.iconButton}
              onPress={handleClear}
              disabled={strokes.length === 0}
            >
              <Trash2Icon
                size={20}
                color={strokes.length === 0 ? colors.mutedForeground : colors.foreground}
              />
            </TouchableOpacity>
            <TouchableOpacity style={styles.iconButton} onPress={onClose}>
              <XIcon size={22} color={colors.foreground} />
            </TouchableOpacity>
          </View>
        </View>

        <View
          style={styles.drawingSurface}
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            const nextSize = { width: Math.max(1, width), height: Math.max(1, height) };
            sizeRef.current = nextSize;
            setSurfaceSize(nextSize);
          }}
          {...panResponder.panHandlers}
        >
          <DrawingSurface strokes={strokes} size={surfaceSize} />
          {strokes.length === 0 ? (
            <View pointerEvents="none" style={styles.hintWrap}>
              <Text style={[styles.hint, { color: colors.mutedForeground }]}>
                {t("reader.stylusHint", "使用触控笔或指针在页面上画线")}
              </Text>
            </View>
          ) : null}
        </View>

        <View
          style={[
            styles.bottomBar,
            {
              paddingBottom: insets.bottom + 10,
              backgroundColor: colors.background,
              borderTopColor: colors.border,
            },
          ]}
        >
          <TextInput
            value={comment}
            onChangeText={setComment}
            placeholder={t("reader.stylusCommentPlaceholder", "添加批注（可选）")}
            placeholderTextColor={colors.mutedForeground}
            multiline
            style={[
              styles.commentInput,
              {
                color: colors.foreground,
                borderColor: colors.border,
                backgroundColor: colors.card,
              },
            ]}
          />
          <TouchableOpacity
            style={[
              styles.saveButton,
              {
                backgroundColor: colors.primary,
                opacity: strokes.length === 0 || saving ? 0.45 : 1,
              },
            ]}
            disabled={strokes.length === 0 || saving}
            onPress={() => void handleSave()}
          >
            <CheckIcon size={18} color={colors.primaryForeground} />
            <Text style={[styles.saveButtonText, { color: colors.primaryForeground }]}>
              {t("reader.stylusSave", "保存为笔记")}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
  },
  captureSurface: {
    position: "absolute",
    left: -10000,
    top: 0,
    backgroundColor: "#ffffff",
  },
  topBar: {
    minHeight: 58,
    paddingHorizontal: 12,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  topTitleWrap: {
    flex: 1,
    marginRight: 8,
  },
  title: {
    fontSize: 15,
    fontWeight: "600",
  },
  chapter: {
    fontSize: 11,
    marginTop: 2,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  colorButton: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: "transparent",
  },
  iconButton: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  drawingSurface: {
    flex: 1,
    overflow: "hidden",
  },
  hintWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
  },
  hint: {
    fontSize: 13,
    textAlign: "center",
  },
  bottomBar: {
    paddingTop: 10,
    paddingHorizontal: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
  },
  commentInput: {
    flex: 1,
    minHeight: 44,
    maxHeight: 90,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  saveButton: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  saveButtonText: {
    fontSize: 14,
    fontWeight: "600",
  },
});

import { Button } from "@/components/ui/button";
import { cn } from "@readany/core/utils";
import { Check, Eraser, PenLine, Save, Undo2, X } from "lucide-react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface DrawingPoint {
  x: number;
  y: number;
}

interface DrawingStroke {
  color: string;
  width: number;
  points: DrawingPoint[];
}

export interface StylusAnnotationDraft {
  comment: string;
  imageDataUrl: string;
}

interface StylusAnnotationOverlayProps {
  active: boolean;
  chapterTitle?: string;
  onCancel: () => void;
  onSave: (draft: StylusAnnotationDraft) => void;
}

const PEN_COLORS = ["#1f2937", "#dc2626", "#2563eb", "#16a34a"];
const PEN_WIDTHS = [2, 4, 6];

function clampCoordinate(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function paintStrokes(
  context: CanvasRenderingContext2D,
  strokes: DrawingStroke[],
  width: number,
  height: number,
  lineScale: number,
  backgroundColor?: string,
): void {
  context.clearRect(0, 0, width, height);
  if (backgroundColor) {
    context.fillStyle = backgroundColor;
    context.fillRect(0, 0, width, height);
  }

  context.lineCap = "round";
  context.lineJoin = "round";

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    context.strokeStyle = stroke.color;
    context.fillStyle = stroke.color;
    context.lineWidth = stroke.width * lineScale;

    if (stroke.points.length === 1) {
      const point = stroke.points[0];
      context.beginPath();
      context.arc(point.x * width, point.y * height, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
      continue;
    }

    context.beginPath();
    stroke.points.forEach((point, index) => {
      const x = point.x * width;
      const y = point.y * height;
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.stroke();
  }
}

export function StylusAnnotationOverlay({
  active,
  chapterTitle,
  onCancel,
  onSave,
}: StylusAnnotationOverlayProps) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const activePointerRef = useRef<number | null>(null);
  const strokesRef = useRef<DrawingStroke[]>([]);
  const [strokes, setStrokes] = useState<DrawingStroke[]>([]);
  const [comment, setComment] = useState("");
  const [penColor, setPenColor] = useState(PEN_COLORS[2]);
  const [penWidth, setPenWidth] = useState(PEN_WIDTHS[1]);

  const drawToCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) return;

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(bounds.width * pixelRatio));
    const height = Math.max(1, Math.floor(bounds.height * pixelRatio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const context = canvas.getContext("2d");
    if (!context) return;
    paintStrokes(context, strokesRef.current, width, height, pixelRatio);
  }, []);

  useEffect(() => {
    strokesRef.current = strokes;
    drawToCanvas();
  }, [drawToCanvas, strokes]);

  useEffect(() => {
    if (!active) return;
    const host = hostRef.current;
    if (!host) return;
    const resizeObserver = new ResizeObserver(drawToCanvas);
    resizeObserver.observe(host);
    drawToCanvas();
    return () => resizeObserver.disconnect();
  }, [active, drawToCanvas]);

  useEffect(() => {
    if (!active) {
      strokesRef.current = [];
      setStrokes([]);
      setComment("");
      activePointerRef.current = null;
    }
  }, [active]);

  const pointFromEvent = useCallback(
    (clientX: number, clientY: number, canvas: HTMLCanvasElement): DrawingPoint => {
      const bounds = canvas.getBoundingClientRect();
      return {
        x: clampCoordinate((clientX - bounds.left) / bounds.width),
        y: clampCoordinate((clientY - bounds.top) / bounds.height),
      };
    },
    [],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (event.button !== 0 || activePointerRef.current !== null) return;
      event.preventDefault();
      event.stopPropagation();
      activePointerRef.current = event.pointerId;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is best-effort on older WebViews.
      }

      const point = pointFromEvent(event.clientX, event.clientY, event.currentTarget);
      const nextStroke: DrawingStroke = { color: penColor, width: penWidth, points: [point] };
      strokesRef.current = [...strokesRef.current, nextStroke];
      setStrokes(strokesRef.current);
    },
    [penColor, penWidth, pointFromEvent],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (activePointerRef.current !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();

      const coalescedEvents = event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent];
      const nextPoints = coalescedEvents.map((pointerEvent) =>
        pointFromEvent(pointerEvent.clientX, pointerEvent.clientY, event.currentTarget),
      );
      const nextStrokes = [...strokesRef.current];
      const lastStroke = nextStrokes[nextStrokes.length - 1];
      if (!lastStroke) return;
      nextStrokes[nextStrokes.length - 1] = {
        ...lastStroke,
        points: [...lastStroke.points, ...nextPoints],
      };
      strokesRef.current = nextStrokes;
      setStrokes(nextStrokes);
    },
    [pointFromEvent],
  );

  const finishPointer = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (activePointerRef.current !== event.pointerId) return;
    activePointerRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore capture release failures after pointer cancellation.
    }
  }, []);

  const handleUndo = useCallback(() => {
    const nextStrokes = strokesRef.current.slice(0, -1);
    strokesRef.current = nextStrokes;
    setStrokes(nextStrokes);
  }, []);

  const handleClear = useCallback(() => {
    strokesRef.current = [];
    setStrokes([]);
  }, []);

  const handleSave = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || strokesRef.current.length === 0) return;
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = canvas.width;
    exportCanvas.height = canvas.height;
    const context = exportCanvas.getContext("2d");
    if (!context) return;
    const bounds = canvas.getBoundingClientRect();
    const lineScale = bounds.width > 0 ? exportCanvas.width / bounds.width : 1;
    paintStrokes(
      context,
      strokesRef.current,
      exportCanvas.width,
      exportCanvas.height,
      lineScale,
      "#ffffff",
    );
    onSave({ comment, imageDataUrl: exportCanvas.toDataURL("image/png") });
  }, [comment, onSave]);

  if (!active) return null;

  return (
    <div
      ref={hostRef}
      className="pointer-events-none absolute inset-0 z-20"
      data-stylus-mode="true"
    >
      <canvas
        ref={canvasRef}
        className="pointer-events-auto absolute inset-0 h-full w-full cursor-crosshair"
        style={{ touchAction: "none" }}
        aria-label={t("reader.stylusHint")}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
      />

      <div className="pointer-events-auto absolute left-1/2 top-14 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-border/70 bg-background/95 px-3 py-2 text-xs shadow-lg backdrop-blur">
        <div className="flex items-center gap-1.5" aria-label={t("reader.stylusColor")}>
          {PEN_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              className={cn(
                "h-5 w-5 rounded-full border-2 transition-transform hover:scale-110",
                penColor === color ? "border-foreground scale-110" : "border-transparent",
              )}
              style={{ backgroundColor: color }}
              onClick={() => setPenColor(color)}
              aria-label={color}
            />
          ))}
        </div>
        <div className="mx-1 h-4 w-px bg-border" />
        <div className="flex items-center gap-1" aria-label={t("reader.stylusWidth")}>
          {PEN_WIDTHS.map((width) => (
            <button
              key={width}
              type="button"
              className={cn(
                "flex h-6 w-6 items-center justify-center rounded-md hover:bg-muted",
                penWidth === width && "bg-primary/10 text-primary",
              )}
              onClick={() => setPenWidth(width)}
              title={`${width}px`}
            >
              <span className="rounded-full bg-current" style={{ width, height: width }} />
            </button>
          ))}
        </div>
        <div className="mx-1 h-4 w-px bg-border" />
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={handleUndo}
          disabled={strokes.length === 0}
          title={t("reader.stylusUndo")}
        >
          <Undo2 className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={handleClear}
          disabled={strokes.length === 0}
          title={t("reader.stylusClear")}
        >
          <Eraser className="h-3.5 w-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={onCancel}
          title={t("reader.stylusCancel")}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      <div className="pointer-events-auto absolute bottom-3 left-1/2 z-30 w-[min(640px,calc(100%-1.5rem))] -translate-x-1/2 rounded-xl border border-border/70 bg-background/95 p-3 shadow-xl backdrop-blur">
        <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
          <PenLine className="h-3.5 w-3.5" />
          <span className="truncate">{chapterTitle || t("reader.stylusHint")}</span>
        </div>
        <div className="flex items-end gap-2">
          <textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder={t("reader.stylusCommentPlaceholder")}
            rows={2}
            className="min-h-12 flex-1 resize-none rounded-md border border-border bg-background px-2.5 py-2 text-sm outline-none focus:ring-1 focus:ring-primary"
          />
          <Button onClick={handleSave} disabled={strokes.length === 0} className="h-10 shrink-0">
            <Save className="mr-1.5 h-4 w-4" />
            {t("reader.stylusSave")}
          </Button>
        </div>
        <div className="mt-2 flex items-center gap-1 text-[11px] text-muted-foreground">
          <Check className="h-3 w-3" />
          {t("reader.stylusHint")}
        </div>
      </div>
    </div>
  );
}

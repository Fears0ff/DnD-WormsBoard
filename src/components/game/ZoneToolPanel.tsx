import { Circle, Minus, RectangleHorizontal, Square, Triangle, X } from "lucide-react";
import type { ZoneShape } from "@/lib/game-contract";
import { ZONE_SHAPE_LABELS } from "@/lib/zones";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ZoneToolDraft } from "@/components/board/BoardCanvas";

const SHAPES: Array<{ shape: ZoneShape; icon: typeof Square }> = [
  { shape: "square", icon: Square },
  { shape: "circle", icon: Circle },
  { shape: "line", icon: Minus },
  { shape: "cone", icon: Triangle },
  { shape: "wall", icon: RectangleHorizontal },
];

/** Размерные параметры по форме: подпись → поле черновика. */
const SIZE_FIELDS: Record<ZoneShape, Array<{ key: "size" | "length" | "width"; label: string }>> = {
  square: [{ key: "size", label: "Сторона" }],
  circle: [{ key: "size", label: "Радиус" }],
  line: [{ key: "length", label: "Длина" }],
  cone: [{ key: "length", label: "Длина" }],
  wall: [
    { key: "length", label: "Длина" },
    { key: "width", label: "Толщина" },
  ],
};

interface ZoneToolPanelProps {
  draft: ZoneToolDraft;
  onChange: (draft: ZoneToolDraft) => void;
  onClose: () => void;
}

/**
 * Панель инструмента «Зона»: форма, размеры в клетках, цвет и прозрачность.
 * Размещение идёт сразу по кликам на поле: квадрат/сфера — одним кликом,
 * направленные формы — якорем и вторым кликом направления.
 */
export function ZoneToolPanel({ draft, onChange, onClose }: ZoneToolPanelProps) {
  const directional = draft.shape === "line" || draft.shape === "cone" || draft.shape === "wall";
  return (
    <div data-testid="zone-tool-panel" className="panel w-60 px-3 py-2.5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">Зона</span>
        <Button variant="ghost" size="sm" className="ui-hover size-6 p-0" onClick={onClose} aria-label="Закрыть">
          <X className="size-3.5" />
        </Button>
      </div>

      <div className="mt-2 flex gap-1">
        {SHAPES.map(({ shape, icon: Icon }) => (
          <Button
            key={shape}
            variant={draft.shape === shape ? "secondary" : "outline"}
            size="sm"
            className="ui-hover h-8 flex-1 px-0"
            title={ZONE_SHAPE_LABELS[shape]}
            aria-pressed={draft.shape === shape}
            onClick={() => onChange({ ...draft, shape })}
          >
            <Icon className="size-4" />
          </Button>
        ))}
      </div>
      <p className="mt-1 text-center text-[10px] text-muted-foreground">{ZONE_SHAPE_LABELS[draft.shape]}</p>

      {SIZE_FIELDS[draft.shape].map(({ key, label }) => (
        <label key={key} className="mt-2 flex items-center justify-between gap-2 text-[11px]">
          <span className="text-muted-foreground">{label}, клеток</span>
          <Input
            type="number"
            min={0.5}
            max={100}
            step={0.5}
            value={draft[key]}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value) && value > 0) onChange({ ...draft, [key]: value });
            }}
            className="h-7 w-20 px-2 text-xs"
          />
        </label>
      ))}

      <label className="mt-2 flex items-center justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">Цвет</span>
        <input
          type="color"
          value={draft.color}
          onChange={(event) => onChange({ ...draft, color: event.target.value })}
          className="h-7 w-20 cursor-pointer rounded border bg-transparent p-0.5"
          aria-label="Цвет зоны"
        />
      </label>

      <label className="mt-2 flex items-center justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">Прозрачность</span>
        <span className="flex items-center gap-2">
          <input
            type="range"
            min={5}
            max={100}
            value={Math.round(draft.opacity * 100)}
            onChange={(event) => onChange({ ...draft, opacity: Number(event.target.value) / 100 })}
            className="w-16"
            aria-label="Прозрачность зоны"
          />
          <span className="w-8 text-right tabular-nums">{Math.round(draft.opacity * 100)}%</span>
        </span>
      </label>

      <p className="mt-2 border-t pt-2 text-[10px] leading-snug text-muted-foreground">
        {directional
          ? "Первый клик — точка отсчёта, второй — направление. Точки прилипают к пересечениям сетки, направление — к шагу 45°. Esc — отмена."
          : "Клик по полю ставит зону; точка прилипает к ближайшему пересечению сетки, вдали от него размещение свободное. Esc — выход."}
      </p>
    </div>
  );
}

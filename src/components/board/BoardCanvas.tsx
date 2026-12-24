import { useEffect, useRef } from "react";
import type { BoardDto, TokenDto, TokenKind, ZoneDto, ZoneShape } from "@/lib/game-contract";
import { boardImageUrl } from "@/lib/media";
import {
  cellAtWorld,
  fitView,
  hitTestToken,
  hitTestTokens,
  isEditableTarget,
  screenToWorld,
  tokenCenterWorld,
  tokenStackRoots,
  zoomAt,
  type ViewState,
} from "@/lib/geometry";
import { hitTestZones, snapToGridIntersection, snapZoneAngle } from "@/lib/zones";

/** Параметры зоны, которую размещают на поле (панель инструмента в Game). */
export interface ZoneToolDraft {
  shape: ZoneShape;
  size: number;
  length: number;
  width: number;
  color: string;
  opacity: number;
}

export interface BoardCanvasProps {
  board: BoardDto;
  tokens: TokenDto[];
  zones: ZoneDto[];
  meId: number;
  isMaster: boolean;
  showGrid: boolean;
  selectedTokenId: number | null;
  selectedZoneId: number | null;
  /** активный инструмент зоны; null — обычный режим */
  zoneTool: ZoneToolDraft | null;
  /** токен, для которого сейчас идёт pending-мутация перемещения */
  pendingTokenIds?: ReadonlySet<number>;
  onSelectToken: (id: number | null) => void;
  onSelectZone: (id: number | null) => void;
  /** drag завершён: итоговая клетка (отличается от исходной) */
  onTokenDrop: (token: TokenDto, cellX: number, cellY: number) => void;
  /** dblclick по токену (мастер) — открыть редактор */
  onEditToken: (token: TokenDto) => void;
  /** размещение зоны завершено: якорь и направление в клетках */
  onZonePlace: (placement: { x: number; y: number; angle: number }) => void;
  /** Escape в режиме размещения — выключить инструмент */
  onZoneToolEnd: () => void;
}

const TOKEN_COLORS: Record<TokenKind, { fill: string; ring: string; text: string }> = {
  hero: { fill: "#8fb996", ring: "#c3d8bd", text: "#122018" },
  monster: { fill: "#a95345", ring: "#d58a78", text: "#f4f0e8" },
  prop: { fill: "#627d5b", ring: "#9ab18c", text: "#eef4ec" },
};

/** #RRGGBB → rgba() с заданной прозрачностью; нераспознанный ввод → дефолт. */
function hexToRgba(hex: string, alpha: number): string {
  const m = /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})$/.exec(hex);
  if (!m) return `rgba(235,245,228,${alpha})`;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
}

interface ZoneGeometry {
  shape: ZoneShape;
  x: number;
  y: number;
  angle: number;
  size: number;
  length: number;
  width: number;
}

/**
 * Контур зоны в мировых координатах (вход — клетки). Линия — полоса
 * толщиной 0.3 клетки; конус — треугольник с шириной, равной дистанции
 * от вершины («пятая редакция»).
 */
function traceZonePath(ctx: CanvasRenderingContext2D, zone: ZoneGeometry, cell: number): void {
  ctx.beginPath();
  switch (zone.shape) {
    case "square":
      ctx.rect(zone.x * cell, zone.y * cell, zone.size * cell, zone.size * cell);
      break;
    case "circle":
      ctx.arc(zone.x * cell, zone.y * cell, zone.size * cell, 0, Math.PI * 2);
      break;
    case "line":
      ctx.save();
      ctx.translate(zone.x * cell, zone.y * cell);
      ctx.rotate(zone.angle);
      ctx.rect(0, -0.15 * cell, zone.length * cell, 0.3 * cell);
      ctx.restore();
      break;
    case "wall":
      ctx.save();
      ctx.translate(zone.x * cell, zone.y * cell);
      ctx.rotate(zone.angle);
      ctx.rect(0, (-zone.width / 2) * cell, zone.length * cell, zone.width * cell);
      ctx.restore();
      break;
    case "cone": {
      ctx.save();
      ctx.translate(zone.x * cell, zone.y * cell);
      ctx.rotate(zone.angle);
      const end = zone.length * cell;
      ctx.moveTo(0, 0);
      ctx.lineTo(end, -end / 2);
      ctx.lineTo(end, end / 2);
      ctx.closePath();
      ctx.restore();
      break;
    }
  }
}

function drawZone(
  ctx: CanvasRenderingContext2D,
  zone: ZoneGeometry & { color: string; opacity: number },
  cell: number,
  scale: number,
  selected: boolean,
  ghost: boolean,
): void {
  traceZonePath(ctx, zone, cell);
  ctx.fillStyle = hexToRgba(zone.color, ghost ? zone.opacity * 0.6 : zone.opacity);
  ctx.fill();
  ctx.strokeStyle = hexToRgba(zone.color, Math.min(1, zone.opacity + 0.45));
  ctx.lineWidth = 1.5 / scale;
  if (ghost) ctx.setLineDash([6 / scale, 4 / scale]);
  ctx.stroke();
  ctx.setLineDash([]);
  if (selected) {
    traceZonePath(ctx, zone, cell);
    ctx.strokeStyle = "rgba(226,236,221,0.9)";
    ctx.lineWidth = 1 / scale;
    ctx.setLineDash([4 / scale, 3 / scale]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Процедурный фон-заглушка поля: тёмная лесная текстура с шумом
 * и пятнами. Генерируется один раз на поле в offscreen-тайл 256×256.
 */
function createBackgroundTile(seed: number): HTMLCanvasElement {
  const size = 256;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const ctx = tile.getContext("2d");
  const rand = mulberry32(seed * 2654435761 + 97);
  if (!ctx) return tile;

  ctx.fillStyle = "#1c2a22";
  ctx.fillRect(0, 0, size, size);

  // крупные пятна потемнения/посветления
  for (let i = 0; i < 26; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 18 + rand() * 46;
    const lighten = rand() > 0.5;
    const alpha = 0.03 + rand() * 0.05;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, lighten ? `rgba(195,216,189,${alpha})` : `rgba(0,0,0,${alpha})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // точечный шум
  const image = ctx.getImageData(0, 0, size, size);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = (rand() - 0.5) * 14;
    data[i] = Math.max(0, Math.min(255, data[i] + n));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n * 0.8));
  }
  ctx.putImageData(image, 0, 0);

  // редкие царапины
  ctx.strokeStyle = "rgba(195,216,189,0.04)";
  ctx.lineWidth = 1;
  for (let i = 0; i < 10; i += 1) {
    const x = rand() * size;
    const y = rand() * size;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 90, y + (rand() - 0.5) * 90);
    ctx.stroke();
  }
  return tile;
}

function initials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/* --------------------- кэш изображений по стабильному ключу ---------------------
 * Ключ медиа-ресурса неизменяем (сервер отдаёт immutable cache). LRU ограничен
 * числом изображений и примерным объёмом декодированных RGBA-пикселей. Ошибка
 * загрузки не закрепляется навсегда: при следующих кадрах возможен повтор. */

interface CachedImage {
  status: "loading" | "ready" | "error";
  img: HTMLImageElement;
  listeners: Set<() => void>;
  bytes: number;
  errorAt: number;
}

const imageCache = new Map<string, CachedImage>();
const IMAGE_CACHE_LIMIT = 128;
const IMAGE_CACHE_LIMIT_BYTES = 256 * 1024 * 1024;
const IMAGE_RETRY_MS = 30_000;
let imageCacheBytes = 0;

function trimImageCache(): void {
  if (imageCache.size <= IMAGE_CACHE_LIMIT && imageCacheBytes <= IMAGE_CACHE_LIMIT_BYTES) return;
  for (const [key, entry] of imageCache) {
    if (entry.status === "loading") continue;
    imageCache.delete(key);
    imageCacheBytes -= entry.bytes;
    if (imageCache.size <= IMAGE_CACHE_LIMIT && imageCacheBytes <= IMAGE_CACHE_LIMIT_BYTES) break;
  }
}

function requestImage(key: string, onChange: () => void): CachedImage {
  let entry = imageCache.get(key);
  if (entry?.status === "error" && Date.now() - entry.errorAt >= IMAGE_RETRY_MS) {
    imageCache.delete(key);
    entry = undefined;
  }
  if (!entry) {
    const img = new Image();
    const created: CachedImage = { status: "loading", img, listeners: new Set(), bytes: 0, errorAt: 0 };
    img.onload = () => {
      created.status = "ready";
      created.bytes = img.naturalWidth * img.naturalHeight * 4;
      imageCacheBytes += created.bytes;
      imageCache.delete(key);
      imageCache.set(key, created);
      created.listeners.forEach((fn) => fn());
      created.listeners.clear();
      trimImageCache();
    };
    img.onerror = () => {
      created.status = "error";
      created.errorAt = Date.now();
      created.listeners.forEach((fn) => fn());
      created.listeners.clear();
    };
    img.src = boardImageUrl(key);
    imageCache.set(key, created);
    entry = created;
  } else {
    imageCache.delete(key);
    imageCache.set(key, entry);
  }
  if (entry.status === "loading") entry.listeners.add(onChange);
  trimImageCache();
  return entry;
}

/** Cover-отрисовка изображения в прямоугольник (без искажения пропорций). */
function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (iw <= 0 || ih <= 0) return;
  const scale = Math.max(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

interface DragState {
  tokenId: number;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startCellX: number;
  startCellY: number;
  cellX: number;
  cellY: number;
  moved: boolean;
}

interface PanState {
  pointerId: number;
  lastClientX: number;
  lastClientY: number;
}

export function BoardCanvas(props: BoardCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  });

  const viewRef = useRef<ViewState | null>(null);
  const dirtyRef = useRef(true);
  const rafRef = useRef(0);
  const dragRef = useRef<DragState | null>(null);
  const panRef = useRef<PanState | null>(null);
  // Размещение зоны: якорь (первый клик) и текущая «примагниченная» точка.
  const zoneOriginRef = useRef<{ x: number; y: number } | null>(null);
  const zoneCursorRef = useRef<{ x: number; y: number } | null>(null);
  const spaceRef = useRef(false);
  const panningRef = useRef(false);
  const bgRef = useRef<{ boardId: number; tile: HTMLCanvasElement } | null>(null);

  const drawRef = useRef<() => void>(() => {});
  // Кадр рисуется только по dirty-flag: без постоянного цикла 60 fps.
  const markDirty = () => {
    dirtyRef.current = true;
    if (rafRef.current === 0) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        drawRef.current();
      });
    }
  };

  // ---- отрисовка по dirty-flag ----
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth;
      const h = container.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      canvas.style.width = `${w}px`;
      // Панель инициативы и изменение окна меняют доступную ширину canvas.
      // Пересобираем fit, чтобы поле не обрезалось после resize.
      viewRef.current = fitView(propsRef.current.board, w, h);
      markDirty();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const draw = () => {
      if (!dirtyRef.current) return;
      dirtyRef.current = false;

      const p = propsRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      const vw = canvas.width / dpr;
      const vh = canvas.height / dpr;
      if (vw <= 0 || vh <= 0) return;

      if (!viewRef.current) {
        viewRef.current = fitView(p.board, vw, vh);
      }
      const view = viewRef.current;
      const cell = p.board.cellSize;
      const boardW = p.board.gridWidth * cell;
      const boardH = p.board.gridHeight * cell;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // подложка всего экрана
      ctx.fillStyle = "#101a15";
      ctx.fillRect(0, 0, vw, vh);

      ctx.save();
      ctx.translate(view.x, view.y);
      ctx.scale(view.scale, view.scale);

      // фон поля: процедурная текстура как база (и заглушка при загрузке/
      // ошибке), загруженное изображение — поверх, когда готово
      if (!bgRef.current || bgRef.current.boardId !== p.board.id) {
        bgRef.current = { boardId: p.board.id, tile: createBackgroundTile(p.board.id) };
      }
      const pattern = ctx.createPattern(bgRef.current.tile, "repeat");
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, boardW, boardH);
      ctx.clip();
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, boardW, boardH);
      } else {
        ctx.fillStyle = "#1c2a22";
        ctx.fillRect(0, 0, boardW, boardH);
      }
      if (p.board.backgroundKey) {
        const bg = requestImage(p.board.backgroundKey, markDirty);
        if (bg.status === "ready") drawCover(ctx, bg.img, 0, 0, boardW, boardH);
      }

      // Двухслойная сетка остаётся заметной на тёмной текстуре и на любом
      // загруженном фоне: тёмный контур отделяет цветную линию от карты.
      // Цвет и толщину линии задаёт мастер в настройках поля.
      if (p.showGrid && cell * view.scale >= 6) {
        const lineWidth = p.board.gridLineWidth;
        ctx.beginPath();
        for (let x = 0; x <= p.board.gridWidth; x += 1) {
          ctx.moveTo(x * cell, 0);
          ctx.lineTo(x * cell, boardH);
        }
        for (let y = 0; y <= p.board.gridHeight; y += 1) {
          ctx.moveTo(0, y * cell);
          ctx.lineTo(boardW, y * cell);
        }
        ctx.strokeStyle = "rgba(0,0,0,0.78)";
        ctx.lineWidth = (lineWidth + 1.75) / view.scale;
        ctx.stroke();
        ctx.strokeStyle = hexToRgba(p.board.gridColor, 0.82);
        ctx.lineWidth = lineWidth / view.scale;
        ctx.stroke();
      }
      ctx.restore();

      // рамка поля
      ctx.strokeStyle = "rgba(195,216,189,0.22)";
      ctx.lineWidth = 1.5 / view.scale;
      ctx.strokeRect(0, 0, boardW, boardH);

      // зоны поверх сетки, под токенами
      for (const zone of p.zones) {
        drawZone(ctx, zone, cell, view.scale, p.selectedZoneId === zone.id, false);
      }

      // призрак размещаемой зоны: квадрат/сфера — по курсору, направленные
      // формы — от якоря к курсору; до первого клика — маркер точки якоря.
      const zoneTool = p.zoneTool;
      const zoneCursor = zoneCursorRef.current;
      if (zoneTool && zoneCursor) {
        const zoneOrigin = zoneOriginRef.current;
        if (zoneTool.shape === "square" || zoneTool.shape === "circle") {
          drawZone(
            ctx,
            { ...zoneTool, x: zoneCursor.x, y: zoneCursor.y, angle: 0 },
            cell, view.scale, false, true,
          );
        } else if (zoneOrigin) {
          const angle = snapZoneAngle(Math.atan2(zoneCursor.y - zoneOrigin.y, zoneCursor.x - zoneOrigin.x));
          drawZone(
            ctx,
            { ...zoneTool, x: zoneOrigin.x, y: zoneOrigin.y, angle },
            cell, view.scale, false, true,
          );
        } else {
          ctx.beginPath();
          ctx.arc(zoneCursor.x * cell, zoneCursor.y * cell, 5 / view.scale, 0, Math.PI * 2);
          ctx.fillStyle = hexToRgba(zoneTool.color, 0.9);
          ctx.fill();
        }
      }

      // подсветка целевой клетки при drag
      const drag = dragRef.current;
      if (drag) {
        ctx.fillStyle = "rgba(143,185,150,0.18)";
        ctx.strokeStyle = "rgba(195,216,189,0.72)";
        ctx.lineWidth = 1.5 / view.scale;
        const dt = p.tokens.find((t) => t.id === drag.tokenId);
        const size = dt ? dt.size : 1;
        ctx.fillRect(drag.cellX * cell, drag.cellY * cell, size * cell, size * cell);
        ctx.strokeRect(drag.cellX * cell, drag.cellY * cell, size * cell, size * cell);
      }

      // токены: круг, инициалы, HP, подпись
      const fontLabel = Math.max(10, 12 / view.scale);
      const fontHp = Math.max(9, 10 / view.scale);
      for (const t of p.tokens) {
        const isDragged = drag?.tokenId === t.id && drag.moved;
        const cx = isDragged ? (drag.cellX + t.size / 2) * cell : tokenCenterWorld(t, cell).x;
        const cy = isDragged ? (drag.cellY + t.size / 2) * cell : tokenCenterWorld(t, cell).y;
        const r = (t.size * cell) / 2 - 2;
        if (r <= 0) continue;
        const colors = TOKEN_COLORS[t.kind] ?? TOKEN_COLORS.prop;
        const selected = p.selectedTokenId === t.id;
        const pending = p.pendingTokenIds?.has(t.id) ?? false;

        // тень
        ctx.beginPath();
        ctx.arc(cx, cy + 2 / view.scale, r, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(0,0,0,0.35)";
        ctx.fill();

        // тело: цветной круг как база; загруженное изображение — поверх,
        // обрезанное по кругу; инициалы только без готового изображения
        const alpha = isDragged ? 0.85 : pending ? 0.75 : 1;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = colors.fill;
        ctx.globalAlpha = alpha;
        ctx.fill();
        const tokenImage = t.imageKey ? requestImage(t.imageKey, markDirty) : null;
        if (tokenImage?.status === "ready") {
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.clip();
          drawCover(ctx, tokenImage.img, cx - r, cy - r, r * 2, r * 2);
          ctx.restore();
        }
        ctx.globalAlpha = 1;
        ctx.lineWidth = selected ? 3 / view.scale : 1.5 / view.scale;
        ctx.strokeStyle = selected ? "#d7e6d2" : t.invisible ? "#e2ecdd" : colors.ring;
        if (t.invisible) ctx.setLineDash([6 / view.scale, 4 / view.scale]);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);

        // инициалы
        if (tokenImage?.status !== "ready") {
          const fontSize = Math.min(r * 0.9, Math.max(9, 14 / view.scale));
          ctx.fillStyle = colors.text;
          ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(initials(t.label), cx, cy);
        }

        // HP-бар над токеном: непрозрачная рамка-подложка отделяет полоску
        // от карты, чтобы она читалась на любом фоне.
        if (t.hp !== null && t.maxHp !== null && t.maxHp > 0) {
          const pct = Math.max(0, Math.min(1, t.hp / t.maxHp));
          const barW = r * 1.7;
          const barH = Math.max(3, 4 / view.scale);
          const bx = cx - barW / 2;
          const by = cy - r - barH - Math.max(3, 4 / view.scale);
          const framePad = 1.5 / view.scale;
          ctx.fillStyle = "rgba(10,14,11,0.92)";
          ctx.fillRect(bx - framePad, by - framePad, barW + framePad * 2, barH + framePad * 2);
          ctx.fillStyle = pct > 0.5 ? "#7da05c" : pct > 0.25 ? "#c99a3a" : "#b04a3a";
          ctx.fillRect(bx, by, barW * pct, barH);
          ctx.strokeStyle = "rgba(226,236,221,0.85)";
          ctx.lineWidth = 1 / view.scale;
          ctx.strokeRect(bx - framePad, by - framePad, barW + framePad * 2, barH + framePad * 2);
        }

        // подпись под токеном
        ctx.font = `${fontLabel}px system-ui, sans-serif`;
        const hpLabel = t.hp !== null && t.maxHp !== null && t.maxHp > 0 ? `${t.label} · ${t.hp}/${t.maxHp}` : t.label;
        const label = t.invisible ? `${hpLabel} · невидимый` : hpLabel;
        const ty = cy + r + fontLabel * 0.75;
        const metrics = ctx.measureText(label);
        const pad = 3 / view.scale;
        ctx.fillStyle = "rgba(25,23,21,0.72)";
        ctx.fillRect(
          cx - metrics.width / 2 - pad,
          ty - fontLabel * 0.62,
          metrics.width + pad * 2,
          fontLabel * 1.24,
        );
        ctx.fillStyle = selected ? "#a9d3ae" : "#e2ecdd";
        ctx.fillText(label, cx, ty);

        if (pending) {
          ctx.font = `${fontHp}px system-ui, sans-serif`;
          ctx.fillStyle = "rgba(143,185,150,0.9)";
          ctx.fillText("…", cx, cy - r - Math.max(10, 12 / view.scale));
        }
      }

      // Стопки токенов (пересекающиеся области, в т.ч. разных размеров) —
      // штатная ситуация: верхний токен стопки помечается бейджем с числом
      // токенов, а клик перебирает их по кругу (см. onPointerUp). Группы —
      // связные компоненты: A на B и B на C — одна стопка (tokenStackRoots).
      const positioned = p.tokens.map((t) =>
        drag?.tokenId === t.id && drag.moved ? { ...t, cellX: drag.cellX, cellY: drag.cellY } : t,
      );
      const stackRoots = tokenStackRoots(positioned);
      const stacks = new Map<number, { count: number; topId: number }>();
      positioned.forEach((t, index) => {
        const root = stackRoots[index];
        const entry = stacks.get(root);
        // positioned идёт в порядке отрисовки: верхний — последний в группе.
        stacks.set(root, { count: (entry?.count ?? 0) + 1, topId: t.id });
      });
      for (const { count, topId } of stacks.values()) {
        if (count < 2) continue;
        const t = p.tokens.find((tok) => tok.id === topId);
        if (!t) continue;
        const isDragged = drag?.tokenId === t.id && drag.moved;
        const cx = isDragged ? (drag.cellX + t.size / 2) * cell : tokenCenterWorld(t, cell).x;
        const cy = isDragged ? (drag.cellY + t.size / 2) * cell : tokenCenterWorld(t, cell).y;
        const r = (t.size * cell) / 2 - 2;
        const bx = cx + r * 0.78;
        const by = cy - r * 0.78;
        const br = Math.max(7, 9 / view.scale);
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(16,22,17,0.95)";
        ctx.fill();
        ctx.strokeStyle = "rgba(215,230,210,0.9)";
        ctx.lineWidth = 1.25 / view.scale;
        ctx.stroke();
        ctx.fillStyle = "#e2ecdd";
        ctx.font = `600 ${Math.max(8, 10 / view.scale)}px system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(count), bx, by);
      }

      ctx.restore();
    };

    drawRef.current = draw;
    // первый кадр после монтирования
    if (dirtyRef.current && rafRef.current === 0) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        drawRef.current();
      });
    }

    return () => {
      ro.disconnect();
      drawRef.current = () => {};
      for (const entry of imageCache.values()) entry.listeners.delete(markDirty);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  // данные/флаги изменились → кадр грязный
  useEffect(() => {
    markDirty();
  }, [
    props.tokens,
    props.zones,
    props.board,
    props.showGrid,
    props.selectedTokenId,
    props.selectedZoneId,
    props.zoneTool,
    props.pendingTokenIds,
    props.meId,
    props.isMaster,
  ]);

  // Смена/выключение инструмента сбрасывает незавершённое размещение.
  useEffect(() => {
    zoneOriginRef.current = null;
    zoneCursorRef.current = null;
    markDirty();
  }, [props.zoneTool]);

  // Смена поля или его геометрии требует нового fit.
  useEffect(() => {
    viewRef.current = null;
    markDirty();
  }, [props.board.id, props.board.gridWidth, props.board.gridHeight, props.board.cellSize]);

  const cancelPointer = (pointerId: number) => {
    const canvas = canvasRef.current;
    if (dragRef.current?.pointerId === pointerId) dragRef.current = null;
    if (panRef.current?.pointerId === pointerId) {
      panRef.current = null;
      panningRef.current = false;
    }
    if (canvas?.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    markDirty();
  };

  // ---- клавиатура: Space = pan, Escape = отмена ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.code === "Space") {
        spaceRef.current = true;
        e.preventDefault();
        markDirty();
      } else if (e.code === "Escape") {
        if (dragRef.current) {
          cancelPointer(dragRef.current.pointerId);
        } else if (panRef.current) {
          cancelPointer(panRef.current.pointerId);
        } else if (zoneOriginRef.current) {
          zoneOriginRef.current = null;
          markDirty();
        } else if (propsRef.current.zoneTool) {
          propsRef.current.onZoneToolEnd();
        } else if (propsRef.current.selectedZoneId !== null) {
          propsRef.current.onSelectZone(null);
        } else if (propsRef.current.selectedTokenId !== null) {
          propsRef.current.onSelectToken(null);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceRef.current = false;
    };
    const onBlur = () => {
      spaceRef.current = false;
      if (dragRef.current) cancelPointer(dragRef.current.pointerId);
      if (panRef.current) cancelPointer(panRef.current.pointerId);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // ---- колесо: zoom к курсору (непассивный слушатель) ----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const view = viewRef.current;
      if (!view) return;
      const factor = Math.exp(-e.deltaY * 0.0015);
      viewRef.current = zoomAt(view, e.clientX - rect.left, e.clientY - rect.top, factor);
      markDirty();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  const toLocal = (e: React.PointerEvent | React.MouseEvent) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return {
      x: e.clientX - (rect?.left ?? 0),
      y: e.clientY - (rect?.top ?? 0),
    };
  };

  const canDragToken = (t: TokenDto): boolean =>
    !propsRef.current.pendingTokenIds?.has(t.id)
    && (propsRef.current.isMaster || t.ownerId === propsRef.current.meId);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const view = viewRef.current;
    if (!canvas || !view) return;
    const p = propsRef.current;
    const { x, y } = toLocal(e);

    // средняя кнопка или Space+левая — pan
    if (e.button === 1 || (e.button === 0 && spaceRef.current)) {
      e.preventDefault();
      panRef.current = { pointerId: e.pointerId, lastClientX: e.clientX, lastClientY: e.clientY };
      panningRef.current = true;
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;

    // Режим размещения зоны: клик ставит зону вместо перетаскивания токенов.
    if (p.zoneTool) {
      const cursor = zoneCursorRef.current;
      if (!cursor) return;
      if (p.zoneTool.shape === "square" || p.zoneTool.shape === "circle") {
        p.onZonePlace({ x: cursor.x, y: cursor.y, angle: 0 });
      } else if (!zoneOriginRef.current) {
        zoneOriginRef.current = cursor;
      } else {
        const origin = zoneOriginRef.current;
        zoneOriginRef.current = null;
        const angle = snapZoneAngle(Math.atan2(cursor.y - origin.y, cursor.x - origin.x));
        p.onZonePlace({ x: origin.x, y: origin.y, angle });
      }
      markDirty();
      return;
    }

    const world = screenToWorld(view, x, y);
    const hitIds = hitTestTokens(p.tokens, p.board.cellSize, world.x, world.y);
    if (hitIds.length > 0) {
      // Если выбранный токен под курсором, тащим именно его (в т.ч. нижний в
      // стопке после перебора кликом); иначе — верхний под точкой.
      const targetId =
        p.selectedTokenId !== null && hitIds.includes(p.selectedTokenId)
          ? p.selectedTokenId
          : hitIds[hitIds.length - 1];
      const token = p.tokens.find((t) => t.id === targetId);
      if (token && canDragToken(token)) {
        dragRef.current = {
          tokenId: token.id,
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startCellX: token.cellX,
          startCellY: token.cellY,
          cellX: token.cellX,
          cellY: token.cellY,
          moved: false,
        };
        canvas.setPointerCapture(e.pointerId);
      }
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const view = viewRef.current;
    if (!view) return;
    const p = propsRef.current;

    const pan = panRef.current;
    if (pan && pan.pointerId === e.pointerId) {
      const dx = e.clientX - pan.lastClientX;
      const dy = e.clientY - pan.lastClientY;
      pan.lastClientX = e.clientX;
      pan.lastClientY = e.clientY;
      viewRef.current = { ...view, x: view.x + dx, y: view.y + dy };
      markDirty();
      return;
    }

    // Курсор размещения зоны: «примагниченная» точка в клетках, в пределах поля.
    if (p.zoneTool) {
      const { x, y } = toLocal(e);
      const world = screenToWorld(view, x, y);
      const cell = p.board.cellSize;
      const snapped = snapToGridIntersection(world.x / cell, world.y / cell);
      zoneCursorRef.current = {
        x: Math.max(0, Math.min(p.board.gridWidth, snapped.x)),
        y: Math.max(0, Math.min(p.board.gridHeight, snapped.y)),
      };
      markDirty();
      return;
    }

    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      const dist = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
      if (!drag.moved && dist < 4) return;
      drag.moved = true;
      const { x, y } = toLocal(e);
      const world = screenToWorld(view, x, y);
      const token = p.tokens.find((t) => t.id === drag.tokenId);
      const size = token ? token.size : 1;
      // снапшот к клеткам: указатель — центр токена
      const cellPos = cellAtWorld(
        p.board.cellSize,
        world.x - ((size - 1) * p.board.cellSize) / 2,
        world.y - ((size - 1) * p.board.cellSize) / 2,
      );
      const maxX = Math.floor(p.board.gridWidth - size);
      const maxY = Math.floor(p.board.gridHeight - size);
      drag.cellX = Math.max(0, Math.min(maxX, cellPos.cellX));
      drag.cellY = Math.max(0, Math.min(maxY, cellPos.cellY));
      markDirty();
    }
  };

  /** Клик без перемещения: перебор стопки по кругу либо выбор/снятие выбора. */
  const handleClickPick = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const view = viewRef.current;
    if (!view) return;
    const p = propsRef.current;
    const { x, y } = toLocal(e);
    const world = screenToWorld(view, x, y);
    const hitIds = hitTestTokens(p.tokens, p.board.cellSize, world.x, world.y);
    if (hitIds.length === 0) {
      // Под токенами: выбор зоны; пустой клик снимает выбор зоны.
      const zoneId = hitTestZones(p.zones, world.x / p.board.cellSize, world.y / p.board.cellSize);
      p.onSelectZone(zoneId === p.selectedZoneId ? null : zoneId);
      return;
    }
    p.onSelectZone(null);
    const selectedId = p.selectedTokenId;
    if (hitIds.length > 1) {
      // Стопка: следующий за выбранным; без выбора — верхний.
      const idx = selectedId !== null ? hitIds.indexOf(selectedId) : -1;
      const nextId = idx >= 0 ? hitIds[(idx + 1) % hitIds.length] : hitIds[hitIds.length - 1];
      p.onSelectToken(nextId);
    } else {
      const onlyId = hitIds[0];
      p.onSelectToken(selectedId === onlyId ? null : onlyId);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (panRef.current && panRef.current.pointerId === e.pointerId) {
      panRef.current = null;
      panningRef.current = false;
      if (canvas?.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      return;
    }
    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      dragRef.current = null;
      if (canvas?.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      const p = propsRef.current;
      const token = p.tokens.find((t) => t.id === drag.tokenId);
      if (!token) {
        markDirty();
        return;
      }
      if (!drag.moved) {
        handleClickPick(e);
      } else if (drag.cellX !== drag.startCellX || drag.cellY !== drag.startCellY) {
        p.onTokenDrop(token, drag.cellX, drag.cellY);
      }
      markDirty();
      return;
    }
    // Клик по недрагаемому (чужому) токену: drag не начинался, выбор — здесь.
    if (e.button === 0) {
      handleClickPick(e);
      markDirty();
    }
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const view = viewRef.current;
    const canvas = canvasRef.current;
    if (!view || !canvas) return;
    const p = propsRef.current;
    const { x, y } = toLocal(e);
    const world = screenToWorld(view, x, y);
    const hitId = hitTestToken(p.tokens, p.board.cellSize, world.x, world.y);
    if (hitId !== null) {
      const token = p.tokens.find((t) => t.id === hitId);
      if (token && p.isMaster) {
        p.onEditToken(token);
        return;
      }
    }
    // dblclick по пустому месту — сброс вида
    const container = containerRef.current;
    if (container) {
      viewRef.current = fitView(p.board, container.clientWidth, container.clientHeight);
      markDirty();
    }
  };

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-background">
      <canvas
        ref={canvasRef}
        aria-label="Игровое поле"
        data-testid="board-canvas"
        className="block h-full w-full cursor-grab touch-none active:cursor-grabbing"
        style={props.zoneTool ? { cursor: "crosshair" } : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(e) => cancelPointer(e.pointerId)}
        onLostPointerCapture={(e) => cancelPointer(e.pointerId)}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      />
    </div>
  );
}

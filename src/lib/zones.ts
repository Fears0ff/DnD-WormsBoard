import type { ZoneDto, ZoneShape } from "@/lib/game-contract";

/** Порог «магнита» к пересечениям линий сетки, в клетках. */
export const ZONE_SNAP_THRESHOLD = 0.3;

export const ZONE_SHAPE_LABELS: Record<ZoneShape, string> = {
  square: "Квадрат",
  circle: "Сфера",
  line: "Линия",
  cone: "Конус",
  wall: "Стена",
};

/**
 * Магнит точки (в клетках) к ближайшему пересечению линий сетки: внутри
 * порога точка прилипает к пересечению, иначе остаётся свободной.
 */
export function snapToGridIntersection(x: number, y: number): { x: number; y: number } {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (Math.abs(ix - x) <= ZONE_SNAP_THRESHOLD && Math.abs(iy - y) <= ZONE_SNAP_THRESHOLD) {
    return { x: ix, y: iy };
  }
  return { x, y };
}

/** Магнит направления к шагу 45° в пределах ~6°, иначе угол свободный. */
export function snapZoneAngle(angle: number): number {
  const step = Math.PI / 4;
  const nearest = Math.round(angle / step) * step;
  return Math.abs(nearest - angle) <= 0.1 ? nearest : angle;
}

/** Расстояние от точки до отрезка (0,0)–(length под углом angle), в клетках. */
function distanceToSegment(px: number, py: number, angle: number, length: number): number {
  const along = Math.max(0, Math.min(length, px * Math.cos(angle) + py * Math.sin(angle)));
  return Math.hypot(px - Math.cos(angle) * along, py - Math.sin(angle) * along);
}

/** Попадание точки (в клетках) в область зоны. */
export function zoneContainsPoint(zone: ZoneDto, cx: number, cy: number): boolean {
  const px = cx - zone.x;
  const py = cy - zone.y;
  const along = px * Math.cos(zone.angle) + py * Math.sin(zone.angle);
  const across = -px * Math.sin(zone.angle) + py * Math.cos(zone.angle);
  switch (zone.shape) {
    case "square":
      return px >= 0 && px <= zone.size && py >= 0 && py <= zone.size;
    case "circle":
      return Math.hypot(px, py) <= zone.size;
    case "line":
      return distanceToSegment(px, py, zone.angle, zone.length) <= 0.15;
    case "wall":
      return along >= 0 && along <= zone.length && Math.abs(across) <= zone.width / 2;
    case "cone":
      // Конус «пятой редакции»: ширина на дистанции равна самой дистанции.
      return along >= 0 && along <= zone.length && Math.abs(across) <= along / 2;
  }
}

/** Верхняя зона под точкой (зоны рисуются в порядке массива, верхняя — последняя). */
export function hitTestZones(zones: ZoneDto[], cx: number, cy: number): number | null {
  for (let index = zones.length - 1; index >= 0; index -= 1) {
    if (zoneContainsPoint(zones[index], cx, cy)) return zones[index].id;
  }
  return null;
}

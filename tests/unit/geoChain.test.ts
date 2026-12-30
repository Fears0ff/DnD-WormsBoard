import { describe, expect, it } from "vitest";
import { geoBreadcrumb, geoChainAfterSelect, restoreGeoChain, type GeoChainEntity } from "../../src/lib/geoChain";

// Тильванор (территория) → Долина (регион) → Сильвенхольм (город) → Таверна (место)
const entities: GeoChainEntity[] = [
  { id: 1, type: "territory", name: "Тильванор", parentId: null },
  { id: 2, type: "region", name: "Долина", parentId: 1 },
  { id: 3, type: "city", name: "Сильвенхольм", parentId: 2 },
  { id: 4, type: "place", name: "Таверна", parentId: 3 },
  { id: 5, type: "city", name: "Сильвенхольм", parentId: null },
  { id: 6, type: "faction", name: "Круг", parentId: null },
];

describe("restoreGeoChain", () => {
  it("разворачивает глубокого предка в полный каскад", () => {
    expect(restoreGeoChain(entities, 4)).toEqual([1, 2, 3, 4]);
  });

  it("оставляет хвост пустым для неглубокого предка", () => {
    expect(restoreGeoChain(entities, 3)).toEqual([1, 2, 3, null]);
  });

  it("без предка возвращает пустой каскад", () => {
    expect(restoreGeoChain(entities, null)).toEqual([null, null, null, null]);
  });

  it("обрывает цикл в parentId без зависания", () => {
    const cycled: GeoChainEntity[] = [
      { id: 1, type: "territory", name: "А", parentId: 2 },
      { id: 2, type: "region", name: "Б", parentId: 1 },
    ];
    expect(restoreGeoChain(cycled, 2)).toEqual([1, 2, null, null]);
  });
});

describe("geoChainAfterSelect", () => {
  it("подтягивает предков при выборе города", () => {
    expect(geoChainAfterSelect(entities, 2, 3)).toEqual([1, 2, 3, null]);
  });

  it("сбрасывает уровни ниже выбранного", () => {
    expect(geoChainAfterSelect(entities, 1, 2)).toEqual([1, 2, null, null]);
  });

  it("выбор места заполняет весь каскад", () => {
    expect(geoChainAfterSelect(entities, 3, 4)).toEqual([1, 2, 3, 4]);
  });

  it("null снимает выбор", () => {
    expect(geoChainAfterSelect(entities, 2, null)).toEqual([null, null, null, null]);
  });

  it("неизвестный id даёт пустой каскад", () => {
    expect(geoChainAfterSelect(entities, 2, 999)).toEqual([null, null, null, null]);
  });
});

describe("geoBreadcrumb", () => {
  it("собирает путь от записи к корню", () => {
    expect(geoBreadcrumb(entities, 3)).toBe("Сильвенхольм · Долина · Тильванор");
  });

  it("одиночная запись — без крошек", () => {
    expect(geoBreadcrumb(entities, 5)).toBe("Сильвенхольм");
  });

  it("неизвестный id — пустая строка", () => {
    expect(geoBreadcrumb(entities, 999)).toBe("");
  });
});

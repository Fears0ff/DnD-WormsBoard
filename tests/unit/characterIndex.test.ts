import { describe, expect, it } from "vitest";
import { choices, fits, indexPeople, normalize, type Entry } from "../../src/components/worlds/characterIndex";

function row(id: number, type: Entry["type"], parentId: number | null, name = String(id)): Entry {
  return { id, type, name, worldId: 1, parentId } as Entry;
}

// География: территория 1 → регион 2 → города 3 и 10; место 7 висит на регионе
// без города; трактиры 4 и 11 — одноимённые в разных городах.
const people = indexPeople(
  [
    row(1, "territory", null),
    row(2, "region", 1),
    row(3, "city", 2),
    row(4, "place", 3, "Трактир «Голем»"),
    row(5, "character", 4),
    row(6, "character", 3),
    row(7, "place", 2, "Лакс"),
    row(8, "character", 7),
    row(9, "character", 999),
    row(10, "city", 2),
    row(11, "place", 10, "Трактир «Голем»"),
    row(12, "character", 11),
    { ...row(13, "character", 3), worldId: 2 },
    row(6, "character", 3),
  ],
  1,
);

describe("indexPeople", () => {
  it("исключает чужой мир, дубликаты id и восстанавливает пустой путь при недоступном родителе", () => {
    expect(people.length).toBe(5);
    expect(people.find((person) => person.entity.id === 9)?.path.filter(Boolean)).toEqual([]);
  });

  it("собирает поисковый текст из имени, описания и названий локаций", () => {
    expect(normalize(" «ГНЁЗДА» ")).toBe("гнезда");
    expect(people.filter((person) => person.searchText.includes("голем"))).toHaveLength(2);
  });
});

describe("fits", () => {
  it("отбирает поддерево по выбранным уровням", () => {
    expect(people.filter((person) => fits(person, [1]))).toHaveLength(4);
    expect(people.filter((person) => fits(person, [1, 2, 3]))).toHaveLength(2);
  });
});

describe("choices", () => {
  it("показывает только места с персонажами и сужается по scope", () => {
    expect(choices(people, [], 3)).toHaveLength(3);
    expect(choices(people, [1, 2, 3], 3).map((option) => option.id)).toEqual([4]);
  });

  it("поддерживает место в регионе без города", () => {
    expect(choices(people, [], 3).find((option) => option.id === 7)?.scope).toEqual([1, 2, undefined, 7]);
  });
});

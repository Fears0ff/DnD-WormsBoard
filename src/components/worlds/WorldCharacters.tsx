import { useId, useState } from "react";
import { ChevronDown, Loader2, MapPin, Search, Shield, Star, X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { boardImageUrl } from "@/lib/media";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  choices,
  fits,
  indexPeople,
  normalize,
  type Entry,
  type LocationChoice,
  type Person,
  type Scope,
} from "./characterIndex";

const PAGE_LIMIT = 200;
const REFETCH_INTERVAL_MS = 30_000;

const LIST_TYPES: Entry["type"][] = ["character", "territory", "region", "city", "place", "faction"];

const LEVEL_LABELS = ["Территория", "Регион", "Город", "Место"];
const LEVEL_PLACEHOLDERS = ["Все территории", "Все регионы", "Все города", "Все места"];
const MODE_TITLES = ["По локациям", "Справочник", "На сессии"];

interface WorldCharactersProps {
  worldId: number;
  userId: number;
  onSelect: (id: number) => void;
}

/**
 * Справочник персонажей мира. Загружает все доступные записи (персонажи,
 * география, фракции) постранично и отдаёт их в CharacterBrowser. Сервер
 * по-прежнему фильтрует выдачу по правам — скрытые записи сюда не попадают.
 */
export function WorldCharacters({ worldId, userId, onSelect }: WorldCharactersProps) {
  const baseInput = { worldId, types: LIST_TYPES, sort: "name" as const, limit: PAGE_LIMIT };
  const queryOptions = { retry: 1, refetchInterval: REFETCH_INTERVAL_MS, refetchOnWindowFocus: true };
  const firstPage = trpc.worlds.listEntities.useQuery({ ...baseInput, page: 1 }, queryOptions);
  const total = firstPage.data?.total ?? 0;
  const pageCount = Math.ceil(total / PAGE_LIMIT);
  const extraPages = trpc.useQueries((t) =>
    Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) =>
      t.worlds.listEntities({ ...baseInput, page: index + 2 }, queryOptions)));
  const pages = [firstPage, ...extraPages];
  const items = pages.flatMap((page) => page.data?.items ?? []);
  const hasError = pages.some((page) => page.isError);
  // Неполная выборка (страницы расходятся по total или часть id потерялась)
  // недопустима: фильтры и счётчики строятся по всем записям сразу.
  const isIncomplete = firstPage.data !== undefined
    && (new Set(items.map((item) => item.id)).size !== total
      || pages.some((page) => page.data?.total !== total));

  if (hasError || (!pages.some((page) => page.isFetching) && isIncomplete)) {
    return (
      <div className="wiki-empty" role="alert">
        <p>Не удалось получить полный список персонажей.</p>
        <Button className="mt-2" variant="outline" size="sm" onClick={() => pages.forEach((page) => void page.refetch())}>Повторить</Button>
      </div>
    );
  }
  if (!firstPage.data || isIncomplete) {
    return <p className="wiki-empty"><Loader2 className="inline size-4 animate-spin" /> Загружаем справочник…</p>;
  }
  return <CharacterBrowser worldId={worldId} userId={userId} items={items} onSelect={onSelect} />;
}

function readPins(key: string): number[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

const initials = (name: string) =>
  name.split(/\s+/).slice(0, 2).map((word) => word[0]).join("");

/** Комбобокс одного уровня географии: живой поиск по вариантам, выбор только из списка. */
function LocationPicker({ options, level, value, onChange }: {
  options: LocationChoice[];
  level: number;
  value?: number;
  onChange: (scope?: Scope) => void;
}) {
  const listId = useId();
  const [term, setTerm] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const current = options.find((option) => option.id === value);
  const visible = options.filter((option) => normalize(option.name).includes(normalize(term ?? "")));
  const isOpen = term !== null;

  const pick = (index: number) => {
    const option = visible[index];
    if (!option) return;
    onChange(option.scope);
    setTerm(null);
  };

  return (
    <div className="wbc-pick">
      <label htmlFor={listId}>{LEVEL_LABELS[level]}</label>
      <Input
        id={listId}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={listId + "-list"}
        aria-activedescendant={isOpen && visible[activeIndex] ? listId + "-" + activeIndex : undefined}
        placeholder={current?.name || LEVEL_PLACEHOLDERS[level]}
        value={term ?? current?.name ?? ""}
        onFocus={() => { setTerm(""); setActiveIndex(0); }}
        onClick={() => { if (!isOpen) { setTerm(""); setActiveIndex(0); } }}
        onBlur={() => setTerm(null)}
        onChange={(event) => { setTerm(event.target.value); setActiveIndex(0); }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            event.currentTarget.blur();
          }
          if (event.key === "Enter" && isOpen) {
            event.preventDefault();
            pick(activeIndex);
            event.currentTarget.blur();
          }
          if (["ArrowDown", "ArrowUp"].includes(event.key) && visible.length) {
            event.preventDefault();
            const next = !isOpen
              ? 0
              : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length;
            if (!isOpen) setTerm("");
            setActiveIndex(next);
            requestAnimationFrame(() =>
              document.getElementById(listId + "-" + next)?.scrollIntoView({ block: "nearest" }));
          }
        }}
      />
      <button
        type="button"
        className="wbc-pick-toggle"
        aria-label={(current ? "Сбросить" : "Выбрать") + " · " + LEVEL_LABELS[level]}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (current) {
            onChange();
            setTerm(null);
          } else {
            document.getElementById(listId)?.focus();
          }
        }}
      >
        {current ? <X /> : <ChevronDown />}
      </button>
      {isOpen ? (
        <div id={listId + "-list"} className="wbc-options" role="listbox" aria-label={LEVEL_LABELS[level]}>
          {visible.map((option, index) => (
            <div
              id={listId + "-" + index}
              key={option.id}
              role="option"
              aria-selected={activeIndex === index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(index)}
            >
              {option.name} · {option.count}
              {option.trail ? <small>{option.trail}</small> : null}
            </div>
          ))}
          {!visible.length ? <small>Нет совпадений</small> : null}
        </div>
      ) : null}
    </div>
  );
}

export function CharacterBrowser({ worldId, userId, items, onSelect }: WorldCharactersProps & { items: Entry[] }) {
  // Закрепы («На сессии») живут в sessionStorage в разрезе пользователя и мира.
  const pinsKey = `wb:pins:${userId}:${worldId}`;
  const [pins, setPins] = useState(() => readPins(pinsKey));
  const [mode, setMode] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [scope, setScope] = useState<Scope>([]);
  const [groupByFaction, setGroupByFaction] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [previewId, setPreviewId] = useState<number>();

  const people = indexPeople(items, worldId);
  const levelOptions = LEVEL_LABELS.map((_, index) => choices(people, scope, index));
  const visiblePeople = people.filter((person) =>
    person.searchText.includes(normalize(searchQuery))
    && (mode === 0 ? fits(person, scope) : mode === 1 || showAll || pins.includes(person.entity.id)));
  const preview = visiblePeople.find((person) => person.entity.id === previewId) ?? visiblePeople[0];

  const groups = new Map<number, { title: string; rows: Person[] }>();
  for (const person of visiblePeople) {
    // Группируем по городу; без города — по месту, затем региону, территории.
    const node = groupByFaction ? person.faction : (person.path[2] ?? person.path[3] ?? person.path[1] ?? person.path[0]);
    const id = node?.id ?? 0;
    const group = groups.get(id) ?? { title: node?.name ?? (groupByFaction ? "Без фракции" : "Без локации"), rows: [] };
    group.rows.push(person);
    groups.set(id, group);
  }

  const togglePin = (entity: Entry) => {
    const next = pins.includes(entity.id) ? pins.filter((id) => id !== entity.id) : [...pins, entity.id];
    setPins(next);
    try {
      sessionStorage.setItem(pinsKey, JSON.stringify(next));
    } catch {
      // Хранилище недоступно (приватный режим) — закрепы живут только в памяти.
    }
  };

  const renderRow = (person: Person, inProfile = false) => {
    const { entity } = person;
    const isPinned = pins.includes(entity.id);
    return (
      <div className="wbc-row" key={entity.id}>
        <button
          type="button"
          aria-current={mode === 1 && !inProfile && preview === person}
          onClick={() => (mode === 1 && !inProfile ? setPreviewId(entity.id) : onSelect(entity.id))}
        >
          {entity.imageKey
            ? <img alt="" loading="lazy" src={boardImageUrl(entity.imageKey)} />
            : <i aria-hidden>{initials(entity.name)}</i>}
          <span>
            <strong>{entity.name}</strong>
            <small>
              {[
                entity.role || entity.race,
                mode !== 0 || groupByFaction ? person.path[2]?.name : person.path[3]?.name,
              ].filter(Boolean).join(" · ")}
            </small>
            {entity.visibility === "master" ? <small>Только мастеру</small> : null}
            {entity.reviewStatus !== "published" ? <small>{entity.reviewStatus}</small> : null}
          </span>
        </button>
        <button
          type="button"
          className="wbc-star"
          aria-label={(isPinned ? "Открепить " : "Закрепить ") + entity.name}
          aria-pressed={isPinned}
          onClick={() => togglePin(entity)}
        >
          <Star fill={isPinned ? "currentColor" : "none"} />
        </button>
      </div>
    );
  };

  const renderProfile = (person: Person) => {
    const { entity } = person;
    return (
      <article key={entity.id}>
        {renderRow(person, true)}
        <small>{person.path.map((node) => node?.name).filter(Boolean).join(" › ")}</small>
        <small>{[person.faction?.name, entity.race, entity.statusText].filter(Boolean).join(" · ")}</small>
        <p>{entity.summary || entity.description}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => onSelect(entity.id)}>Открыть карточку →</Button>
      </article>
    );
  };

  return (
    <section className="wbc" aria-label="Персонажи">
      <nav>
        {MODE_TITLES.map((title, index) => (
          <Button
            key={title}
            type="button"
            variant={mode === index ? "default" : "outline"}
            size="sm"
            aria-pressed={mode === index}
            onClick={() => setMode(index)}
          >
            {index === 2 ? <Star /> : index === 1 ? <Search /> : <MapPin />}
            {title}
          </Button>
        ))}
      </nav>
      <div className="wbc-tools">
        <div className="wiki-search-wrap"><Search /><Input type="search" aria-label="Поиск персонажей" placeholder="Имя, занятие, фракция, локация…" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} /></div>
        <small role="status">{visiblePeople.length} из {people.length}</small>
        {searchQuery || (mode === 0 && scope.length > 0) ? (
          <Button type="button" variant="outline" size="sm" onClick={() => { setSearchQuery(""); if (mode === 0) setScope([]); }}>Сбросить</Button>
        ) : null}
      </div>
      {mode === 0 ? (
        <>
          <div className="wbc-filters">
            {LEVEL_LABELS.map((label, index) => (
              <LocationPicker
                key={label}
                options={levelOptions[index]}
                level={index}
                value={scope[index]}
                onChange={(nextScope) => setScope(nextScope ?? scope.slice(0, index))}
              />
            ))}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setGroupByFaction(!groupByFaction)}>
            {groupByFaction ? <><MapPin /> По локациям</> : <><Shield /> По фракциям</>}
          </Button>
        </>
      ) : null}
      {mode === 2 ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Только закреплённые" : "Все персонажи"}
        </Button>
      ) : null}
      {!visiblePeople.length ? (
        <p className="wiki-empty">
          {mode === 2 && !showAll && !searchQuery
            ? "Нажмите «Все персонажи» и отметьте нужные имена звездой."
            : "Нет совпадений"}
        </p>
      ) : mode === 0 ? (
        [...groups]
          .sort((a, b) => a[1].title.localeCompare(b[1].title, "ru"))
          .map(([id, group], index) => (
            <details
              key={`${groupByFaction}:${id}:${scope.join("-")}:${Boolean(searchQuery)}`}
              open={Boolean(searchQuery) || scope.length > 0 || index === 0}
            >
              <summary>{group.title} · {group.rows.length}</summary>
              <div className="wbc-grid">{group.rows.map((person) => renderRow(person))}</div>
            </details>
          ))
      ) : mode === 1 ? (
        <div className="wbc-split">
          <div>{visiblePeople.map((person) => renderRow(person))}</div>
          {preview ? renderProfile(preview) : null}
        </div>
      ) : (
        <div className="wbc-grid">{visiblePeople.map(renderProfile)}</div>
      )}
    </section>
  );
}

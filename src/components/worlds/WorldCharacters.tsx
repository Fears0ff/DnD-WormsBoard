import { useId, useState, type CSSProperties } from "react";
import { ChevronDown, MapPin, Search, Star, X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { boardImageUrl } from "@/lib/media";
import type { WorldCharacterGroupDto, WorldEntityDto } from "@contracts/worlds";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDebouncedValue, useWorldEntities, type WorldEntityFilter, type WorldEntityPage } from "./worldQueries";
import { geoBreadcrumb, geoChainAfterSelect } from "@/lib/geoChain";

const PAGE_LIMIT = 50;

const LOCATION_TYPES = ["territory", "region", "city", "place"] as const;
const LEVEL_LABELS = ["Территория", "Регион", "Город", "Место"];
const LEVEL_PLACEHOLDERS = ["Все территории", "Все регионы", "Все города", "Все места"];
const MODE_TITLES = ["По локациям", "Справочник", "На сессии"];
const MODE_HINTS = [
  "Можно сразу искать по названию места.",
  "Выберите имя для просмотра досье.",
  "Закрепите тех, кто нужен в текущей сцене.",
];
/** Цвета аватаров-инициалов по городам (цикл по палитре). */
const AVATAR_COLORS = ["#b4c6ff", "#8cdacb", "#e9bb86", "#d4afff"];

interface WorldCharactersProps {
  worldId: number;
  userId: number;
  onSelect: (id: number) => void;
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

/** Пункт выпадающего списка фильтра: вариант локации либо сброс уровня. */
type PickerItem = { id: number; name: string } | "reset";

/**
 * Комбобокс одного уровня географии: при пустом вводе — «полочный» список
 * options, отфильтрованный родителем; при вводе — сквозной поиск по
 * searchOptions (весь уровень мира, подписи с путём предков).
 */
function LocationPicker({ options, searchOptions, level, value, onChange }: {
  options: { id: number; name: string }[];
  searchOptions: { id: number; name: string; label: string }[];
  level: number;
  value?: number;
  onChange: (id?: number) => void;
}) {
  const listId = useId();
  const [term, setTerm] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  // Выбранное значение может прийти из сквозного поиска — ищем в обоих списках;
  // в поле показываем чистое имя, путь предков виден только в выпадающем списке.
  const current = options.find((option) => option.id === value)
    ?? searchOptions.find((option) => option.id === value);
  const source = term ? searchOptions : options;
  const needle = (term ?? "").toLowerCase();
  const matches = source.filter((option) => option.name.toLowerCase().includes(needle)
    || ("label" in option && typeof option.label === "string" && option.label.toLowerCase().includes(needle)));
  // При пустом вводе первым пунктом идёт сброс уровня («Все территории» и т.п.).
  const items: PickerItem[] = term === "" ? ["reset", ...matches] : matches;
  const isOpen = term !== null;

  const pick = (index: number) => {
    const item = items[index];
    if (!item) return;
    onChange(item === "reset" ? undefined : item.id);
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
        aria-activedescendant={isOpen && items[activeIndex] ? listId + "-" + activeIndex : undefined}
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
          if (["ArrowDown", "ArrowUp"].includes(event.key) && items.length) {
            event.preventDefault();
            const next = !isOpen
              ? 0
              : (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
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
          {items.map((item, index) => item === "reset" ? (
            <div
              id={listId + "-" + index}
              key="reset"
              role="option"
              aria-selected={activeIndex === index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(index)}
            >
              {LEVEL_PLACEHOLDERS[level]}
            </div>
          ) : (
            <div
              id={listId + "-" + index}
              key={item.id}
              role="option"
              aria-selected={activeIndex === index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(index)}
            >
              {"label" in item && typeof item.label === "string" ? item.label : item.name}
            </div>
          ))}
          {!items.length ? <small>Нет совпадений</small> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Постраничный список персонажей с серверным фильтром и кнопкой «Показать ещё». */
function CharacterList({ worldId, filter, children }: {
  worldId: number;
  filter: WorldEntityFilter;
  children: (page: WorldEntityPage) => React.ReactNode;
}) {
  const page = useWorldEntities(worldId, { types: ["character"], sort: "name", ...filter }, PAGE_LIMIT);
  return <>
    {children(page)}
    {page.hasMore ? (
      <Button type="button" variant="outline" size="sm" disabled={page.isFetching} onClick={page.loadMore}>
        Показать ещё ({page.total - page.items.length})
      </Button>
    ) : null}
  </>;
}

/** Тело раскрытой группы каталога: страница персонажей этой группы. */
function GroupBody({ worldId, group, search, renderRow }: {
  worldId: number;
  group: WorldCharacterGroupDto;
  search?: string;
  renderRow: (entity: WorldEntityDto) => React.ReactNode;
}) {
  const filter: WorldEntityFilter = group.kind === "faction"
    ? { characterFactionId: group.id === 0 ? null : group.id }
    : { parentId: group.id === 0 ? null : group.id };
  return (
    <CharacterList worldId={worldId} filter={{ ...filter, ...(search ? { search } : {}) }}>
      {(page) => <div className="wbc-grid">{page.items.map(renderRow)}</div>}
    </CharacterList>
  );
}

/**
 * Справочник персонажей мира. Все фильтры, поиск, группы и счётчики —
 * серверные (listEntities/characterGroups, LIMIT/OFFSET); полный снимок
 * мира больше не загружается. Закрепы («На сессии») живут в sessionStorage
 * в разрезе пользователя и мира.
 */
export function WorldCharacters({ worldId, userId, onSelect }: WorldCharactersProps) {
  const pinsKey = `wb:pins:${userId}:${worldId}`;
  const [pins, setPins] = useState(() => readPins(pinsKey));
  const [mode, setMode] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const search = useDebouncedValue(searchQuery.trim());
  // Выбранная цепочка географии: индекс — уровень (территория…место).
  const [scope, setScope] = useState<number[]>([]);
  const [groupByFaction, setGroupByFaction] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [cityId, setCityId] = useState<number | null>(null);
  const [previewId, setPreviewId] = useState<number>();
  // Раскрытые вручную группы (по умолчанию — первая), пока нет поиска.
  const [openGroups, setOpenGroups] = useState<ReadonlySet<number>>(new Set());

  // Минимальные ссылки для каскада географии, городов и имён фракций.
  const optionsQuery = trpc.worlds.listOptions.useQuery(
    { worldId, types: [...LOCATION_TYPES, "faction"] },
    { retry: 1 },
  );
  const options = optionsQuery.data ?? [];
  const optionsById = new Map(options.map((item) => [item.id, item]));
  const parentName = (entity: WorldEntityDto) =>
    entity.parentId !== null ? optionsById.get(entity.parentId)?.name : undefined;
  const factionName = (entity: WorldEntityDto) =>
    entity.factionId !== null ? optionsById.get(entity.factionId)?.name : undefined;

  const levelOptions = LEVEL_LABELS.map((_, level) =>
    options.filter((item) =>
      item.type === LOCATION_TYPES[level] && (level === 0 || item.parentId === scope[level - 1])
    ));
  // Сквозной поиск уровня: все записи мира этого уровня, label — путь
  // предков («Город · Регион · Территория»), name — чистое имя для поля.
  const levelSearchOptions = LEVEL_LABELS.map((_, level) =>
    options
      .filter((item) => item.type === LOCATION_TYPES[level])
      .map((item) => ({ id: item.id, name: item.name, label: geoBreadcrumb(options, item.id) })));
  const cityOptions = options
    .filter((item) => item.type === "city")
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const cityColors = new Map(cityOptions.map((item, index) => [item.id, AVATAR_COLORS[index % AVATAR_COLORS.length]]));
  const avatarColor = (entity: WorldEntityDto) => cityColors.get(entity.parentId ?? -1);

  const deepestScope = scope.length ? scope[scope.length - 1] : undefined;
  // Списочный фильтр активного режима (группы собираются отдельно).
  const listFilter: WorldEntityFilter = {
    ...(search ? { search } : {}),
    ...(mode === 0 && deepestScope !== undefined ? { characterLocationId: deepestScope } : {}),
    ...(mode === 1 && cityId !== null ? { characterLocationId: cityId } : {}),
  };
  const grouped = mode === 0 && deepestScope === undefined;
  const groupsQuery = trpc.worlds.characterGroups.useQuery(
    { worldId, groupBy: groupByFaction ? "faction" : "location", ...(search ? { search } : {}) },
    { enabled: grouped, retry: 1 },
  );
  const groups = groupsQuery.data ?? [];

  const togglePin = (entity: WorldEntityDto) => {
    const next = pins.includes(entity.id) ? pins.filter((id) => id !== entity.id) : [...pins, entity.id];
    setPins(next);
    try {
      sessionStorage.setItem(pinsKey, JSON.stringify(next));
    } catch {
      // Хранилище недоступно (приватный режим) — закрепы живут только в памяти.
    }
  };

  const renderAvatar = (entity: WorldEntityDto) => {
    if (entity.imageKey) return <img alt="" loading="lazy" src={boardImageUrl(entity.imageKey)} />;
    const color = avatarColor(entity);
    return <i aria-hidden style={color ? ({ "--ink": color } as CSSProperties) : undefined}>{initials(entity.name)}</i>;
  };

  const renderStar = (entity: WorldEntityDto) => {
    const isPinned = pins.includes(entity.id);
    return (
      <button
        type="button"
        className="wbc-star"
        aria-label={(isPinned ? "Открепить " : "Закрепить ") + entity.name}
        aria-pressed={isPinned}
        onClick={() => togglePin(entity)}
      >
        <Star fill={isPinned ? "currentColor" : "none"} />
      </button>
    );
  };

  const renderRow = (entity: WorldEntityDto) => {
    const isPinned = pins.includes(entity.id);
    const subtitle = [entity.role || entity.race, parentName(entity)].filter(Boolean).join(" · ");
    return (
      <div key={entity.id} className="wbc-row">
        <button
          type="button"
          className="wbc-row-main"
          aria-current={mode === 1 && previewId === entity.id}
          onClick={() => (mode === 1 ? setPreviewId(entity.id) : onSelect(entity.id))}
        >
          {renderAvatar(entity)}
          <span>
            <strong>{entity.name}{isPinned ? <Star className="wbc-pin" fill="currentColor" /> : null}</strong>
            <small>{subtitle}</small>
            {entity.visibility === "master" ? <small>Только мастеру</small> : null}
            {entity.reviewStatus !== "published" ? <small>{entity.reviewStatus}</small> : null}
          </span>
        </button>
        {renderStar(entity)}
      </div>
    );
  };

  /** Досье персонажа в режиме «Справочник». */
  const renderCard = (entity: WorldEntityDto) => (
    <article className="wbc-card" key={entity.id}>
      {renderAvatar(entity)}
      <h2>{entity.name}</h2>
      <small>{[entity.role || entity.race, parentName(entity)].filter(Boolean).join(" · ")}</small>
      <p>{entity.summary || entity.description}</p>
      <div className="wbc-card-head">
        {factionName(entity) ? <span className="wbc-tag">{factionName(entity)}</span> : null}
        {renderStar(entity)}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => onSelect(entity.id)}>Открыть карточку →</Button>
    </article>
  );

  /** Плитка режима «На сессии»: вся кликабельна, звезда в углу. */
  const renderTile = (entity: WorldEntityDto) => (
    <div className="wbc-tile" key={entity.id}>
      <button type="button" onClick={() => onSelect(entity.id)}>
        {renderAvatar(entity)}
        <b>{entity.name}</b>
        <small>{[parentName(entity), entity.role || entity.race].filter(Boolean).join(" · ")}</small>
        <span className="wbc-tile-desc">{entity.summary || entity.description}</span>
      </button>
      {renderStar(entity)}
    </div>
  );

  const extraLabel = mode === 0
    ? (groupByFaction ? "По локациям" : "По фракциям")
    : mode === 1
      ? "Сбросить фильтры"
      : (showAll ? "Только избранные" : "Все персонажи");
  const handleExtra = () => {
    if (mode === 0) setGroupByFaction(!groupByFaction);
    else if (mode === 1) { setSearchQuery(""); setCityId(null); }
    else setShowAll(!showAll);
  };

  return (
    <section className="wbc" aria-label="Персонажи">
      <nav>
        {MODE_TITLES.map((title, index) => (
          <Button
            key={title}
            type="button"
            variant={mode === index ? "outline" : "ghost"}
            size="sm"
            aria-pressed={mode === index}
            onClick={() => { setMode(index); setShowAll(false); }}
          >
            {index === 2 ? <Star /> : index === 1 ? <Search /> : <MapPin />}
            {title}
          </Button>
        ))}
      </nav>
      <div className="wbc-tools">
        <div className="wiki-search-wrap"><Search /><Input type="search" aria-label="Поиск персонажей" placeholder="Имя, занятие или деталь истории" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} /></div>
        {mode !== 0 ? (
          <Select value={cityId === null ? "all" : String(cityId)} onValueChange={(value) => setCityId(value === "all" ? null : Number(value))}>
            <SelectTrigger className="wbc-city" aria-label="Город"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все города</SelectItem>
              {cityOptions.map((item) => <SelectItem key={item.id} value={String(item.id)}>{item.name}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : null}
        {mode === 0 && scope.length > 0 ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setScope([])}>Сбросить локацию</Button>
        ) : null}
      </div>
      {mode === 0 ? (
        <div className="wbc-filters">
          {LEVEL_LABELS.map((label, index) => (
            <LocationPicker
              key={label}
              options={levelOptions[index]}
              searchOptions={levelSearchOptions[index]}
              level={index}
              value={scope[index]}
              onChange={(id) => setScope((prev) => {
                if (id === undefined) return prev.slice(0, index);
                // Выбор из сквозного поиска: предки подтягиваются в цепочку.
                const chain = geoChainAfterSelect(options, index, id);
                const next: number[] = [];
                chain.slice(0, index + 1).forEach((selectedId, levelIndex) => {
                  if (selectedId !== null) next[levelIndex] = selectedId;
                });
                return next;
              })}
            />
          ))}
        </div>
      ) : null}
      <div className="wbc-head">
        <span>{MODE_HINTS[mode]}</span>
        <Button type="button" variant="ghost" size="sm" onClick={handleExtra}>{extraLabel}</Button>
      </div>
      {grouped ? (
        groupsQuery.isLoading ? <p className="wiki-empty">Загружаем группы…</p> :
        !groups.length ? <p className="wiki-empty">Персонажей пока нет.</p> :
        groups.map((group, index) => (
          <details
            key={`${groupByFaction}:${group.id}`}
            open={Boolean(search) || openGroups.has(group.id) || (!openGroups.size && index === 0)}
            onToggle={(event) => {
              if (search) return;
              const open = event.currentTarget.open;
              setOpenGroups((prev) => {
                const next = new Set(prev);
                if (open) next.add(group.id);
                else next.delete(group.id);
                return next;
              });
            }}
          >
            <summary>{group.name}<small>{group.count}</small></summary>
            <GroupBody worldId={worldId} group={group} search={search || undefined} renderRow={renderRow} />
          </details>
        ))
      ) : mode === 2 && !showAll && !search ? (
        pins.length ? (
          <CharacterList worldId={worldId} filter={{ ids: pins }}>
            {(page) => (
              <div className="wbc-grid">
                {page.items.map(renderTile)}
                <small role="status" className="wbc-status">{page.items.length} из {page.total}</small>
              </div>
            )}
          </CharacterList>
        ) : <p className="wiki-empty">Нажмите «Все персонажи» и отметьте нужные имена звездой.</p>
      ) : (
        <CharacterList worldId={worldId} filter={listFilter}>
          {(page) => {
            if (!page.isLoading && !page.items.length) {
              return <p className="wiki-empty">Нет совпадений. Попробуйте изменить фильтры.</p>;
            }
            const preview = page.items.find((entity) => entity.id === previewId) ?? page.items[0];
            return (
              <>
                {mode === 1 ? (
                  <div className="wbc-split">
                    <div className="wbc-index">{page.items.map(renderRow)}</div>
                    {preview ? renderCard(preview) : null}
                  </div>
                ) : (
                  <div className="wbc-grid">{page.items.map(mode === 2 ? renderTile : renderRow)}</div>
                )}
                <small role="status" className="wbc-status">{page.items.length} из {page.total}</small>
              </>
            );
          }}
        </CharacterList>
      )}
    </section>
  );
}

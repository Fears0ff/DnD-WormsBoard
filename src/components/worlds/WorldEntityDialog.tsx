import { useRef, useState } from "react";
import { ClipboardPaste, Image as ImageIcon, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { trpcErrorMessage } from "@/lib/api";
import { boardImageUrl, fileToBase64, IMAGE_ACCEPT_ATTR, mediaApi, validatePickedImage } from "@/lib/media";
import type { WorldDto, WorldEntityDto, WorldEntityType, WorldVisibility } from "@contracts/worlds";
import { characterHiddenFields, type CharacterHiddenField } from "@contracts/worldCharacterProfiles";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { invalidateWorlds, WORLD_TYPE_LABELS } from "./WorldsDialog";
import { geoBreadcrumb, geoChainAfterSelect, LOCATION_CHAIN, restoreGeoChain } from "@/lib/geoChain";

const locations = new Set<WorldEntityType>(["territory", "region", "city", "place"]);
const allowedParents: Partial<Record<WorldEntityType, WorldEntityType[]>> = {
  region: ["territory"], city: ["region"], place: ["city", "region"], character: ["city", "place"], event: ["city", "place"],
};

/** Глубина каскада географии для типа записи: 0 — выбора локации нет. */
function chainDepth(type: WorldEntityType): number {
  if (type === "region") return 1;
  if (type === "city") return 2;
  if (type === "place") return 3;
  if (type === "character" || type === "event") return 4;
  return 0;
}

/** Подписи скрываемых полей карточки в мастерском блоке. */
const HIDDEN_FIELD_LABELS: Record<CharacterHiddenField, string> = {
  aliases: "Другие имена",
  race: "Раса",
  gender: "Пол",
  age: "Возраст",
  statusText: "Статус",
  role: "Роль",
  summary: "Краткое описание",
  imageKey: "Портрет",
  parentId: "Локация",
  appearance: "Внешность",
  personality: "Характер",
  description: "Описание",
};

// Строки редакторов связей; цель null — строка ещё не заполнена и на сохранении отбрасывается.
interface LocationLinkRow { locationId: number | null; note: string; visibility: WorldVisibility }
interface FactionLinkRow { factionId: number | null; role: string; former: boolean; visibility: WorldVisibility }
interface EventLinkRow { eventId: number | null; note: string; visibility: WorldVisibility }
interface RelationshipLinkRow { characterId: number | null; label: string; reverseLabel: string; visibility: WorldVisibility }

export function WorldEntityDialog({ world, type: initialType, entity, isMaster, onClose, onSaved }: {
  world: WorldDto; type: WorldEntityType; entity?: WorldEntityDto; isMaster: boolean;
  onClose: () => void; onSaved: (id: number) => void;
}) {
  const [type, setType] = useState<WorldEntityType>(initialType);
  const [name, setName] = useState(entity?.name ?? "");
  const [summary, setSummary] = useState(entity?.summary ?? "");
  const [description, setDescription] = useState(entity?.description ?? "");
  // Каскад географии: [территория, регион, город, место]. parentId записи —
  // самый глубокий выбранный уровень (для персонажа/события — город/место).
  const [chain, setChain] = useState<(number | null)[]>([null, null, null, null]);
  const [factionId, setFactionId] = useState<number | null>(entity?.factionId ?? null);
  const [race, setRace] = useState(entity?.race ?? "");
  const [role, setRole] = useState(entity?.role ?? "");
  const [statusText, setStatusText] = useState(entity?.statusText ?? "");
  const [day, setDay] = useState(entity?.day ?? "");
  const [month, setMonth] = useState(entity?.month ?? "");
  const [year, setYear] = useState(entity?.year ?? "");
  const [era, setEra] = useState<"before" | "after">(entity?.era ?? "after");
  const [imageKey, setImageKey] = useState<string | null>(entity?.imageKey ?? null);
  const [mapKeys, setMapKeys] = useState<string[]>(entity?.mapKeys ?? []);
  const [characterIds, setCharacterIds] = useState<number[]>(entity?.characterIds ?? []);
  const [visibility, setVisibility] = useState<"all" | "master">(entity?.visibility ?? "all");
  // Профиль карточки персонажа (только мастер): текстовые поля, скрытые поля и связи.
  const [aliases, setAliases] = useState("");
  const [gender, setGender] = useState("");
  const [age, setAge] = useState("");
  const [appearance, setAppearance] = useState("");
  const [personality, setPersonality] = useState("");
  const [masterNotes, setMasterNotes] = useState("");
  const [hiddenFields, setHiddenFields] = useState<CharacterHiddenField[]>([]);
  const [locationRows, setLocationRows] = useState<LocationLinkRow[]>([]);
  const [factionRows, setFactionRows] = useState<FactionLinkRow[]>([]);
  const [eventRows, setEventRows] = useState<EventLinkRow[]>([]);
  const [relationshipRows, setRelationshipRows] = useState<RelationshipLinkRow[]>([]);
  const create = trpc.worlds.createEntity.useMutation();
  const update = trpc.worlds.updateEntity.useMutation();
  // Варианты для селекторов грузятся с сервера (видимые пользователю записи).
  const optionsQuery = trpc.worlds.listOptions.useQuery(
    { worldId: world.id, types: ["territory", "region", "city", "place", "faction", "character", "event"] },
    { retry: 1 },
  );
  // При редактировании персонажа профиль догружается отдельно (мастеру — полный).
  const profileQuery = trpc.worlds.getEntity.useQuery(
    { id: entity?.id ?? 0 },
    { enabled: Boolean(entity && entity.type === "character" && isMaster), retry: 1 },
  );
  const entities = optionsQuery.data ?? [];
  const parentRequired = ["region", "city", "place"].includes(type);
  const factions = entities.filter((item) => item.type === "faction" && item.id !== entity?.id);
  const factionOptions: ComboboxOption[] = [
    { value: "none", label: "Без фракции" },
    ...factions.map((item) => ({ value: String(item.id), label: item.name })),
  ];

  // Каскад географии: поиск сквозной по всему уровню (без фильтра родителем),
  // при выборе найденного элемента предки подтягиваются автоматически.
  const depth = chainDepth(type);
  const activeChain = chain.slice(0, depth);
  // При редактировании разворачиваем parentId записи в каскад, когда
  // догрузились варианты (условный сброс при render — паттерн React).
  const [chainEntityId, setChainEntityId] = useState<number | undefined>(undefined);
  if (entity && optionsQuery.data && chainEntityId !== entity.id) {
    setChainEntityId(entity.id);
    setChain(restoreGeoChain(optionsQuery.data, entity.parentId));
  }
  const parentId = type === "character" || type === "event"
    ? activeChain[3] ?? activeChain[2] ?? null
    : depth > 0 ? activeChain[depth - 1] : null;
  // Подписи вариантов с путём предков («Город · Регион · Территория»):
  // отличает одноимённые локации и даёт поиску находить вложенные записи
  // по имени родителя. Мемоизацию делает React Compiler, ручной useMemo
  // здесь ломает его проверку preserve-manual-memoization.
  const geoLabels = new Map(entities.map((item) => [item.id, geoBreadcrumb(entities, item.id)]));
  const selectLevel = (level: number, value: string) => {
    if (value === "none") {
      // Снятие выбора очищает уровень и все нижележащие, предки остаются.
      setChain((prev) => {
        const next = prev.slice();
        for (let i = level; i < next.length; i += 1) next[i] = null;
        return next;
      });
      return;
    }
    // Выбор элемента: предки подтягиваются автоматически, нижние уровни сброшены.
    setChain(geoChainAfterSelect(entities, level, Number(value)));
  };
  // Пункт снятия выбора; на обязательном последнем уровне его нет.
  const noneOption = (level: number): ComboboxOption[] => {
    const required = level === depth - 1 && parentRequired;
    return required ? [] : [{ value: "none", label: level === 0 && !parentRequired ? "Без локации" : "Не выбрано" }];
  };
  // Результаты сквозного поиска: все записи уровня с путём предков.
  const levelOptions = (level: number): ComboboxOption[] => [
    ...noneOption(level),
    ...entities
      .filter((item) => item.type === LOCATION_CHAIN[level] && item.id !== entity?.id)
      .map((item) => ({ value: String(item.id), label: geoLabels.get(item.id) ?? item.name })),
  ];
  // «Полочный» список при пустом вводе — старое поведение каскада: уровень
  // фильтруется выбранным родителем, до выбора родителя список пуст.
  const levelIdleOptions = (level: number): ComboboxOption[] => {
    const blocked = level > 0 && activeChain[level - 1] === null;
    return [
      ...noneOption(level),
      ...(blocked ? [] : entities
        .filter((item) => item.type === LOCATION_CHAIN[level] && item.id !== entity?.id
          && (level === 0 || item.parentId === activeChain[level - 1]))
        .map((item) => ({ value: String(item.id), label: item.name }))),
    ];
  };
  const characters = entities.filter((item) => item.type === "character" && item.id !== entity?.id);
  // Как только профиль догрузился, раскладываем его по состояниям редактора
  // (условный сброс при render — тот же паттерн, что у каскада географии).
  const [profileEntityId, setProfileEntityId] = useState<number | undefined>(undefined);
  const profile = profileQuery.data?.characterProfile;
  if (entity && profile && profileEntityId !== entity.id) {
    setProfileEntityId(entity.id);
    setAliases(profile.aliases);
    setGender(profile.gender);
    setAge(profile.age);
    setAppearance(profile.appearance);
    setPersonality(profile.personality);
    setMasterNotes(profile.masterNotes ?? "");
    setHiddenFields(profile.hiddenFields);
    setLocationRows(profile.locations.map((link) => ({ locationId: link.id, note: link.note, visibility: link.visibility })));
    setFactionRows(profile.factions.map((link) => ({ factionId: link.id, role: link.role, former: link.former, visibility: link.visibility })));
    setEventRows(profile.events.map((link) => ({ eventId: link.id, note: link.note, visibility: link.visibility })));
    setRelationshipRows(profile.relationships.map((link) => ({
      characterId: link.id, label: link.label, reverseLabel: link.reverseLabel, visibility: link.visibility,
    })));
  }
  // Варианты строк связей: без дублей внутри списка и без самоссылки.
  // Локации — с путём предков, чтобы различать одноимённые («Таверна» в трёх городах).
  const locationOptions = entities.filter((item) => locations.has(item.type) && item.id !== entity?.id)
    .map((item) => ({ value: String(item.id), label: geoLabels.get(item.id) ?? item.name }));
  const allFactionOptions = factions.map((item) => ({ value: String(item.id), label: item.name }));
  const eventOptions = entities.filter((item) => item.type === "event")
    .map((item) => ({ value: String(item.id), label: item.name }));
  // Персонажи — с локацией в подписи, чтобы различать одноимённых
  // (справочный DTO отдаёт только имя и родителя, роли здесь нет).
  const byId = new Map(entities.map((item) => [item.id, item]));
  const characterOptions = characters.map((item) => {
    const parentName = item.parentId !== null ? byId.get(item.parentId)?.name : undefined;
    return { value: String(item.id), label: parentName ? `${item.name} · ${parentName}` : item.name };
  });
  const unusedOptions = (options: ComboboxOption[], used: (number | null)[], current: number | null): ComboboxOption[] =>
    options.filter((option) => Number(option.value) === current || !used.includes(Number(option.value)));

  const save = () => {
    // У мастера фракции редактируются списком связей, старое одиночное поле не используется.
    const fields = {
      parentId: allowedParents[type] ? parentId : null,
      factionId: type === "character" && !isMaster ? factionId : null,
      name, summary, description, race: type === "character" ? race : "", role: type === "character" ? role : "",
      statusText: type === "character" ? statusText : "", day: type === "event" ? day : "",
      month: type === "event" ? month : "", year: type === "event" ? year : "", era,
      imageKey, mapKeys: locations.has(type) ? mapKeys : [], characterIds: type === "event" ? characterIds : [], visibility,
    };
    // Незаполненные строки связей (без цели) отбрасываются.
    const characterProfile = type === "character" && isMaster ? {
      aliases, gender, age, appearance, personality, masterNotes, hiddenFields,
      locations: locationRows.flatMap((row) => row.locationId === null ? [] : [{ locationId: row.locationId, note: row.note, visibility: row.visibility }]),
      factions: factionRows.flatMap((row) => row.factionId === null ? [] : [{ factionId: row.factionId, role: row.role, former: row.former, visibility: row.visibility }]),
      events: eventRows.flatMap((row) => row.eventId === null ? [] : [{ eventId: row.eventId, note: row.note, visibility: row.visibility }]),
      relationships: relationshipRows.flatMap((row) => row.characterId === null ? [] : [{ characterId: row.characterId, label: row.label, reverseLabel: row.reverseLabel, visibility: row.visibility }]),
    } : undefined;
    const options = {
      onSuccess: (saved: WorldEntityDto) => {
        invalidateWorlds();
        toast.success(saved.reviewStatus === "published" ? "Запись сохранена" : "Черновик сохранён");
        onSaved(saved.id);
      },
      onError: (error: unknown) => toast.error(trpcErrorMessage(error, "Не удалось сохранить запись")),
    };
    if (entity) update.mutate({ id: entity.id, expectedVersion: entity.version, ...fields, ...(characterProfile ? { characterProfile } : {}) }, options);
    else create.mutate({ worldId: world.id, type, ...fields, ...(characterProfile ? { characterProfile } : {}) }, options);
  };
  const pending = create.isPending || update.isPending;

  return <Dialog open onOpenChange={(open) => !open && onClose()}><DialogContent className="flex max-h-[90dvh] max-w-[calc(100vw-1rem)] flex-col sm:max-w-3xl">
    <DialogHeader><DialogTitle className="text-sm">{entity ? `Изменить: ${entity.name}` : "Новая запись"}</DialogTitle><DialogDescription className="text-xs">{entity ? "Изменения общей записи сохранятся отдельным черновиком до ревью." : "Запись сохранится как личный черновик, видимый вам и мастеру."}</DialogDescription></DialogHeader>
    {/* Обычный div с overflow вместо ScrollArea: в диалоге с max-h (без фиксированной высоты) Radix-вьюпорт не всегда получает ограниченную высоту и прокрутка пропадает. */}
    <div className="min-h-0 flex-1 overflow-y-auto pr-3"><div className="space-y-4 pb-2">
      {!entity ? <Field label="Тип записи"><Select value={type} onValueChange={(value) => { setType(value as WorldEntityType); setChain([null, null, null, null]); }}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(WORLD_TYPE_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select></Field> : null}
      <Field label="Название"><Input autoFocus value={name} maxLength={160} onChange={(e) => setName(e.target.value)} /></Field>
      {depth > 0 ? <Field label={type === "character" || type === "event" ? "География (город или место)" : "Родительская локация"}><div className="grid gap-3 sm:grid-cols-2">{LOCATION_CHAIN.slice(0, depth).map((levelType, level) => <div key={levelType} className="space-y-1"><Label className="text-[11px] text-muted-foreground">{WORLD_TYPE_LABELS[levelType]}</Label><Combobox value={activeChain[level] !== null ? String(activeChain[level]) : "none"} onChange={(value) => selectLevel(level, value)} options={levelOptions(level)} idleOptions={levelIdleOptions(level)} placeholder={WORLD_TYPE_LABELS[levelType]} searchPlaceholder={`Поиск: ${WORLD_TYPE_LABELS[levelType].toLowerCase()}…`} /></div>)}</div></Field> : null}
      <Field label="Краткое описание"><Input value={summary} maxLength={500} placeholder="Пара строк на карточку-превью" onChange={(e) => setSummary(e.target.value)} /></Field>
      <Field label="Описание"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-28" maxLength={300_000} /></Field>
      {type === "character" ? <>
        <div className="grid gap-3 sm:grid-cols-3"><Field label="Раса"><Input value={race} onChange={(e) => setRace(e.target.value)} /></Field><Field label="Роль"><Input value={role} onChange={(e) => setRole(e.target.value)} /></Field><Field label="Статус"><Input value={statusText} onChange={(e) => setStatusText(e.target.value)} /></Field></div>
        {isMaster ? <>
          <div className="grid gap-3 sm:grid-cols-3"><Field label="Другие имена"><Input value={aliases} maxLength={500} placeholder="Прозвища через запятую" onChange={(e) => setAliases(e.target.value)} /></Field><Field label="Пол"><Input value={gender} maxLength={500} onChange={(e) => setGender(e.target.value)} /></Field><Field label="Возраст"><Input value={age} maxLength={500} placeholder="Около 40 лет" onChange={(e) => setAge(e.target.value)} /></Field></div>
          <Field label="Другие локации"><LinkList addLabel="Добавить локацию" onAdd={() => setLocationRows((rows) => [...rows, { locationId: null, note: "", visibility: "all" }])}>
            {locationRows.map((row, index) => <LinkRow key={index} onRemove={() => setLocationRows((rows) => rows.filter((_, i) => i !== index))}>
              <div className="min-w-40 flex-1"><Combobox value={row.locationId !== null ? String(row.locationId) : ""} onChange={(value) => setLocationRows((rows) => rows.map((item, i) => i === index ? { ...item, locationId: Number(value) } : item))} options={unusedOptions(locationOptions, locationRows.map((item) => item.locationId), row.locationId)} placeholder="Локация" searchPlaceholder="Поиск локации…" /></div>
              <Input className="min-w-32 flex-1" value={row.note} maxLength={500} placeholder="Пояснение" onChange={(e) => setLocationRows((rows) => rows.map((item, i) => i === index ? { ...item, note: e.target.value } : item))} />
              <MasterOnly checked={row.visibility === "master"} onChange={(checked) => setLocationRows((rows) => rows.map((item, i) => i === index ? { ...item, visibility: checked ? "master" : "all" } : item))} />
            </LinkRow>)}
          </LinkList></Field>
          <Field label="Фракции"><LinkList addLabel="Добавить фракцию" onAdd={() => setFactionRows((rows) => [...rows, { factionId: null, role: "", former: false, visibility: "all" }])}>
            {factionRows.map((row, index) => <LinkRow key={index} onRemove={() => setFactionRows((rows) => rows.filter((_, i) => i !== index))}>
              <div className="min-w-40 flex-1"><Combobox value={row.factionId !== null ? String(row.factionId) : ""} onChange={(value) => setFactionRows((rows) => rows.map((item, i) => i === index ? { ...item, factionId: Number(value) } : item))} options={unusedOptions(allFactionOptions, factionRows.map((item) => item.factionId), row.factionId)} placeholder="Фракция" searchPlaceholder="Поиск фракции…" /></div>
              <Input className="min-w-32 flex-1" value={row.role} maxLength={500} placeholder="Роль во фракции" onChange={(e) => setFactionRows((rows) => rows.map((item, i) => i === index ? { ...item, role: e.target.value } : item))} />
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground"><Checkbox checked={row.former} onCheckedChange={(checked) => setFactionRows((rows) => rows.map((item, i) => i === index ? { ...item, former: checked === true } : item))} />Бывшая</label>
              <MasterOnly checked={row.visibility === "master"} onChange={(checked) => setFactionRows((rows) => rows.map((item, i) => i === index ? { ...item, visibility: checked ? "master" : "all" } : item))} />
            </LinkRow>)}
          </LinkList></Field>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Внешность"><Textarea value={appearance} className="min-h-20" maxLength={300_000} onChange={(e) => setAppearance(e.target.value)} /></Field><Field label="Характер"><Textarea value={personality} className="min-h-20" maxLength={300_000} onChange={(e) => setPersonality(e.target.value)} /></Field></div>
          <Field label="События"><LinkList addLabel="Добавить событие" onAdd={() => setEventRows((rows) => [...rows, { eventId: null, note: "", visibility: "all" }])}>
            {eventRows.map((row, index) => <LinkRow key={index} onRemove={() => setEventRows((rows) => rows.filter((_, i) => i !== index))}>
              <div className="min-w-40 flex-1"><Combobox value={row.eventId !== null ? String(row.eventId) : ""} onChange={(value) => setEventRows((rows) => rows.map((item, i) => i === index ? { ...item, eventId: Number(value) } : item))} options={unusedOptions(eventOptions, eventRows.map((item) => item.eventId), row.eventId)} placeholder="Событие" searchPlaceholder="Поиск события…" /></div>
              <Input className="min-w-32 flex-1" value={row.note} maxLength={500} placeholder="Участие персонажа" onChange={(e) => setEventRows((rows) => rows.map((item, i) => i === index ? { ...item, note: e.target.value } : item))} />
              <MasterOnly checked={row.visibility === "master"} onChange={(checked) => setEventRows((rows) => rows.map((item, i) => i === index ? { ...item, visibility: checked ? "master" : "all" } : item))} />
            </LinkRow>)}
          </LinkList></Field>
          <Field label="Связанные персонажи"><LinkList addLabel="Добавить связь" onAdd={() => setRelationshipRows((rows) => [...rows, { characterId: null, label: "", reverseLabel: "", visibility: "all" }])}>
            {relationshipRows.map((row, index) => <LinkRow key={index} onRemove={() => setRelationshipRows((rows) => rows.filter((_, i) => i !== index))}>
              <div className="min-w-40 flex-1"><Combobox value={row.characterId !== null ? String(row.characterId) : ""} onChange={(value) => setRelationshipRows((rows) => rows.map((item, i) => i === index ? { ...item, characterId: Number(value) } : item))} options={unusedOptions(characterOptions, relationshipRows.map((item) => item.characterId), row.characterId)} placeholder="Персонаж" searchPlaceholder="Поиск персонажа…" /></div>
              <Input className="min-w-32 flex-1" value={row.label} maxLength={500} placeholder="Связь: друг, наставник…" onChange={(e) => setRelationshipRows((rows) => rows.map((item, i) => i === index ? { ...item, label: e.target.value } : item))} />
              <Input className="min-w-32 flex-1" value={row.reverseLabel} maxLength={500} placeholder="Обратная связь" onChange={(e) => setRelationshipRows((rows) => rows.map((item, i) => i === index ? { ...item, reverseLabel: e.target.value } : item))} />
              <MasterOnly checked={row.visibility === "master"} onChange={(checked) => setRelationshipRows((rows) => rows.map((item, i) => i === index ? { ...item, visibility: checked ? "master" : "all" } : item))} />
            </LinkRow>)}
          </LinkList></Field>
          <div className="space-y-2 rounded-md border p-3">
            <Label className="text-xs">Мастерский блок</Label>
            <Field label="Заметки мастера"><Textarea value={masterNotes} className="min-h-20" maxLength={300_000} onChange={(e) => setMasterNotes(e.target.value)} /></Field>
            <div className="grid gap-1 pt-1 sm:grid-cols-3">{characterHiddenFields.map((field) => <label key={field} className="flex min-h-7 cursor-pointer items-center gap-2 text-xs"><Checkbox checked={hiddenFields.includes(field)} onCheckedChange={(checked) => setHiddenFields((fields) => checked === true ? [...fields, field] : fields.filter((item) => item !== field))} />{HIDDEN_FIELD_LABELS[field]}</label>)}</div>
            <p className="text-[10px] text-muted-foreground">Заметки и отмеченные поля видны только мастеру.</p>
          </div>
        </> : <Field label="Фракция"><Combobox value={factionId ? String(factionId) : "none"} onChange={(value) => setFactionId(value === "none" ? null : Number(value))} options={factionOptions} placeholder="Выберите фракцию" /></Field>}
      </> : null}
      {type === "event" ? <>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4"><Field label="День"><Input value={day} onChange={(e) => setDay(e.target.value)} /></Field><Field label="Месяц"><Input value={month} onChange={(e) => setMonth(e.target.value)} /></Field><Field label="Год"><Input value={year} onChange={(e) => setYear(e.target.value)} /></Field><Field label="Эра"><Select value={era} onValueChange={(value) => setEra(value as "before" | "after")}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="before">ДО</SelectItem><SelectItem value="after">ПО</SelectItem></SelectContent></Select></Field></div>
        <Field label="Участники"><div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">{characters.map((character) => <label key={character.id} className="flex min-h-8 cursor-pointer items-center gap-2 text-xs"><Checkbox checked={characterIds.includes(character.id)} onCheckedChange={(checked) => setCharacterIds((ids) => checked === true ? [...ids, character.id] : ids.filter((id) => id !== character.id))} />{character.name}</label>)}{!characters.length ? <p className="text-xs text-muted-foreground">Персонажей пока нет.</p> : null}</div></Field>
      </> : null}
      <ImagePasteField label={type === "character" ? "Портрет" : "Изображение"} value={imageKey} onChange={setImageKey} />
      {locations.has(type) ? <div className="space-y-2"><Label className="text-xs">Карты (до 3)</Label>{mapKeys.map((key, index) => <div key={key} className="flex items-center gap-2"><img src={boardImageUrl(key)} alt="Карта" className="h-16 w-24 rounded border object-cover" /><Button type="button" variant="outline" size="sm" onClick={() => setMapKeys((keys) => keys.filter((_, i) => i !== index))}><Trash2 className="size-3.5" /> Убрать</Button></div>)}{mapKeys.length < 3 ? <ImagePasteField label="Добавить карту" value={null} onChange={(key) => { if (key) setMapKeys((keys) => [...new Set([...keys, key])]); }} compact /> : null}</div> : null}
      <Field label="Видимость после публикации"><Select value={visibility} onValueChange={(value) => setVisibility(value as "all" | "master")}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Все пользователи</SelectItem><SelectItem value="master">Только мастер</SelectItem></SelectContent></Select></Field>
    </div></div>
    <DialogFooter><Button variant="outline" onClick={onClose}>Отмена</Button><Button disabled={pending || !name.trim() || (parentRequired && !parentId)} onClick={save}>{pending ? "Сохранение…" : "Сохранить"}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

function ImagePasteField({ label, value, onChange, compact = false }: { label: string; value: string | null; onChange: (key: string | null) => void; compact?: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const upload = mediaApi.uploadImage.useMutation();
  const accept = async (file?: File) => {
    if (!file) return;
    const problem = validatePickedImage(file);
    if (problem) { toast.error(problem); return; }
    setPending(true);
    try {
      const asset = await upload.mutateAsync({ dataBase64: await fileToBase64(file), purpose: "world" });
      onChange(asset.key); toast.success("Изображение добавлено");
    } catch (error) { toast.error(trpcErrorMessage(error, "Не удалось загрузить изображение")); }
    finally { setPending(false); if (inputRef.current) inputRef.current.value = ""; }
  };
  const pasteFromClipboard = async () => {
    if (!navigator.clipboard?.read) { toast.error("Браузер не разрешает чтение буфера. Используйте Ctrl+V или выбор файла."); return; }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const mime = ["image/png", "image/jpeg", "image/webp"].find((type) => item.types.includes(type));
        if (mime) { await accept(new File([await item.getType(mime)], "clipboard-image", { type: mime })); return; }
      }
      toast.error("В буфере обмена нет изображения");
    } catch { toast.error("Не удалось прочитать буфер обмена"); }
  };
  return <div className="space-y-1.5" tabIndex={0} onPaste={(event) => { const file = Array.from(event.clipboardData.files).find((item) => item.type.startsWith("image/")); if (file) { event.preventDefault(); void accept(file); } }} role="group" aria-label={label}>
    <Label className="text-xs">{label}</Label>
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-2 focus-within:border-primary">
      {value ? <img src={boardImageUrl(value)} alt="Выбранное изображение" className="h-16 w-24 rounded border object-cover" /> : <ImageIcon className="size-5 text-muted-foreground" />}
      <input ref={inputRef} type="file" accept={IMAGE_ACCEPT_ATTR} className="hidden" onChange={(e) => void accept(e.target.files?.[0])} />
      <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => inputRef.current?.click()}><Upload className="size-3.5" /> Файл</Button>
      <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void pasteFromClipboard()}><ClipboardPaste className="size-3.5" /> Из буфера</Button>
      {value ? <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}><Trash2 className="size-3.5" /> Убрать</Button> : null}
      <span className="text-[10px] text-muted-foreground">{pending ? "Загрузка…" : compact ? "Ctrl+V" : "Можно вставить через Ctrl+V"}</span>
      {!value && !compact ? <Plus className="size-3 text-muted-foreground" /> : null}
    </div>
  </div>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) { return <div className="space-y-1.5"><Label className="text-xs">{label}</Label>{children}</div>; }

/** Обёртка списка связей с кнопкой добавления строки. */
function LinkList({ addLabel, onAdd, children }: { addLabel: string; onAdd: () => void; children: React.ReactNode }) {
  return <div className="space-y-2">{children}<Button type="button" variant="outline" size="sm" onClick={onAdd}><Plus className="size-3.5" /> {addLabel}</Button></div>;
}

/** Строка связи: цель, пояснения, переключатели и удаление. */
function LinkRow({ onRemove, children }: { onRemove: () => void; children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 rounded-md border p-2">
    {children}
    <Button type="button" variant="ghost" size="sm" aria-label="Удалить строку" onClick={onRemove}><Trash2 className="size-3.5" /></Button>
  </div>;
}

/** Переключатель видимости строки связи «Только мастеру». */
function MasterOnly({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground"><Checkbox checked={checked} onCheckedChange={(value) => onChange(value === true)} />Только мастеру</label>;
}

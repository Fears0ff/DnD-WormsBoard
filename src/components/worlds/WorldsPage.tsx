import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { BookOpen, ChevronRight, Download, Globe2, Loader2, Map, Plus, Search, Settings, Shield, Upload, Users } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { boardImageUrl } from "@/lib/media";
import { trpcErrorMessage } from "@/lib/api";
import type { UserDto } from "@/lib/game-contract";
import type { WorldDto, WorldEntityDto, WorldEntityType } from "@contracts/worlds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { WorldCharacters } from "./WorldCharacters";
import { WorldEntityDialog } from "./WorldEntityDialog";
import { WorldPermissionsDialog } from "./WorldPermissionsDialog";
import { WorldWikiImportDialog } from "./WorldWikiImportDialog";
import { EntityDetails, invalidateWorlds, WorldFormDialog, WorldSettingsDialog, WORLD_TYPE_LABELS } from "./WorldsDialog";
import { useDebouncedValue, useWorldEntities } from "./worldQueries";

export function WorldsPage({ me }: { me: UserDto }) {
  const isMaster = me.gameRole === "master";
  const initialize = trpc.worlds.initialize.useMutation();
  const initializeMutate = initialize.mutate;
  useEffect(() => {
    if (isMaster) initializeMutate(undefined, { onSettled: invalidateWorlds });
  }, [isMaster, initializeMutate]);
  const worldsQuery = trpc.worlds.list.useQuery(undefined, {
    enabled: !isMaster || initialize.isSuccess || initialize.isError,
    refetchOnWindowFocus: true,
  });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const worlds = useMemo(() => worldsQuery.data ?? [], [worldsQuery.data]);
  const world = worlds.find((item) => item.id === selectedId)
    ?? worlds.find((item) => item.isPrimary)
    ?? worlds[0];

  if (isMaster && initialize.isPending) return <div className="wiki-page"><div className="wiki-loading">Создаём и наполняем мир «Прайм»…</div></div>;
  if (isMaster && initialize.isError) return <div className="wiki-page"><div className="wiki-loading"><p>{trpcErrorMessage(initialize.error, "Не удалось подготовить мир")}</p><Button className="mt-4" onClick={() => initialize.mutate(undefined, { onSettled: invalidateWorlds })}>Повторить</Button></div></div>;
  if (worldsQuery.isLoading) return <div className="wiki-page"><div className="wiki-loading">Загрузка мира…</div></div>;
  if (worldsQuery.isError) return <div className="wiki-page"><div className="wiki-loading">{trpcErrorMessage(worldsQuery.error, "Мир недоступен")}</div></div>;

  return <div className="wiki-page">
    <header className="wiki-header">
      <Link to="/worlds" className="wiki-brand"><BookOpen /> {world?.name ?? "Миры"}</Link>
      <nav className="wiki-top-actions">
        {worlds.length > 1 ? <Select value={String(world?.id)} onValueChange={(value) => setSelectedId(Number(value))}><SelectTrigger className="wiki-world-select"><SelectValue /></SelectTrigger><SelectContent>{worlds.map((item) => <SelectItem key={item.id} value={String(item.id)}>{item.name}</SelectItem>)}</SelectContent></Select> : null}
        {isMaster ? <button onClick={() => setCreateOpen(true)}><Plus /> Новый мир</button> : null}
        <Link to="/table"><Map /> Доска</Link>
      </nav>
    </header>
    {world ? <WorldBrowser key={world.id} world={world} me={me} /> : <div className="wiki-loading">Миры пока не созданы.</div>}
    <WorldFormDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={setSelectedId} />
  </div>;
}

type Page = "home" | "characters" | "factions" | "review";

const PAGE_TYPE: Record<Exclude<Page, "review">, WorldEntityType> = {
  home: "territory", characters: "character", factions: "faction",
};

function WorldBrowser({ world, me }: { world: WorldDto; me: UserDto }) {
  const metaQuery = trpc.worlds.getMeta.useQuery({ id: world.id }, { refetchInterval: 4000, refetchOnWindowFocus: true });
  const [page, setPage] = useState<Page>("home");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<{ type: WorldEntityType; entity?: WorldEntityDto } | null>(null);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const isMaster = me.gameRole === "master";
  const exportWiki = trpc.worlds.exportWiki.useMutation({
    onSuccess: (result) => {
      const bytes = Uint8Array.from(atob(result.archiveBase64), (char) => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = result.fileName;
      link.click();
      URL.revokeObjectURL(url);
      toast.success(`Экспортировано записей: ${result.entities}`);
    },
    onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось экспортировать мир")),
  });
  const meta = metaQuery.data;
  const detailsQuery = trpc.worlds.getEntity.useQuery(
    { id: selectedId ?? 0 },
    { enabled: selectedId !== null, retry: 1, refetchInterval: 4000, refetchOnWindowFocus: true },
  );
  const details = selectedId !== null ? detailsQuery.data ?? null : null;

  const navigate = (next: Page) => { setPage(next); setSelectedId(null); setSearch(""); };
  if (metaQuery.isLoading || !meta) return <div className="wiki-loading">Загрузка энциклопедии…</div>;
  if (metaQuery.isError) return <div className="wiki-loading">{trpcErrorMessage(metaQuery.error, "Не удалось загрузить мир")}</div>;

  const selected = details?.entity ?? null;
  const children = details?.related.filter((entity) => locationTypes.has(entity.type)) ?? [];
  const detailsContent = detailsQuery.isLoading ? <div className="wiki-loading"><Loader2 className="animate-spin" /> Загрузка записи…</div>
    : detailsQuery.isError || !details ? <div className="wiki-loading"><p>{trpcErrorMessage(detailsQuery.error, "Запись недоступна")}</p><Button className="mt-4" onClick={() => void detailsQuery.refetch()}>Повторить</Button></div>
    : <div className="wiki-detail"><EntityDetails details={details} me={me} onEdit={() => setEditor({ type: details.entity.type, entity: details.entity })} onDeleted={() => setSelectedId(null)} onSelectEntity={setSelectedId} /></div>;

  return <>
    <div className="wiki-subheader">
      <nav>
        <button className={page === "home" ? "active" : ""} onClick={() => navigate("home")}><Globe2 /> Главная</button>
        <button className={page === "characters" ? "active" : ""} onClick={() => navigate("characters")}><Users /> Персонажи</button>
        <button className={page === "factions" ? "active" : ""} onClick={() => navigate("factions")}><Shield /> Фракции</button>
        {isMaster ? <button className={page === "review" ? "active" : ""} onClick={() => navigate("review")}>Ревью ({meta.world.reviewCount})</button> : null}
      </nav>
      <div className="wiki-master-actions">
        <button onClick={() => setEditor({ type: page === "characters" ? "character" : page === "factions" ? "faction" : "territory" })}><Plus /> Добавить</button>
        {isMaster ? <><button onClick={() => setPermissionsOpen(true)}><Shield /> Права</button><button onClick={() => setImportOpen(true)}><Upload /> Импорт</button><button disabled={exportWiki.isPending} onClick={() => exportWiki.mutate({ worldId: world.id })}><Download /> Экспорт</button><button onClick={() => setSettingsOpen(true)} aria-label="Настройки"><Settings /></button></> : null}
      </div>
    </div>
    <div className="wiki-layout">
      <main className="wiki-main">
        {selectedId !== null ? <button className="wiki-back" onClick={() => setSelectedId(null)}>← Назад</button> : null}
        <div className="wiki-breadcrumb">
          <button type="button" onClick={() => setSelectedId(null)}>{world.name}</button>
          <ChevronRight />
          {selected && details ? (
            <>
              {details.ancestors.map((ancestor) => (
                <Fragment key={ancestor.id}>
                  <button type="button" onClick={() => setSelectedId(ancestor.id)}>{ancestor.name}</button>
                  <ChevronRight />
                </Fragment>
              ))}
              <span>{selected.name}</span>
            </>
          ) : (
            <span>{page === "home" ? "Территории" : page === "characters" ? "Персонажи" : page === "factions" ? "Фракции" : "Ревью"}</span>
          )}
        </div>
        {page === "characters" ? (
          // Вкладка «Персонажи» — справочник со своими фильтрами; при открытой
          // записи остаётся смонтированным (скрыт), чтобы сохранить фильтры.
          <>
            <div hidden={selectedId !== null}><WorldCharacters key={`${world.id}:${me.id}`} worldId={world.id} userId={me.id} onSelect={setSelectedId} /></div>
            {selectedId !== null ? detailsContent : null}
          </>
        ) : (
          <>
            <div className="wiki-search-wrap"><Search /><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={selected ? `Поиск в «${selected.name}»…` : "Поиск по миру…"} /></div>
            {search.trim() ? (
              // Поиск всегда активен: при открытой записи ищет только в её потомках.
              <EntityCards key={`search-${page}-${selectedId ?? 0}`} worldId={world.id} page={page} search={search} scopeId={page === "home" ? selectedId : null} onSelect={(id) => { setSelectedId(id); setSearch(""); }} />
            ) : selectedId !== null ? (
              detailsContent
            ) : (
              <EntityCards key={page} worldId={world.id} page={page} search="" onSelect={setSelectedId} />
            )}
          </>
        )}
        {selected && !search.trim() && locationTypes.has(selected.type) && children.length ? <div className="wiki-children"><h3>Связанные локации</h3><EntityCardGrid entities={children} cardList={false} onSelect={setSelectedId} /></div> : null}
      </main>
      <Timeline worldId={world.id} chronologyName={meta.world.chronologyName} zeroYearName={meta.world.zeroYearName} onSelect={setSelectedId} />
    </div>
    {editor ? <WorldEntityDialog world={world} type={editor.type} entity={editor.entity} isMaster={me.gameRole === "master"} onClose={() => setEditor(null)} onSaved={(id) => { setSelectedId(id); setEditor(null); }} /> : null}
    {isMaster ? <><WorldPermissionsDialog open={permissionsOpen} onOpenChange={setPermissionsOpen} world={world} permissions={meta.permissions} /><WorldWikiImportDialog open={importOpen} onOpenChange={setImportOpen} world={world} /><WorldSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} world={world} /></> : null}
  </>;
}

const locationTypes = new Set<WorldEntityType>(["territory", "region", "city", "place"]);

/** Постраничный список записей вкладки с серверным поиском и подгрузкой. */
function EntityCards({ worldId, page, search, scopeId, onSelect }: { worldId: number; page: Page; search: string; scopeId?: number | null; onSelect: (id: number) => void }) {
  const debouncedSearch = useDebouncedValue(search.trim());
  // На главной без поиска — только территории верхнего уровня; с поиском —
  // все уровни географии, иначе город/место из ветки не найти. При открытой
  // записи поиск ограничен её потомками (цепочка родителей).
  const filter = page === "review"
    ? { reviewStatus: "review" as const, search: debouncedSearch || undefined }
    : page === "home" && debouncedSearch
      ? { types: ["territory", "region", "city", "place"] as WorldEntityType[], search: debouncedSearch, locationId: scopeId ?? undefined }
      : { type: PAGE_TYPE[page], search: debouncedSearch || undefined };
  const list = useWorldEntities(worldId, filter, 50, { refetchInterval: 4000 });

  if (list.isLoading) return <p className="wiki-empty"><Loader2 className="inline size-4 animate-spin" /> Загрузка…</p>;
  if (list.isError) return <div className="wiki-empty"><p>{trpcErrorMessage(list.error, "Не удалось загрузить записи")}</p><Button className="mt-2" onClick={() => void list.refetch()}>Повторить</Button></div>;
  if (!list.items.length) return <p className="wiki-empty">Записи не найдены.</p>;
  return <>
    <EntityCardGrid entities={list.items} cardList={page === "characters"} onSelect={onSelect} />
    {list.hasMore ? <div className="wiki-more"><Button variant="outline" size="sm" disabled={list.isFetching} onClick={list.loadMore}>Показать ещё ({list.total - list.items.length})</Button></div> : null}
  </>;
}

function EntityCardGrid({ entities, cardList, onSelect }: { entities: WorldEntityDto[]; cardList: boolean; onSelect: (id: number) => void }) {
  return <div className={cardList ? "wiki-character-list" : "wiki-card-grid"}>{entities.map((entity) => <button key={entity.id} className={cardList ? "wiki-character-card" : "wiki-card"} onClick={() => onSelect(entity.id)}>
    {entity.imageKey ? <img src={boardImageUrl(entity.imageKey)} alt="" /> : <span className="wiki-image-placeholder"><Globe2 /></span>}
    <span className="wiki-card-copy"><span className="wiki-card-type">{WORLD_TYPE_LABELS[entity.type]}{entity.visibility === "master" ? " · только мастеру" : ""}</span><strong>{entity.name}</strong><span>{entity.summary || entity.description || [entity.race, entity.role].filter(Boolean).join(" · ") || "Описание пока не добавлено"}</span></span>
    {entity.reviewStatus !== "published" ? <Badge variant="secondary">{entity.reviewStatus}</Badge> : null}
  </button>)}</div>;
}

/** Хронология: серверная сортировка по эре и году, поиск и подгрузка. */
function Timeline({ worldId, chronologyName, zeroYearName, onSelect }: { worldId: number; chronologyName: string; zeroYearName: string; onSelect: (id: number) => void }) {
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim());
  const list = useWorldEntities(worldId, { type: "event", sort: "date", search: debouncedSearch || undefined }, 50, { refetchInterval: 4000 });
  return <aside className="wiki-timeline"><h2>Хронология</h2><p>{chronologyName} · нулевой год: {zeroYearName}</p><div className="wiki-search-wrap"><Search /><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Поиск по событиям…" /></div>
    <div className="wiki-timeline-list">
      {list.items.length ? list.items.map((event) => <button key={event.id} onClick={() => onSelect(event.id)}><time>{[event.day, event.month, event.year].filter(Boolean).join(" ")} {event.era === "before" ? "до нулевого года" : ""}</time><strong>{event.name}</strong><span>{event.description}</span></button>) : null}
      {list.isLoading ? <p className="wiki-empty"><Loader2 className="inline size-4 animate-spin" /> Загрузка…</p> : null}
      {!list.isLoading && !list.items.length ? <p className="wiki-empty">События появятся здесь.</p> : null}
      {list.hasMore ? <Button variant="outline" size="sm" disabled={list.isFetching} onClick={list.loadMore}>Показать ещё ({list.total - list.items.length})</Button> : null}
    </div>
  </aside>;
}

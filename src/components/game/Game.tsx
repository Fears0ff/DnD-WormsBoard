import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { BookOpen, EyeOff, Map as MapIcon, Minus, Move, Pencil, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api, gameStateKey, invalidateGameState, trpcErrorCode, trpcErrorMessage } from "@/lib/api";
import { queryClient } from "@/providers/trpc";
import { TOKEN_KIND_LABELS, type GameStateDto, type TokenDto, type ZoneDto } from "@/lib/game-contract";
import {
  applyPendingMoves,
  clearPendingMove,
  EMPTY_PENDING_MOVES,
  setPendingMove,
  type PendingMoves,
} from "@/lib/pendingMoves";
import { useGameSync } from "@/hooks/useGameSync";
import { tokenStackRoots } from "@/lib/geometry";
import { ZONE_SHAPE_LABELS } from "@/lib/zones";
import { BoardCanvas, type ZoneToolDraft } from "@/components/board/BoardCanvas";
import { ZoneToolPanel } from "./ZoneToolPanel";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FullScreenError, FullScreenLoader } from "./FullScreenState";
import { GameHeader } from "./GameHeader";
import { UsersDialog } from "./UsersDialog";
import { TokenDialog, type TokenDialogState } from "./TokenDialog";
import { InitiativePanel } from "./InitiativePanel";
import { CharactersDialog } from "@/components/characters/CharactersDialog";
import { NotesDialog } from "@/components/notes/NotesDialog";
import { CompendiumDialog } from "@/components/compendium/CompendiumDialog";

const EMPTY_STACK: TokenDto[] = [];

/** Черновик инструмента зоны по умолчанию: квадрат 2×2 клетки. */
const DEFAULT_ZONE_DRAFT: ZoneToolDraft = {
  shape: "square",
  size: 2,
  length: 6,
  width: 0.5,
  color: "#EB5A3C",
  opacity: 0.35,
};

export function Game() {
  const navigate = useNavigate();
  const [viewCampaignId, setViewCampaignId] = useState<number | undefined>(undefined);
  const [viewBoardId, setViewBoardId] = useState<number | undefined>(undefined);
  const { query, wsStatus } = useGameSync(true, viewBoardId, viewCampaignId);
  const data = query.data;
  const board = data?.viewedBoard ?? null;

  const [gridOn, setGridOn] = useState(true);
  const [selectedTokenId, setSelectedTokenId] = useState<number | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<number | null>(null);
  const [zoneTool, setZoneTool] = useState<ZoneToolDraft | null>(null);
  /** Зона, которую сейчас переставляют тем же размещением (null — новая). */
  const [movingZoneId, setMovingZoneId] = useState<number | null>(null);
  const [pendingMoves, setPendingMoves] = useState<PendingMoves>(EMPTY_PENDING_MOVES);
  const [tokenDialog, setTokenDialog] = useState<TokenDialogState>(null);
  const [initiativeOpen, setInitiativeOpen] = useState(false);
  const [usersOpen, setUsersOpen] = useState(false);
  const [compendiumOpen, setCompendiumOpen] = useState(false);
  const [charactersOpen, setCharactersOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  const moveMutation = api.tokens.move.useMutation();
  const updateMutation = api.tokens.update.useMutation();
  const adjustHpMutation = api.tokens.adjustHp.useMutation();
  const addZoneMutation = api.zones.add.useMutation();
  const removeZoneMutation = api.zones.remove.useMutation();
  const moveZoneMutation = api.zones.move.useMutation();
  const createBoardMutation = api.boards.create.useMutation();
  const characterCardsQuery = api.compendium.list.useQuery(
    { type: "character", page: 1, limit: 200 },
    { enabled: charactersOpen, retry: 1, refetchOnWindowFocus: true },
  );

  const isMaster = data?.me.gameRole === "master";

  // Если просматриваемые кампания или поле удалили либо роль изменилась,
  // возвращаемся к выбору сервера. Условный сброс во время render —
  // рекомендованный React-паттерн для состояния от нового snapshot.
  if (data && viewCampaignId !== undefined
    && (data.me.gameRole !== "master" || data.viewedCampaign?.id !== viewCampaignId)) {
    setViewCampaignId(undefined);
    setViewBoardId(undefined);
  }
  if (data && viewBoardId !== undefined
    && (data.me.gameRole !== "master" || data.viewedBoard?.id !== viewBoardId)) {
    setViewBoardId(undefined);
  }

  // Кампанию или поле могло удалить другое подключение мастера.
  if ((viewCampaignId !== undefined || viewBoardId !== undefined)
    && query.isError && trpcErrorCode(query.error) === "NOT_FOUND") {
    setViewCampaignId(undefined);
    setViewBoardId(undefined);
  }

  // Локальное состояние одного поля не должно протекать в другое.
  const [previousBoardId, setPreviousBoardId] = useState(board?.id);
  if (previousBoardId !== board?.id) {
    setPreviousBoardId(board?.id);
    setSelectedTokenId(null);
    setSelectedZoneId(null);
    setZoneTool(null);
    setMovingZoneId(null);
    setPendingMoves(EMPTY_PENDING_MOVES);
    setTokenDialog(null);
  }

  // Выбранный токен мог быть удалён другим участником: устаревший id безвреден.
  const displayTokens = useMemo(
    () => (data ? applyPendingMoves(data.tokens, pendingMoves) : []),
    [data, pendingMoves],
  );
  const pendingTokenIds = useMemo(
    () => new Set(Object.keys(pendingMoves).map(Number)),
    [pendingMoves],
  );

  // Выбранный токен «вытаскивается наверх» стопки: BoardCanvas рисует и
  // хит-тестирует токены в порядке массива, поэтому выбранный ставим в конец.
  // Серверный порядок токенов при этом не меняется.
  const orderedTokens = useMemo(() => {
    if (selectedTokenId === null) return displayTokens;
    const index = displayTokens.findIndex((token) => token.id === selectedTokenId);
    if (index < 0 || index === displayTokens.length - 1) return displayTokens;
    const next = displayTokens.slice();
    next.push(next.splice(index, 1)[0]);
    return next;
  }, [displayTokens, selectedTokenId]);

  // Стопка выбранного токена: ВСЯ группа наслоения (связная компонента
  // по пересечению областей, как бейдж стопки в BoardCanvas), включая
  // токены других размеров и цепочки «A на B, B на C».
  const selectedStack = useMemo(() => {
    if (selectedTokenId === null) return EMPTY_STACK;
    const selectedIndex = displayTokens.findIndex((token) => token.id === selectedTokenId);
    if (selectedIndex < 0) return EMPTY_STACK;
    const roots = tokenStackRoots(displayTokens);
    return displayTokens.filter((_, index) => roots[index] === roots[selectedIndex]);
  }, [displayTokens, selectedTokenId]);

  /** Drag завершён: локальная позиция остаётся pending до settle мутации. */
  const handleTokenDrop = (token: TokenDto, cellX: number, cellY: number) => {
    if (!board || (!isMaster && !board.isActive) || pendingTokenIds.has(token.id)) return;
    setPendingMoves((state) => setPendingMove(state, token.id, cellX, cellY));
    const options = {
      // Ответ мутации уже содержит итоговый токен: вместо полного refetch
      // точечно обновляем снапшот в кэше — токен встаёт на клетку мгновенно,
      // без отката к старой позиции на время повторного запроса.
      onSuccess: (result: { token: TokenDto; revision: number }) => {
        queryClient.setQueriesData(
          { queryKey: [...gameStateKey] },
          (old: GameStateDto | undefined) => old
            ? {
                ...old,
                revision: result.revision,
                tokens: old.tokens.map((item) => (item.id === result.token.id ? result.token : item)),
              }
            : old,
        );
      },
      onError: (error: unknown) => {
        toast.error(trpcErrorMessage(error, "Не удалось переместить токен"));
        invalidateGameState();
      },
      onSettled: () => setPendingMoves((state) => clearPendingMove(state, token.id)),
    };
    if (isMaster) {
      updateMutation.mutate({ id: token.id, cellX, cellY }, options);
    } else {
      moveMutation.mutate({ tokenId: token.id, cellX, cellY }, options);
    }
  };

  /** Размещение зоны завершено на canvas: черновик инструмента + якорь/угол. */
  const handleZonePlace = (placement: { x: number; y: number; angle: number }) => {
    if (!board || !zoneTool) return;
    if (movingZoneId !== null) {
      moveZoneMutation.mutate(
        { id: movingZoneId, ...placement },
        {
          onSuccess: (result) => {
            setMovingZoneId(null);
            setZoneTool(null);
            setSelectedZoneId(result.zone.id);
            invalidateGameState();
          },
          onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось переместить зону")),
        },
      );
      return;
    }
    addZoneMutation.mutate(
      { boardId: board.id, ...zoneTool, ...placement },
      {
        onSuccess: () => invalidateGameState(),
        onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось разместить зону")),
      },
    );
  };

  /** Перемещение зоны тем же размещением, что и создание, с её параметрами. */
  const startMoveZone = (zone: ZoneDto) => {
    setSelectedZoneId(null);
    setMovingZoneId(zone.id);
    setZoneTool({
      shape: zone.shape,
      size: zone.size,
      length: zone.length,
      width: zone.width,
      color: zone.color,
      opacity: zone.opacity,
    });
  };

  const cancelZoneTool = () => {
    setZoneTool(null);
    setMovingZoneId(null);
  };

  const removeZone = (id: number) => {
    removeZoneMutation.mutate(
      { id },
      {
        onSuccess: () => {
          setSelectedZoneId(null);
          invalidateGameState();
        },
        onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось удалить зону")),
      },
    );
  };

  /** Выбор зоны и токена взаимоисключающие. */
  const selectZone = (id: number | null) => {
    setSelectedZoneId(id);
    if (id !== null) setSelectedTokenId(null);
  };
  const selectToken = (id: number | null) => {
    setSelectedTokenId(id);
    if (id !== null) setSelectedZoneId(null);
  };

  const adjustHp = (token: TokenDto, delta: number) => {
    if (!isMaster || !board || token.hp === null) return;
    adjustHpMutation.mutate(
      { id: token.id, delta },
      {
        onSuccess: () => invalidateGameState(),
        onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось изменить HP")),
      },
    );
  };

  if (query.isLoading) {
    return <FullScreenLoader label="Загрузка игры…" />;
  }
  if (query.isError || !data) {
    return (
      <FullScreenError
        title="Не удалось загрузить состояние игры"
        message={trpcErrorMessage(query.error, "Проверьте соединение с сервером")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const selectedToken = selectedTokenId !== null
    ? displayTokens.find((token) => token.id === selectedTokenId) ?? null
    : null;
  const selectedZone = selectedZoneId !== null
    ? data.zones.find((zone) => zone.id === selectedZoneId) ?? null
    : null;
  const selectedHpVisible = selectedToken !== null
    && selectedToken.hp !== null
    && selectedToken.maxHp !== null;

  return (
    <div className="flex h-full min-h-screen flex-col">
      <GameHeader
        me={data.me}
        boards={data.boards}
        campaigns={data.campaigns}
        activeCampaign={data.activeCampaign}
        viewedCampaign={data.viewedCampaign}
        onViewCampaign={(id) => {
          setViewCampaignId(id);
          setViewBoardId(undefined);
        }}
        activeBoard={data.activeBoard}
        viewedBoard={board}
        onViewBoard={setViewBoardId}
        isMaster={!!isMaster}
        gridOn={gridOn}
        onGridChange={setGridOn}
        wsStatus={wsStatus}
        onAddToken={() => setTokenDialog({ mode: "add" })}
        zoneToolActive={zoneTool !== null}
        onToggleZoneTool={() => (zoneTool ? cancelZoneTool() : setZoneTool(DEFAULT_ZONE_DRAFT))}
        onOpenInitiative={() => setInitiativeOpen(true)}
        onOpenUsers={() => setUsersOpen(true)}
        onOpenCompendium={() => setCompendiumOpen(true)}
        onOpenCharacters={() => setCharactersOpen(true)}
        onOpenNotes={() => setNotesOpen(true)}
        onOpenWorlds={() => void navigate("/worlds")}
      />

      {wsStatus !== "open" ? (
        <div className="flex h-7 shrink-0 items-center justify-center border-b bg-secondary/70 px-3 text-[11px] text-muted-foreground">
          {wsStatus === "connecting"
            ? "Подключение к серверу…"
            : "Realtime-соединение потеряно — данные обновляются опросом каждые 4 с, переподключение выполняется автоматически"}
        </div>
      ) : null}

      {isMaster && board && !board.isActive ? (
        <div className="flex min-h-7 shrink-0 items-center justify-center border-b bg-secondary/70 px-3 py-1 text-center text-[11px] text-muted-foreground">
          Это поле сейчас не видно игрокам. Мастер может редактировать его токены, HP и инициативу независимо от активности.
        </div>
      ) : null}

      <main className="flex min-h-0 flex-1">
        {board ? (
          <InitiativePanel
            open={initiativeOpen}
            onOpenChange={setInitiativeOpen}
            boardId={board.id}
            boardName={board.name}
            tokens={data.tokens}
            initiative={data.initiative}
            isMaster={!!isMaster}
          />
        ) : null}

        <section className="relative min-w-0 flex-1">
          {board ? (
            <BoardCanvas
              board={board}
              tokens={orderedTokens}
              zones={data.zones}
              meId={data.me.id}
              isMaster={!!isMaster}
              showGrid={gridOn}
              selectedTokenId={selectedTokenId}
              selectedZoneId={selectedZoneId}
              zoneTool={zoneTool}
              pendingTokenIds={pendingTokenIds}
              onSelectToken={selectToken}
              onSelectZone={selectZone}
              onTokenDrop={handleTokenDrop}
              onEditToken={(token) => setTokenDialog({ mode: "edit", token })}
              onZonePlace={handleZonePlace}
              onZoneToolEnd={cancelZoneTool}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
              {!isMaster && !data.activeCampaign ? (
                <BookOpen className="size-10 text-muted-foreground" />
              ) : (
                <MapIcon className="size-10 text-muted-foreground" />
              )}
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  {!isMaster && !data.activeCampaign
                    ? "Кампания не выбрана"
                    : isMaster && !data.viewedCampaign
                      ? "Кампания не создана"
                      : "Игровое поле не создано"}
                </p>
                <p className="max-w-sm text-xs text-muted-foreground">
                  {!isMaster && !data.activeCampaign
                    ? "Мастер ещё не выбрал активную кампанию. Игра появится здесь автоматически после его выбора."
                    : isMaster && !data.viewedCampaign
                      ? "Создайте кампанию в верхнем меню, затем добавьте в неё первое игровое поле."
                      : isMaster
                        ? "Создайте первое поле в просматриваемой кампании."
                        : "В активной кампании пока нет игрового поля. Страница обновится автоматически."}
                </p>
              </div>
              {isMaster && data.viewedCampaign ? (
                <Button
                  size="sm"
                  className="ui-hover gap-1.5 text-xs"
                  disabled={createBoardMutation.isPending}
                  onClick={() =>
                    createBoardMutation.mutate(
                      {
                        name: `Поле ${data.boards.length + 1}`,
                        gridWidth: 24,
                        gridHeight: 16,
                        campaignId: data.viewedCampaign?.id,
                      },
                      {
                        onSuccess: () => invalidateGameState(),
                        onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось создать поле")),
                      },
                    )
                  }
                >
                  <Plus className="size-3.5" /> Создать поле
                </Button>
              ) : null}
            </div>
          )}

          {board && zoneTool && movingZoneId === null ? (
            <div className="absolute right-3 top-3">
              <ZoneToolPanel draft={zoneTool} onChange={setZoneTool} onClose={cancelZoneTool} />
            </div>
          ) : null}

          {board && zoneTool && movingZoneId !== null ? (
            <div className="absolute right-3 top-3">
              <div className="panel flex items-center gap-3 px-3 py-2 shadow-sm">
                <p className="max-w-56 text-[11px] leading-snug text-muted-foreground">
                  Перемещение зоны: клики как при размещении, Esc — отмена.
                </p>
                <Button variant="ghost" size="sm" className="ui-hover h-7 w-7 p-0" onClick={cancelZoneTool} aria-label="Отменить перемещение">
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>
          ) : null}

          {board && selectedZone && !selectedToken ? (
            <div data-testid="zone-inspector" className="absolute bottom-3 left-3">
              <div className="panel flex items-center gap-3 px-3 py-2 shadow-sm">
                <div className="min-w-0">
                  <span className="text-xs font-medium">Зона: {ZONE_SHAPE_LABELS[selectedZone.shape]}</span>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    ({selectedZone.x.toFixed(1)}; {selectedZone.y.toFixed(1)})
                    {selectedZone.createdBy === data.me.id ? " · ваша" : ""}
                  </p>
                </div>
                {isMaster || selectedZone.createdBy === data.me.id ? (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      className="ui-hover h-7 gap-1 text-[11px]"
                      onClick={() => startMoveZone(selectedZone)}
                    >
                      <Move className="size-3" /> Переместить
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="ui-hover h-7 gap-1 text-[11px]"
                      disabled={removeZoneMutation.isPending}
                      onClick={() => removeZone(selectedZone.id)}
                    >
                      <Trash2 className="size-3" /> Удалить
                    </Button>
                  </>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  className="ui-hover h-7 w-7 p-0"
                  onClick={() => setSelectedZoneId(null)}
                  aria-label="Закрыть"
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>
          ) : null}

          {board && selectedToken ? (
            <div className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-col items-start gap-2">
              {/* Стопка наслоённых токенов: верхний первый. Выбор элемента
                  поднимает токен наверх стопки (см. orderedTokens). */}
              {selectedStack.length > 1 ? (
                <div data-testid="token-stack-panel" className="panel w-56 px-2 py-1.5 shadow-sm">
                  <p className="px-1 pb-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                    Стопка · {selectedStack.length}
                  </p>
                  <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto">
                    {[...selectedStack].reverse().map((token) => (
                      <button
                        key={token.id}
                        type="button"
                        onClick={() => selectToken(token.id)}
                        className={`ui-hover flex items-center gap-2 rounded px-1.5 py-1 text-left text-[11px] ${
                          token.id === selectedToken.id ? "bg-secondary" : ""
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate font-medium">{token.label}</span>
                        {token.hp !== null && token.maxHp !== null ? (
                          <span className="shrink-0 text-muted-foreground">{token.hp}/{token.maxHp}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <div
                data-testid="token-inspector"
                className="panel flex items-center gap-3 px-3 py-2 shadow-sm"
              >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-xs font-medium">{selectedToken.label}</span>
                  <Badge variant="secondary" className="px-1 text-[10px]">
                    {TOKEN_KIND_LABELS[selectedToken.kind]}
                  </Badge>
                  {selectedToken.invisible ? (
                    <Badge variant="outline" className="gap-1 px-1 text-[10px]">
                      <EyeOff className="size-3" /> невидимый
                    </Badge>
                  ) : null}
                </div>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  Клетка ({selectedToken.cellX}; {selectedToken.cellY})
                  {selectedToken.ownerId === data.me.id ? " · ваш" : ""}
                </p>
                {selectedHpVisible ? (
                  isMaster ? (
                    <div className="mt-1.5 flex items-center gap-1.5" data-testid="hp-controls">
                      <Button
                        variant="outline"
                        size="sm"
                        className="ui-hover size-7 p-0"
                        disabled={adjustHpMutation.isPending || selectedToken.hp === 0}
                        onClick={() => adjustHp(selectedToken, -1)}
                        aria-label={`Уменьшить HP: ${selectedToken.label}`}
                      >
                        <Minus className="size-3.5" />
                      </Button>
                      <span className="min-w-16 text-center text-[11px] font-medium" data-testid="selected-token-hp">
                        HP {selectedToken.hp}/{selectedToken.maxHp}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        className="ui-hover size-7 p-0"
                        disabled={adjustHpMutation.isPending || selectedToken.hp === selectedToken.maxHp}
                        onClick={() => adjustHp(selectedToken, 1)}
                        aria-label={`Увеличить HP: ${selectedToken.label}`}
                      >
                        <Plus className="size-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <p className="mt-0.5 text-[11px] font-medium" data-testid="selected-token-hp">
                      HP {selectedToken.hp}/{selectedToken.maxHp}
                    </p>
                  )
                ) : null}
              </div>
              {isMaster ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="ui-hover h-7 gap-1 text-[11px]"
                  onClick={() => setTokenDialog({ mode: "edit", token: selectedToken })}
                >
                  <Pencil className="size-3" /> Изменить
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                className="ui-hover h-7 w-7 p-0"
                onClick={() => setSelectedTokenId(null)}
                aria-label="Закрыть"
              >
                <X className="size-3.5" />
              </Button>
              </div>
            </div>
          ) : null}
        </section>
      </main>

      {isMaster && tokenDialog && board ? (
        <TokenDialog state={tokenDialog} board={board} onClose={() => setTokenDialog(null)} />
      ) : null}

      <CompendiumDialog open={compendiumOpen} onOpenChange={setCompendiumOpen} me={data.me} />
      <CharactersDialog
        open={charactersOpen}
        onOpenChange={setCharactersOpen}
        me={data.me}
        characterCards={characterCardsQuery.data?.items ?? []}
      />
      <NotesDialog open={notesOpen} onOpenChange={setNotesOpen} />

      {isMaster ? (
        <UsersDialog open={usersOpen} onOpenChange={setUsersOpen} me={data.me} />
      ) : null}
    </div>
  );
}

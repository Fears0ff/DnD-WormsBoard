import { useEffect, useRef, useState } from "react";
import { api, compendiumListKey, gameStateKey, type QueryResult } from "@/lib/api";
import { queryClient } from "@/providers/trpc";
import { GameRealtime, realtimeUrl, type RealtimeStatus } from "@/lib/realtime";
import type { GameStateDto } from "@/lib/game-contract";

const POLL_INTERVAL_MS = 4_000;

export interface GameSync {
  query: QueryResult<GameStateDto>;
  wsStatus: RealtimeStatus;
}

/**
 * Единая точка синхронизации игрового состояния:
 * - WS /ws: на open и на каждое game.changed инвалидирует game.state;
 * - сообщение со старой ревизией игнорируется (снимки не откатываются);
 * - пока WS не открыт — polling game.state каждые 4 секунды;
 * - после восстановления WS полный refetch, polling останавливается.
 */
export function useGameSync(enabled: boolean, boardId?: number, campaignId?: number): GameSync {
  const [wsStatus, setWsStatus] = useState<RealtimeStatus>("closed");

  const input = boardId !== undefined || campaignId !== undefined
    ? { ...(boardId !== undefined ? { boardId } : {}), ...(campaignId !== undefined ? { campaignId } : {}) }
    : undefined;
  const query = api.game.state.useQuery(input, {
    enabled,
    retry: 1,
    refetchOnWindowFocus: true,
    refetchInterval: enabled && wsStatus !== "open" ? POLL_INTERVAL_MS : false,
  });

  const appliedRevisionRef = useRef<number | null>(null);
  useEffect(() => {
    if (query.data) appliedRevisionRef.current = query.data.revision;
  }, [query.data]);

  useEffect(() => {
    if (!enabled) return;
    const rt = new GameRealtime(realtimeUrl());
    let gameTimer: ReturnType<typeof setTimeout> | null = null;
    let compendiumTimer: ReturnType<typeof setTimeout> | null = null;
    const invalidateGame = () => {
      if (gameTimer !== null) return;
      gameTimer = setTimeout(() => {
        gameTimer = null;
        void queryClient.invalidateQueries({ queryKey: [...gameStateKey] });
      }, 50);
    };
    const invalidateCompendium = () => {
      if (compendiumTimer !== null) return;
      compendiumTimer = setTimeout(() => {
        compendiumTimer = null;
        void queryClient.invalidateQueries({ queryKey: [...compendiumListKey] });
      }, 50);
    };
    const offStatus = rt.onStatus(setWsStatus);
    const offOpen = rt.onOpen(() => {
      // закрываем окно между HTTP-снимком и подпиской
      if (gameTimer !== null) clearTimeout(gameTimer);
      if (compendiumTimer !== null) clearTimeout(compendiumTimer);
      gameTimer = null;
      compendiumTimer = null;
      void queryClient.invalidateQueries({ queryKey: [...gameStateKey] });
      void queryClient.invalidateQueries({ queryKey: [...compendiumListKey] });
    });
    const offMessage = rt.onMessage((msg) => {
      if (msg.type === "compendium.changed") {
        invalidateCompendium();
        return;
      }
      if (msg.type !== "game.changed") return;
      const applied = appliedRevisionRef.current;
      if (
        typeof msg.revision === "number" &&
        applied !== null &&
        msg.revision <= applied
      ) {
        return;
      }
      invalidateGame();
    });
    rt.start();
    return () => {
      offStatus();
      offOpen();
      offMessage();
      if (gameTimer !== null) clearTimeout(gameTimer);
      if (compendiumTimer !== null) clearTimeout(compendiumTimer);
      rt.dispose();
      setWsStatus("closed");
    };
  }, [enabled]);

  return { query, wsStatus };
}

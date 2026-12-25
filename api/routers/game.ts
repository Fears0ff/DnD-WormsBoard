import { authedProcedure, createRouter, masterProcedure } from "../middleware";
import {
  boardCreateInputSchema,
  boardIdInputSchema,
  boardRenameInputSchema,
  boardSetBackgroundInputSchema,
  boardUpdateGridInputSchema,
  campaignCreateInputSchema,
  campaignIdInputSchema,
  campaignRenameInputSchema,
  campaignSetActiveInputSchema,
  gameStateInputSchema,
  initiativeSetInputSchema,
  tokenAddInputSchema,
  tokenAdjustHpInputSchema,
  tokenMoveInputSchema,
  tokenUpdateInputSchema,
  tokensClearInputSchema,
  zoneCreateInputSchema,
  zoneIdInputSchema,
  zoneMoveInputSchema,
} from "../../contracts/game";
import { getDb } from "../../db/connection";
import {
  addToken,
  addZone,
  adjustTokenHp,
  clearTokens,
  createBoard,
  createCampaign,
  getGameState,
  moveToken,
  moveZone,
  removeBoard,
  removeCampaign,
  removeToken,
  removeZone,
  renameBoard,
  renameCampaign,
  setActiveBoard,
  setActiveCampaign,
  setBoardBackground,
  setInitiative,
  updateBoardGrid,
  updateToken,
} from "../services/gameService";

/** Snapshot read: any signed-in user may read the shared board state. */
export const gameRouter = createRouter({
  state: authedProcedure
    .input(gameStateInputSchema.optional())
    .query(({ ctx, input }) => getGameState(getDb(), ctx.user, input)),
});

/** Campaigns are managed by the master only. */
export const campaignsRouter = createRouter({
  create: masterProcedure.input(campaignCreateInputSchema).mutation(({ input }) => {
    const { value, revision } = createCampaign(getDb(), input);
    return { campaign: value, revision };
  }),
  rename: masterProcedure.input(campaignRenameInputSchema).mutation(({ input }) => {
    const { value, revision } = renameCampaign(getDb(), input.id, input.name);
    return { campaign: value, revision };
  }),
  setActive: masterProcedure.input(campaignSetActiveInputSchema).mutation(({ input }) => {
    const { value, revision } = setActiveCampaign(getDb(), input.id);
    return { campaign: value, revision };
  }),
  remove: masterProcedure.input(campaignIdInputSchema).mutation(async ({ input }) => {
    const { value, revision } = await removeCampaign(getDb(), input.id);
    return { ...value, revision };
  }),
});

/** Boards are managed by the master only. */
export const boardsRouter = createRouter({
  create: masterProcedure
    .input(boardCreateInputSchema)
    .mutation(({ input }) => {
      const { value, revision } = createBoard(getDb(), input);
      return { board: value, revision };
    }),

  rename: masterProcedure
    .input(boardRenameInputSchema)
    .mutation(({ input }) => {
      const { value, revision } = renameBoard(getDb(), input.id, input.name);
      return { board: value, revision };
    }),

  updateGrid: masterProcedure
    .input(boardUpdateGridInputSchema)
    .mutation(({ input }) => {
      const { value, revision } = updateBoardGrid(getDb(), input);
      return { board: value, revision };
    }),

  remove: masterProcedure
    .input(boardIdInputSchema)
    .mutation(async ({ input }) => {
      const { value, revision } = await removeBoard(getDb(), input.id);
      return { ...value, revision };
    }),

  setBackground: masterProcedure
    .input(boardSetBackgroundInputSchema)
    .mutation(async ({ input }) => {
      const { value, revision } = await setBoardBackground(
        getDb(),
        input.id,
        input.imageKey,
      );
      return { board: value, revision };
    }),

  setActive: masterProcedure
    .input(boardIdInputSchema)
    .mutation(({ input }) => {
      const { value, revision } = setActiveBoard(getDb(), input.id);
      return { board: value, revision };
    }),
});

export const tokensRouter = createRouter({
  add: masterProcedure.input(tokenAddInputSchema).mutation(({ input }) => {
    const { value, revision } = addToken(getDb(), input);
    return { token: value, revision };
  }),

  // Master-only by design, so a player can never edit restricted fields.
  update: masterProcedure
    .input(tokenUpdateInputSchema)
    .mutation(async ({ input }) => {
      const { value, revision } = await updateToken(getDb(), input);
      return { token: value, revision };
    }),

  // The single token operation a player may perform — and only on a token
  // they own (enforced in the service, not just hidden in the UI).
  move: authedProcedure.input(tokenMoveInputSchema).mutation(({ ctx, input }) => {
    const { value, revision } = moveToken(getDb(), ctx.user, input);
    return { token: value, revision };
  }),

  // Master-only HP adjustment on any board, clamped to [0, maxHp].
  adjustHp: masterProcedure
    .input(tokenAdjustHpInputSchema)
    .mutation(({ input }) => {
      const { value, revision } = adjustTokenHp(getDb(), input);
      return { token: value, revision };
    }),

  remove: masterProcedure
    .input(boardIdInputSchema)
    .mutation(async ({ input }) => {
      const { value, revision } = await removeToken(getDb(), input.id);
      return { ...value, revision };
    }),

  clear: masterProcedure
    .input(tokensClearInputSchema)
    .mutation(async ({ input }) => {
      const { value, revision } = await clearTokens(getDb(), input.boardId);
      return { ...value, revision };
    }),
});

/**
 * Drawn AoE zones: any participant places them (players mark spell areas);
 * removal is limited to the creator and the master (enforced in the service).
 */
export const zonesRouter = createRouter({
  add: authedProcedure.input(zoneCreateInputSchema).mutation(({ ctx, input }) => {
    const { value, revision } = addZone(getDb(), ctx.user, input);
    return { zone: value, revision };
  }),

  remove: authedProcedure.input(zoneIdInputSchema).mutation(({ ctx, input }) => {
    const { value, revision } = removeZone(getDb(), ctx.user, input.id);
    return { ...value, revision };
  }),

  move: authedProcedure.input(zoneMoveInputSchema).mutation(({ ctx, input }) => {
    const { value, revision } = moveZone(getDb(), ctx.user, input);
    return { zone: value, revision };
  }),
});

export const initiativeRouter = createRouter({
  // Manual numbers entered by the master; targets input.boardId or the
  // active board when omitted.
  set: masterProcedure
    .input(initiativeSetInputSchema)
    .mutation(({ input }) => {
      const { value, revision } = setInitiative(getDb(), input.entries, input.boardId);
      return { initiative: value, revision };
    }),
});

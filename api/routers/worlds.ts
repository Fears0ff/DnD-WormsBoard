import { authedProcedure, createRouter, masterProcedure } from "../middleware";
import {
  worldApproveInputSchema,
  worldCharacterGroupsInputSchema,
  worldLinkedCharactersInputSchema,
  worldCreateInputSchema,
  worldEntityCreateInputSchema,
  worldEntityIdInputSchema,
  worldEntityListInputSchema,
  worldEntityUpdateInputSchema,
  worldIdInputSchema,
  worldOptionsInputSchema,
  worldPermissionInputSchema,
  worldRejectInputSchema,
  worldReviewInputSchema,
  worldUpdateInputSchema,
  worldWikiExportInputSchema,
  worldWikiImportInputSchema,
} from "../../contracts/worlds";
import { getDb } from "../../db/connection";
import { ensureBundledWorld } from "../services/defaultWorldService";
import {
  approveWorldEntity,
  createWorld,
  createWorldEntity,
  exportWorldWiki,
  getWorldEntityDetails,
  getWorldMeta,
  importWorldWiki,
  listCharacterGroups,
  listLinkedCharacters,
  listWorldEntities,
  listWorldOptions,
  listWorlds,
  rejectWorldEntity,
  removeWorld,
  removeWorldEntity,
  removeWorldPermission,
  setWorldPermission,
  submitWorldEntity,
  updateWorld,
  updateWorldEntity,
} from "../services/worldService";

/**
 * Worlds API. Чтение мира постраничное: getMeta (мир + права), listEntities
 * (серверные фильтры, поиск и сортировка с LIMIT/OFFSET), getEntity
 * (подробности одной записи со связями), listOptions (минимальные данные
 * для селекторов). Полного снапшота мира больше нет.
 */
export const worldsRouter = createRouter({
  initialize: masterProcedure.mutation(({ ctx }) => ensureBundledWorld(getDb(), ctx.user)),
  list: authedProcedure.query(({ ctx }) => listWorlds(getDb(), ctx.user)),
  getMeta: authedProcedure.input(worldIdInputSchema).query(({ ctx, input }) => getWorldMeta(getDb(), ctx.user, input.id)),
  listEntities: authedProcedure.input(worldEntityListInputSchema).query(({ ctx, input }) => listWorldEntities(getDb(), ctx.user, input)),
  linkedCharacters: authedProcedure.input(worldLinkedCharactersInputSchema).query(({ ctx, input }) => listLinkedCharacters(getDb(), ctx.user, input)),
  characterGroups: authedProcedure.input(worldCharacterGroupsInputSchema).query(({ ctx, input }) => listCharacterGroups(getDb(), ctx.user, input)),
  getEntity: authedProcedure.input(worldEntityIdInputSchema).query(({ ctx, input }) => getWorldEntityDetails(getDb(), ctx.user, input.id)),
  listOptions: authedProcedure.input(worldOptionsInputSchema).query(({ ctx, input }) => listWorldOptions(getDb(), ctx.user, input)),
  create: masterProcedure.input(worldCreateInputSchema).mutation(({ ctx, input }) => createWorld(getDb(), ctx.user, input)),
  update: masterProcedure.input(worldUpdateInputSchema).mutation(({ ctx, input }) => updateWorld(getDb(), ctx.user, input)),
  remove: masterProcedure.input(worldIdInputSchema).mutation(({ ctx, input }) => removeWorld(getDb(), ctx.user, input.id)),
  importWiki: masterProcedure.input(worldWikiImportInputSchema).mutation(({ ctx, input }) => importWorldWiki(getDb(), ctx.user, input)),
  exportWiki: masterProcedure.input(worldWikiExportInputSchema).mutation(({ ctx, input }) => exportWorldWiki(getDb(), ctx.user, input)),

  createEntity: authedProcedure.input(worldEntityCreateInputSchema).mutation(({ ctx, input }) => createWorldEntity(getDb(), ctx.user, input)),
  updateEntity: authedProcedure.input(worldEntityUpdateInputSchema).mutation(({ ctx, input }) => updateWorldEntity(getDb(), ctx.user, input)),
  removeEntity: authedProcedure.input(worldReviewInputSchema).mutation(({ ctx, input }) => removeWorldEntity(getDb(), ctx.user, input.id)),
  submitReview: authedProcedure.input(worldReviewInputSchema).mutation(({ ctx, input }) => submitWorldEntity(getDb(), ctx.user, input.id)),
  approve: masterProcedure.input(worldApproveInputSchema).mutation(({ ctx, input }) => approveWorldEntity(getDb(), ctx.user, input)),
  reject: masterProcedure.input(worldRejectInputSchema).mutation(({ ctx, input }) => rejectWorldEntity(getDb(), ctx.user, input.id, input.comment)),

  setPermission: masterProcedure.input(worldPermissionInputSchema).mutation(({ ctx, input }) => setWorldPermission(getDb(), ctx.user, input)),
  removePermission: masterProcedure.input(worldReviewInputSchema).mutation(({ ctx, input }) => removeWorldPermission(getDb(), ctx.user, input.id)),
});

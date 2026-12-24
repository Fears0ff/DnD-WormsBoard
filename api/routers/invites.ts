import { createRouter, masterProcedure } from "../middleware";
import {
  inviteCreateInputSchema,
  inviteIdInputSchema,
} from "../../contracts/invites";
import { getDb } from "../../db/connection";
import { listInvites } from "../repositories/invites";
import { createInvite, removeInviteById, revokeInviteById } from "../services/inviteService";

/** Invite codes are created and managed by the master only. */
export const invitesRouter = createRouter({
  list: masterProcedure.query(() => listInvites(getDb())),

  create: masterProcedure
    .input(inviteCreateInputSchema.optional())
    .mutation(({ ctx, input }) => createInvite(getDb(), ctx.user.id, input)),

  revoke: masterProcedure
    .input(inviteIdInputSchema)
    .mutation(({ input }) => {
      const row = revokeInviteById(getDb(), input.id);
      return { revokedId: row.id };
    }),

  remove: masterProcedure
    .input(inviteIdInputSchema)
    .mutation(({ input }) => {
      const row = removeInviteById(getDb(), input.id);
      return { removedId: row.id };
    }),
});

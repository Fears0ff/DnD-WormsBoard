import { createRouter, masterProcedure } from "../middleware";
import { setGameRoleInputSchema, userIdInputSchema } from "../../contracts/auth";
import { getDb } from "../../db/connection";
import { listUsers, toUserDto } from "../repositories/users";
import { deleteUser, setGameRole } from "../services/userService";

export const usersRouter = createRouter({
  // Only the master sees the user list.
  list: masterProcedure.query(() => listUsers(getDb()).map(toUserDto)),

  // Master-only; demoting the last master fails transactionally (409).
  setGameRole: masterProcedure
    .input(setGameRoleInputSchema)
    .mutation(({ input }) =>
      toUserDto(setGameRole(getDb(), input.userId, input.gameRole)),
    ),

  // Master-only; self-deletion and last-master deletion fail with 409.
  // Content the user still owns (worlds, wiki entries, uploads) blocks
  // deletion with a CONFLICT that names the blocker.
  remove: masterProcedure
    .input(userIdInputSchema)
    .mutation(({ ctx, input }) => {
      const deleted = deleteUser(getDb(), ctx.user.id, input.id);
      return { removedId: deleted.id };
    }),
});

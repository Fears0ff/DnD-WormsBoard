import { createRouter, publicQuery } from "./middleware";
import { authRouter } from "./routers/auth";
import { invitesRouter } from "./routers/invites";
import { usersRouter } from "./routers/users";
import {
  boardsRouter,
  campaignsRouter,
  gameRouter,
  initiativeRouter,
  tokensRouter,
  zonesRouter,
} from "./routers/game";
import { charactersRouter } from "./routers/characters";
import { notesRouter } from "./routers/notes";
import { mediaRouter } from "./routers/media";
import { compendiumRouter } from "./routers/compendium";
import { worldsRouter } from "./routers/worlds";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  auth: authRouter,
  users: usersRouter,
  invites: invitesRouter,
  game: gameRouter,
  boards: boardsRouter,
  campaigns: campaignsRouter,
  tokens: tokensRouter,
  zones: zonesRouter,
  initiative: initiativeRouter,
  characters: charactersRouter,
  notes: notesRouter,
  media: mediaRouter,
  compendium: compendiumRouter,
  worlds: worldsRouter,
});

export type AppRouter = typeof appRouter;

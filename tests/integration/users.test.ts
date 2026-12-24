import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  expectTrpcError,
  newContext,
  registerUser,
  teardownTempDb,
  useTempDb,
  type TestDb,
} from "./helpers";

let testDb: TestDb;

beforeEach(() => {
  testDb = useTempDb();
});

afterEach(() => {
  teardownTempDb(testDb);
});

describe("users", () => {
  it("users.list is master-only", async () => {
    const master = await registerUser("boss");
    const player = await registerUser("pawn");

    const asMaster = await newContext(master.cookie);
    const list = await asMaster.caller.users.list();
    expect(list).toHaveLength(2);

    const asPlayer = await newContext(player.cookie);
    await expectTrpcError(asPlayer.caller.users.list(), "FORBIDDEN");

    const anon = await newContext();
    await expectTrpcError(anon.caller.users.list(), "UNAUTHORIZED");
  });

  it("master can change roles; a player cannot", async () => {
    const master = await registerUser("boss");
    const player = await registerUser("pawn");

    const asPlayer = await newContext(player.cookie);
    await expectTrpcError(
      asPlayer.caller.users.setGameRole({ userId: master.id, gameRole: "player" }),
      "FORBIDDEN",
    );

    const asMaster = await newContext(master.cookie);
    const promoted = await asMaster.caller.users.setGameRole({
      userId: player.id,
      gameRole: "master",
    });
    expect(promoted.gameRole).toBe("master");
    // The change is effective immediately for the target's next request.
    const playerNow = await newContext(player.cookie);
    expect((await playerNow.caller.auth.me()).gameRole).toBe("master");
  });

  it("protects the last master transactionally", async () => {
    const master = await registerUser("only");
    const asMaster = await newContext(master.cookie);
    await expectTrpcError(
      asMaster.caller.users.setGameRole({
        userId: master.id,
        gameRole: "player",
      }),
      "CONFLICT",
    );
    // Still a master afterwards.
    expect((await asMaster.caller.auth.me()).gameRole).toBe("master");
  });

  it("allows demoting a master once another master exists", async () => {
    const first = await registerUser("first");
    const second = await registerUser("second");
    const asFirst = await newContext(first.cookie);

    await asFirst.caller.users.setGameRole({
      userId: second.id,
      gameRole: "master",
    });
    const demoted = await asFirst.caller.users.setGameRole({
      userId: first.id,
      gameRole: "player",
    });
    expect(demoted.gameRole).toBe("player");

    // Now second is the last master and is protected again.
    const asSecond = await newContext(second.cookie);
    await expectTrpcError(
      asSecond.caller.users.setGameRole({
        userId: second.id,
        gameRole: "player",
      }),
      "CONFLICT",
    );
  });

  it("revokes an invite automatically when its uses are exhausted", async () => {
    const master = await registerUser("boss");
    const asMaster = await newContext(master.cookie);
    const invite = await asMaster.caller.invites.create(undefined);

    await registerUser("pawn", "password-123", undefined, invite.code);

    const after = (await asMaster.caller.invites.list()).find((row) => row.id === invite.id);
    expect(after?.uses).toBe(1);
    expect(after?.revoked).toBe(true);

    // Повторная регистрация по исчерпанному коду отклоняется.
    const anon = await newContext();
    await expectTrpcError(
      anon.caller.auth.register({ login: "pawn2", password: "password-123", inviteCode: invite.code }),
      "FORBIDDEN",
    );
  });

  it("removes only inactive invites", async () => {
    const master = await registerUser("boss");
    const asMaster = await newContext(master.cookie);

    const active = await asMaster.caller.invites.create(undefined);
    await expectTrpcError(asMaster.caller.invites.remove({ id: active.id }), "CONFLICT");

    const used = await asMaster.caller.invites.create(undefined);
    await registerUser("pawn", "password-123", undefined, used.code);
    await asMaster.caller.invites.remove({ id: used.id });

    const remaining = await asMaster.caller.invites.list();
    expect(remaining.some((row) => row.id === used.id)).toBe(false);
    expect(remaining.some((row) => row.id === active.id)).toBe(true);
  });

  it("setGameRole on a missing user is 404", async () => {
    const master = await registerUser("boss");
    const asMaster = await newContext(master.cookie);
    await expectTrpcError(
      asMaster.caller.users.setGameRole({ userId: 9999, gameRole: "master" }),
      "NOT_FOUND",
    );
  });
});

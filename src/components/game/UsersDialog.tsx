import { Copy, KeyRound, Shield, Swords, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api, invalidateGameState, invalidateInvites, invalidateUsers, trpcErrorMessage } from "@/lib/api";
import type { GameRole, UserDto } from "@/lib/game-contract";
import type { InviteDto } from "@contracts/invites";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

function inviteStatus(invite: InviteDto): { label: string; active: boolean } {
  // Исчерпанный код отзывается автоматически — показываем причину, а не «Отозван».
  if (invite.uses >= invite.maxUses) return { label: "Использован", active: false };
  if (invite.revoked) return { label: "Отозван", active: false };
  if (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) {
    return { label: "Истёк", active: false };
  }
  return { label: "Активен", active: true };
}

function formatDate(iso: string | null): string {
  if (!iso) return "бессрочно";
  return new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function UsersDialog({
  open,
  onOpenChange,
  me,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  me: UserDto;
}) {
  const usersQuery = api.users.list.useQuery(undefined, {
    enabled: open,
    retry: 1,
  });
  const invitesQuery = api.invites.list.useQuery(undefined, {
    enabled: open,
    retry: 1,
  });
  const setRoleMutation = api.users.setGameRole.useMutation();
  const removeUserMutation = api.users.remove.useMutation();
  const createInviteMutation = api.invites.create.useMutation();
  const revokeInviteMutation = api.invites.revoke.useMutation();
  const removeInviteMutation = api.invites.remove.useMutation();

  const changeRole = (userId: number, gameRole: GameRole) => {
    setRoleMutation.mutate(
      { userId, gameRole },
      {
        onSuccess: () => {
          invalidateUsers();
          invalidateGameState();
        },
        onError: (err) => {
          toast.error(trpcErrorMessage(err, "Не удалось изменить роль"));
          invalidateUsers();
        },
      },
    );
  };

  const removeUser = (u: UserDto) => {
    if (!window.confirm(`Удалить пользователя «${u.displayName || u.login}»? Действие необратимо.`)) {
      return;
    }
    removeUserMutation.mutate(
      { id: u.id },
      {
        onSuccess: () => {
          toast.success(`Пользователь «${u.displayName || u.login}» удалён`);
          invalidateUsers();
          invalidateGameState();
        },
        onError: (err) => {
          toast.error(trpcErrorMessage(err, "Не удалось удалить пользователя"));
          invalidateUsers();
        },
      },
    );
  };

  const createInvite = () => {
    createInviteMutation.mutate(undefined, {
      onSuccess: () => {
        invalidateInvites();
      },
      onError: (err) => {
        toast.error(trpcErrorMessage(err, "Не удалось создать приглашение"));
      },
    });
  };

  const revokeInvite = (invite: InviteDto) => {
    revokeInviteMutation.mutate(
      { id: invite.id },
      {
        onSuccess: () => {
          invalidateInvites();
        },
        onError: (err) => {
          toast.error(trpcErrorMessage(err, "Не удалось отозвать приглашение"));
          invalidateInvites();
        },
      },
    );
  };

  // Неактивное приглашение (отозвано/исчерпано/истекло) можно убрать из списка.
  const removeInvite = (invite: InviteDto) => {
    removeInviteMutation.mutate(
      { id: invite.id },
      {
        onSuccess: () => {
          invalidateInvites();
        },
        onError: (err) => {
          toast.error(trpcErrorMessage(err, "Не удалось удалить приглашение"));
          invalidateInvites();
        },
      },
    );
  };

  const inviteLink = (code: string) => `${window.location.origin}/invite/${code}`;

  const copyLink = (code: string) => {
    void navigator.clipboard
      .writeText(inviteLink(code))
      .then(() => toast.success("Ссылка-приглашение скопирована"))
      .catch(() => toast.error("Не удалось скопировать ссылку"));
  };

  const users = usersQuery.data ?? [];
  const invites = invitesQuery.data ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-sm">Пользователи и роли</DialogTitle>
          <DialogDescription className="text-xs">
            Мастер управляет игровыми ролями и аккаунтами. Последнего мастера
            понизить или удалить нельзя; себя удалить нельзя.
          </DialogDescription>
        </DialogHeader>

        {usersQuery.isLoading ? (
          <p className="py-6 text-center text-xs text-muted-foreground">Загрузка…</p>
        ) : usersQuery.isError ? (
          <div className="space-y-2 py-4 text-center">
            <p className="text-xs text-destructive-foreground">
              {trpcErrorMessage(usersQuery.error, "Не удалось загрузить пользователей")}
            </p>
            <button
              type="button"
              className="ui-hover text-xs text-primary underline-offset-2 hover:underline"
              onClick={() => void usersQuery.refetch()}
            >
              Повторить
            </button>
          </div>
        ) : users.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">Пользователей нет</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Имя</TableHead>
                <TableHead className="text-xs">Логин</TableHead>
                <TableHead className="w-32 text-xs">Роль</TableHead>
                <TableHead className="w-10 text-xs" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => {
                const isSelf = u.id === me.id;
                return (
                  <TableRow key={u.id}>
                    <TableCell className="text-xs">
                      <span className="flex items-center gap-1.5">
                        {u.gameRole === "master" ? (
                          <Shield className="size-3.5 text-primary" />
                        ) : (
                          <Swords className="size-3.5 text-muted-foreground" />
                        )}
                        <span className="truncate">{u.displayName || u.login}</span>
                        {isSelf ? (
                          <Badge variant="secondary" className="px-1 text-[10px]">вы</Badge>
                        ) : null}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{u.login}</TableCell>
                    <TableCell>
                      <Select
                        value={u.gameRole}
                        onValueChange={(v) => changeRole(u.id, v as GameRole)}
                        disabled={setRoleMutation.isPending}
                      >
                        <SelectTrigger className="ui-hover h-7 w-28 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="master" className="text-xs">Мастер</SelectItem>
                          <SelectItem value="player" className="text-xs">Игрок</SelectItem>
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="text-right">
                      {!isSelf ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="ui-hover size-7 text-muted-foreground hover:text-destructive-foreground"
                          title={`Удалить ${u.login}`}
                          disabled={removeUserMutation.isPending}
                          onClick={() => removeUser(u)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        <Separator />

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <KeyRound className="size-3.5 text-primary" />
              <h3 className="text-xs font-medium">Приглашения</h3>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ui-hover h-7 text-xs"
              disabled={createInviteMutation.isPending}
              onClick={createInvite}
            >
              Создать ссылку
            </Button>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Регистрация новых игроков — только по ссылке-приглашению. Ссылка
            одноразовая: использованная отзывается автоматически.
          </p>

          {invitesQuery.isLoading ? (
            <p className="py-3 text-center text-xs text-muted-foreground">Загрузка…</p>
          ) : invitesQuery.isError ? (
            <p className="py-3 text-center text-xs text-destructive-foreground">
              {trpcErrorMessage(invitesQuery.error, "Не удалось загрузить приглашения")}
            </p>
          ) : invites.length === 0 ? (
            <p className="py-3 text-center text-xs text-muted-foreground">
              Кодов пока нет — создайте первый
            </p>
          ) : (
            <ul className="space-y-1.5">
              {invites.map((invite) => {
                const status = inviteStatus(invite);
                return (
                  <li
                    key={invite.id}
                    className="flex items-center justify-between gap-2 rounded-sm border border-border px-2 py-1.5"
                  >
                    <div className="min-w-0">
                      <button
                        type="button"
                        className="ui-hover font-mono text-xs text-primary underline-offset-2 hover:underline"
                        title="Скопировать ссылку"
                        onClick={() => copyLink(invite.code)}
                      >
                        <Copy className="mr-1 inline size-3" />
                        /invite/{invite.code}
                      </button>
                      <p className="text-[10px] text-muted-foreground">
                        {invite.uses}/{invite.maxUses} исп. · до {formatDate(invite.expiresAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge
                        variant={status.active ? "secondary" : "outline"}
                        className="px-1 text-[10px]"
                      >
                        {status.label}
                      </Badge>
                      {status.active ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="ui-hover size-6 text-muted-foreground hover:text-destructive-foreground"
                          title="Отозвать код"
                          disabled={revokeInviteMutation.isPending}
                          onClick={() => revokeInvite(invite)}
                        >
                          <X className="size-3" />
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="ui-hover size-6 text-muted-foreground hover:text-destructive-foreground"
                          title="Удалить из списка"
                          disabled={removeInviteMutation.isPending}
                          onClick={() => removeInvite(invite)}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

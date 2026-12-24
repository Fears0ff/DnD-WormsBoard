import { useState } from "react";
import { Shield, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { trpcErrorMessage } from "@/lib/api";
import type { WorldDto, WorldEntityReferenceDto, WorldPermissionDto } from "@contracts/worlds";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { invalidateWorlds } from "./WorldsDialog";

export function WorldPermissionsDialog({ open, onOpenChange, world, permissions }: {
  open: boolean; onOpenChange: (open: boolean) => void; world: WorldDto; permissions: WorldPermissionDto[];
}) {
  const usersQuery = trpc.users.list.useQuery(undefined, { enabled: open, retry: 1 });
  // Скоупы прав — опубликованные локации, список грузится с сервера.
  const scopesQuery = trpc.worlds.listOptions.useQuery(
    { worldId: world.id, types: ["territory", "region", "city", "place"], publishedOnly: true },
    { enabled: open, retry: 1 },
  );
  const [userId, setUserId] = useState("");
  const [scope, setScope] = useState("world");
  const [canAdd, setCanAdd] = useState(true);
  const [canEdit, setCanEdit] = useState(false);
  const setPermission = trpc.worlds.setPermission.useMutation();
  const removePermission = trpc.worlds.removePermission.useMutation();
  const users = (usersQuery.data ?? []).filter((user) => user.gameRole !== "master");
  const scopes = scopesQuery.data ?? [];
  const userName = (id: number) => usersQuery.data?.find((user) => user.id === id)?.displayName || `Пользователь #${id}`;
  // Человекочитаемая область прав: полный путь от корня
  // («Королевство / Долина / Таверна»), а не одно имя — в плоском списке
  // одноимённые локации неотличимы. Предок вне списка (скрыт/не опубликован)
  // обрывает цепочку, циклы parentId обрываются по seen.
  const scopeById = new Map(scopes.map((entity) => [entity.id, entity]));
  const scopePath = (entity: WorldEntityReferenceDto): string => {
    const parts = [entity.name];
    const seen = new Set<number>([entity.id]);
    let cursor = entity;
    while (cursor.parentId !== null) {
      const parent = scopeById.get(cursor.parentId);
      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      parts.unshift(parent.name);
      cursor = parent;
    }
    return parts.join(" / ");
  };
  const sortedScopes = [...scopes].sort((a, b) => scopePath(a).localeCompare(scopePath(b), "ru"));
  const scopeOptions: ComboboxOption[] = [
    { value: "world", label: "Весь мир" },
    ...sortedScopes.map((entity) => ({ value: String(entity.id), label: scopePath(entity) })),
  ];
  const scopeName = (id: number | null) => {
    if (id === null) return "Весь мир";
    const entity = scopeById.get(id);
    return entity ? scopePath(entity) : `Запись #${id}`;
  };
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-xl">
    <DialogHeader><DialogTitle className="flex items-center gap-2 text-sm"><Shield className="size-4 text-primary" /> Права в мире «{world.name}»</DialogTitle><DialogDescription className="text-xs">Права на ветку автоматически распространяются на все дочерние записи.</DialogDescription></DialogHeader>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5"><Label className="text-xs">Аккаунт</Label><Select value={userId} onValueChange={setUserId}><SelectTrigger className="w-full"><SelectValue placeholder="Выберите пользователя" /></SelectTrigger><SelectContent>{users.map((user) => <SelectItem key={user.id} value={String(user.id)}>{user.displayName || user.login}</SelectItem>)}</SelectContent></Select></div>
      <div className="space-y-1.5"><Label className="text-xs">Область прав</Label><Combobox value={scope} onChange={setScope} options={scopeOptions} placeholder="Выберите область" /></div>
    </div>
    <div className="flex gap-5"><label className="flex cursor-pointer items-center gap-2 text-xs"><Checkbox checked={canAdd} onCheckedChange={(value) => setCanAdd(value === true)} /> Добавление</label><label className="flex cursor-pointer items-center gap-2 text-xs"><Checkbox checked={canEdit} onCheckedChange={(value) => setCanEdit(value === true)} /> Редактирование и удаление</label></div>
    <Button size="sm" disabled={!userId || (!canAdd && !canEdit) || setPermission.isPending} onClick={() => setPermission.mutate({ worldId: world.id, userId: Number(userId), entityId: scope === "world" ? null : Number(scope), canAdd, canEdit }, { onSuccess: () => { invalidateWorlds(); toast.success("Права сохранены"); }, onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось сохранить права")) })}>Выдать права</Button>
    <ScrollArea className="max-h-56 rounded-md border"><div className="divide-y">{permissions.map((permission) => <div key={permission.id} className="flex items-center gap-2 p-2 text-xs"><div className="min-w-0 flex-1"><p className="font-medium">{userName(permission.userId)}</p><p className="truncate text-[10px] text-muted-foreground">{scopeName(permission.entityId)}</p></div><span>{[permission.canAdd ? "добавление" : "", permission.canEdit ? "редактирование" : ""].filter(Boolean).join(", ")}</span><Button variant="ghost" size="icon" className="size-7" aria-label="Отозвать права" onClick={() => removePermission.mutate({ id: permission.id }, { onSuccess: invalidateWorlds, onError: (error) => toast.error(trpcErrorMessage(error, "Не удалось отозвать права")) })}><Trash2 className="size-3.5" /></Button></div>)}{!permissions.length ? <p className="p-4 text-center text-xs text-muted-foreground">Дополнительные права ещё не выданы.</p> : null}</div></ScrollArea>
    <DialogFooter><Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Закрыть</Button></DialogFooter>
  </DialogContent></Dialog>;
}

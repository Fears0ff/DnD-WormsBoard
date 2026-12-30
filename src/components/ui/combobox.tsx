import { useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export interface ComboboxOption {
  value: string;
  label: string;
}

/**
 * Выпадающий список с активным поиском: для длинных списков (локации,
 * фракции мира), где обычный Select заставляет листать.
 * idleOptions — комбинированный режим: при пустом вводе показывается этот
 * «полочный» список (например, отфильтрованный родителем каскад), а после
 * ввода текста поиск идёт по полному набору options (сквозной поиск).
 */
export function Combobox({
  value,
  onChange,
  options,
  idleOptions,
  placeholder = "Выберите…",
  searchPlaceholder = "Поиск…",
  emptyText = "Ничего не найдено.",
}: {
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  idleOptions?: ComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  // Выбранный вариант ищем в обоих списках: он мог прийти из сквозного поиска.
  const selected = options.find((option) => option.value === value)
    ?? idleOptions?.find((option) => option.value === value);
  const idle = idleOptions !== undefined && !search.trim();
  const visibleOptions = idle ? idleOptions : options;
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="ui-hover h-9 w-full justify-between gap-2 px-3 text-sm font-normal"
        >
          <span className="min-w-0 truncate">{selected?.label ?? placeholder}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0">
        <Command>
          <CommandInput placeholder={searchPlaceholder} value={search} onValueChange={setSearch} />
          <CommandList>
            {!idle ? <CommandEmpty>{emptyText}</CommandEmpty> : null}
            {idle && !visibleOptions.length ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                Начните вводить, чтобы найти…
              </p>
            ) : null}
            <CommandGroup>
              {visibleOptions.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.label}
                  onSelect={() => {
                    onChange(option.value);
                    setOpen(false);
                    setSearch("");
                  }}
                >
                  <Check
                    className={cn(
                      "size-3.5 shrink-0",
                      option.value === value ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <span className="truncate">{option.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

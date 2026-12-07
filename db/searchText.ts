/**
 * Нормализация текста для регистронезависимого поиска по SQLite.
 *
 * SQLite lower() без ICU не складывает кириллицу, тогда как JS
 * String.prototype.toLowerCase() следует Unicode-правилам. Поэтому
 * нормализованная копия поисковых полей хранится в отдельных колонках
 * (compendium_items.name_lower, world_entities.search_lower) и
 * поддерживается на запись в репозиториях; существующие строки заполняет
 * миграция 0008 этим же кодом — правила сравнения идентичны клиентским
 * (toLocaleLowerCase в русской локали совпадает с toLowerCase для кириллицы).
 */

export function lowerSearchText(value: string): string {
  return value.toLowerCase();
}

/** Нормализованное имя карточки компендиума. */
export function compendiumNameLower(name: string): string {
  return lowerSearchText(name);
}

export interface WorldSearchFields {
  name: string;
  description: string;
  race: string;
  role: string;
}

/**
 * Поисковая строка записи мира: те же поля и тот же разделитель, что у
 * клиентского фильтра (`${name} ${description} ${race} ${role}`).
 */
export function worldEntitySearchLower(fields: WorldSearchFields): string {
  return lowerSearchText(
    `${fields.name} ${fields.description} ${fields.race} ${fields.role}`,
  );
}

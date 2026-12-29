import type { ReactNode } from "react";
import { ChevronRight, LockKeyhole, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { boardImageUrl } from "@/lib/media";
import type { CharacterCardReference, CharacterHiddenField } from "@contracts/worldCharacterProfiles";
import type { WorldEntityDetailsDto } from "@contracts/worlds";
import { characterCardData } from "./characterCardData";

interface WorldCharacterCardProps {
  details: WorldEntityDetailsDto;
  onOpenImage: (key: string) => void;
  onSelectEntity?: (id: number) => void;
}

function PrivateMark() {
  return <LockKeyhole className="wbc-card-lock" aria-label="Только мастеру" />;
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="wbc-card-meta-row"><dt>{label}</dt><dd>{children}</dd></div>;
}

function Reference({ item, onSelect }: { item: CharacterCardReference; onSelect?: (id: number) => void }) {
  return <span className="wbc-card-reference">
    {onSelect ? <Button type="button" variant="link" className="wbc-card-ref-button" onClick={() => onSelect(item.id)}>{item.name}</Button> : <span>{item.name}</span>}
    {item.visibility === "master" ? <PrivateMark /> : null}
  </span>;
}

function TextSection({ title, value, hidden }: { title: string; value: string; hidden: boolean }) {
  if (!value.trim()) return null;
  return <section className="wbc-card-section">
    <h4>{title}{hidden ? <PrivateMark /> : null}</h4>
    <p className="wbc-card-body-text">{value}</p>
  </section>;
}

/** Отрисовывает исключительно данные, уже разрешённые сервером. */
export function WorldCharacterCard({ details, onOpenImage, onSelectEntity }: WorldCharacterCardProps) {
  const profile = characterCardData(details);
  const portraitKey = profile.imageKey;
  const isHidden = (field: CharacterHiddenField) => profile.hiddenFields.includes(field);
  const initials = details.entity.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] ?? "").join("").toUpperCase();
  const scalar = (label: string, value: string, field: CharacterHiddenField) => value.trim() ? (
    <MetaRow label={label}>{value}{isHidden(field) ? <PrivateMark /> : null}</MetaRow>
  ) : null;
  return <article className="wbc-character-card">
    <div className="wbc-card-hero">
      <div className="wbc-card-portrait">
        {portraitKey ? (
          <Button type="button" variant="ghost" className="wbc-card-portrait-button" onClick={() => onOpenImage(portraitKey)} aria-label={`Увеличить портрет: ${details.entity.name}`}>
            <img src={boardImageUrl(portraitKey)} alt={`Портрет: ${details.entity.name}`} />
          </Button>
        ) : <div className="wbc-card-placeholder"><span>{initials || <UserRound />}</span><small>Нет портрета</small></div>}
        {isHidden("imageKey") ? <span className="wbc-card-portrait-lock"><PrivateMark /></span> : null}
      </div>
      <div className="wbc-card-identity">
        <h3 className="wbc-card-name">{details.entity.name}</h3>
        {profile.role.trim() ? <p className="wbc-card-role">{profile.role}{isHidden("role") ? <PrivateMark /> : null}</p> : null}
        <dl className="wbc-card-meta">
          {scalar("Другие имена", profile.aliases, "aliases")}
          {scalar("Раса", profile.race, "race")}
          {scalar("Пол", profile.gender, "gender")}
          {scalar("Возраст", profile.age, "age")}
          {scalar("Статус", profile.statusText, "statusText")}
          {profile.primaryLocation ? <MetaRow label="Локация">
            <Reference item={profile.primaryLocation} onSelect={onSelectEntity} />
            {isHidden("parentId") && profile.primaryLocation.visibility !== "master" ? <PrivateMark /> : null}
          </MetaRow> : null}
          {profile.locations.length ? <MetaRow label={profile.primaryLocation ? "Другие локации" : "Локации"}>
            <ul className="wbc-card-stack">{profile.locations.map((location) => <li key={location.id}>
              <Reference item={location} onSelect={onSelectEntity} />
              {location.note ? <small>{location.note}</small> : null}
            </li>)}</ul>
          </MetaRow> : null}
          {profile.factions.length ? <MetaRow label="Фракции">
            <ul className="wbc-card-stack">{profile.factions.map((faction) => <li key={faction.id}>
              <Reference item={faction} onSelect={onSelectEntity} />
              {faction.former ? <span className="wbc-card-former">Бывшая</span> : null}
              {faction.role ? <small>{faction.role}</small> : null}
            </li>)}</ul>
          </MetaRow> : null}
        </dl>
        {profile.summary.trim() ? <p className="wbc-card-summary">{profile.summary}{isHidden("summary") ? <PrivateMark /> : null}</p> : null}
      </div>
    </div>
    <TextSection title="Внешность" value={profile.appearance} hidden={isHidden("appearance")} />
    <TextSection title="Характер" value={profile.personality} hidden={isHidden("personality")} />
    <TextSection title="Биография" value={profile.biography} hidden={isHidden("description")} />
    {profile.masterNotes?.trim() ? <details className="wbc-card-master">
      <summary>Информация мастера <PrivateMark /></summary>
      <p className="wbc-card-body-text">{profile.masterNotes}</p>
    </details> : null}
    {profile.events.length ? <section className="wbc-card-section">
      <h4>Хронология</h4>
      <ul className="wbc-card-stack">{profile.events.map((event) => <li key={event.id}>
        <Reference item={event} onSelect={onSelectEntity} />
        {event.dateLabel ? <small>{event.dateLabel}</small> : null}
        {event.note ? <p className="wbc-card-body-text">{event.note}</p> : null}
      </li>)}</ul>
    </section> : null}
    {profile.relationships.length ? <section className="wbc-card-section">
      <h4>Связанные персонажи</h4>
      <div className="wbc-card-relations">{profile.relationships.map((relation) => {
        const content = <>
          <span className="wbc-card-avatar">{relation.imageKey ? <img src={boardImageUrl(relation.imageKey)} alt="" /> : <UserRound />}</span>
          <span className="wbc-card-relation-text"><strong>{relation.name}{relation.visibility === "master" ? <PrivateMark /> : null}</strong>{relation.label ? <small>{relation.label}</small> : null}</span>
          {onSelectEntity ? <ChevronRight className="size-4" aria-hidden="true" /> : null}
        </>;
        return onSelectEntity
          ? <Button key={relation.id} type="button" variant="outline" className="wbc-card-relation" onClick={() => onSelectEntity(relation.id)}>{content}</Button>
          : <div key={relation.id} className="wbc-card-relation">{content}</div>;
      })}</div>
    </section> : null}
  </article>;
}

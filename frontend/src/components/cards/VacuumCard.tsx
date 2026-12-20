import { PillCard } from "./PillCard";
import { useEntity } from "@/hooks/useEntity";
import type { CardComponentProps } from "./CardRegistry";
import { moreInfoHandler } from "./moreInfo";

export function VacuumCard({ card, callService, onCardAction }: CardComponentProps) {
  const entity = useEntity(card.entity);
  const name = (entity?.attributes?.friendly_name as string) || card.entity;
  const state = entity?.state || "docked";
  const battery = entity?.attributes?.battery_level as number | undefined;
  const isCleaning = state === "cleaning";

  const toggle = () => {
    callService("vacuum", isCleaning ? "stop" : "start", {}, { entity_id: card.entity });
  };

  return (
    <PillCard
      entityId={card.entity}
      onMoreInfo={moreInfoHandler(card.entity, onCardAction)}
      label={name}
      value={state}
      icon="inventory"
      isOn={isCleaning}
      barValue={battery}
      onClick={toggle}
      cardType="vacuum"
    />
  );
}

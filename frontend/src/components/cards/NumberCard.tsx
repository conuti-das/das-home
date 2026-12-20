import { PillCard } from "./PillCard";
import { useEntity } from "@/hooks/useEntity";
import type { CardComponentProps } from "./CardRegistry";
import { moreInfoHandler } from "./moreInfo";

export function NumberCard({ card, onCardAction }: CardComponentProps) {
  const entity = useEntity(card.entity);
  const name = (entity?.attributes?.friendly_name as string) || card.entity;
  const value = entity?.state || "0";
  const unit = (entity?.attributes?.unit_of_measurement as string) || "";

  return (
    <PillCard
      entityId={card.entity}
      onMoreInfo={moreInfoHandler(card.entity, onCardAction)}
      label={name}
      value={value}
      symbol={unit}
      icon="number-sign"
      variant="small"
      cardType="number"
    />
  );
}

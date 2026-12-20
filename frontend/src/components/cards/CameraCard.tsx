import { PillCard } from "./PillCard";
import { useEntity } from "@/hooks/useEntity";
import type { CardComponentProps } from "./CardRegistry";
import { moreInfoHandler } from "./moreInfo";

export function CameraCard({ card, onCardAction }: CardComponentProps) {
  const entity = useEntity(card.entity);
  const name = (entity?.attributes?.friendly_name as string) || card.entity;
  const state = entity?.state || "idle";

  return (
    <PillCard
      entityId={card.entity}
      onMoreInfo={moreInfoHandler(card.entity, onCardAction)}
      label={name}
      value={state}
      icon="camera"
      isOn={state === "recording"}
      cardType="camera"
    />
  );
}

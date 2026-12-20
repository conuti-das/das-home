import { PillCard } from "./PillCard";
import { useEntity } from "@/hooks/useEntity";
import type { CardComponentProps } from "./CardRegistry";
import { moreInfoHandler } from "./moreInfo";

export function HumidifierCard({ card, callService, onCardAction }: CardComponentProps) {
  const entity = useEntity(card.entity);
  const name = (entity?.attributes?.friendly_name as string) || card.entity;
  const isOn = entity?.state === "on";
  const humidity = entity?.attributes?.humidity as number | undefined;

  const toggle = () => {
    callService("humidifier", "toggle", {}, { entity_id: card.entity });
  };

  return (
    <PillCard
      entityId={card.entity}
      onMoreInfo={moreInfoHandler(card.entity, onCardAction)}
      label={name}
      value={humidity !== undefined ? `${humidity}` : isOn ? "On" : "Off"}
      symbol={humidity !== undefined ? "%" : undefined}
      icon="blur"
      isOn={isOn}
      onClick={toggle}
      cardType="humidifier"
    />
  );
}

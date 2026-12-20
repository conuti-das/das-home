import type { CardComponentProps } from "./CardRegistry";

/** Popup id of the unified entity detail ("more-info") popup. */
export const ENTITY_DETAIL_POPUP = "entity-detail";

/**
 * Handler that opens the unified detail popup for `entityId`, or undefined
 * when there is no entity or no popup host (e.g. card previews).
 */
export function moreInfoHandler(
  entityId: string | undefined,
  onCardAction: CardComponentProps["onCardAction"],
): (() => void) | undefined {
  if (!entityId || !onCardAction) return undefined;
  return () => onCardAction(ENTITY_DETAIL_POPUP, { entityId });
}

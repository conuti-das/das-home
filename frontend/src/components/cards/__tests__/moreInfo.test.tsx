/** Tap / hold / right-click on PillCards opens the unified detail popup. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useEntityStore } from "@/stores/entityStore";
import { useDashboardStore } from "@/stores/dashboardStore";
import type { CardItem, EntityState } from "@/types";
import { getCardComponent } from "../CardRegistry";
import "../index";

function ent(entity_id: string, state: string, attributes: Record<string, unknown> = {}): EntityState {
  return { entity_id, state, attributes, last_changed: "", last_updated: "" };
}

function card(type: string, entity: string): CardItem {
  return { id: `c-${type}`, type, entity, size: "1x1", config: {} } as CardItem;
}

function renderCard(type: string, entity: EntityState) {
  useEntityStore.setState({ entities: new Map([[entity.entity_id, entity]]) });
  const Comp = getCardComponent(type)!;
  const callService = vi.fn();
  const onCardAction = vi.fn();
  const { container } = render(
    <Comp card={card(type, entity.entity_id)} callService={callService} onCardAction={onCardAction} />,
  );
  const el = container.querySelector(".pill-card") as HTMLElement;
  return { el, callService, onCardAction };
}

beforeEach(() => {
  vi.useFakeTimers();
  useDashboardStore.setState({ editMode: false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("more-info on cards", () => {
  it("display cards (sensor) open the detail popup on tap", () => {
    const { el, onCardAction } = renderCard("sensor", ent("sensor.demo_temp", "21", { unit_of_measurement: "°C" }));
    fireEvent.click(el);
    expect(onCardAction).toHaveBeenCalledWith("entity-detail", { entityId: "sensor.demo_temp" });
  });

  it("toggle cards keep tap = toggle, hold opens detail without toggling", () => {
    const { el, callService, onCardAction } = renderCard("switch", ent("switch.demo_plug", "off"));
    fireEvent.click(el);
    expect(callService).toHaveBeenCalledTimes(1);
    expect(onCardAction).not.toHaveBeenCalled();

    fireEvent.pointerDown(el, { pointerType: "touch", clientX: 5, clientY: 5 });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    fireEvent.pointerUp(el);
    fireEvent.click(el); // click that follows the hold is swallowed
    expect(onCardAction).toHaveBeenCalledWith("entity-detail", { entityId: "switch.demo_plug" });
    expect(callService).toHaveBeenCalledTimes(1);
  });

  it("a short press or a drag does not open the popup", () => {
    const { el, onCardAction } = renderCard("switch", ent("switch.demo_plug", "off"));
    fireEvent.pointerDown(el, { pointerType: "touch", clientX: 0, clientY: 0 });
    act(() => {
      vi.advanceTimersByTime(200);
    });
    fireEvent.pointerUp(el);
    fireEvent.pointerDown(el, { pointerType: "touch" });
    fireEvent.pointerLeave(el); // finger slides off the card (scroll/drag)
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(onCardAction).not.toHaveBeenCalled();
  });

  it("right-click opens the popup", () => {
    const { el, onCardAction } = renderCard("lock", ent("lock.demo_door", "locked"));
    fireEvent.contextMenu(el);
    expect(onCardAction).toHaveBeenCalledWith("entity-detail", { entityId: "lock.demo_door" });
  });

  it("edit mode does not open the popup", () => {
    useDashboardStore.setState({ editMode: true });
    const { el, onCardAction } = renderCard("sensor", ent("sensor.demo_temp", "21"));
    fireEvent.click(el);
    fireEvent.contextMenu(el);
    expect(onCardAction).not.toHaveBeenCalled();
  });

  it("unavailable entities still open the popup", () => {
    const { el, onCardAction } = renderCard("binary_sensor", ent("binary_sensor.demo_window", "unavailable"));
    fireEvent.click(el);
    expect(onCardAction).toHaveBeenCalledWith("entity-detail", { entityId: "binary_sensor.demo_window" });
  });
});

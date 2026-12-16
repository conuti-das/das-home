import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { clearHistoryCache, useEntityHistory, useSensorHistory } from "../useSensorHistory";

function mockFetch(impl: (url: string) => Promise<Response> | Response) {
  const fn = vi.fn((url: RequestInfo | URL) => Promise.resolve(impl(String(url))));
  vi.stubGlobal("fetch", fn);
  return fn;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("useEntityHistory (HA history via /api/history, mocked)", () => {
  beforeEach(() => {
    clearHistoryCache();
    vi.spyOn(console, "debug").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads points and states for the requested window", async () => {
    const fetchMock = mockFetch(() =>
      json({
        entity_id: "sensor.demo_temp",
        points: [{ t: 1, v: 20 }, { t: 2, v: 21 }],
        states: [{ t: 1, s: "20" }, { t: 2, s: "21" }],
      }),
    );
    const { result } = renderHook(() => useEntityHistory("sensor.demo_temp", 168));
    await waitFor(() => expect(result.current.points).toHaveLength(2));
    expect(result.current.states).toHaveLength(2);
    expect(result.current.error).toBe(false);
    expect(fetchMock.mock.calls[0][0]).toContain("entity_id=sensor.demo_temp&hours=168");
  });

  it("drops malformed and non-finite entries", async () => {
    mockFetch(() =>
      json({
        points: [{ t: 1, v: null }, { t: "x", v: 2 }, { t: 3, v: 4 }, null],
        states: [{ t: 1, s: 5 }, { t: 2, s: "on" }],
      }),
    );
    const { result } = renderHook(() => useEntityHistory("sensor.x"));
    await waitFor(() => expect(result.current.points).toEqual([{ t: 3, v: 4 }]));
    expect(result.current.states).toEqual([{ t: 2, s: "on" }]);
  });

  it("flags an error when HA is unavailable (503)", async () => {
    mockFetch(() => json({ detail: "HA unavailable" }, 503));
    const { result } = renderHook(() => useEntityHistory("sensor.x"));
    await waitFor(() => expect(result.current.error).toBe(true));
    expect(result.current.points).toEqual([]);
    expect(result.current.loading).toBe(false);
  });

  it("does not fetch without an entity id", () => {
    const fetchMock = mockFetch(() => json({}));
    const { result } = renderHook(() => useEntityHistory(undefined));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.points).toEqual([]);
  });

  it("shares the cache with the card sparkline hook", async () => {
    const fetchMock = mockFetch(() => json({ points: [{ t: 1, v: 1 }, { t: 2, v: 2 }], states: [] }));
    const a = renderHook(() => useSensorHistory("sensor.shared", 24));
    await waitFor(() => expect(a.result.current).toHaveLength(2));
    const b = renderHook(() => useEntityHistory("sensor.shared", 24));
    expect(b.result.current.points).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

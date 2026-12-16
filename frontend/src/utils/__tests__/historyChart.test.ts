import { describe, expect, it } from "vitest";
import {
  buildTimeline,
  cleanPoints,
  formatDuration,
  formatNumber,
  linePath,
  numericStats,
  stateDurations,
  stateLabel,
} from "../historyChart";

describe("numericStats", () => {
  it("computes min/max/avg/last over finite points only", () => {
    const s = numericStats([
      { t: 3, v: 30 },
      { t: 1, v: 10 },
      { t: 2, v: NaN },
      { t: 4, v: Infinity },
      { t: 2, v: 20 },
    ]);
    expect(s).toEqual({ min: 10, max: 30, avg: 20, last: 30 });
  });

  it("returns undefined without usable points", () => {
    expect(numericStats([])).toBeUndefined();
    expect(numericStats([{ t: 1, v: NaN }])).toBeUndefined();
  });
});

describe("linePath", () => {
  it("is empty for fewer than two finite points or an empty window", () => {
    expect(linePath([{ t: 1, v: 1 }], 0, 10, 100, 50)).toBe("");
    expect(linePath([{ t: 1, v: 1 }, { t: 2, v: NaN }], 0, 10, 100, 50)).toBe("");
    expect(linePath([{ t: 1, v: 1 }, { t: 2, v: 2 }], 10, 10, 100, 50)).toBe("");
  });

  it("maps time to x and draws a flat series in the middle", () => {
    const d = linePath([{ t: 0, v: 5 }, { t: 10, v: 5 }], 0, 10, 100, 50);
    expect(d).toBe("M0.0,25.0 L100.0,25.0");
    expect(d).not.toMatch(/NaN|Infinity/);
  });

  it("never emits NaN coordinates", () => {
    const d = linePath(
      [{ t: -5, v: 1 }, { t: 3, v: NaN }, { t: 5, v: 9 }, { t: 50, v: 4 }],
      0,
      10,
      100,
      50,
    );
    expect(d.startsWith("M0.0,")).toBe(true);
    expect(d).not.toMatch(/NaN|Infinity/);
    expect(cleanPoints([{ t: NaN, v: 1 }])).toEqual([]);
  });
});

describe("buildTimeline", () => {
  it("clips to the window, carries the prior state in and merges repeats", () => {
    const segs = buildTimeline(
      [
        { t: -100, s: "off" },
        { t: 20, s: "on" },
        { t: 40, s: "on" },
        { t: 60, s: "unavailable" },
        { t: 90, s: "off" },
      ],
      0,
      100,
    );
    expect(segs.map((s) => [s.state, s.from, s.to])).toEqual([
      ["off", 0, 20],
      ["on", 20, 60],
      ["unavailable", 60, 90],
      ["off", 90, 100],
    ]);
    expect(segs[2].unavailable).toBe(true);
    expect(segs.reduce((a, s) => a + s.fraction, 0)).toBeCloseTo(1);
    expect(stateDurations(segs)[0]).toEqual({ state: "on", seconds: 40 });
  });

  it("is empty for no states, NaN timestamps or an empty window", () => {
    expect(buildTimeline([], 0, 10)).toEqual([]);
    expect(buildTimeline([{ t: NaN, s: "on" }], 0, 10)).toEqual([]);
    expect(buildTimeline([{ t: 1, s: "on" }], 10, 10)).toEqual([]);
  });
});

describe("formatting", () => {
  it("formats durations", () => {
    expect(formatDuration(45 * 60)).toBe("45 min");
    expect(formatDuration(2 * 3600)).toBe("2 h");
    expect(formatDuration(3 * 3600 + 20 * 60)).toBe("3 h 20 min");
    expect(formatDuration(52 * 3600)).toBe("2 T 4 h");
    expect(formatDuration(NaN)).toBe("—");
  });

  it("formats numbers and never prints NaN", () => {
    expect(formatNumber(21.456)).toBe("21,5");
    expect(formatNumber(NaN)).toBe("—");
    expect(formatNumber(undefined)).toBe("—");
  });

  it("labels known states in German and passes unknown ones through", () => {
    expect(stateLabel("on")).toBe("An");
    expect(stateLabel("unavailable")).toBe("Nicht verfügbar");
    expect(stateLabel("eco")).toBe("eco");
  });
});

import { describe, expect, it } from "vitest";
import { MELODY_HZ, MELODY_SECONDS, meterFrom, meterMessage, micProblem, micProblemText, rms } from "@/lib/audio-test";

describe("audio test", () => {
  it("the melody lasts 10 seconds", () => {
    expect(MELODY_HZ).toHaveLength(20);
    expect(MELODY_SECONDS).toBe(10);
  });
  it("rms of silence is 0 and of a full-scale square is 1", () => {
    expect(rms([])).toBe(0);
    expect(rms([0, 0, 0])).toBe(0);
    expect(rms([1, -1, 1, -1])).toBe(1);
  });
  it("the bar scales speech and clamps", () => {
    expect(meterFrom(0)).toBe(0);
    expect(meterFrom(0.1)).toBeCloseTo(0.4);
    expect(meterFrom(0.9)).toBe(1);
    expect(meterFrom(-1)).toBe(0);
  });
  it("tells a refused microphone from a missing one", () => {
    expect(micProblem({ name: "NotAllowedError" })).toBe("denied");
    expect(micProblem({ name: "NotFoundError" })).toBe("unavailable");
    expect(micProblem(new Error("x"))).toBe("unavailable");
    expect(micProblemText("denied")).toMatch(/allow the microphone/);
  });
  it("the message follows the level", () => {
    expect(meterMessage(0, 0)).toMatch(/Waiting/);
    expect(meterMessage(0.5, 0.5)).toBe("We can hear you.");
    expect(meterMessage(0.01, 0.5)).toMatch(/We heard you/);
  });
});

import { describe, expect, it } from "vitest";
import { inTurn } from "./inturn";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("inTurn", () => {
  it("runs one key's jobs one after another, other keys alongside, and goes on after a failure", async () => {
    const log: string[] = [];
    const job = (name: string, ms: number, fail = false) => async () => {
      log.push(`${name}+`);
      await tick(ms);
      log.push(`${name}-`);
      if (fail) throw new Error(name);
      return name;
    };
    const a1 = inTurn("a", job("a1", 20, true));
    const a2 = inTurn("a", job("a2", 1));
    const b = inTurn("b", job("b", 5));
    await expect(a1).rejects.toThrow("a1");
    expect(await a2).toBe("a2");
    expect(await b).toBe("b");
    expect(log.indexOf("a2+")).toBeGreaterThan(log.indexOf("a1-")); // a2 waited for a1
    expect(log.indexOf("b+")).toBeLessThan(log.indexOf("a1-")); // b did not
  });
});

import { expect, it } from "vitest";
import { kaspiPhone, normalizePhone } from "./format";

it("takes +7 in any writing and other countries' numbers with their «+» (30.12.2026)", () => {
  expect(["+7 777 100 66 67", "8 (777) 100-66-67", "77771006667", "+7 912 345 67 89"].map(normalizePhone)).toEqual(["+77771006667", "+77771006667", "+77771006667", "+79123456789"]);
  expect(["+996 555 123 456", "+998 (90) 123-45-67", "+971 50 123 4567", "+1 202 555 0100"].map(normalizePhone)).toEqual(["+996555123456", "+998901234567", "+971501234567", "+12025550100"]);
  // short, too long, no «+» (an ИИН, a БИН), «+8…» for «8…»
  expect(["+7 777 100 66", "+7 777 100 66 671", "+996 555", "996555123456", "001231500123", "+8 777 100 66 67", "+1234567890123456", ""].map(normalizePhone)).toEqual(Array(8).fill(null));
  expect(["8 777 100 66 67", "+996 555 123 456"].map(kaspiPhone)).toEqual(["+77771006667", null]);
});

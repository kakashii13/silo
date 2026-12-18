import { expect, it, vi } from "vitest";
import { combinedAnswer, combinedPlan, type Plan } from "../src/combined.js";
import { FakeAi, FakeStore } from "./helpers/fakes.js";

const local: Plan = { services: ["notes", "tasks"], topic: "" };
const now = new Date("2026-12-17T14:00:00Z");
async function setup() {
  const store = new FakeStore();
  const ai = new FakeAi();
  const cap = await store.createCapture(
    {
      source: "web",
      external_message_ids: [],
      raw_text: "secreto",
      forwarded_meta: { overrides: { isPrivate: true } },
    },
    [],
  );
  await store.insertItem({
    scope: "work",
    kind: "note",
    status: "open",
    title: "secreto",
    capture_id: cap.id,
  });
  await store.insertItem({
    scope: "personal",
    kind: "note",
    status: "open",
    title: "casa",
  });
  await store.insertItem({
    scope: "work",
    kind: "note",
    status: "open",
    title: "Atlas",
  });
  await store.insertItem({
    scope: "work",
    kind: "task",
    status: "open",
    title: "Confirmar",
  });
  return {
    store,
    ai,
    ask: (question = "Estado", plan = local) =>
      combinedAnswer(store, "", "work", question, plan, now, "UTC", ai),
  };
}
it("detecta fuentes y tema sin desviar consultas simples", () => {
  expect(combinedPlan("¿Qué dicen mis notas y correos sobre Atlas?")).toEqual({
    services: ["notes", "gmail"],
    topic: "Atlas",
  });
  expect(combinedPlan("combina mis notas")).toBeUndefined();
  expect(combinedPlan("correos pendientes de respuesta")).toBeUndefined();
});
it("excluye privados y otros ámbitos incluso del prompt", async () => {
  const { ai, ask } = await setup();
  const answer = vi
    .spyOn(ai, "answer")
    .mockResolvedValue(
      JSON.stringify({
        points: [{ text: "Confirmar Atlas", refs: [1, 2], proposal: true }],
      }),
    );
  const result = await ask();
  expect(result.answer).toContain("[1] [2]");
  expect(result.references.map((r) => r.title)).toEqual(["Atlas", "Confirmar"]);
  expect(answer.mock.calls[0]![0].user).not.toMatch(/secreto|casa/);
});
it("rechaza citas inventadas y conserva fuentes disponibles", async () => {
  const { ai, ask } = await setup();
  vi.spyOn(ai, "answer").mockResolvedValue(
    JSON.stringify({
      points: [{ text: "inventado", refs: [99], proposal: false }],
    }),
  );
  const result = await ask("estado", {
    services: ["notes", "gmail"],
    topic: "",
  });
  expect(result.answer).toContain("Atlas");
  expect(result.answer).not.toContain("inventado");
  expect(result.warnings.join(" ")).toMatch(/Gmail.*validar/);
});
it("no consulta IA ante ámbitos incompatibles, privados o fechas inválidas", async () => {
  const { ai, ask } = await setup();
  for (const q of ["notas personales", "#privado", "2026-44-55"])
    expect((await ask(q)).references).toHaveLength(0);
  expect(ai.answerCalls).toHaveLength(0);
});

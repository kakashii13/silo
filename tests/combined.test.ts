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
  const answer = vi.spyOn(ai, "answer").mockResolvedValue(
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

it("reintenta una sola vez y conserva el mismo contexto", async () => {
  const { ai, ask } = await setup();
  const call = vi
    .spyOn(ai, "answer")
    .mockResolvedValueOnce("error")
    .mockResolvedValueOnce(
      JSON.stringify({
        points: [{ text: "Atlas", refs: [1], proposal: false }],
      }),
    );
  const result = await ask("Plan de acción");
  expect(result.answer).toContain("Atlas [1]");
  expect(call.mock.calls.map(([req]) => req.combined)).toEqual([
    "initial",
    "retry",
  ]);
  expect(call.mock.calls[0]![0].user).toEqual(call.mock.calls[1]![0].user);
});
it("no multiplica errores del proveedor", async () => {
  const { ai, ask } = await setup();
  const call = vi.spyOn(ai, "answer").mockRejectedValue(new Error("privado"));
  const result = await ask();
  expect(call).toHaveBeenCalledTimes(1);
  expect(result.warnings.join()).toContain("La IA no respondió");
  expect(JSON.stringify(result)).not.toContain("privado");
});
it("amplía el contexto y prioriza vencimientos y términos de la consulta", async () => {
  const { store } = await setup();
  for (let i = 0; i < 10; i++)
    await store.insertItem({
      scope: "work",
      kind: "task",
      status: "open",
      title: "Otra " + i,
    });
  await store.insertItem({
    scope: "work",
    kind: "task",
    status: "open",
    title: "Pago Atlas",
    due_at: now,
  });
  for (const [question, count] of [
    ["Estado", 4],
    ["Prioridades Atlas", 8],
  ] as const) {
    const result = await combinedAnswer(
      store,
      "",
      "work",
      question,
      local,
      now,
      "UTC",
    );
    const tasks = result.references.filter((r) => r.service === "tasks");
    expect(tasks).toHaveLength(count);
    expect(tasks[0]?.title).toBe("Pago Atlas");
  }
});
it("la síntesis y su reintento comparten tarea y se avisa el rechazo", async () => {
  const { ai, ask } = await setup();
  const reject = vi.fn();
  Object.assign(ai, { rejectTask: reject });
  const point = (refs: number[]) =>
    JSON.stringify({ points: [{ text: "Confirmar Atlas", refs, proposal: true }] });
  const answer = vi
    .spyOn(ai, "answer")
    .mockResolvedValueOnce(point([99]))
    .mockResolvedValueOnce(point([1, 2]));
  await ask();
  const ids = answer.mock.calls.map(([req]) => req.taskId);
  expect(ids).toEqual([expect.any(String), ids[0]]);
  expect(reject.mock.calls).toEqual([[ids[0]]]);
});

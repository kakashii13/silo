import { afterEach, beforeEach, vi, it, expect } from "vitest";
import { FakeAi, FakeStore } from "./helpers/fakes.js";
import { memory } from "../src/conversation.js";
import { combinedAnswer } from "../src/combined.js";
import { googleOwner } from "../src/http/google.js";
import { redact, identify } from "../src/operational.js";

const owner = googleOwner({ method: "token" });
beforeEach(() => {
  vi.stubEnv("GOOGLE_VAULT_KEY", Buffer.alloc(32, 8).toString("base64"));
});
afterEach(() => {
  vi.unstubAllEnvs();
});
it("oculta datos en pregunta, evidencia y salida y recuerda solo correcciones consentidas", async () => {
  const store = new FakeStore(),
    ai = new FakeAi();
  const session = memory(store, owner, "work");
  const project = await store.createProject({
    name: "Proyecto Demo",
    slug: "demo",
    aliases: ["Coral"],
    scope: "work",
  });
  const pii = "Afiliada Ana Ejemplo DNI 12.345.678 prueba@example.org";
  await store.insertItem({
    scope: "work",
    kind: "note",
    title: "Coral " + pii,
    status: "open",
  });
  const call = vi
    .spyOn(ai, "answer")
    .mockResolvedValue(
      JSON.stringify({
        points: [
          {
            kind: "commitment",
            text: pii,
            refs: [1],
            priority: "normal",
            status: "possibly_resolved",
          },
        ],
      }),
    );
  const ask = () =>
    combinedAnswer(
      store,
      owner,
      "work",
      "Estado " + pii,
      { services: ["notes", "tasks"], topic: "" },
      new Date(),
      "UTC",
      ai,
    );
  const result = await ask();
  expect(JSON.stringify([result, call.mock.calls])).not.toMatch(
    /Ana Ejemplo|12.345.678|prueba@example/,
  );
  const point = ("insights" in result ? result.insights : [])![0]!;
  expect(point.projectId).toBe(project.id);
  const fix = {
    area: "work",
    scope: "work",
    key: point.key,
    projectId: null,
    status: "resolved",
    priority: "low",
  } as const;
  expect(await session.correct(fix)).toBe(false);
  await session.change({
    action: "preferences",
    enabled: true,
    style: "normal",
  });
  expect(await session.correct(fix)).toBe(true);
  expect(await ask()).toMatchObject({
    insights: [{ status: "resolved", priority: "low" }],
  });
  expect(await memory(store, owner, "personal").corrections()).toEqual([]);
  expect(
    await store.getSetting("conversation:v1:" + owner + ":work"),
  ).not.toContain(point.key);
  await session.change({ action: "clear" });
  expect(await session.corrections()).toEqual([]);
  expect(await ask()).toMatchObject({
    insights: [{ status: "possibly_resolved" }],
  });
  expect(identify([project], "personal", "Coral")).toBeUndefined();
  expect(identify([project], "work", "Coralina")).toBeUndefined();
});
it("filtra documentos, teléfonos y correos sin eliminar fechas", () => {
  const text = redact(
    "DNI 12345678 +54 11 1234 5678 demo@example.com 2026-12-18",
  );
  expect(text).not.toMatch(/1234|example/);
  expect(text).toContain("2026-12-18");
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  runBriefs,
  readFeed,
  runReminderTick,
  MAX_ATTEMPTS,
  type BriefSources,
} from "../src/reminders/briefs.js";
import { FakeStore, FakeMessenger } from "./helpers/fakes.js";
import { silentLogger } from "../src/logger.js";
import { googleOwner, vault, type Account } from "../src/http/google.js";
import { MUTED_UNTIL_KEY } from "../src/reminders/dispatcher.js";

const zone = "America/Argentina/Buenos_Aires";
const owner = googleOwner({ method: "token" });
const schedule = {
  timezone: zone,
  quietHoursStart: "23:00",
  quietHoursEnd: "07:00",
  workHoursStart: "08:00",
  workHoursEnd: "18:00",
  workDays: [1, 2, 3, 4, 5],
};
// Jueves 17/12/2026; Buenos Aires es UTC-3.
const at = (local: string, tz = "-03:00") =>
  new Date("2026-12-17T" + local + ":00" + tz);

beforeEach(() => {
  vi.stubEnv("GOOGLE_TELEGRAM_OWNER", owner);
  vi.stubEnv("GOOGLE_VAULT_KEY", Buffer.alloc(32, 7).toString("base64"));
});
afterEach(() => vi.unstubAllEnvs());

function setup(
  prefs: Record<string, unknown>,
  opts: {
    text?: string;
    meetings?: BriefSources["meetings"];
    tz?: string;
    quiet?: [string, string];
  } = {},
) {
  const store = new FakeStore();
  const messenger = new FakeMessenger();
  let clock = at("09:00");
  const summary = vi.fn<BriefSources["summary"]>(
    async () => opts.text ?? "Resumen privado del día",
  );
  const meetings = vi.fn<BriefSources["meetings"]>(
    opts.meetings ?? (async () => []),
  );
  const deps = {
    store,
    messenger,
    logger: silentLogger,
    chatId: 1,
    now: () => clock,
    schedule: {
      ...schedule,
      timezone: opts.tz ?? zone,
      ...(opts.quiet
        ? { quietHoursStart: opts.quiet[0], quietHoursEnd: opts.quiet[1] }
        : {}),
    },
  };
  const ready = store.setSetting("brief:" + owner, prefs);
  return {
    store,
    messenger,
    summary,
    meetings,
    setNow: (d: Date) => (clock = d),
    prefs: (next: Record<string, unknown> | null) =>
      store.setSetting("brief:" + owner, next),
    run: async () => {
      await ready;
      await runBriefs(deps, { summary, meetings });
    },
  };
}

it("recupera un horario perdido dentro de la ventana y no fuera de ella", async () => {
  const late = setup({ times: ["09:00"] });
  late.setNow(at("09:20"));
  await late.run();
  expect(await readFeed(late.store, owner)).toHaveLength(1);

  const tooLate = setup({ times: ["09:00"] });
  tooLate.setNow(at("09:45"));
  await tooLate.run();
  expect(await readFeed(tooLate.store, owner)).toHaveLength(0);
  expect(tooLate.summary).not.toHaveBeenCalled();
});

it("recupera un horario de ayer cerca de medianoche", async () => {
  const t = setup({ times: ["22:50"], weekdays: false }, {});
  t.setNow(new Date("2026-12-17T22:55:00-03:00"));
  await t.run();
  expect(await readFeed(t.store, owner)).toHaveLength(1);
  // 23:10 es silencio nocturno: no corre nada aunque esté dentro de la ventana.
  const quiet = setup({ times: ["22:50"], weekdays: false });
  quiet.setNow(new Date("2026-12-17T23:10:00-03:00"));
  await quiet.run();
  expect(quiet.summary).not.toHaveBeenCalled();
});

it("no recupera horarios que cayeron en silencio nocturno o durante /silencio", async () => {
  const night = setup({ times: ["06:50"] });
  night.setNow(at("07:05"));
  await night.run();
  expect(night.summary).not.toHaveBeenCalled();

  const muted = setup({ times: ["09:00"] });
  await muted.store.setSetting(MUTED_UNTIL_KEY, at("09:10").toISOString());
  muted.setNow(at("09:15"));
  await muted.run();
  expect(muted.summary).not.toHaveBeenCalled();

  const mutedNow = setup({ times: ["09:00"] });
  await mutedNow.store.setSetting(MUTED_UNTIL_KEY, at("12:00").toISOString());
  await mutedNow.run();
  expect(mutedNow.summary).not.toHaveBeenCalled();
  expect(await mutedNow.store.getSetting("brief-lock:" + owner)).toBeNull();
});

it("usa la zona horaria configurada y respeta días hábiles", async () => {
  const madrid = setup({ times: ["13:00"] }, { tz: "Europe/Madrid" });
  madrid.setNow(new Date("2026-12-17T12:05:00Z")); // 13:05 en Madrid, 09:05 en Buenos Aires
  await madrid.run();
  expect(await readFeed(madrid.store, owner)).toHaveLength(1);

  const saturday = setup({ times: ["09:00"] });
  saturday.setNow(new Date("2026-12-19T09:05:00-03:00"));
  await saturday.run();
  expect(saturday.summary).not.toHaveBeenCalled();
});

it("respeta el ámbito en la consulta y en el feed", async () => {
  const t = setup({ times: ["09:00"], area: "work" });
  await t.run();
  expect(t.summary.mock.calls[0]?.[2]).toBe("work");
  expect((await readFeed(t.store, owner))[0]?.area).toBe("work");
});

it("reintenta solo los fragmentos de Telegram pendientes sin duplicar la web", async () => {
  // El escape HTML (& → &amp;) hace que 3500 caracteres ocupen varios mensajes.
  const long = Array.from(
    { length: 6 },
    (_, i) => "Línea " + i + " " + "&".repeat(560),
  ).join("\n");
  const t = setup({ times: ["09:00"], channel: "both" }, { text: long });
  const original = t.messenger.send.bind(t.messenger);
  let calls = 0;
  vi.spyOn(t.messenger, "send").mockImplementation(async (...args) => {
    calls++;
    if (calls === 2) throw new Error("Telegram caído");
    return original(...args);
  });
  await t.run();
  expect(t.messenger.messages).toHaveLength(1);
  expect(await readFeed(t.store, owner)).toHaveLength(1);

  t.setNow(at("09:01"));
  await t.run();
  const texts = t.messenger.messages.map((m) => m.text);
  expect(texts.length).toBeGreaterThan(2);
  expect(new Set(texts).size).toBe(texts.length); // ningún fragmento repetido
  expect(t.summary).toHaveBeenCalledTimes(1); // se reutiliza el texto guardado
  expect(await readFeed(t.store, owner)).toHaveLength(1);

  t.setNow(at("09:02"));
  await t.run();
  expect(t.messenger.messages.map((m) => m.text)).toEqual(texts);
});

it("no duplica la web si se cae justo después de escribir el feed", async () => {
  const t = setup({ times: ["09:00"] });
  const original = t.store.setSetting.bind(t.store);
  let crashed = false;
  vi.spyOn(t.store, "setSetting").mockImplementation(async (key, value) => {
    await original(key, value);
    if (key === "brief-feed:" + owner && !crashed) {
      crashed = true;
      throw new Error("conexión perdida");
    }
  });
  await t.run();
  expect(crashed).toBe(true);
  t.setNow(at("09:01"));
  await t.run();
  expect(await readFeed(t.store, owner)).toHaveLength(1);
  expect(
    JSON.stringify(await t.store.getSetting("brief-delivery:" + owner)),
  ).toContain('"done":true');
});

it("los reintentos están acotados por intentos y plazo", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" });
  vi.spyOn(t.messenger, "send").mockRejectedValue(new Error("caído"));
  for (let i = 0; i < MAX_ATTEMPTS + 3; i++) {
    t.setNow(new Date(at("09:00").getTime() + i * 60_000));
    await t.run();
  }
  expect(t.messenger.send).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  const raw = JSON.stringify(
    await t.store.getSetting("brief-delivery:" + owner),
  );
  expect(raw).toContain('"failed":true');
});

it("migra el estado anterior sin reenviar lo ya entregado", async () => {
  const t = setup({ times: ["09:00"] });
  await t.store.setSetting("brief-delivery:" + owner, {
    date: "2026-12-17",
    sent: ["09:00"],
  });
  t.setNow(at("09:05"));
  await t.run();
  expect(t.summary).not.toHaveBeenCalled();
});

it("no guarda el texto en claro y lo borra al terminar", async () => {
  const t = setup(
    { times: ["09:00"], channel: "telegram" },
    { text: "Reunión confidencial con Dirección" },
  );
  vi.spyOn(t.messenger, "send").mockRejectedValueOnce(new Error("caído"));
  await t.run();
  const pending = JSON.stringify(
    await t.store.getSetting("brief-delivery:" + owner),
  );
  expect(pending).not.toContain("confidencial");
  expect(pending).toContain('"text"');
  t.setNow(at("09:01"));
  await t.run();
  const done = JSON.stringify(
    await t.store.getSetting("brief-delivery:" + owner),
  );
  expect(done).not.toContain('"text"');
  expect(t.messenger.messages.map((m) => m.text)).toEqual([
    "Reunión confidencial con Dirección",
  ]);
});

it("evita entregas concurrentes en el mismo proceso y entre instancias", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" });
  await Promise.all([t.run(), t.run(), t.run()]);
  expect(t.messenger.messages).toHaveLength(1);

  const other = setup({ times: ["09:00"] });
  await other.store.setSetting("brief-lock:" + owner, {
    token: "otra",
    until: at("09:02").toISOString(),
  });
  await other.run();
  expect(other.summary).not.toHaveBeenCalled();
});

it("avisa reuniones próximas una sola vez y recupera el chequeo tras un reinicio", async () => {
  const meeting = {
    account: "b@example.test",
    eventId: "e1",
    date: "2026-12-17T09:15:00-03:00",
    title: "Planificación",
  };
  const t = setup(
    { before: true, channel: "telegram" },
    {
      meetings: async () => [
        meeting,
        { ...meeting, eventId: "libre", free: true },
        { ...meeting, eventId: "dia", date: "2026-12-17" },
      ],
    },
  );
  t.setNow(at("09:02")); // minuto no múltiplo de 5, pero sin chequeo previo
  await t.run();
  expect(t.messenger.messages).toHaveLength(1);
  expect(t.messenger.messages[0]?.text).toContain("Planificación");
  t.setNow(at("09:05"));
  await t.run();
  expect(t.meetings).toHaveBeenCalledTimes(2);
  expect(t.messenger.messages).toHaveLength(1);
  t.setNow(at("09:06"));
  await t.run();
  expect(t.meetings).toHaveBeenCalledTimes(2);
});

it("no avisa reuniones que ya empezaron ni reintenta después del inicio", async () => {
  const meeting = {
    account: "a@example.test",
    eventId: "e2",
    date: "2026-12-17T09:03:00-03:00",
    title: "Daily",
  };
  const t = setup(
    { before: true, channel: "telegram" },
    { meetings: async () => [meeting] },
  );
  vi.spyOn(t.messenger, "send").mockRejectedValue(new Error("caído"));
  await t.run();
  t.setNow(at("09:04"));
  await t.run();
  t.setNow(at("09:05"));
  await t.run();
  expect(t.messenger.send).toHaveBeenCalledTimes(1);
});

// --- Segunda iteración: purga por preferencias/vínculos, generación acotada, reserva y reloj ---

const state = async (t: { store: FakeStore }) =>
  JSON.stringify(await t.store.getSetting("brief-delivery:" + owner));
const key = () => Buffer.from(process.env.GOOGLE_VAULT_KEY!, "base64");
function link(store: FakeStore, accounts: Partial<Account>[]) {
  const full = accounts.map((a, i) => ({
    id: "sub-" + i,
    email: "cuenta" + i + "@example.test",
    scope: "work" as const,
    services: ["calendar", "gmail"] as Account["services"],
    refresh: "r" + i,
    ...a,
  }));
  return store.setSetting(owner, vault(key(), owner).seal(full));
}

it("cancela y purga pendientes al cambiar canal o área, sin enviar", async () => {
  for (const change of [{ channel: "web" }, { area: "personal" }]) {
    const t = setup(
      { times: ["09:00"], channel: "telegram" },
      { text: "Texto privado" },
    );
    vi.spyOn(t.messenger, "send").mockRejectedValueOnce(new Error("caído"));
    await t.run();
    expect(await state(t)).toContain('"text"');
    await t.prefs({ times: ["09:00"], channel: "telegram", ...change });
    t.setNow(at("09:01"));
    await t.run();
    expect(t.messenger.messages).toHaveLength(0);
    expect(await readFeed(t.store, owner)).toHaveLength(0);
    const raw = await state(t);
    expect(raw).toContain('"cancelled":true');
    expect(raw).not.toContain('"text"');
    expect(t.summary).toHaveBeenCalledTimes(1);
  }
});

it("cancela al quitar el horario, al desactivar reuniones o al borrar las preferencias", async () => {
  const slot = setup({ times: ["09:00", "18:00"], channel: "telegram" });
  vi.spyOn(slot.messenger, "send").mockRejectedValueOnce(new Error("caído"));
  await slot.run();
  await slot.prefs({ times: ["18:00"], channel: "telegram" });
  slot.setNow(at("09:01"));
  await slot.run();
  expect(slot.messenger.messages).toHaveLength(0);
  expect(await state(slot)).not.toContain('"text"');

  const meeting = {
    account: "a@example.test",
    eventId: "m",
    date: "2026-12-17T09:10:00-03:00",
    title: "Comité",
  };
  const m = setup(
    { before: true, channel: "telegram" },
    { meetings: async () => [meeting] },
  );
  vi.spyOn(m.messenger, "send").mockRejectedValueOnce(new Error("caído"));
  await m.run();
  await m.prefs({ before: false, channel: "telegram" });
  m.setNow(at("09:01"));
  await m.run();
  expect(m.messenger.messages).toHaveLength(0);
  expect(await state(m)).not.toContain('"text"');

  // Sin preferencias no se envía, pero el texto pendiente no queda guardado (aun en silencio nocturno).
  const gone = setup({ times: ["09:00"], channel: "telegram" });
  vi.spyOn(gone.messenger, "send").mockRejectedValueOnce(new Error("caído"));
  await gone.run();
  await gone.prefs(null);
  gone.setNow(at("23:30"));
  await gone.run();
  expect(await state(gone)).not.toContain('"text"');
  expect(await gone.store.getSetting("brief-lock:" + owner)).toBeNull();
});

it("al desconectar o cambiar permisos descarta el texto: regenera si no empezó, cancela si ya salió algo", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" });
  await link(t.store, [{}, { scope: "personal" }]);
  t.summary.mockResolvedValueOnce("Correo de la cuenta desvinculada");
  vi.spyOn(t.messenger, "send").mockRejectedValueOnce(new Error("caído"));
  await t.run();
  await link(t.store, [{}]); // desconecta la segunda cuenta
  t.setNow(at("09:01"));
  await t.run();
  expect(t.summary).toHaveBeenCalledTimes(2);
  expect(t.messenger.messages.map((m) => m.text)).toEqual([
    "Resumen privado del día",
  ]);

  // Renovar el token con los mismos permisos no invalida; quitar Gmail sí.
  const renew = setup({ times: ["09:00"], channel: "telegram" });
  await link(renew.store, [{}]);
  vi.spyOn(renew.messenger, "send").mockRejectedValueOnce(new Error("caído"));
  await renew.run();
  await link(renew.store, [{ refresh: "nuevo" }]);
  renew.setNow(at("09:01"));
  await renew.run();
  expect(renew.summary).toHaveBeenCalledTimes(1);

  const meeting = {
    account: "a@example.test",
    eventId: "m",
    date: "2026-12-17T09:10:00-03:00",
    title: "Reservado",
  };
  const m = setup(
    { before: true, channel: "telegram" },
    { meetings: async () => [meeting] },
  );
  await link(m.store, [{}]);
  vi.spyOn(m.messenger, "send").mockRejectedValueOnce(new Error("caído"));
  await m.run();
  await link(m.store, [{ services: ["calendar"] }]);
  m.setNow(at("09:01"));
  await m.run();
  expect(m.messenger.messages).toHaveLength(0);
  const raw = await state(m);
  expect(raw).toContain('"cancelled":true');
  expect(raw).not.toContain('"text"');
  // La huella guardada no expone identificadores ni correos.
  expect(raw).not.toContain("sub-0");
});

it("las fallas de generación cuentan como intentos y quedan acotadas", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" });
  t.summary.mockRejectedValue(new Error("Google caído"));
  for (let i = 0; i < MAX_ATTEMPTS + 4; i++) {
    t.setNow(new Date(at("09:00").getTime() + i * 60_000));
    await t.run();
  }
  expect(t.summary).toHaveBeenCalledTimes(MAX_ATTEMPTS);
  expect(await state(t)).toContain('"failed":true');
});

it("regenera un resumen sin texto fuera de la ventana de recuperación pero dentro del plazo", async () => {
  const t = setup({ times: ["09:00"] });
  t.summary.mockResolvedValueOnce(undefined);
  await t.run();
  expect(await readFeed(t.store, owner)).toHaveLength(0);
  t.setNow(at("09:50")); // fuera de los 30 minutos de recuperación, dentro de los 120 de reintento
  await t.run();
  expect(t.summary).toHaveBeenCalledTimes(2);
  expect(await readFeed(t.store, owner)).toHaveLength(1);
  // Pasado el plazo no se genera más.
  const late = setup({ times: ["09:00"] });
  late.summary.mockResolvedValueOnce(undefined);
  await late.run();
  late.setNow(at("11:05"));
  await late.run();
  expect(late.summary).toHaveBeenCalledTimes(1);
  expect(await state(late)).toContain('"failed":true');
});

it("un horario de ayer se resume con la fecha del horario, también al regenerarlo", async () => {
  const t = setup(
    { times: ["23:50"], weekdays: false },
    { quiet: ["02:00", "06:00"] },
  );
  t.summary.mockResolvedValueOnce(undefined);
  t.setNow(new Date("2026-12-16T23:55:00-03:00"));
  await t.run();
  t.setNow(new Date("2026-12-17T00:40:00-03:00"));
  await t.run();
  const when = t.summary.mock.calls[1]?.[3];
  expect(when?.toISOString()).toBe(
    new Date("2026-12-16T23:50:00-03:00").toISOString(),
  );
  expect(await readFeed(t.store, owner)).toHaveLength(1);
});

it("revalida reserva, plazo y preferencias con el reloj actual tras generar", async () => {
  // La generación tarda más que la reserva: no envía; la corrida siguiente sí.
  const slow = setup({ times: ["09:00"], channel: "telegram" });
  slow.summary.mockImplementationOnce(async () => {
    slow.setNow(at("09:10"));
    return "Lento";
  });
  await slow.run();
  expect(slow.messenger.messages).toHaveLength(0);
  await slow.run();
  // Con nueva reserva entrega una sola vez (el texto puede reutilizarse o regenerarse según lo persistido).
  expect(slow.messenger.messages).toHaveLength(1);

  // Otra instancia tomó la reserva mientras se generaba: no envía ni pisa su reserva.
  const stolen = setup({ times: ["09:00"], channel: "telegram" });
  stolen.summary.mockImplementationOnce(async () => {
    await stolen.store.setSetting("brief-lock:" + owner, {
      token: "otra",
      until: at("09:05").toISOString(),
    });
    return "Robado";
  });
  await stolen.run();
  expect(stolen.messenger.messages).toHaveLength(0);
  expect(await stolen.store.getSetting("brief-lock:" + owner)).toEqual({
    token: "otra",
    until: at("09:05").toISOString(),
  });

  // Cambian las preferencias durante la generación: se cancela.
  const changed = setup({ times: ["09:00"], channel: "telegram" });
  changed.summary.mockImplementationOnce(async () => {
    await changed.prefs({ times: ["09:00"], channel: "web" });
    return "Ya no corresponde";
  });
  await changed.run();
  expect(changed.messenger.messages).toHaveLength(0);
  expect(await readFeed(changed.store, owner)).toHaveLength(0);
  expect(await state(changed)).toContain('"cancelled":true');

  // Empieza /silencio durante la generación: no envía y queda pendiente.
  const muted = setup({ times: ["09:00"], channel: "telegram" });
  muted.summary.mockImplementationOnce(async () => {
    await muted.store.setSetting(MUTED_UNTIL_KEY, at("09:30").toISOString());
    return "Silenciado";
  });
  await muted.run();
  expect(muted.messenger.messages).toHaveLength(0);
  expect(await state(muted)).not.toContain('"done":true');
});

it("el tick aísla recordatorios y resúmenes pero informa la falla al job", async () => {
  const briefs = vi.fn(async () => undefined);
  const log = vi.fn();
  await expect(
    runReminderTick(
      async () => Promise.reject(new Error("dispatcher")),
      briefs,
      log,
    ),
  ).rejects.toThrow("dispatcher");
  expect(briefs).toHaveBeenCalledTimes(1);

  const dispatch = vi.fn(async () => 3);
  await expect(
    runReminderTick(
      dispatch,
      async () => Promise.reject(new Error("google")),
      log,
    ),
  ).rejects.toThrow("google");
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledTimes(1);

  await expect(
    runReminderTick(
      async () => Promise.reject(new Error("primero")),
      async () => Promise.reject(new Error("segundo")),
      log,
    ),
  ).rejects.toThrow("primero");
  expect(log).toHaveBeenCalledTimes(2);
});

it("descarta lo generado si los vínculos o el plazo cambian mientras se genera", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" });
  await link(t.store, [{}, { scope: "personal" }]);
  t.summary.mockImplementationOnce(async () => {
    await link(t.store, [{}]);
    return "Incluye la cuenta desconectada";
  });
  await t.run();
  expect(t.messenger.messages).toHaveLength(0);
  expect(await state(t)).not.toContain('"text"');
  t.setNow(at("09:01"));
  await t.run();
  expect(t.messenger.messages.map((m) => m.text)).toEqual([
    "Resumen privado del día",
  ]);

  // Generación que termina pasado el plazo (aún con reserva vigente): no se envía.
  const late = setup({ times: ["09:00"], channel: "telegram" });
  late.summary.mockResolvedValueOnce(undefined);
  await late.run();
  late.setNow(at("10:59"));
  late.summary.mockImplementationOnce(async () => {
    late.setNow(at("11:01"));
    return "Tarde";
  });
  await late.run();
  expect(late.messenger.messages).toHaveLength(0);
  expect(await state(late)).toContain('"failed":true');
});

// --- Tercera iteración: revalidación entre fragmentos y competencia por la reserva ---

/** Texto que telegramSummary parte en varios fragmentos (el escape HTML infla los "&"). */
const multipart = Array.from(
  { length: 6 },
  (_, i) => "Línea " + i + " " + "&".repeat(560),
).join("\n");

/** Ejecuta `between` después del primer fragmento enviado. */
function afterFirst(t: ReturnType<typeof setup>, between: () => unknown) {
  const original = t.messenger.send.bind(t.messenger);
  let calls = 0;
  vi.spyOn(t.messenger, "send").mockImplementation(async (...args) => {
    const r = await original(...args);
    if (++calls === 1) await between();
    return r;
  });
}
const record = async (t: { store: FakeStore }) =>
  Object.values(
    ((await t.store.getSetting("brief-delivery:" + owner)) as {
      items: Record<string, Record<string, unknown>>;
    }).items,
  )[0]!;

it("entre fragmentos: un cambio de preferencias o vínculos detiene el resto sin marcarlo entregado", async () => {
  const prefsChange = setup(
    { times: ["09:00"], channel: "telegram" },
    { text: multipart },
  );
  afterFirst(prefsChange, () =>
    prefsChange.prefs({ times: ["09:00"], channel: "web" }),
  );
  await prefsChange.run();
  expect(prefsChange.messenger.messages).toHaveLength(1);
  let rec = await record(prefsChange);
  expect(rec).toMatchObject({ cancelled: true, sent: 1 });
  expect(rec.fragments).toBeGreaterThan(1);
  expect(rec).not.toHaveProperty("text");
  prefsChange.setNow(at("09:01"));
  await prefsChange.run();
  expect(prefsChange.messenger.messages).toHaveLength(1);

  const unlinked = setup(
    { times: ["09:00"], channel: "telegram" },
    { text: multipart },
  );
  await link(unlinked.store, [{}, { scope: "personal" }]);
  afterFirst(unlinked, () => link(unlinked.store, [{}]));
  await unlinked.run();
  expect(unlinked.messenger.messages).toHaveLength(1);
  rec = await record(unlinked);
  expect(rec).toMatchObject({ cancelled: true, sent: 1 });
  expect(rec).not.toHaveProperty("text");
});

it("entre fragmentos: silencio o plazo vencido detienen; el silencio retoma sin duplicar", async () => {
  const muted = setup(
    { times: ["09:00"], channel: "telegram" },
    { text: multipart },
  );
  afterFirst(muted, () =>
    muted.store.setSetting(MUTED_UNTIL_KEY, at("09:10").toISOString()),
  );
  await muted.run();
  expect(muted.messenger.messages).toHaveLength(1);
  const rec = await record(muted);
  expect(rec).toMatchObject({ sent: 1 });
  expect(rec).not.toHaveProperty("done");
  expect(rec).toHaveProperty("text");
  muted.setNow(at("09:11"));
  await muted.run();
  const texts = muted.messenger.messages.map((m) => m.text);
  expect(texts.length).toBe((await record(muted)).fragments);
  expect(new Set(texts).size).toBe(texts.length);
  expect(await record(muted)).toMatchObject({ done: true });

  const expired = setup(
    { times: ["09:00"], channel: "telegram" },
    { text: multipart },
  );
  // Primero sin texto; se regenera a las 10:59 y el plazo (11:00) vence entre fragmentos, con reserva vigente.
  expired.summary.mockResolvedValueOnce(undefined);
  await expired.run();
  expired.setNow(at("10:59"));
  afterFirst(expired, () => expired.setNow(new Date(at("11:00").getTime() + 30_000)));
  await expired.run();
  expect(expired.messenger.messages).toHaveLength(1);
  expect(await record(expired)).toMatchObject({ failed: true, sent: 1 });
});

it("después de publicar en la web revalida antes del primer fragmento de Telegram", async () => {
  const t = setup({ times: ["09:00"], channel: "both" }, { text: multipart });
  const original = t.store.setSetting.bind(t.store);
  vi.spyOn(t.store, "setSetting").mockImplementation(async (k, v) => {
    await original(k, v);
    if (k === "brief-feed:" + owner)
      await original("brief:" + owner, { times: ["09:00"], channel: "web" });
  });
  await t.run();
  expect(await readFeed(t.store, owner)).toHaveLength(1);
  expect(t.messenger.messages).toHaveLength(0);
  expect(await record(t)).toMatchObject({ web: true, cancelled: true, sent: 0 });
});

it("entre fragmentos: si cambia el dueño configurado se detiene sin tocar el registro", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" }, { text: multipart });
  afterFirst(t, () => vi.stubEnv("GOOGLE_TELEGRAM_OWNER", "otro"));
  await t.run();
  expect(t.messenger.messages).toHaveLength(1);
  const rec = await record(t);
  expect(rec).toMatchObject({ sent: 1 });
  expect(rec).not.toHaveProperty("done");
});

it("competencia: si otra instancia toma la reserva entre fragmentos, se detiene y no pisa su estado", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" }, { text: multipart });
  const theirs = { token: "otra", until: at("09:30").toISOString() };
  afterFirst(t, async () => {
    await t.store.setSetting("brief-lock:" + owner, theirs);
    await t.store.setSetting("brief-delivery:" + owner, { v: 2, items: {}, marca: "otra" });
  });
  await t.run();
  expect(t.messenger.messages).toHaveLength(1);
  expect(await t.store.getSetting("brief-lock:" + owner)).toEqual(theirs);
  expect(await t.store.getSetting("brief-delivery:" + owner)).toEqual({
    v: 2,
    items: {},
    marca: "otra",
  });
});

it("competencia: una consulta de agenda lenta que pierde la reserva no escribe estado al terminar", async () => {
  const theirs = { token: "otra", until: at("09:30").toISOString() };
  const t = setup(
    { before: true, channel: "telegram" },
    {
      meetings: async () => {
        // Mientras tanto, la reserva vence y otra instancia la toma y guarda su estado.
        t.setNow(at("09:06"));
        await t.store.setSetting("brief-lock:" + owner, theirs);
        await t.store.setSetting("brief-delivery:" + owner, { v: 2, items: {}, marca: "otra" });
        return [
          {
            account: "a@example.test",
            eventId: "x",
            date: "2026-12-17T09:10:00-03:00",
            title: "Tarde",
          },
        ];
      },
    },
  );
  await t.run();
  expect(t.messenger.messages).toHaveLength(0);
  expect(await t.store.getSetting("brief-lock:" + owner)).toEqual(theirs);
  expect(await t.store.getSetting("brief-delivery:" + owner)).toEqual({
    v: 2,
    items: {},
    marca: "otra",
  });
});

it("competencia: tras un error de envío con la reserva perdida, el catch no guarda", async () => {
  const t = setup({ times: ["09:00"], channel: "telegram" });
  const theirs = { token: "otra", until: at("09:30").toISOString() };
  vi.spyOn(t.messenger, "send").mockImplementation(async () => {
    await t.store.setSetting("brief-lock:" + owner, theirs);
    await t.store.setSetting("brief-delivery:" + owner, { v: 2, items: {}, marca: "otra" });
    throw new Error("Telegram caído");
  });
  await t.run();
  expect(await t.store.getSetting("brief-delivery:" + owner)).toEqual({
    v: 2,
    items: {},
    marca: "otra",
  });
  expect(await t.store.getSetting("brief-lock:" + owner)).toEqual(theirs);
});

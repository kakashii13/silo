import { linkedAccounts, vault } from "../http/google.js";
import type { Store } from "../domain.js";
import { z } from "zod";
import { DateTime } from "luxon";
import type { RitualDeps } from "./rituals.js";
import { getMutedUntil } from "./dispatcher.js";
import { isMuted, isQuietHours } from "../time.js";
import { askGoogle, workspace } from "../http/workspace.js";
import { telegramSummary } from "../summary.js";
import { createHash, createHmac } from "node:crypto";
import { storeBriefLease, type BriefLease } from "../db/brief-lease.js";

export const briefSchema = z.object({
  times: z
    .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/))
    .max(5)
    .default([]),
  area: z.enum(["all", "personal", "work"]).default("all"),
  weekdays: z.boolean().default(true),
  exclude: z.boolean().default(false),
  before: z.boolean().default(false),
  channel: z.enum(["web", "telegram", "both"]).default("web"),
});
type Prefs = z.infer<typeof briefSchema>;
type Area = Prefs["area"];
type Channel = Prefs["channel"];
/** `id` es opcional: las entradas anteriores a esta versión no lo tienen. */
type Feed = { at: string; text: string; area: string; id?: string }[];

/** Un horario perdido (reinicio, caída) se recupera solo dentro de esta ventana. */
export const CATCHUP_MINUTES = 30;
/** Una entrega ya iniciada se reintenta hasta este plazo desde su horario. */
export const RETRY_MINUTES = 120;
export const MAX_ATTEMPTS = 6;
/** Aviso previo: reuniones que empiezan dentro de este margen. */
export const MEETING_LEAD_MINUTES = 16;
const MEETING_CHECK_MINUTES = 5;
const LEASE_MS = 3 * 60_000;
const KEEP_MS = 2 * 24 * 60 * 60_000;
const MAX_RECORDS = 200;
const FEED_SIZE = 5;

/** Progreso de una entrega. El texto queda cifrado porque puede incluir correos y reuniones. */
type Delivery = {
  kind: "slot" | "meeting";
  due: string;
  expires: string;
  area: Area;
  channel: Channel;
  text?: string;
  /** Huella (HMAC, no reversible) de las cuentas vinculadas cuando se generó `text`. */
  links?: string;
  web: boolean;
  fragments?: number;
  sent: number;
  attempts: number;
  done?: boolean;
  failed?: boolean;
  /** Descartado porque cambiaron las preferencias o las cuentas vinculadas. */
  cancelled?: boolean;
};
type State = { v: 2; items: Record<string, Delivery>; meetingCheck?: string };
type LegacyState = { date?: string; sent?: string[] };

export type MeetingRow = {
  account: string;
  eventId?: string;
  date?: string;
  title: string;
  free?: boolean;
};
export interface BriefSources {
  summary(
    store: Store,
    owner: string,
    area: Area,
    now: Date,
    tz: string,
  ): Promise<string | undefined>;
  meetings(
    store: Store,
    owner: string,
    area: Area,
    range: { start: string; end: string },
  ): Promise<MeetingRow[]>;
}
const googleSources: BriefSources = {
  async summary(store, owner, area, now, tz) {
    return (await askGoogle(store, owner, area, "Resumen del día", now, tz))
      ?.answer;
  },
  async meetings(store, owner, area, range) {
    return (await workspace(store, owner, area, ["calendar"], "", range)).rows;
  },
};

function vaultKey() {
  return Buffer.from(process.env.GOOGLE_VAULT_KEY ?? "", "base64");
}
function box(owner: string) {
  return vault<Feed>(vaultKey(), "feed:" + owner);
}
function textBox(owner: string) {
  return vault<string>(vaultKey(), "brief-text:" + owner);
}
export async function readFeed(store: Store, owner: string) {
  const value = await store.getSetting<string>(feedKey(owner));
  return value ? box(owner).open(value) : [];
}

const stateKey = (owner: string) => "brief-delivery:" + owner;
const feedKey = (owner: string) => "brief-feed:" + owner;
const running = new Set<string>();

/** Lee el estado; migra el formato anterior ({date, sent}) para no repetir lo ya enviado hoy. */
function loadState(raw: unknown, tz: string, now: DateTime): State {
  const value = raw as (State & LegacyState) | null;
  if (value && value.v === 2 && value.items && typeof value.items === "object")
    return value;
  const state: State = { v: 2, items: {} };
  if (value && typeof value.date === "string" && Array.isArray(value.sent)) {
    const expires = now.plus({ minutes: RETRY_MINUTES }).toISO()!;
    for (const id of value.sent) {
      if (typeof id !== "string") continue;
      const slot: DateTime | null = /^\d{2}:\d{2}$/.test(id)
        ? DateTime.fromISO(value.date + "T" + id, { zone: tz })
        : null;
      const key = slot?.isValid ? slotId(slot) : id;
      state.items[key] = {
        kind: slot ? "slot" : "meeting",
        due: (slot?.isValid ? slot : now).toISO()!,
        expires,
        area: "all",
        channel: "web",
        web: true,
        sent: 0,
        attempts: 0,
        done: true,
      };
    }
  }
  return state;
}

function slotId(at: DateTime) {
  return "slot:" + at.toFormat("yyyy-LL-dd'T'HH:mm");
}

function prune(state: State, now: Date) {
  const entries = Object.entries(state.items).filter(
    ([, r]) => now.getTime() - Date.parse(r.due) < KEEP_MS,
  );
  entries.sort((a, b) => Date.parse(b[1].due) - Date.parse(a[1].due));
  state.items = Object.fromEntries(entries.slice(0, MAX_RECORDS));
}

/** Horarios de hoy y de ayer que cayeron dentro de la ventana de recuperación. */
export function dueSlots(
  prefs: Pick<Prefs, "times" | "weekdays">,
  now: Date,
  tz: string,
  mutedUntil: Date | null,
  schedule: RitualDeps["schedule"],
) {
  const local = DateTime.fromJSDate(now, { zone: tz });
  const out: DateTime[] = [];
  for (const day of [local.minus({ days: 1 }), local]) {
    for (const time of new Set(prefs.times)) {
      const [hour, minute] = time.split(":").map(Number);
      const at = DateTime.fromObject(
        { year: day.year, month: day.month, day: day.day, hour, minute },
        { zone: tz },
      );
      // Horas inexistentes por cambio de horario: luxon las corre; se descartan si cambió el minuto pedido.
      if (!at.isValid || at.toFormat("HH:mm") !== time) continue;
      const late = local.diff(at, "minutes").minutes;
      if (late < 0 || late >= CATCHUP_MINUTES) continue;
      if (prefs.weekdays && at.weekday > 5) continue;
      // Si el horario cayó en silencio nocturno o durante /silencio, no se recupera después.
      if (isQuietHours(at.toJSDate(), schedule)) continue;
      if (mutedUntil && mutedUntil.getTime() > at.toMillis()) continue;
      out.push(at);
    }
  }
  return out;
}

/** Otra instancia tomó la reserva (o venció): se abandona la corrida sin escribir estado. */
class LeaseLost extends Error {}

/** Evita corridas superpuestas en el mismo proceso; entre instancias decide `BriefLease`. */
async function acquire(lease: BriefLease, owner: string, now: Date) {
  if (running.has(owner)) return null;
  running.add(owner);
  try {
    const token = await lease.acquire(owner, LEASE_MS, now);
    if (!token) running.delete(owner);
    return token;
  } catch (err) {
    running.delete(owner);
    throw err;
  }
}
async function release(lease: BriefLease, owner: string, token: string) {
  try {
    await lease.release(owner, token);
  } finally {
    running.delete(owner);
  }
}

/** Preferencias vigentes; `null` si no hay o son inválidas (entonces nada pendiente es compatible). */
async function readPrefs(store: Store, owner: string): Promise<Prefs | null> {
  const settings = await store.getSetting("brief:" + owner);
  if (!settings) return null;
  const parsed = briefSchema.safeParse(settings);
  return parsed.success ? parsed.data : null;
}

/**
 * Huella de los vínculos de Google: cambia al desconectar, vincular, cambiar ámbito, servicios o
 * permisos de escritura (no al renovar el token con los mismos permisos). Es un HMAC con la clave
 * del cofre, así que no permite recuperar los identificadores de cuenta.
 */
async function linksFingerprint(store: Store, owner: string) {
  const accounts = await linkedAccounts(store, owner);
  const canon = accounts
    .map((a) =>
      [
        a.id,
        a.scope,
        [...a.services].sort().join(","),
        !!a.calendarWrite,
        !!a.gmailWrite,
      ].join("|"),
    )
    .sort()
    .join("\n");
  return createHmac("sha256", vaultKey())
    .update("brief-links\n" + owner + "\n" + canon)
    .digest("base64url")
    .slice(0, 32);
}

/** ¿El registro pendiente sigue siendo lo que las preferencias actuales piden? */
function compatible(rec: Delivery, prefs: Prefs | null, tz: string) {
  if (!prefs || rec.area !== prefs.area || rec.channel !== prefs.channel)
    return false;
  if (rec.kind === "meeting") return prefs.before;
  const due = DateTime.fromISO(rec.due, { zone: tz });
  if (!due.isValid || !prefs.times.includes(due.toFormat("HH:mm")))
    return false;
  return !(prefs.weekdays && due.weekday > 5);
}

function cancel(rec: Delivery) {
  rec.done = true;
  rec.cancelled = true;
  delete rec.text;
  delete rec.links;
}

/**
 * Cancela lo incompatible con las preferencias y descarta texto generado con otros vínculos.
 * Un resumen sin entregas parciales pierde el texto y se regenera; lo ya iniciado o un aviso de
 * reunión (que no se puede regenerar) se cancela. Devuelve si cambió algo.
 */
function sweep(
  state: State,
  prefs: Prefs | null,
  links: string | null,
  tz: string,
) {
  let changed = false;
  for (const rec of Object.values(state.items)) {
    if (rec.done) continue;
    if (!compatible(rec, prefs, tz)) {
      cancel(rec);
      changed = true;
    } else if (links !== null && rec.text && rec.links !== links) {
      if (rec.kind === "slot" && !rec.web && rec.sent === 0) {
        delete rec.text;
        delete rec.links;
      } else cancel(rec);
      changed = true;
    }
  }
  return changed;
}

/**
 * Corre los resúmenes programados del dueño configurado. `lease` decide quién corre entre instancias:
 * en producción es `pgBriefLease` (atómica, reloj de la base); por omisión, la variante sobre `Store`.
 */
export async function runBriefs(
  d: RitualDeps,
  sources: BriefSources = googleSources,
  lease: BriefLease = storeBriefLease(d.store),
) {
  const owner = process.env.GOOGLE_TELEGRAM_OWNER ?? "";
  if (!owner) return;
  const settings = await d.store.getSetting("brief:" + owner);
  const prefs = settings ? await readPrefs(d.store, owner) : null;
  if (settings && !prefs) d.logger.warn("Preferencias de resumen inválidas");
  const now = d.now();
  const tz = d.schedule.timezone;
  if (!prefs) {
    // Sin preferencias válidas no se envía nada, pero se purga el texto pendiente que hubiera quedado.
    const raw = (await d.store.getSetting<State>(
      stateKey(owner),
    )) as State | null;
    if (
      !raw ||
      raw.v !== 2 ||
      !Object.values(raw.items ?? {}).some((r) => !r.done)
    )
      return;
  } else {
    if (vaultKey().length !== 32) {
      d.logger.warn(
        "GOOGLE_VAULT_KEY ausente o inválida: no se envían resúmenes",
      );
      return;
    }
    const mutedUntil = await getMutedUntil(d.store);
    if (isQuietHours(now, d.schedule) || isMuted(mutedUntil, now)) return;
  }
  const token = await acquire(lease, owner, now);
  if (!token) return;
  try {
    await runLocked(d, sources, lease, owner, token, prefs, now, tz);
  } catch (err) {
    if (!(err instanceof LeaseLost)) throw err;
    d.logger.warn("Se perdió la reserva de resúmenes; otra corrida continúa");
  } finally {
    await release(lease, owner, token);
  }
}

/** Motivo por el que una entrega no puede seguir ahora (o `null` si puede). */
type Stop = "expired" | "quiet" | "owner" | "prefs" | "links" | null;

async function runLocked(
  d: RitualDeps,
  sources: BriefSources,
  lease: BriefLease,
  owner: string,
  token: string,
  prefs: Prefs | null,
  now: Date,
  tz: string,
) {
  const local = DateTime.fromJSDate(now, { zone: tz });
  const state = loadState(await d.store.getSetting(stateKey(owner)), tz, local);
  prune(state, now);

  /**
   * Toda escritura pasa por la reserva: si otra instancia la tomó (o venció según el reloj de la base),
   * no se escribe nada y se abandona la corrida. Esto cubre consultas lentas, el `catch` y el guardado final.
   */
  async function commit(
    entries: Record<string, unknown>,
    guard?: { key: string; value: unknown },
  ) {
    if (await lease.write(owner, token, entries, d.now(), guard)) return;
    if (!guard || !(await lease.renew(owner, token, LEASE_MS, d.now())))
      throw new LeaseLost();
    throw new Error("El feed cambió durante la entrega");
  }
  const save = () => commit({ [stateKey(owner)]: state });
  async function hold() {
    if (!(await lease.renew(owner, token, LEASE_MS, d.now())))
      throw new LeaseLost();
  }

  // Purga antes de cualquier envío. Sin preferencias solo se purga (no hace falta la clave del cofre).
  if (!prefs) {
    if (sweep(state, null, null, tz)) await save();
    return;
  }
  const textVault = textBox(owner);
  let links = await linksFingerprint(d.store, owner);
  if (sweep(state, prefs, links, tz)) await save();

  const expires = (at: DateTime) =>
    at.plus({ minutes: RETRY_MINUTES }).toISO()!;
  for (const at of dueSlots(
    prefs,
    now,
    tz,
    await getMutedUntil(d.store),
    d.schedule,
  )) {
    state.items[slotId(at)] ??= {
      kind: "slot",
      due: at.toISO()!,
      expires: expires(at),
      area: prefs.area,
      channel: prefs.channel,
      web: false,
      sent: 0,
      attempts: 0,
    };
  }

  if (prefs.before && !(prefs.weekdays && local.weekday > 5)) {
    const last = state.meetingCheck
      ? DateTime.fromISO(state.meetingCheck, { zone: tz })
      : null;
    // Cada 5 minutos, o antes si la última consulta quedó vieja (por ejemplo, tras un reinicio).
    const stale =
      !last?.isValid ||
      local.diff(last, "minutes").minutes >= MEETING_CHECK_MINUTES ||
      last > local;
    if (local.minute % MEETING_CHECK_MINUTES === 0 || stale) {
      try {
        const rows = await sources.meetings(d.store, owner, prefs.area, {
          start: local.toISO()!,
          end: local.plus({ minutes: MEETING_LEAD_MINUTES }).toISO()!,
        });
        state.meetingCheck = local.toISO()!;
        for (const r of rows) {
          if (!r.date?.includes("T") || r.free) continue;
          const start = DateTime.fromISO(r.date, { zone: tz });
          if (
            !start.isValid ||
            start <= local ||
            start > local.plus({ minutes: MEETING_LEAD_MINUTES })
          )
            continue;
          const id = createHash("sha256")
            .update(r.account + String(r.eventId) + r.date)
            .digest("hex");
          if (state.items[id]) continue;
          state.items[id] = {
            kind: "meeting",
            due: start.toISO()!,
            expires: start.toISO()!,
            area: prefs.area,
            channel: prefs.channel,
            web: false,
            sent: 0,
            attempts: 0,
            text: textVault.seal(
              "**Próxima reunión · " +
                start.toFormat("HH:mm") +
                "**\n" +
                r.title +
                " · " +
                r.account,
            ),
            links,
          };
        }
      } catch (err) {
        d.logger.warn(
          { err: err instanceof Error ? err.name : "Error" },
          "No se pudo consultar la agenda para avisos",
        );
      }
    }
  }
  // Si la consulta de agenda tardó más que la reserva, este guardado falla y no pisa a la otra instancia.
  await save();

  function fail(rec: Delivery) {
    rec.done = true;
    rec.failed = true;
    delete rec.text;
    delete rec.links;
    d.logger.warn(
      { kind: rec.kind, attempts: rec.attempts },
      "Resumen descartado tras agotar reintentos",
    );
  }
  const exhausted = (rec: Delivery, at: Date) =>
    Date.parse(rec.expires) <= at.getTime() || rec.attempts >= MAX_ATTEMPTS;

  /**
   * Revalida con el reloj actual antes de cada envío (web y cada fragmento de Telegram): reserva propia
   * y vigente, dueño configurado, plazo, silencio, preferencias y vínculos. Si algo cambió, ajusta el
   * registro (falla, cancela o descarta el texto) sin marcar como entregado lo pendiente.
   */
  async function check(rec: Delivery): Promise<Stop> {
    const at = d.now();
    await hold();
    // Cambió el dueño configurado: se detiene sin tocar el registro (lo decide la próxima corrida).
    if (process.env.GOOGLE_TELEGRAM_OWNER !== owner) return "owner";
    if (Date.parse(rec.expires) <= at.getTime()) {
      fail(rec);
      return "expired";
    }
    if (
      isQuietHours(at, d.schedule) ||
      isMuted(await getMutedUntil(d.store), at)
    )
      return "quiet";
    const current = await readPrefs(d.store, owner);
    links = await linksFingerprint(d.store, owner);
    if (!compatible(rec, current, tz)) {
      cancel(rec);
      return "prefs";
    }
    if (rec.links !== links) {
      if (rec.kind === "slot" && !rec.web && rec.sent === 0) {
        delete rec.text;
        delete rec.links;
      } else cancel(rec);
      return "links";
    }
    return null;
  }

  /** Devuelve si la entrega quedó completa. */
  async function deliver(id: string, rec: Delivery, text: string) {
    if (rec.channel !== "telegram" && !rec.web) {
      const raw = await d.store.getSetting(feedKey(owner));
      const history = raw ? box(owner).open(raw as string) : [];
      rec.web = true;
      try {
        // Idempotente: si una corrida previa escribió el feed y cayó antes de registrarlo, no se duplica.
        // Feed y estado se escriben juntos, bajo la reserva y solo si el feed no cambió desde la lectura.
        if (!history.some((e) => e.id === id))
          await commit(
            {
              [feedKey(owner)]: box(owner).seal(
                [
                  { id, at: d.now().toISOString(), text, area: rec.area },
                  ...history,
                ].slice(0, FEED_SIZE),
              ),
              [stateKey(owner)]: state,
            },
            { key: feedKey(owner), value: raw ?? null },
          );
        else await save();
      } catch (err) {
        rec.web = false; // no consta como publicado: la próxima corrida lo verifica contra el feed
        throw err;
      }
    }
    if (rec.channel !== "web") {
      const parts = telegramSummary(text);
      rec.fragments = parts.length;
      for (let i = rec.sent; i < parts.length; i++) {
        // También después de publicar en la web y entre fragmentos: lo que cambió detiene el resto.
        if (await check(rec)) {
          await save();
          return false;
        }
        await d.messenger.send(d.chatId, parts[i]!);
        rec.sent = i + 1;
        await save();
      }
    }
    rec.done = true;
    delete rec.text;
    delete rec.links;
    await save();
    return true;
  }

  async function attempt(id: string, rec: Delivery) {
    try {
      // El intento se cuenta antes de generar: también acota las fallas de generación.
      if (exhausted(rec, d.now())) {
        fail(rec);
        await save();
        return;
      }
      await hold();
      rec.attempts++;
      await save();
      if (!rec.text) {
        if (rec.kind !== "slot") {
          cancel(rec); // un aviso sin texto (vínculos cambiados) no se puede regenerar
          await save();
          return;
        }
        // Un horario de ayer recuperado después de medianoche resume ese día, no el actual.
        const due = DateTime.fromISO(rec.due, { zone: tz });
        const current = DateTime.fromJSDate(d.now(), { zone: tz });
        const when = due.hasSame(current, "day")
          ? current.toJSDate()
          : due.toJSDate();
        const generatedWith = links;
        const text = (
          await sources.summary(d.store, owner, rec.area, when, tz)
        )?.slice(0, 3500);
        if (!text) {
          await save();
          return;
        }
        rec.text = textVault.seal(text);
        rec.links = generatedWith;
      }
      if (await check(rec)) {
        await save();
        return;
      }
      const text = textVault.open(rec.text!);
      await save();
      await deliver(id, rec, text);
    } catch (err) {
      if (err instanceof LeaseLost) throw err;
      // Guardado condicionado a la reserva: si se perdió, no escribe (y el error se descarta).
      await save().catch(() => undefined);
      d.logger.warn(
        {
          kind: rec.kind,
          attempts: rec.attempts,
          err: err instanceof Error ? err.name : "Error",
        },
        "Falló un resumen; se reintentará",
      );
    }
  }

  // Pendientes en orden de horario: nuevos, fragmentos sin confirmar y resúmenes sin texto dentro del plazo.
  const pending = Object.entries(state.items)
    .filter(([, r]) => !r.done)
    .sort((a, b) => Date.parse(a[1].due) - Date.parse(b[1].due));
  for (const [id, rec] of pending) if (!rec.done) await attempt(id, rec);
  await save();
}

/**
 * Tick del cron de recordatorios: recordatorios y resúmenes corren aislados (uno no impide al otro),
 * pero cualquier falla vuelve al job para que pg-boss la registre y reintente. Ambos son idempotentes.
 */
export async function runReminderTick(
  dispatch: () => Promise<unknown>,
  briefs: () => Promise<void>,
  onBriefError: (err: unknown) => void,
) {
  let failure: { err: unknown } | undefined;
  try {
    await dispatch();
  } catch (err) {
    failure = { err };
  }
  try {
    await briefs();
  } catch (err) {
    onBriefError(err);
    failure ??= { err };
  }
  if (failure) throw failure.err;
}

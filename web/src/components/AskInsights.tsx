// Respuesta combinada agrupada en tarjetas (proyecto + ámbito). Crear tarea y corregir proyecto/prioridad
// sólo con confirmación explícita del usuario; nunca automático.
import { useState } from "react";
import { api, ApiError } from "../lib/api";
import { useApp } from "../lib/app";
import type { AskInsight, Priority } from "../lib/types";
import { Badge, Button } from "./ui";

type Area = "work" | "personal" | "all";
type OpStatus = AskInsight["status"] | "resolved";
const KIND: Record<AskInsight["kind"], string> = {
  fact: "Hecho",
  inference: "Inferencia",
  proposal: "Propuesta",
  commitment: "Compromiso",
};
const STATUS: Record<OpStatus, string> = {
  pending: "Pendiente",
  possibly_resolved: "Posiblemente resuelto",
  unknown: "Desconocido",
  resolved: "Resuelto",
};
const PRIO: Record<Priority, string> = {
  low: "Baja",
  normal: "Normal",
  high: "Alta",
};
const SCOPE = { work: "Trabajo", personal: "Personal" } as const;

export function AskInsights({
  insights,
  area,
}: {
  insights?: AskInsight[];
  area: Area;
}) {
  const { projectName } = useApp();
  if (!insights?.length) return null;
  const groups = new Map<string, AskInsight[]>();
  for (const i of insights) {
    const k = `${i.scope}|${i.projectId ?? i.project ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  return (
    <div
      className="flex flex-col gap-3"
      aria-label="Respuesta combinada por proyecto"
    >
      {[...groups.values()].map((list) => {
        const f = list[0]!;
        const name =
          (f.projectId && projectName(f.projectId)) ||
          f.project ||
          "Sin proyecto";
        return (
          <section
            key={`${f.scope}|${f.projectId ?? f.project ?? ""}`}
            className="rounded-xl border border-line p-3"
          >
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg">
              {name} <Badge tone={f.scope}>{SCOPE[f.scope]}</Badge>
            </h3>
            <ul className="flex flex-col gap-2">
              {list.map((i) => (
                <InsightRow key={i.key} insight={i} area={area} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function InsightRow({ insight: i, area }: { insight: AskInsight; area: Area }) {
  const { projects } = useApp();
  const scoped = projects.filter((p) => p.scope === i.scope);
  const [mode, setMode] = useState<"" | "task" | "fix">("");
  const [title, setTitle] = useState(i.text.slice(0, 200));
  const [projectId, setProjectId] = useState<string>(
    i.projectId && scoped.some((p) => p.id === i.projectId) ? i.projectId : "",
  );
  const [priority, setPriority] = useState<Priority>(i.priority);
  const [status, setStatus] = useState<OpStatus>(i.status);
  const [created, setCreated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg("");
    try {
      await fn();
      setMsg(ok);
      setMode("");
    } catch (e) {
      setMsg(
        e instanceof ApiError && e.status === 409
          ? "La memoria operativa no está habilitada."
          : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  };
  const createTask = () =>
    run(async () => {
      await api("/items", {
        method: "POST",
        body: {
          title: title.trim(),
          kind: "task",
          scope: i.scope,
          priority,
          project_id: projectId || null,
        },
      });
      setCreated(true);
    }, "Tarea creada.");
  const saveFix = () =>
    run(
      () =>
        api("/operational", {
          method: "POST",
          body: {
            area,
            scope: i.scope,
            key: i.key,
            projectId: projectId || null,
            priority,
            status,
          },
        }),
      "Corrección guardada. Se aplicará en la próxima consulta con las mismas fuentes.",
    );
  const forget = () =>
    run(
      () =>
        api("/operational", {
          method: "POST",
          body: { area, scope: i.scope, key: i.key, forget: true },
        }),
      "Corrección borrada.",
    );
  const actionable = i.kind === "proposal" || i.kind === "commitment";
  return (
    <li className="flex flex-col gap-1.5 text-sm">
      <p className="text-fg">{i.text}</p>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge tone={actionable ? "accent" : "neutral"}>{KIND[i.kind]}</Badge>
        <Badge
          tone={
            i.status === "pending"
              ? "warn"
              : i.status === "possibly_resolved"
                ? "ok"
                : "neutral"
          }
        >
          {STATUS[i.status]}
        </Badge>
        {i.priority !== "normal" && (
          <Badge tone={i.priority === "high" ? "danger" : "neutral"}>
            Prioridad {PRIO[i.priority].toLowerCase()}
          </Badge>
        )}
        {i.refs.map((n) => (
          <a
            key={n}
            onClick={(e) => {
              e.preventDefault();
              document
                .getElementById("ref-" + n)
                ?.scrollIntoView({ block: "center" });
            }}
            href={`#ref-${n}`}
            aria-label={`Fuente ${n}`}
            className="grid h-4 min-w-4 place-items-center rounded bg-accent/15 px-1 text-[0.65rem] font-semibold text-accent"
          >
            {n}
          </a>
        ))}
        <span className="ml-auto flex gap-1">
          {actionable && !created && i.status !== "resolved" && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setMode(mode === "task" ? "" : "task")}
            >
              Crear tarea
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setMode(mode === "fix" ? "" : "fix")}
          >
            Corregir
          </Button>
        </span>
      </div>
      {mode && (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-2 text-xs">
          {mode === "task" && (
            <label className="flex flex-col gap-1">
              Título
              <input
                className="input"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <label className="flex flex-col gap-1">
              Proyecto
              <select
                className="input"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                <option value="">Sin proyecto</option>
                {scoped.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              Prioridad
              <select
                className="input"
                value={priority}
                onChange={(e) => setPriority(e.target.value as Priority)}
              >
                {(Object.keys(PRIO) as Priority[]).map((p) => (
                  <option key={p} value={p}>
                    {PRIO[p]}
                  </option>
                ))}
              </select>
            </label>
            {mode === "fix" && (
              <label className="flex flex-col gap-1">
                Estado
                <select
                  className="input"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as OpStatus)}
                >
                  {(Object.keys(STATUS) as OpStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS[s]}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {mode === "task" ? (
              <Button
                size="sm"
                disabled={busy || !title.trim()}
                onClick={createTask}
              >
                Confirmar y crear tarea
              </Button>
            ) : (
              <>
                <Button size="sm" disabled={busy} onClick={saveFix}>
                  Guardar corrección
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={forget}
                >
                  Borrar corrección
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setMode("")}
            >
              Cancelar
            </Button>
          </div>
        </div>
      )}
      {msg && (
        <p role="status" className="text-xs text-fg-3">
          {msg}
        </p>
      )}
    </li>
  );
}

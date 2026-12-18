import { createHash } from "node:crypto";
import { z } from "zod";
import type { Project, Scope } from "./domain.js";

const target = z.object({
  area: z.enum(["personal", "work", "all"]),
  scope: z.enum(["personal", "work"]),
  key: z.string().regex(/^[a-f0-9]{64}$/),
});
const correction = target.extend({
  projectId: z.uuid().nullable(),
  priority: z.enum(["high", "normal", "low"]),
  status: z.enum(["unknown", "pending", "possibly_resolved", "resolved"]),
});
export const operationalChange = z
  .union([target.extend({ forget: z.literal(true) }), correction])
  .refine((x) => x.area === "all" || x.area === x.scope);
export type Correction = z.infer<typeof correction>;
export type Change = z.infer<typeof operationalChange>;

export function redact(text: string) {
  return text
    .replace(/\+\d(?:[ ().-]*\d){9,14}\b/g, "[teléfono]")
    .replace(/[\w.+-]+@[\w.-]+\.\w+/gi, "[correo]")
    .replace(
      /\b(?:dni|cuil|cuit|tel[eé]fono|celular|whatsapp|afiliad[oa] n[º°]?)\s*[:#.-]?\s*\+?\d(?:[ ().-]*\d){5,15}\b/gi,
      "[identificador]",
    )
    .replace(
      /\b(?:\d{1,2}\.\d{3}\.\d{3}|\d{2}-\d{8}-\d|\d{7,16})\b/g,
      "[identificador]",
    )
    .replace(
      /\b([Aa]filiad[oa]|[Pp]aciente|[Bb]eneficiari[oa])\s+(?:[A-ZÁÉÍÓÚÑ][\p{L}'-]+\s*){1,4}/gu,
      "$1 [persona] ",
    );
}
const fold = (s: string) =>
  " " +
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim() +
  " ";
export function identify(
  projects: Project[],
  scope: Scope,
  text: string,
  id?: string | null,
) {
  const options = projects.filter((p) => p.scope === scope);
  if (id) return options.find((p) => p.id === id);
  const normalized = fold(text);
  const found = options.filter((p) =>
    [p.name, p.slug, ...p.aliases].some(
      (s) => s.trim().length >= 3 && normalized.includes(fold(s)),
    ),
  );
  return found.length === 1 ? found[0] : undefined;
}
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const kinds = {
  proposal: "Sugerencia",
  fact: "Hecho",
  inference: "Inferencia",
  commitment: "Compromiso",
};
export const states = {
  pending: "Pendiente",
  possibly_resolved: "Posiblemente resuelto",
  unknown: "Sin confirmar",
  resolved: "Resuelto por el usuario",
};
export type Insight = {
  key: string;
  refs: number[];
  scope: Scope;
  kind: keyof typeof kinds;
  text: string;
  project?: string;
  projectId?: string;
  priority: Correction["priority"];
  status: Correction["status"];
};

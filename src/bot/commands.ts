import type { Scope } from '../domain.js';

export const HELP_TEXT = `🧠 <b>Silo</b> — tu segundo cerebro

<b>Capturar</b>: mandame lo que sea — texto, nota de voz, foto, PDF, link o un reenvío. Yo lo ordeno.
Si mandás varias cosas seguidas, las junto en una sola captura.

<b>Atajos opcionales</b> (al principio del mensaje):
<code>w:</code> trabajo · <code>p:</code> personal
<code>t:</code> tarea · <code>r:</code> recordatorio · <code>i:</code> idea · <code>n:</code> nota · <code>d:</code> doc
<code>#privado</code> → se guarda crudo, sin pasar por IA externa

<b>Corregir</b>: tocá los botones del recibo, o <i>respondé</i> al recibo con lo que quieras cambiar
(ej. "es personal y pasalo al viernes 10hs").

<b>Comandos</b>
/hoy — vencidos y de hoy
/pendientes [trabajo|personal] — tareas abiertas
/revisar — capturas para confirmar
/semanal [trabajo|personal] — revisión de la semana
/encargos &lt;trabajo|personal&gt; — estado de tus encargos
Para crear uno de demostración: <i>Compará una MacBook Air hasta 2.000 dólares</i>
Si no decís el ámbito, te lo pregunto con botones.
/buscar &lt;texto&gt; — búsqueda híbrida
/preguntar &lt;pregunta&gt; — o empezá el mensaje con ¿ o ?
Ejemplo: ¿Qué dicen mis notas y correos sobre Atlas?
/memoria &lt;trabajo|personal|todo&gt; — últimas preguntas guardadas
/olvidar &lt;trabajo|personal|todo&gt; — borrar historial del ámbito
/proyectos — lista de proyectos
/proyecto nuevo &lt;trabajo|personal&gt; &lt;nombre&gt; [alias1,alias2]
/silencio &lt;horas&gt; — pausa avisos (/silencio 0 reactiva)`;

export const BOT_COMMANDS = [
  { command: 'hoy', description: 'Vencidos y de hoy' },
  { command: 'pendientes', description: 'Tareas abiertas [trabajo|personal]' },
  { command: 'revisar', description: 'Capturas para confirmar' },
  { command: 'semanal', description: 'Revisión semanal [trabajo|personal]' },
  { command: 'encargos', description: 'Estado de tus encargos <trabajo|personal>' },
  { command: 'buscar', description: 'Buscar en tu segundo cerebro' },
  { command: 'preguntar', description: 'Preguntarle a tus notas' },
  { command: 'memoria', description: 'Últimas preguntas de un ámbito' },
  { command: 'olvidar', description: 'Borrar historial de un ámbito' },
  { command: 'proyectos', description: 'Listar proyectos' },
  { command: 'proyecto', description: 'proyecto nuevo <trabajo|personal> <nombre> [alias]' },
  { command: 'silencio', description: 'Pausar avisos por N horas' },
  { command: 'ayuda', description: 'Cómo usar Silo' },
];

export function parseScopeArg(arg: string | undefined | null): Scope | null {
  const a = (arg ?? '').trim().toLowerCase();
  if (['work', 'w', 'trabajo', 'laburo'].includes(a)) return 'work';
  if (['personal', 'p', 'casa', 'vida'].includes(a)) return 'personal';
  return null;
}

export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export interface ProjectCommand {
  scope: Scope;
  name: string;
  slug: string;
  aliases: string[];
}

/** Interpreta: "nuevo <work|personal> <nombre> [alias1,alias2]" */
export function parseProjectCommand(args: string): ProjectCommand | { error: string } {
  const m = /^\s*nuevo\s+(\S+)\s+(.+)$/i.exec(args);
  if (!m) return { error: 'Uso: /proyecto nuevo <trabajo|personal> <nombre> [alias1,alias2]' };
  const scope = parseScopeArg(m[1]);
  if (!scope) return { error: 'El ámbito tiene que ser trabajo o personal' };
  let rest = m[2]!.trim();
  let aliases: string[] = [];
  const bracket = /\[([^\]]*)\]\s*$/.exec(rest);
  if (bracket) {
    aliases = bracket[1]!.split(',');
    rest = rest.slice(0, bracket.index).trim();
  } else {
    const tokens = rest.split(/\s+/);
    const last = tokens[tokens.length - 1] ?? '';
    if (tokens.length > 1 && last.includes(',')) {
      aliases = last.split(',');
      rest = tokens.slice(0, -1).join(' ');
    }
  }
  const name = rest.trim();
  const slug = slugify(name);
  if (!name || !slug) return { error: 'Falta el nombre del proyecto' };
  return { scope, name, slug, aliases: [...new Set(aliases.map((a) => a.trim().toLowerCase()).filter(Boolean))] };
}

/** "/silencio 3" → 3 horas; "/silencio 0" → reactivar; "/silencio 1.5" o "90m" también. */
export function parseSilenceArg(arg: string): { hours: number } | { error: string } {
  const a = arg.trim().toLowerCase().replace(',', '.');
  if (!a) return { error: 'Uso: /silencio <horas> (ej. /silencio 2, /silencio 0 para reactivar)' };
  const mins = /^(\d+(?:\.\d+)?)\s*m(in)?$/.exec(a);
  if (mins) return { hours: Number(mins[1]) / 60 };
  const hrs = /^(\d+(?:\.\d+)?)\s*(h|hs|horas?)?$/.exec(a);
  if (!hrs) return { error: 'No entendí la cantidad de horas' };
  const hours = Number(hrs[1]);
  if (hours > 24 * 14) return { error: 'Máximo 14 días de silencio' };
  return { hours };
}

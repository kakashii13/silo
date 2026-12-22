// Contrato de encargos: trabajo delegado que Silo sigue hasta terminarlo, trabarse o necesitar una decisión.
// Lo comparten el motor, los ejecutores, la API y la web. Ver docs/ENCARGOS.md.

export const ENCARGO_STATUSES = [
  'pending', // en cola
  'running', // trabajando
  'waiting', // necesita una respuesta de la persona
  'verifying', // comprobando el resultado
  'done',
  'blocked', // no puede avanzar sin un cambio externo
  'failed',
  'cancelled',
] as const;
export type EncargoStatus = (typeof ENCARGO_STATUSES)[number];
/** Estados sin salida automática. `failed` y `blocked` admiten reintento manual. */
export const ENCARGO_FINAL: ReadonlySet<EncargoStatus> = new Set(['done', 'failed', 'blocked', 'cancelled']);

export const ENCARGO_KINDS = ['compare_prices'] as const;
export type EncargoKind = (typeof ENCARGO_KINDS)[number];
export type EncargoArea = 'personal' | 'work';

export type StepStatus = 'pending' | 'running' | 'done' | 'failed';
export type EncargoStep = {
  key: string;
  title: string;
  status: StepStatus;
  /** Resumen breve y visible de lo que se hizo. */
  detail: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type EncargoEventType = 'created' | 'started' | 'step' | 'asked' | 'answered' | 'edited' | 'resumed' | 'retried' | 'cancelled' | 'blocked' | 'failed' | 'done';
export type EncargoEvent = { at: string; type: EncargoEventType; text: string };

export type CompareConstraints = {
  /** Tope de precio total, en la moneda indicada. */
  maxPrice?: number | undefined;
  currency?: 'ARS' | 'USD' | undefined;
  /** Características exigidas, por ejemplo { ram: '24 GB' }. */
  required?: Record<string, string> | undefined;
};

/** Resumen para listas. */
export type EncargoSummary = {
  id: string;
  area: EncargoArea;
  kind: EncargoKind;
  title: string;
  status: EncargoStatus;
  /** Qué está haciendo, qué espera o por qué paró. */
  note: string | null;
  stepsDone: number;
  stepsTotal: number;
  createdAt: string;
  updatedAt: string;
};
export type Encargo = EncargoSummary & {
  goal: string;
  constraints: CompareConstraints;
  /** Pregunta pendiente cuando status = waiting. */
  question: string | null;
  steps: EncargoStep[];
  events: EncargoEvent[];
  result: CompareResult | null;
  /** Cambia al editar pedido o restricciones. Las escrituras envían la que leyeron; si difiere, 409. */
  revision: number;
};

export type Offer = {
  title: string;
  store: string;
  /** Características normalizadas: { modelo, ram, disco, pantalla… }. */
  specs: Record<string, string>;
  price: number;
  currency: 'ARS' | 'USD';
  /** null = no informado, nunca cero por defecto. */
  shipping: number | null;
  installments: { count: number; amount: number } | null;
  inStock: boolean | null;
  url: string;
  /** Cuándo se vio el precio (ISO). */
  observedAt: string;
};
export type RankedOffer = Offer & {
  /** Precio más envío; null si el envío no se conoce. */
  total: number | null;
  /** Advertencias visibles: envío desconocido, stock sin confirmar, precio viejo. */
  warnings: string[];
};
export type CompareResult = {
  kind: 'compare_prices';
  /** true mientras las ofertas sean ficticias: la interfaz tiene que decirlo siempre. */
  demo: boolean;
  summary: string;
  /** Variantes equivalentes entre sí; dentro de cada una, ofertas de menor a mayor. Nunca mezcla monedas. */
  groups: { label: string; currency: 'ARS' | 'USD'; offers: RankedOffer[] }[];
  excluded: { title: string; store: string; reason: string }[];
  warnings: string[];
};

/** Resultado de un paso. `output` es JSON y se guarda: al reanudar, un paso hecho no se repite. */
export type StepOutcome =
  | { type: 'ok'; output: unknown; detail?: string }
  | { type: 'ask'; question: string }
  | { type: 'block'; reason: string };

export type StepContext = {
  goal: string;
  constraints: CompareConstraints;
  /** Respuestas dadas por la persona, de la más vieja a la más nueva. */
  answers: string[];
  /** Salidas de los pasos ya completados, por clave. */
  outputs: Readonly<Record<string, unknown>>;
  now: Date;
  /** Se dispara al cancelar, editar o perder la reserva. */
  signal: AbortSignal;
};
/** Los pasos son de solo lectura e idempotentes: ante una caída puede repetirse el que estaba en curso. */
export type EncargoExecutor = {
  kind: EncargoKind;
  steps: { key: string; title: string; run(ctx: StepContext): Promise<StepOutcome> }[];
  /** Arma y comprueba el resultado final. Si lanza, el encargo falla. */
  finish(ctx: StepContext): CompareResult;
};

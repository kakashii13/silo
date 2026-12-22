import type { CompareConstraints, StepContext } from './types.js';

export type ParsedCompareRequest =
  | {
      status: 'ready';
      currency: 'ARS' | 'USD' | null;
      maxPrice: number | null;
      required: Record<string, string>;
    }
  | {
      status: 'ask';
      question: string;
    }
  | {
      status: 'block';
      reason: string;
    };

const INCOMPATIBLE_TERMS: readonly { pattern: RegExp; label: string }[] = [
  { pattern: /\b(thinkpad|ideapad|lenovo)\b/, label: 'Lenovo/ThinkPad' },
  { pattern: /\b(dell|xps|inspiron|latitude)\b/, label: 'Dell' },
  { pattern: /\b(hp|pavilion|spectre|envy|elitebook)\b/, label: 'HP' },
  { pattern: /\b(asus|zenbook|vivobook|rog)\b/, label: 'Asus' },
  { pattern: /\b(acer|predator|swift)\b/, label: 'Acer' },
  { pattern: /\b(msi|razer|huawei|matebook|surface|chromebook|galaxy book)\b/, label: 'otra marca de notebook' },
  { pattern: /\b(windows|linux|ubuntu|chromeos|android)\b/, label: 'otro sistema operativo' },
  { pattern: /\b(iphone|ipad|imac|mac mini|mac studio|mac pro|airpods|apple watch)\b/, label: 'otro dispositivo Apple' },
  { pattern: /\b(pc de escritorio|desktop|monitor|placa de video|rtx|gtx|radeon|tablet|celular|smartphone|cafetera|televisor|heladera)\b/, label: 'un producto que no es MacBook' },
];

const MACBOOK_HINT = /\b(macbook|mac\s*book|mba|mbp)\b/;
const GENERIC_LAPTOP_HINT = /\b(notebook|laptop|computadora|portatil|equipo|compu)\b/;

const SPEC_KEY_ALIASES: Record<string, string> = {
  model: 'modelo',
  modelo: 'modelo',
  linea: 'modelo',
  procesador: 'chip',
  cpu: 'chip',
  soc: 'chip',
  chip: 'chip',
  memoria: 'ram',
  memory: 'ram',
  ram: 'ram',
  ssd: 'disco',
  almacenamiento: 'disco',
  storage: 'disco',
  capacidad: 'disco',
  disco: 'disco',
  screen: 'pantalla',
  display: 'pantalla',
  pulgadas: 'pantalla',
  tamano: 'pantalla',
  pantalla: 'pantalla',
};

/** Normaliza texto a minúsculas sin tildes ni espacios redundantes. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normaliza el nombre de una característica al esquema canónico del comparador. */
export function canonicalSpecKey(rawKey: string): string {
  const norm = normalizeText(rawKey);
  return SPEC_KEY_ALIASES[norm] ?? norm;
}

/** Normaliza el valor de una característica para comparar equivalencias. */
export function normalizeSpecValue(key: string, rawValue: string): string {
  const norm = normalizeText(rawValue);
  const canonicalKey = canonicalSpecKey(key);

  if (canonicalKey === 'ram' || canonicalKey === 'disco') {
    const tbMatch = norm.match(/(\d+(?:[.,]\d+)?)\s*tb\b/);
    if (tbMatch?.[1]) {
      const num = Number(tbMatch[1].replace(',', '.'));
      return `${num} tb`;
    }
    const gbMatch = norm.match(/(\d+)\s*gb\b/);
    if (gbMatch?.[1]) {
      const gb = Number(gbMatch[1]);
      if (canonicalKey === 'disco' && (gb === 1000 || gb === 1024)) return '1 tb';
      if (canonicalKey === 'disco' && (gb === 2000 || gb === 2048)) return '2 tb';
      return `${gb} gb`;
    }
  }

  if (canonicalKey === 'pantalla') {
    const inchMatch = norm.match(/\b(13|14|15|16)(?:[.,]\d+)?\s*(?:"|''|pulgadas?|in)?\b/);
    if (inchMatch?.[1]) {
      return `${inchMatch[1]}"`;
    }
  }

  if (canonicalKey === 'modelo') {
    if (/\bair\b/.test(norm)) return 'macbook air';
    if (/\bpro\b/.test(norm)) return 'macbook pro';
  }

  return norm;
}

function findIncompatibleTerm(text: string): string | null {
  const norm = normalizeText(text);
  for (const item of INCOMPATIBLE_TERMS) {
    if (item.pattern.test(norm)) {
      return item.label;
    }
  }
  return null;
}

function extractSpecsFromText(text: string): Record<string, string> {
  const norm = normalizeText(text);
  const specs: Record<string, string> = {};

  if (/\bmacbook\s+air\b|\bmba\b/.test(norm)) {
    specs.modelo = 'MacBook Air';
  } else if (/\bmacbook\s+pro\b|\bmbp\b/.test(norm)) {
    specs.modelo = 'MacBook Pro';
  }

  const chipMatch = norm.match(/\bm(1|2|3|4|5)(?:\s+(pro|max|ultra))?\b/);
  if (chipMatch?.[1]) {
    const suffix = chipMatch[2] ? ` ${chipMatch[2][0]?.toUpperCase()}${chipMatch[2].slice(1)}` : '';
    specs.chip = `M${chipMatch[1]}${suffix}`;
  }

  const ramMatch = norm.match(/\b(8|16|24|32|36|48|64)\s*gb(?:\s+(?:de\s+)?ram)?\b/);
  if (ramMatch?.[1]) {
    specs.ram = `${ramMatch[1]} GB`;
  }

  const discoTbMatch = norm.match(/\b([12])\s*tb\b/);
  if (discoTbMatch?.[1]) {
    specs.disco = `${discoTbMatch[1]} TB`;
  } else {
    const discoGbMatch = norm.match(/\b(256|512)\s*gb\b/);
    if (discoGbMatch?.[1]) {
      specs.disco = `${discoGbMatch[1]} GB`;
    }
  }

  const screenMatch = norm.match(/\b(13|14|15|16)(?:[.,]\d+)?\s*(?:"|pulgadas?)\b/);
  if (screenMatch?.[1]) {
    specs.pantalla = `${screenMatch[1]}"`;
  }

  return specs;
}

function extractCurrencyFromText(text: string): 'ARS' | 'USD' | null {
  const norm = normalizeText(text);
  const hasUsd = /\b(usd|dolares?|u\$s|us\$)\b/.test(norm);
  const hasArs = /\b(ars|pesos?)\b/.test(norm);
  if (hasUsd && !hasArs) return 'USD';
  if (hasArs && !hasUsd) return 'ARS';
  return null;
}

function normalizeConstraints(constraints: CompareConstraints): {
  currency: 'ARS' | 'USD' | null;
  maxPrice: number | null;
  required: Record<string, string>;
  error: string | null;
} {
  if (constraints.currency !== undefined && constraints.currency !== 'ARS' && constraints.currency !== 'USD') {
    return {
      currency: null,
      maxPrice: null,
      required: {},
      error: `Moneda no soportada (${String(constraints.currency)}). Solo se admiten ARS o USD.`,
    };
  }

  if (constraints.maxPrice !== undefined && (!Number.isFinite(constraints.maxPrice) || constraints.maxPrice <= 0)) {
    return {
      currency: null,
      maxPrice: null,
      required: {},
      error: 'El tope de precio (maxPrice) debe ser un número mayor a cero.',
    };
  }

  const required: Record<string, string> = {};
  if (constraints.required) {
    for (const [k, v] of Object.entries(constraints.required)) {
      const key = canonicalSpecKey(k);
      const val = v.trim();
      if (key && val) {
        required[key] = val;
      }
    }
  }

  return {
    currency: constraints.currency ?? null,
    maxPrice: constraints.maxPrice ?? null,
    required,
    error: null,
  };
}

/** Analiza pedido, restricciones y respuestas para validar compatibilidad con MacBooks. */
export function parseCompareRequest(ctx: Pick<StepContext, 'goal' | 'constraints' | 'answers'>): ParsedCompareRequest {
  const normalized = normalizeConstraints(ctx.constraints);
  if (normalized.error) {
    return { status: 'block', reason: normalized.error };
  }

  const combinedText = [ctx.goal, ...ctx.answers].join(' ');
  const normCombined = normalizeText(combinedText);

  if (!normCombined) {
    return {
      status: 'ask',
      question: '¿Qué MacBook querés comparar (Air o Pro, memoria o presupuesto)?',
    };
  }

  const incompatible = findIncompatibleTerm(combinedText);
  if (incompatible) {
    return {
      status: 'block',
      reason: `Pedido incompatible: solicitaste ${incompatible}, pero este comparador demo solo trabaja con MacBooks y no recomienda productos de otra categoría o marca.`,
    };
  }

  const hasMacbook = MACBOOK_HINT.test(normCombined) || (/\bapple\b/.test(normCombined) && GENERIC_LAPTOP_HINT.test(normCombined));
  if (!hasMacbook) {
    const latestAnswer = ctx.answers[ctx.answers.length - 1];
    if (latestAnswer !== undefined) {
      const normAnswer = normalizeText(latestAnswer);
      if (/^(no|ninguno|ninguna|otra|otro)\b/.test(normAnswer)) {
        return {
          status: 'block',
          reason: 'Pedido incompatible: se confirmó que no buscás una MacBook.',
        };
      }
    }

    if (GENERIC_LAPTOP_HINT.test(normCombined) || /\bcomparar|precios|ofertas\b/.test(normCombined)) {
      return {
        status: 'ask',
        question: '¿Querés comparar específicamente MacBooks (Air o Pro), o buscás otra marca?',
      };
    }

    return {
      status: 'block',
      reason: 'Pedido incompatible: no corresponde a una comparación de MacBooks.',
    };
  }

  const textSpecs = extractSpecsFromText(combinedText);
  const mergedRequired: Record<string, string> = {
    ...textSpecs,
    ...normalized.required,
  };

  const currency = normalized.currency ?? extractCurrencyFromText(ctx.answers.at(-1) ?? '') ?? extractCurrencyFromText(combinedText);
  if (normalized.maxPrice !== null && !currency) {
    return { status: 'ask', question: '¿El tope está en pesos argentinos (ARS) o dólares (USD)?' };
  }

  return {
    status: 'ready',
    currency,
    maxPrice: normalized.maxPrice,
    required: mergedRequired,
  };
}

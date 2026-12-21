// Marcas, familias y variantes inferidas del nombre (portado de nutrify/src/lib/taxonomy.js).
// Sirven para buscar coincidencias y alternativas por precio. No dicen nada sobre equivalencia nutricional.
import { normalize } from './text.js';

const BRANDS = [
  'coto', 'estancias coto', 'morixe', 'don vicente', 'lucchetti', 'matarazzo', 'gallo', 'dos hermanos', 'canuelas',
  'lira', 'cocinero', 'oliovita', 'castell', 'kansas', 'dicomere', 'cabrales', 'knorr', 'alicante', 'nutella',
  'la parmesana', 'equalsweet', 'risky dit', 'hellmanns', 'hellmans', 'heinz', 'el brocal', 'cuartocreciente', 'aleluya',
  'nescafe', 'noly', 'oroweat', 'entrenuts', 'croppers', 'mani king', 'dos anclas', 'la campagnola', 'rina',
  'rapiditas', 'sturla', 'saint gottard', 'arcor', 'green hills', 'menoyo', 'coca cola', 'pepsi', 'citric',
  'escorihuela gascon', 'fond de cave', 'luigi bosca', 'green life', 'granja del sol', 'superbe', 'las tres ninas',
  'la serenisima', 'tregar', 'vacalin', 'tonadita', 'la paulina', 'punta del agua', 'ilolay', 'melincue', 'finlandia',
  'casancrem', 'la saltena', 'yogurisimo', 'avanti', 'procenex', 'iberia', 'task', 'ziploc', 'pato', 'cif', 'glow',
  'vivere', 'ala', 'ariel', 'ayudin', 'poett', 'felpita', 'higienol', 'patito', 'mortimer', 'sussex', 'vanish', 'zorro',
  'bialcohol', 'rexona', 'colgate', 'nivea', 'curitas', 'dove', 'gillette', 'nosotras', 'head shoulders', 'quaker',
  'granix', 'egran', 'mash', 'mash foods', 'la espanola', 'nutri balance', 'terrabusi', 'molto', 'favorita', 'marolio',
  'carrefour', 'dia', 'cuisine co', 'exclusivo', 'pureza', 'tia rosa', 'aguila', 'fritolim', '1854', 'knorr',
  'la virginia', 'taragui', 'playadito', 'ledesma', 'chango', 'blancaflor', 'pureza', 'gaucho', 'la campagnola',
  'paladini', 'mastellone', 'sancor', 'barbara', 'canale', 'cuisine', 'great value', 'la salteña', 'ser', 'danone',
  'arcor', 'bagley', 'georgalos', 'natura', 'mazola', 'cada dia', 'vitta', 'avena 3 arroyos',
];
const BRAND_LIST = [...new Set(BRANDS.map(normalize))].sort((a, b) => b.length - a.length);
const NOT_BRAND = new Set([
  'ml', 'gr', 'grm', 'grs', 'kg', 'kgm', 'ltr', 'lt', 'cc', 'un', 'uni', 'bsa', 'paq', 'doy', 'pet',
  'ttb', 'bot', 'sob', 'pot', 'xkg', 'kgs', 'ua', 'cl', 'men', 'plus',
]);

/** Marca detectada en un nombre: diccionario y, si no, la palabra en MAYÚSCULAS de COTO. */
export function detectBrand(name: string | null | undefined): string | null {
  const n = ` ${normalize(name)} `;
  for (const b of BRAND_LIST) if (n.includes(` ${b} `)) return b === 'estancias coto' ? 'coto' : b;
  const caps = String(name ?? '').match(/\b[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ&.']{2,}(?: [A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ&.']{1,})*\b/g) ?? [];
  for (const c of caps) {
    const b = normalize(c);
    if (!NOT_BRAND.has(b) && !/^\d/.test(b)) return b;
  }
  return null;
}

/** ¿Misma marca? Tolera "Cuisine & Co" vs "cuisine co" y "DON VICENTE" vs "Don vicente". */
export function sameBrand(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalize(a).replace(/[^a-z0-9]/g, '');
  const y = normalize(b).replace(/[^a-z0-9]/g, '');
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)));
}

export interface FamilyDef {
  key: string;
  label: string;
  re: RegExp;
  not?: RegExp;
  variants: Record<string, RegExp>;
}

export const FAMILIES: FamilyDef[] = [
  { key: 'avena', label: 'Avena', re: /\bavena\b/, not: /galle|gall\b|jabon|crema|pan rallado|barra|yogur|cereal|\bbox\b|bebida|leche|shampoo|granola/,
    variants: { instantanea: /instant/, extrafina: /extra ?fina/, tradicional: /tradicional|arrollada/, saborizada: /multisemilla|berries|manzana|frutilla|arandano/, integral: /integral/ } },
  { key: 'fideos', label: 'Fideos secos', re: /\b(fideos?|fett?uc+in[ie]|tallarin(es)?|tirabuzon(es)?|mon[oa]s?|spaghetti|mostachol|penne|codito|caserito)\b/, not: /sopa|instantane|salsa/,
    variants: { monos: /\bmon[oa]s?\b/, tallarin: /tallarin/, fettuccine: /fett?uc+in/, tirabuzon: /tirabuzon/, caserito: /caserito/, spaghetti: /spaghetti|espagueti/, mostachol: /mostachol|penne/, codito: /codito/, espinaca: /espinaca/, morron: /morron/ } },
  { key: 'arroz', label: 'Arroz', re: /\barroz\b/, not: /galleta|harina|bebida|leche|crocante/,
    variants: { integral: /integral/, largo_fino: /largo fino/, parboil: /parboil/, yamani: /yamani/, carnaroli: /carnaroli|arborio/ } },
  { key: 'aceite_oliva', label: 'Aceite de oliva', re: /\baceite\b.*\boliva\b|\boliva\b.*\baceite\b/, not: /aerosol|rocio/,
    variants: { intenso: /intenso/ } },
  { key: 'aceite_girasol', label: 'Aceite de girasol', re: /\baceite\b.*\bgirasol\b/, not: /aerosol|rocio/, variants: {} },
  { key: 'aceite_aerosol', label: 'Aceite en aerosol', re: /\baceite\b.*\b(aerosol|rocio)\b|\brocio vegetal\b/, variants: {} },
  { key: 'leche', label: 'Leche', re: /\bleche\b/, not: /dulce|chocolat|polvo|coco|almendra|condensada|crema|avena|desc\./,
    variants: { descremada: /descrem|p desc|desc\b/, protein: /protein/, entera: /entera/ } },
  { key: 'dulce_leche', label: 'Dulce de leche', re: /\bdulce de leche\b/, variants: {} },
  { key: 'queso_rallado', label: 'Queso rallado', re: /\b(queso|ques)\b.*\brallado\b/, variants: {} },
  { key: 'queso_crema', label: 'Queso crema / untable', re: /\bqueso (crema|untable)\b|casancrem/, variants: {} },
  { key: 'queso_cremoso', label: 'Queso cremoso', re: /\bqueso cremoso\b/, variants: {} },
  { key: 'manteca', label: 'Manteca', re: /\bmanteca\b/, not: /mani|cacao/, variants: {} },
  { key: 'ricota', label: 'Ricota', re: /\bricott?a\b/, variants: {} },
  { key: 'yogur_griego', label: 'Yogur griego', re: /\byogur\b.*\bgriego\b/, variants: { natural: /natural|sin endulzar/, frutilla: /frutilla/ } },
  { key: 'mermelada', label: 'Mermelada', re: /\bmermelada\b/, variants: { durazno: /durazno/, arandanos: /arandano/, frutilla: /frutilla/, ciruela: /ciruela/, light: /light|diet/ } },
  { key: 'miel', label: 'Miel', re: /\bmiel\b/, not: /mostaza|salsa|galle|avena/, variants: { saborizada: /naranja|canela|limon/ } },
  { key: 'pasta_mani', label: 'Pasta de maní', re: /\bpasta de mani\b|\bmantequilla de mani\b/, variants: { crunchy: /crunchy|crocante/ } },
  { key: 'cafe', label: 'Café', re: /\bcafe\b/, not: /leche|capsula/, variants: { grano: /grano/, molido: /molido/, instantaneo: /instant|soluble|gold/ } },
  { key: 'te', label: 'Té / infusión', re: /\bte\b|\bmanzanilla\b|\btilo\b/, variants: { negro: /negro|black|clasico/, manzanilla: /manzanilla/, tilo: /tilo|cedron/, verde: /verde/ } },
  { key: 'yerba', label: 'Yerba mate', re: /\byerba\b/, variants: { compuesta: /compuesta|hierbas/, suave: /suave/ } },
  { key: 'azucar', label: 'Azúcar', re: /\bazucar\b/, not: /sin azucar/, variants: { mascabo: /mascabo|integral/ } },
  { key: 'vinagre', label: 'Vinagre', re: /\bvinagre\b/, variants: { alcohol: /alcohol/, manzana: /manzana/, vino: /vino/ } },
  { key: 'tomate_lata', label: 'Tomate envasado', re: /\btomate\b.*\b(lata|cubeteado|perita lata|pelado)\b|\bpure de tomate\b|\bpassata\b/, not: /xkg|x kg|por kg/,
    variants: { cubeteado: /cubeteado/, pure: /pure|passata/, perita: /perita/ } },
  { key: 'aceitunas', label: 'Aceitunas', re: /\baceitunas?\b/, variants: { verdes: /verde/, negras: /negra/, descarozadas: /descarozad/ } },
  { key: 'cola', label: 'Gaseosa cola', re: /\b(coca|pepsi|cola)\b/, variants: { zero: /zero|light|sin azucar/ } },
  { key: 'jugo_naranja', label: 'Jugo de naranja', re: /\bjugo\b.*\bnaranja\b/, variants: { pulpa: /c pulpa|con pulpa/ } },
  { key: 'lavandina', label: 'Lavandina', re: /\blavandina\b/, not: /limpiador/, variants: { gel: /gel/ } },
  { key: 'papel_higienico', label: 'Papel higiénico', re: /\bpapel higienico\b/, variants: { doble: /doble/ } },
  { key: 'rollo_cocina', label: 'Rollo de cocina', re: /\brollo (de )?cocina\b/, variants: {} },
  { key: 'detergente', label: 'Detergente', re: /\bdetergente\b/, variants: {} },
  { key: 'jabon_ropa', label: 'Jabón líquido para ropa', re: /\bjabon liquido\b.*\b(ropa|vivere|ariel|ala)\b|\bjabon liquido (para ropa|platinum)\b/, variants: {} },
  { key: 'pasta_dental', label: 'Pasta dental', re: /\bpasta dental\b/, variants: {} },
  { key: 'desodorante', label: 'Desodorante', re: /\b(desodorante|antitranspirante|antitraspirante)\b/, not: /pies|ambiente/, variants: {} },
  { key: 'chia', label: 'Semillas de chía', re: /\bchia\b/, variants: {} },
  { key: 'cacao', label: 'Cacao en polvo', re: /\bcacao\b.*\bpolvo\b/, variants: {} },
  { key: 'galletas_arroz', label: 'Galletas de arroz', re: /\bgalletas? de arroz\b/, variants: {} },
  { key: 'atun', label: 'Atún', re: /\batun\b/, variants: { aceite: /aceite/, agua: /natural|agua/ } },
  { key: 'lentejas', label: 'Lentejas', re: /\blentejas?\b/, variants: {} },
  { key: 'harina', label: 'Harina', re: /\bharina\b/, not: /arroz|avena|maiz|premezcla/, variants: { leudante: /leudante|0000 leud/, integral: /integral/ } },
];

const FAMILY_BY_KEY: Record<string, FamilyDef> = Object.fromEntries(FAMILIES.map((f) => [f.key, f]));

/** Familia de un nombre (o null). */
export function detectFamily(name: string | null | undefined): string | null {
  const n = normalize(name);
  for (const f of FAMILIES) if (f.re.test(n) && !(f.not && f.not.test(n))) return f.key;
  return null;
}

export function familyLabel(key: string | null | undefined): string | null {
  if (!key) return null;
  return FAMILY_BY_KEY[key]?.label ?? key.replace(/_/g, ' ');
}

/** Rasgos de variante dentro de una familia: ["monos"], ["instantanea"], []. */
export function detectVariant(name: string | null | undefined, familyKey: string | null | undefined): string[] {
  if (!familyKey) return [];
  const f = FAMILY_BY_KEY[familyKey];
  if (!f) return [];
  const n = normalize(name);
  return Object.entries(f.variants)
    .filter(([, re]) => re.test(n))
    .map(([k]) => k)
    .sort();
}

export function sameVariant(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const STOP = new Set([
  'con', 'de', 'del', 'en', 'la', 'el', 'los', 'las', 'y', 'para', 'p', 'c', 's', 'sin', 'x', 'por',
  'paq', 'bsa', 'bolsa', 'doy', 'pet', 'ttb', 'bot', 'botella', 'sob', 'pot', 'caja', 'frasco', 'lata', 'paquete', 'un', 'u',
  'uni', 'unidades', 'unidad', 'grm', 'gr', 'grs', 'g', 'ml', 'cc', 'kg', 'kgm', 'ltr', 'lt', 'l',
]);

/** Palabras significativas del nombre, sin marca, tamaños ni relleno. */
export function keyTokens(name: string | null | undefined, brand: string | null = null): string[] {
  const brandWords = new Set(normalize(brand ?? '').split(' ').filter(Boolean));
  return normalize(name)
    .replace(/\d+(?:[.,]\d+)?\s?(kgm?|kgs|grs?|grm|g|ml|cc|ltr|lts|lt|l|u|un)\b/g, ' ')
    .split(/[\s.,/]+/)
    .filter((w) => w.length > 1 && !/^\d/.test(w) && !STOP.has(w) && !brandWords.has(w));
}

/** Texto para buscar en una tienda: familia + variante + marca, o el nombre sin tamaños. */
export function searchQuery(product: { name: string; brand?: string | null }, opts: { generic?: boolean } = {}): string {
  const brand = product.brand ?? detectBrand(product.name);
  const tokens = keyTokens(product.name, brand);
  const words = opts.generic ? tokens.slice(0, 2) : [...tokens.slice(0, 4), ...(brand ? [brand] : [])];
  return [...new Set(words.join(' ').split(' '))].join(' ').slice(0, 80);
}

// Registro de fuentes de precios (portado de nutrify/src/sources/index.js).
import { cotoSource, type PriceSource } from './coto.js';
import { vtexSource } from './vtex.js';

export type { PriceSource, SourceProduct } from './coto.js';
export type { Fetcher } from './http.js';
export { SourceError } from './http.js';

export function defaultSources(): PriceSource[] {
  return [
    cotoSource(),
    vtexSource({ code: 'CARREFOUR', name: 'Carrefour', host: 'www.carrefour.com.ar' }),
    vtexSource({ code: 'JUMBO', name: 'Jumbo', host: 'www.jumbo.com.ar' }),
    vtexSource({ code: 'DIA', name: 'Día', host: 'diaonline.supermercadosdia.com.ar' }),
  ];
}

export interface ManualSourceInfo {
  status: 'restricted' | 'manual';
  detail: string;
  hosts: string[] | null;
}

export const MANUAL_SOURCES: Record<string, ManualSourceInfo> = {
  ML: {
    status: 'restricted',
    detail:
      'Mercado Libre no se consulta automáticamente: su API de búsqueda responde 403 sin una aplicación registrada con OAuth, ' +
      'y leer el HTML del sitio va contra sus términos. Abrí la búsqueda, elegí la publicación y registrá precio, presentación y enlace.',
    hosts: ['mercadolibre.com.ar', 'mercadolibre.com', 'meli.la'],
  },
  OTRA: {
    status: 'manual',
    detail: 'Otra tienda: registrá a mano precio, presentación y enlace.',
    hosts: null,
  },
};

export interface SourceDescription {
  code: string;
  name?: string;
  mode: 'auto' | 'restricted' | 'manual';
  kind?: 'coto' | 'vtex';
  hosts: string[] | null;
  detail: string;
}

export function describeSources(sources: PriceSource[] = defaultSources()): SourceDescription[] {
  return [
    ...sources.map((s) => ({
      code: s.code,
      name: s.name,
      mode: 'auto' as const,
      kind: s.kind,
      hosts: s.hosts,
      detail:
        s.kind === 'vtex'
          ? 'Catálogo público VTEX: precio de góndola online, disponibilidad y código de barras.'
          : 'Buscador público de COTO Digital: precio de lista online y promociones informadas (no aplicadas).',
    })),
    ...Object.entries(MANUAL_SOURCES).map(([code, s]) => ({
      code,
      mode: s.status,
      detail: s.detail,
      hosts: s.hosts,
    })),
  ];
}

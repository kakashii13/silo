// Reglas de compra del hogar: qué se compra sólo en una tienda y qué tiene marca fija (portado de nutrify/src/lib/rules.js).
import { normalize } from './text.js';

const MEAT =
  /\b(nalga|picada|cuadril|lomo|bife|ribs|pechito|carne|vacio|paleta|roast ?beef|bola de lomo|peceto|osobuco|matambre|asado|entrana|cerdo|bondiola|milanesa|colita|tapa de|estancias coto)\b/;
const NOT_MEAT = /\b(atun|langostino|salmon|trucha|pollo|pechuga|caldo|sabor|hamburguesa vegetal)\b/;
const DEODORANT = /\b(desodorante|antitranspirante|antitraspirante)\b/;

export interface ProductRuleInfo {
  name: string;
  store_lock?: string | null;
  brand_lock?: boolean | number | null;
}

/** Reglas por defecto inferidas del nombre y el rubro. */
export function defaultRules(name: string, category = ''): { store_lock: string | null; brand_lock: boolean } {
  const n = normalize(name);
  const c = normalize(category);
  const isMeat = (c.includes('carne') || MEAT.test(n)) && !NOT_MEAT.test(n);
  return {
    store_lock: isMeat ? 'COTO' : null,
    brand_lock: DEODORANT.test(n),
  };
}

export class RuleError extends Error {
  readonly status = 422;
  constructor(message: string) {
    super(message);
    this.name = 'RuleError';
  }
}

/** Valida que un precio respete las reglas del producto. */
export function assertPriceAllowed(product: ProductRuleInfo, storeCode: string, sameBrand: boolean): void {
  if (product.store_lock && product.store_lock !== storeCode) {
    throw new RuleError(`${product.name} se compra sólo en ${product.store_lock}`);
  }
  if (product.brand_lock && storeCode !== 'COTO' && !sameBrand) {
    throw new RuleError(`${product.name} tiene marca fija: confirmá misma marca y presentación`);
  }
}

/** ¿Puede este producto comprarse en la tienda? */
export function storeAllowed(product: Pick<ProductRuleInfo, 'store_lock'>, storeCode: string): boolean {
  return !product.store_lock || product.store_lock === storeCode;
}

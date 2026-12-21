// Error de dominio HTTP para el módulo Compras.

export class ComprasError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ComprasError';
  }
}

import type { Keyboard } from './bot/format.js';

/** Abstracción mínima de mensajería (Telegram en producción, fake en tests). */
export interface Messenger {
  /** Envía un mensaje HTML y devuelve su message_id. */
  send(chatId: number, html: string, keyboard?: Keyboard): Promise<number>;
  /** Edita un mensaje existente (ignora "message is not modified"). */
  edit(chatId: number, messageId: number, html: string, keyboard?: Keyboard): Promise<void>;
}

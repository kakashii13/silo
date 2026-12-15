import { GrammyError, type Api } from 'grammy';
import type { Logger } from 'pino';
import type { Messenger } from '../messenger.js';
import { toReplyMarkup, type Keyboard } from './format.js';

const MAX_LEN = 4000;

function clip(html: string): string {
  return html.length > MAX_LEN ? `${html.slice(0, MAX_LEN - 1)}…` : html;
}

export class TelegramMessenger implements Messenger {
  constructor(
    private readonly api: Api,
    private readonly logger: Logger,
  ) {}

  async send(chatId: number, html: string, keyboard?: Keyboard): Promise<number> {
    const markup = toReplyMarkup(keyboard);
    const msg = await this.api.sendMessage(chatId, clip(html), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(markup ? { reply_markup: markup } : {}),
    });
    return msg.message_id;
  }

  async edit(chatId: number, messageId: number, html: string, keyboard?: Keyboard): Promise<void> {
    try {
      await this.api.editMessageText(chatId, messageId, clip(html), {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: toReplyMarkup(keyboard) ?? { inline_keyboard: [] },
      });
    } catch (err) {
      if (err instanceof GrammyError && /message is not modified/i.test(err.description)) return;
      if (err instanceof GrammyError && /message to edit not found|message can't be edited/i.test(err.description)) {
        this.logger.warn({ chatId, messageId }, 'No se pudo editar; envío un mensaje nuevo');
        await this.send(chatId, html, keyboard);
        return;
      }
      throw err;
    }
  }
}

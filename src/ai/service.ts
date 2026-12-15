import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { embed, generateText, Output, type EmbeddingModel, type LanguageModel, type ModelMessage } from 'ai';
import type { Logger } from 'pino';
import { EMBEDDING_DIMENSIONS, type Config } from '../config.js';
import { classificationSchema, editPatchSchema, type Classification, type EditPatch } from './schemas.js';

export interface AiFile {
  data: Uint8Array;
  mediaType: string;
  filename?: string;
}

export interface ChatRequest {
  system: string;
  user: string;
  files?: AiFile[];
}

/** Servicio de IA agnóstico del proveedor. */
export interface AiService {
  readonly provider: Config['LLM_PROVIDER'];
  /** true si el modelo acepta audio/imágenes/PDF directamente. */
  readonly multimodal: boolean;
  /** true si los datos no salen del servidor (Ollama local). */
  readonly isLocal: boolean;
  classify(req: ChatRequest): Promise<Classification>;
  interpretEdit(req: ChatRequest): Promise<EditPatch>;
  answer(req: ChatRequest): Promise<string>;
  embed(text: string, purpose: 'document' | 'query'): Promise<number[] | null>;
}

const LLM_TIMEOUT_MS = 120_000;
const EMBED_TIMEOUT_MS = 30_000;
const MAX_EMBED_CHARS = 8_000;

export function createAiService(config: Config, logger: Logger): AiService {
  let chatModel: LanguageModel;
  let embeddingModel: EmbeddingModel;
  let embedOptions: (purpose: 'document' | 'query') => { providerOptions?: Record<string, Record<string, string | number>> };
  let prefixFor: (purpose: 'document' | 'query') => string = () => '';
  const provider = config.LLM_PROVIDER;

  if (provider === 'gemini') {
    const google = createGoogleGenerativeAI({ apiKey: config.GEMINI_API_KEY });
    chatModel = google(config.GEMINI_MODEL);
    embeddingModel = google.embedding(config.GEMINI_EMBEDDING_MODEL);
    embedOptions = (purpose) => ({
      providerOptions: {
        google: {
          outputDimensionality: EMBEDDING_DIMENSIONS,
          taskType: purpose === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
        },
      },
    });
  } else {
    const compat = createOpenAICompatible({
      name: provider === 'ollama' ? 'ollama' : 'openai-compatible',
      baseURL: config.OLLAMA_BASE_URL,
      apiKey: config.OPENAI_COMPATIBLE_API_KEY ?? 'ollama',
      supportsStructuredOutputs: true,
    });
    chatModel = compat.chatModel(config.OLLAMA_MODEL);
    embeddingModel = compat.embeddingModel(config.OLLAMA_EMBEDDING_MODEL);
    embedOptions = () => ({});
    // nomic-embed-text rinde mejor con prefijos de tarea
    if (/nomic/i.test(config.OLLAMA_EMBEDDING_MODEL)) {
      prefixFor = (purpose) => (purpose === 'query' ? 'search_query: ' : 'search_document: ');
    }
  }

  const multimodal = provider === 'gemini';

  function toMessages(req: ChatRequest): ModelMessage[] {
    const content: Array<
      | { type: 'text'; text: string }
      | { type: 'file'; data: Uint8Array; mediaType: string; filename?: string }
    > = [{ type: 'text', text: req.user }];
    if (multimodal) {
      for (const f of req.files ?? []) {
        content.push({ type: 'file', data: f.data, mediaType: f.mediaType, ...(f.filename ? { filename: f.filename } : {}) });
      }
    }
    return [{ role: 'user', content }];
  }

  return {
    provider,
    multimodal,
    isLocal: provider === 'ollama',

    async classify(req) {
      const result = await generateText({
        model: chatModel,
        system: req.system,
        messages: toMessages(req),
        output: Output.object({ schema: classificationSchema, name: 'silo_classification' }),
        temperature: 0.2,
        maxRetries: 2,
        abortSignal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      return result.output;
    },

    async interpretEdit(req) {
      const result = await generateText({
        model: chatModel,
        system: req.system,
        messages: toMessages(req),
        output: Output.object({ schema: editPatchSchema, name: 'silo_edit' }),
        temperature: 0,
        maxRetries: 2,
        abortSignal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      return result.output;
    },

    async answer(req) {
      const result = await generateText({
        model: chatModel,
        system: req.system,
        messages: toMessages(req),
        temperature: 0.3,
        maxRetries: 2,
        abortSignal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      });
      return result.text.trim();
    },

    async embed(text, purpose) {
      const value = `${prefixFor(purpose)}${text}`.slice(0, MAX_EMBED_CHARS).trim();
      if (!value) return null;
      try {
        const { embedding } = await embed({
          model: embeddingModel,
          value,
          maxRetries: 1,
          abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
          ...embedOptions(purpose),
        });
        if (embedding.length !== EMBEDDING_DIMENSIONS) {
          logger.warn(
            { got: embedding.length, expected: EMBEDDING_DIMENSIONS },
            'El modelo de embeddings devolvió una dimensión distinta a 768: se omite el vector',
          );
          return null;
        }
        return embedding;
      } catch (err) {
        logger.warn({ err }, 'No se pudo generar el embedding (no bloqueante)');
        return null;
      }
    },
  };
}

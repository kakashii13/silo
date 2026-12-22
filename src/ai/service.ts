import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { errorChain, isTransientAiError, statusOf } from './errors.js';
import { createModelBreaker, type ModelBreaker } from './breaker.js';
import { fileTokens, textTokens, type Budget } from './budget.js';
import { runTask, type Measure, type Recorder } from './usage.js';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { embed, embedMany, generateText, Output, wrapEmbeddingModel, type LanguageModel, type ModelMessage } from 'ai';
import type { Logger } from 'pino';
import { EMBEDDING_DIMENSIONS, type Config } from '../config.js';
import { classificationSchema, editPatchSchema, type Classification, type EditPatch } from './schemas.js';

export { isTransientAiError };

export interface AiFile {
  data: Uint8Array;
  mediaType: string;
  filename?: string;
}

const combinedSchema=z.object({points:z.array(z.object({text:z.string(),refs:z.array(z.number().int()),kind:z.enum(['fact','inference','proposal','commitment']),status:z.enum(['pending','possibly_resolved','unknown']),priority:z.enum(['high','normal','low']),organization:z.string()}))});
export interface ChatRequest {
  combined?: 'initial'|'retry';
  system: string;
  user: string;
  files?: AiFile[];
  /** UUID opaco: las llamadas que lo comparten son intentos de una misma tarea en la telemetría. */
  taskId?: string;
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
  /** La respuesta llegó pero no superó la validación de quien la pidió: el último intento cuenta como fallido. */
  rejectTask?(taskId: string): void;
  embed(text: string, purpose: 'document' | 'query'): Promise<number[] | null>;
  /** Embeddings por lote (no bloqueante): `null` en las posiciones que no se pudieron vectorizar. */
  embedMany?(texts: string[], purpose: 'document' | 'query', taskId?: string): Promise<Array<number[] | null>>;
}

const EMBED_TIMEOUT_MS = 30_000;
/**
 * Topes de salida (incluyen razonamiento) para poder acotar el costo cuando hay límite de gasto.
 * Con archivos se transcribe el contenido, así que la salida puede ser más larga.
 */
const BUDGET_OUTPUT_TOKENS = 16_384;
const BUDGET_OUTPUT_TOKENS_FILES = 32_768;
/** Margen por el esquema de salida estructurada y los marcadores del mensaje. */
const REQUEST_OVERHEAD_TOKENS = 4_000;
const MAX_EMBED_CHARS = 8_000;
const EMBED_BATCH_SIZE = 16;
/** Los archivos (audio, imágenes, PDF) tardan más: piso de timeout por intento. */
const MULTIMODAL_MIN_TIMEOUT_MS = 60_000;

const SECRET_RE = /(key=|api[_-]?key["':= ]+|bearer\s+)[A-Za-z0-9._-]{8,}/gi;
function redact(text: string): string {
  return text.replace(SECRET_RE, '$1[redacted]').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]');
}

/** Resumen estructurado (sin secretos) de un error de IA, para logs. */
export function describeAiError(err: unknown): {
  errorName?: string;
  message?: string;
  statusCode?: number;
  isRetryable?: boolean;
  responseBody?: string;
} {
  const chain = errorChain(err);
  const first = chain[0];
  const out: ReturnType<typeof describeAiError> = {};
  if (!first) {
    out.message = redact(String(err));
    return out;
  }
  if (typeof first.name === 'string') out.errorName = first.name;
  if (typeof first.message === 'string') out.message = redact(first.message).slice(0, 500);
  for (const e of chain) {
    const status = statusOf(e);
    if (out.statusCode === undefined && status !== undefined) out.statusCode = status;
    if (out.isRetryable === undefined && typeof e.isRetryable === 'boolean') out.isRetryable = e.isRetryable;
    if (out.responseBody === undefined && typeof e.responseBody === 'string' && e.responseBody) {
      out.responseBody = redact(e.responseBody).slice(0, 300);
    }
  }
  return out;
}

export interface NamedModel<M = LanguageModel> {
  name: string;
  model: M;
}

/** Ejecuta `run` con el primer modelo; ante errores transitorios pasa al siguiente de la lista. */
export async function withModelFallback<T, M = LanguageModel>(
  configured: ReadonlyArray<NamedModel<M>>,
  run: (model: M, modelName: string) => Promise<T>,
  logger: Logger,
  operation: string,
  breaker?: ModelBreaker,
): Promise<T> {
  const models = breaker?.available(configured) ?? configured;
  if (models.length === 0) throw new Error(`No hay modelos de IA configurados para ${operation}`);
  for (let i = 0; i < models.length; i++) {
    const entry = models[i]!;
    try {
      const result = await run(entry.model, entry.name);
      breaker?.succeeded(entry.name);
      if (i > 0) logger.info({ operation, model: entry.name, fallbackIndex: i }, 'IA respondió usando modelo de fallback');
      return result;
    } catch (err) {
      const pauseMs = breaker?.failed(entry.name, err);
      if (pauseMs) logger.warn({ model: entry.name, pauseMin: Math.round(pauseMs / 60_000) }, 'Modelo de IA suspendido por fallos seguidos');
      if (i < models.length - 1 && isTransientAiError(err)) {
        logger.warn(
          { operation, model: entry.name, nextModel: models[i + 1]!.name, ...describeAiError(err) },
          'Falló modelo de IA; probando fallback',
        );
        continue;
      }
      throw err;
    }
  }
  // Inalcanzable: el último intento retorna o relanza.
  throw new Error(`withModelFallback: sin resultado para ${operation}`);
}

/**
 * Lee la salida estructurada dentro de la medición. Si falta o no cumple el esquema (por ejemplo, se
 * cortó por largo), el error conserva el consumo ya informado por el proveedor.
 */
function readOutput<T, U>(result: { readonly output: T; readonly usage: U }): { output: T; usage: U } {
  try {
    return { output: result.output, usage: result.usage };
  } catch (err) {
    throw Object.assign(err as Error, { usage: result.usage });
  }
}

export function createAiService(config: Config, logger: Logger, record?: Recorder, monthlyBudget?: Budget): AiService {
  let chatModels: NamedModel[];
  let embeddingModel: Parameters<typeof wrapEmbeddingModel>[0]['model'];
  let embedOptions: (purpose: 'document' | 'query') => { providerOptions?: Record<string, Record<string, string | number>> };
  let prefixFor: (purpose: 'document' | 'query') => string = () => '';
  const provider = config.LLM_PROVIDER;
  // Ollama corre en el servidor propio: no hay gasto que limitar.
  const budget = provider === 'ollama' ? undefined : monthlyBudget;

  if (provider === 'gemini') {
    const google = createGoogleGenerativeAI({ apiKey: config.GEMINI_API_KEY });
    const modelNames = [...new Set([config.GEMINI_MODEL, ...config.GEMINI_FALLBACK_MODELS])];
    chatModels = modelNames.map((name) => ({ name, model: google(name) }));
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
    chatModels = [{ name: config.OLLAMA_MODEL, model: compat.chatModel(config.OLLAMA_MODEL) }];
    embeddingModel = compat.embeddingModel(config.OLLAMA_EMBEDDING_MODEL);
    embedOptions = () => ({});
    // nomic-embed-text rinde mejor con prefijos de tarea
    if (/nomic/i.test(config.OLLAMA_EMBEDDING_MODEL)) {
      prefixFor = (purpose) => (purpose === 'query' ? 'search_query: ' : 'search_document: ');
    }
  }

  const multimodal = provider === 'gemini';
  const breaker = createModelBreaker();

  const embeddingName = provider === 'gemini' ? config.GEMINI_EMBEDDING_MODEL : config.OLLAMA_EMBEDDING_MODEL;
  /** Mide cada llamada real, incluidos los reintentos internos del SDK. */
  function measuredEmbedding(measure: Measure, purpose: 'document' | 'query') {
    return wrapEmbeddingModel({
      model: embeddingModel,
      middleware: {
        specificationVersion: 'v4',
        wrapEmbed: async ({ doEmbed, params }) => {
          const call = { provider, model: embeddingName, operation: 'embed-' + purpose };
          const inputTokens = params.values.reduce((n, v) => n + textTokens(v), 0);
          return measure(call, doEmbed, await budget?.reserve(call, { inputTokens, maxOutputTokens: 0 }));
        },
      },
    });
  }

  function timeoutFor(req: ChatRequest): number {
    return req.files?.length ? Math.max(config.LLM_TIMEOUT_MS, MULTIMODAL_MIN_TIMEOUT_MS) : config.LLM_TIMEOUT_MS;
  }

  const outputLimit = (req: ChatRequest) => (req.files?.length ? BUDGET_OUTPUT_TOKENS_FILES : BUDGET_OUTPUT_TOKENS);
  /** Sin límite de gasto no se toca el tope de salida del modelo. */
  const outputCap = (req: ChatRequest) => (budget ? { maxOutputTokens: outputLimit(req) } : {});
  /** Aparta el peor costo de la llamada. Va fuera de la medición: una negativa no es un intento. */
  function reserveChat(model: string, req: ChatRequest) {
    const files = multimodal ? (req.files ?? []) : [];
    const inputTokens = textTokens(req.system) + textTokens(req.user) + files.reduce((n, f) => n + fileTokens(f), 0) + REQUEST_OVERHEAD_TOKENS;
    return budget?.reserve({ provider, model }, { inputTokens, maxOutputTokens: outputLimit(req) });
  }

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

    // maxRetries: 0 → cada modelo falla rápido ante 503/429 y pasamos al fallback en vez de
    // quemar el timeout en el backoff interno del AI SDK. El AbortSignal es nuevo por intento.
    async classify(req) {
      return runTask(record, { id: req.taskId ?? randomUUID(), operation: 'classify' }, ({ measure }) => withModelFallback(
        chatModels,
        async (model, name) => {
          const hold = await reserveChat(name, req);
          const result = await measure({ provider, model: name, operation: 'classify' }, async () => readOutput(await generateText({
            model,
            system: req.system,
            messages: toMessages(req),
            output: Output.object({ schema: classificationSchema, name: 'silo_classification' }),
            temperature: 0.2,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(timeoutFor(req)),
            ...outputCap(req),
          })), hold);
          return result.output;
        },
        logger,
        'classify',
        breaker,
      ));
    },

    async interpretEdit(req) {
      return runTask(record, { id: req.taskId ?? randomUUID(), operation: 'interpretEdit' }, ({ measure }) => withModelFallback(
        chatModels,
        async (model, name) => {
          const hold = await reserveChat(name, req);
          const result = await measure({ provider, model: name, operation: 'interpretEdit' }, async () => readOutput(await generateText({
            model,
            system: req.system,
            messages: toMessages(req),
            output: Output.object({ schema: editPatchSchema, name: 'silo_edit' }),
            temperature: 0,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(timeoutFor(req)),
            ...outputCap(req),
          })), hold);
          return result.output;
        },
        logger,
        'interpretEdit',
        breaker,
      ));
    },

    async answer(req) {
      const operation = req.combined ? 'combined_' + req.combined : 'answer';
      return runTask(record, { id: req.taskId ?? randomUUID(), operation: req.combined ? 'combined' : 'answer' }, ({ measure }) => withModelFallback(
        req.combined==='retry' ? chatModels.slice(-1) : chatModels,
        async (model, name) => {
          const hold = await reserveChat(name, req);
          const result = await measure({ provider, model: name, operation }, () => generateText({
            model,
            ...(req.combined && provider==='gemini' ? {output:Output.object({schema:combinedSchema,name:'silo_combined'})} : {}),
            system: req.system,
            messages: toMessages(req),
            temperature: 0.3,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(timeoutFor(req)),
            ...outputCap(req),
          }), hold);
          return result.text.trim();
        },
        logger,
        'answer',
        breaker,
      ));
    },

    rejectTask(taskId) {
      record?.reject(taskId);
    },

    async embed(text, purpose) {
      const value = `${prefixFor(purpose)}${text}`.slice(0, MAX_EMBED_CHARS).trim();
      if (!value) return null;
      try {
        const { embedding } = await runTask(record, { id: randomUUID(), operation: 'embed-' + purpose }, async ({ measure, fail }) => {
          const result = await embed({
            model: measuredEmbedding(measure, purpose),
            value,
            maxRetries: 1,
            abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
            ...embedOptions(purpose),
          });
          if (result.embedding.length !== EMBEDDING_DIMENSIONS) fail('invalid_output');
          return result;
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

    async embedMany(texts, purpose, taskId) {
      const out: Array<number[] | null> = texts.map(() => null);
      for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
        const batch = texts
          .slice(start, start + EMBED_BATCH_SIZE)
          .map((t, j) => ({ idx: start + j, value: `${prefixFor(purpose)}${t}`.slice(0, MAX_EMBED_CHARS).trim() }))
          .filter((b) => b.value);
        if (batch.length === 0) continue;
        try {
          // Cada lote es una tarea: un lote nuevo no es un reintento del anterior.
          const id = taskId && texts.length <= EMBED_BATCH_SIZE ? taskId : randomUUID();
          const { embeddings } = await runTask(record, { id, operation: 'embed-' + purpose }, async ({ measure, fail }) => {
            const result = await embedMany({
              model: measuredEmbedding(measure, purpose),
              values: batch.map((b) => b.value),
              maxRetries: 1,
              abortSignal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
              ...embedOptions(purpose),
            });
            if (batch.some((_, j) => result.embeddings[j]?.length !== EMBEDDING_DIMENSIONS)) fail('invalid_output');
            return result;
          });
          batch.forEach((b, j) => {
            const vec = embeddings[j];
            if (vec && vec.length === EMBEDDING_DIMENSIONS) out[b.idx] = vec;
            else if (vec) logger.warn({ got: vec.length, expected: EMBEDDING_DIMENSIONS }, 'Embedding de dimensión inesperada: se omite');
          });
        } catch (err) {
          logger.warn({ err, batchStart: start, batchSize: batch.length }, 'No se pudo generar un lote de embeddings (no bloqueante)');
        }
      }
      return out;
    },
  };
}

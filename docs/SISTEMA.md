# Configuración → Sistema

La pestaña se consulta al abrirla y al pulsar Actualizar. Requiere autenticación incluso si se habilita la web en modo none. El estado es global. Las cuentas de Google y los resúmenes pertenecen al perfil autenticado. Comprobá los permisos vigentes desde la pestaña Google.

## Lectura del panel

- CPU del proceso de Silo durante 250 ms. Un núcleo ocupado equivale al 100 %. Memoria residente del proceso, disco del volumen de datos y tamaño de PostgreSQL.
- Respaldos JSON diarios presentes en la carpeta de backups. El número configurado de días corresponde a la cantidad máxima de archivos diarios conservados. No incluye volcados manuales.
- La cola se comprueba consultando pg-boss. Telegram indica configuración. Los recordatorios fallidos agotaron reintentos o recibieron un rechazo permanente.
- Se muestran el último ciclo por cola y hasta ocho fallos recientes disponibles en pg-boss. El historial de avisos incluye hasta doce entregas por perfil. No se muestran cuerpos, destinatarios, credenciales ni mensajes de error originales.

## Consumo y costos

La migración 004 agrega contadores diarios por proveedor, modelo y operación. La ventana incluye hoy y los 29 días UTC anteriores. No reconstruye actividad previa a la instalación. Cada intento con un modelo se registra por separado. Una operación de embeddings puede procesar un lote y los reintentos internos del SDK se contabilizan juntos. Las escrituras son asíncronas y pueden perderse ante una caída.

Estimación en USD por millón de tokens de entrada y salida, sin precios especiales, descuentos por caché, créditos ni nivel gratuito. No representa la factura real. Si falta el consumo de una llamada o la tarifa del modelo, la fila queda sin estimación. Los precios se aplican al consultar el panel.

| Modelo | Entrada | Salida | Referencia |
|---|---:|---:|---|
| Gemini 3.5 Flash | 1,50 | 9,00 | [Precio de referencia de Vercel AI Gateway](https://vercel.com/ai-gateway/models/google/gemini-3.5-flash) |
| Gemini 3.5 Flash-Lite | 0,30 | 2,50 | [Google AI Studio](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) |
| Gemini Embedding 001 | 0,15 | — | [Google AI Studio](https://aistudio.google.com/docs/pricing#gemini-embedding-001) |

Las tarifas se mantienen en src/ai/usage.ts. No se guardan preguntas, documentos ni respuestas en la tabla de consumo.

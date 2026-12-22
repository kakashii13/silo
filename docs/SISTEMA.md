# Configuración → Sistema

La pestaña se consulta al abrirla y al pulsar Actualizar. Requiere autenticación incluso si se habilita la web en modo none. El estado es global. Las cuentas de Google y los resúmenes pertenecen al perfil autenticado. Comprobá los permisos vigentes desde la pestaña Google.

## Lectura del panel

- CPU del proceso de Silo durante 250 ms. Un núcleo ocupado equivale al 100 %. Memoria residente del proceso, disco del volumen de datos y tamaño de PostgreSQL.
- Respaldos JSON diarios presentes en la carpeta de backups. El número configurado de días corresponde a la cantidad máxima de archivos diarios conservados. No incluye volcados manuales.
- La cola se comprueba consultando pg-boss. Telegram indica configuración. Los recordatorios fallidos agotaron reintentos o recibieron un rechazo permanente.
- Se muestran el último ciclo por cola y hasta ocho fallos recientes disponibles en pg-boss. El historial de avisos incluye hasta doce entregas por perfil. No se muestran cuerpos, destinatarios, credenciales ni mensajes de error originales.

## Consumo y costos

La migración 004 agrega contadores diarios por proveedor, modelo y operación. La ventana incluye hoy y los 29 días UTC anteriores. No reconstruye actividad previa a la instalación. Cada intento con un modelo se registra por separado. Desde la migración 009 también se cuentan los reintentos internos del SDK en embeddings, que antes figuraban como una sola llamada, y se conserva el consumo de las respuestas fuera de esquema. Las escrituras son asíncronas y pueden perderse ante una caída.

Estimación en USD por millón de tokens de entrada y salida, sin precios especiales, descuentos por caché, créditos ni nivel gratuito. No representa la factura real. Si falta el consumo de una llamada o la tarifa del modelo, la fila queda sin estimación. Los precios se aplican al consultar el panel.

| Modelo | Entrada | Salida | Referencia |
|---|---:|---:|---|
| Gemini 3.5 Flash | 1,50 | 9,00 | [Precio de referencia de Vercel AI Gateway](https://vercel.com/ai-gateway/models/google/gemini-3.5-flash) |
| Gemini 3.5 Flash-Lite | 0,30 | 2,50 | [Google AI Studio](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) |
| Gemini 3.1 Flash-Lite | 0,25 | 1,50 | Fuentes de terceros. Falta contrastarla con la página oficial |
| Gemini Embedding 001 | 0,15 | — | [Google AI Studio](https://aistudio.google.com/docs/pricing#gemini-embedding-001) |

### Tareas e intentos

La migración 009 agrega ai_tasks y ai_attempts. Una tarea agrupa todos los intentos hechos para resolver un mismo pedido. Se guarda resultado, operación, causa, código HTTP, proveedor, modelo, duración, tokens y costo estimado. NULL en tokens o costo significa desconocido. Cero es un consumo informado de cero. El costo usa la tarifa vigente al escribir. Los totales diarios se actualizan en la misma transacción. No sumar ambas fuentes.

- Una captura conserva su identificador entre los reintentos de la cola. La duración de la tarea es tiempo activo y excluye esas esperas.
- La síntesis combinada y su segundo intento son una sola tarea. Si la respuesta llega pero no supera la validación de citas, ese intento queda fallido con causa invalid_output. Los totales diarios no lo cuentan como error del proveedor.
- Cada lote de embeddings es una tarea.
- Causas posibles: timeout, rate_limit, server, network, auth, model_not_found, bad_request, invalid_output, budget y unknown.

El panel (Sistema > IA) muestra el resumen diario y mensual UTC de consumo, tasa de resolución, reintentos, percentiles p50/p95 y causas de fallo de los últimos 7 días. Consulta de fallos por modelo y operación en los últimos 7 días:

```sql
SELECT model, operation, cause, count(*) AS intentos,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms
FROM ai_attempts WHERE started_at > now() - interval '7 days'
GROUP BY 1, 2, 3 ORDER BY intentos DESC;
```

Cobertura pendiente: una pregunta en lenguaje natural puede generar varias tareas (elección de fuente, embedding y respuesta) sin un identificador que las una. No hay limpieza automática de filas antiguas.

### Suspensión de modelos con fallos

Tras tres fallos seguidos de un modelo (timeout, cuota, error del proveedor o modelo retirado), Silo lo saltea durante 30 minutos y usa el siguiente. Después lo prueba una vez. Si vuelve a fallar, la pausa se duplica hasta 6 horas. Un acierto la borra. Los fallos de red y los pedidos inválidos no cuentan. Si están todos suspendidos, se intentan igual. El estado vive en memoria y se pierde al reiniciar.

### Valoración de respuestas

La migración 011 agrega `ai_feedback`, enlazada por `task_id` a `ai_tasks` (solo operaciones `answer` y `combined`). Registra valoración (`up` o `down`), motivo opcional (`incorrect`, `incomplete`, `sources`, `slow`, `style`, solo en negativas) y canal (`web` o `telegram`). No guarda texto libre, preguntas, respuestas ni identificadores de usuario o chat. Solo se ofrece cuando una llamada a IA redactó la respuesta visible, nunca en listas sin IA, búsquedas, respaldos locales ni en la llamada de ruteo. El panel (Sistema > IA) muestra las valoraciones de los últimos 30 días agrupadas por el modelo del último intento exitoso de cada tarea.


### Límite mensual

AI_MONTHLY_BUDGET_USD fija un tope de gasto estimado por mes UTC, compartido por la aplicación y los comandos manuales. Vacío lo desactiva. La migración 010 agrega ai_budget_months y ai_budget_holds.

- Antes de cada llamada, incluidas las alternativas, se aparta el peor costo posible y después se concilia con el real. Las reservas se serializan en la base. Dos trabajos simultáneos no comprometen el mismo saldo.
- Para acotar el costo se limita la salida a 16.384 tokens, o 32.768 con archivos, razonamiento incluido. Una respuesta más larga queda cortada. Solo rige con el límite activo.
- El texto se acota por bytes. El consumo de audio, imágenes y PDF se estima y podría superar lo reservado. El audio puede tener una tarifa mayor que la registrada.
- Un error HTTP del proveedor se cuenta sin costo. Un corte sin consumo informado, como un timeout, se carga por estimación (hasta 250 tokens de salida por segundo) y se muestra aparte.
- Un modelo sin tarifa registrada no se usa. Si el principal no entra en el saldo, se prueba el siguiente.
- Se avisa por Telegram una vez al llegar al 80 % y otra al pausar la primera llamada. Las capturas quedan guardadas para revisar. Recordatorios, búsqueda por texto y reglas locales siguen.
- Si se activa a mitad de mes, parte de los totales diarios ya registrados. Una reserva de más de 15 minutos se atribuye a un proceso caído y se carga completa.

Es una estimación propia y no reemplaza el tope de la cuenta de Google. Ollama no consume saldo.

Para aplicar, hacer un respaldo y desplegar. La migración corre al iniciar. Para revertir, volver a la imagen anterior, que ignora estas tablas. Si además se quiere eliminarlas, ejecutar con esa imagen ya activa lo siguiente. Se pierde el detalle por intento y se conservan los totales diarios.

```sql
BEGIN;
DROP TABLE IF EXISTS ai_feedback;
DROP TABLE IF EXISTS ai_budget_holds, ai_budget_months;
DROP TABLE ai_attempts;
DROP TABLE ai_tasks;
DELETE FROM schema_migrations WHERE version IN ('009_ai_tasks.sql', '010_ai_budget.sql', '011_ai_feedback.sql');
COMMIT;
```

Las tarifas se mantienen en src/ai/usage.ts. No se guardan preguntas, documentos ni respuestas en la tabla de consumo.

## Encargos

Piloto con ofertas ficticias: el motor rechaza un resultado que no esté marcado como demo. La migración 012 agrega `encargos`, `encargo_steps` y `encargo_events`. La 013 agrega el origen del pedido y `encargo_drafts`.

- PostgreSQL es la cola y la única fuente de verdad. No se duplica el estado en pg-boss, cuyo vencimiento por trabajo no conserva pasos ni permite invalidar un intento en curso. Al crear, responder, editar o reintentar se despierta al trabajador. Además consulta cada 5 segundos.
- Cada proceso atiende hasta dos encargos a la vez. Una reserva de 30 segundos, renovada cada 5, evita que dos trabajadores tomen el mismo. Toda escritura exige conservarla.
- Tras una caída, otro trabajador retoma cuando vence la reserva. Los pasos hechos no se repiten. El que estaba en curso puede repetirse, por eso deben ser de solo lectura. A la tercera caída seguida sin completar un paso, el encargo falla.
- Un paso se corta a los 5 minutos. Cancelar o editar lo interrumpe y descarta lo que llegue tarde. Desde otro proceso puede tardar hasta 5 segundos.
- Editar o responder aumenta la revisión. Una acción con una revisión vieja, o que el estado ya no admite, recibe 409. Editar descarta pasos, respuestas y resultado.
- Reintentar un fallo conserva los pasos hechos. Reintentar un bloqueo, o un fallo al comprobar el resultado, empieza de nuevo.
- Cada encargo pertenece al perfil autenticado y a un ámbito. Se guardan pedido, respuestas y resultado. Los errores internos no se guardan ni se muestran.
- Cada pedido lleva su origen: chat y mensaje en Telegram, o el `requestId` del formulario web. Una restricción única por perfil, canal y clave hace que una reentrega devuelva el encargo existente, sin otro evento. Si la clave ya se usó en otro ámbito, la API responde 409.
- Un pedido de Telegram sin ámbito espera una hora en `encargo_drafts`. No es un encargo ni se ejecuta. Al resolverse, cancelarse o vencer se borra su texto y queda solo la clave. El trabajador limpia los vencidos una vez por minuto, de a 100. Si está ocupado o detenido, el texto puede durar más de una hora.
- La lista devuelve los 100 más recientes y el detalle, los últimos 200 eventos. No hay limpieza automática. El respaldo JSON diario no incluye encargos. El volcado de PostgreSQL sí.

Para aplicar, hacer un respaldo y desplegar: la migración corre al iniciar. Para revertir, volver a la imagen anterior, que ignora estas tablas. Si además se quiere eliminarlas, ejecutar con esa imagen ya activa. Primero la 013, que alcanza sola para volver al esquema anterior y pierde los borradores abiertos:

```sql
BEGIN;
DROP TABLE encargo_drafts;
ALTER TABLE encargos DROP COLUMN origin_channel, DROP COLUMN origin_key;
DELETE FROM schema_migrations WHERE version = '013_encargo_origin.sql';
COMMIT;
```

Después, solo si se quieren borrar todos los encargos, la 012:

```sql
BEGIN;
DROP TABLE encargo_events, encargo_steps, encargos;
DELETE FROM schema_migrations WHERE version = '012_encargos.sql';
COMMIT;
```

### Agentes

Infraestructura local, sin conectar. Ningún ejecutor de producción la usa y no hay agentes reales. No agrega cola, estados, rutas ni migraciones: `agentStep` (`src/encargos/agent.ts`) convierte un agente en un paso común de un ejecutor.

- El paso elige qué comparte. El agente devuelve un resultado, una pregunta o un bloqueo, y el motor los guarda con sus estados de siempre. Un permiso faltante o un pedido `#privado` bloquea antes de ejecutar.
- Permisos posibles: `web:read` y `files:read`. Por defecto no se concede ninguno. Son declaraciones que controla Silo antes de lanzar, no una barrera del sistema operativo.
- Límites iniciales: 120 segundos, 32 KiB de entrada y 256 KiB de salida. El tiempo admite hasta 4 minutos, por debajo del corte del motor. No hay límite de memoria ni de CPU.
- La respuesta se valida antes de guardarse. Los errores se reducen a una causa conocida, sin el texto original.
- `processAgent` (`src/encargos/agent-process.ts`) lo corre en un proceso aparte, con ruta absoluta, sin shell, en una carpeta temporal y sin variables de Silo. En Windows el sistema agrega algunas básicas, como la carpeta del usuario. Cancelar, demorarse o excederse mata el proceso. En Linux también a sus descendientes del mismo grupo.
- No es un sandbox. Un proceso real podría leer archivos y usar la red con el usuario de Silo. Necesita un contenedor propio antes de conectarse.
- El contrato rechaza adaptadores con gasto. Admitirlos exige reservar presupuesto por llamada, porque el motor puede repetir un paso tras una caída.

El agente de prueba vive en `tests/helpers` y usa los permisos de Node para impedir archivos y subprocesos. Para revertir, quitar los dos archivos: no hay datos que migrar.

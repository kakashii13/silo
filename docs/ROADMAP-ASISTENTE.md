# Roadmap de Silo · asistente personal

22 de diciembre de 2026 · Propuesta de desarrollo. Ninguna etapa de este documento activa servicios, gastos o permisos.

## Objetivo

Que Silo detecte a tiempo lo que requiere atención, explique por qué importa y prepare una acción verificable. Ellie es el único servidor. Ver [encargos, agentes y criterios de aceptación](ENCARGOS.md) y el [relevo para Claude](../CLAUDE.md).

## Próxima entrega propuesta

**Silo conversacional.** El primer objetivo es que una pregunta cotidiana termine en una respuesta útil o en un recordatorio confirmado, aunque la conversación cambie de canal. El orden de las cuatro fases está en el [roadmap general](ROADMAP.md#estado-actual).

### Alcance de la primera entrega

- Entender preguntas generales, consultas sobre datos propios, repreguntas, capturas y recordatorios sin exigir comandos. Conservar los atajos actuales. Ante una ambigüedad que pueda crear o modificar datos, pedir una aclaración breve.
- Conectar el hilo del Asistente con la [memoria opcional de Hoy y Telegram](GOOGLE.md#memoria-opcional). Respetar sus límites, cifrado, controles de borrado y separación entre Todo, Personal y Trabajo. Sin consentimiento, mantener la conversación temporal.
- Consultar primero las herramientas de lectura disponibles para tareas, notas y agenda. Mostrar las fuentes de los datos propios y aclarar qué información falta. Conservar las respuestas locales del panel contextual.
- Validar perfil, ámbito y permisos en cada turno. Excluir contenido marcado con #privado de llamadas externas. Mantener operativos los recordatorios aunque falle el proveedor de IA.

### Prueba de aceptación

1. En Telegram, preguntar «¿Qué me queda pendiente esta semana?» y luego «¿Y para mañana?». La respuesta usa las tareas del ámbito elegido, ajusta la fecha y enlaza los registros. Una pregunta general como «¿Cómo priorizo esas tareas?» recibe una explicación sin crear una captura.
2. Con memoria habilitada, abrir el Asistente web con el mismo perfil y ámbito, retomar el hilo y pedir «Recordame la primera mañana a las 9». Verificar la tarea y la hora, y comprobar que una reentrega del mensaje genera un único recordatorio.
3. Cambiar de perfil o ámbito, revocar permisos y borrar el hilo en casos separados. Comprobar que las respuestas siguientes excluyen el contexto que dejó de estar disponible. Repetir con memoria apagada y verificar que el hilo no se guarda.
4. Simular una caída de IA. Un recordatorio explícito sigue funcionando y una consulta que requiere el modelo informa el fallo sin inventar datos ni crear tareas.

Durante el piloto, medir consultas resueltas, repreguntas que requieren repetir contexto, duplicados y latencia de recordatorios frente al flujo actual. Usar métricas agregadas sin registrar el texto de la conversación.

### Entrega anterior · un encargo, dos canales

Desplegada el 21 de diciembre. El 22 se confirmó un encargo real de Telegram completado en producción con ofertas ficticias. La prueba automatizada de reentregas y continuidad web usa Telegram simulado. Ver [Encargos](ENCARGOS.md#encargos-en-telegram).

### Trabajo en paralelo y entregas posteriores

- Revisar causas de fallo, calidad, latencia y coste por tarea antes de cambiar de modelo o activar el tope. Evaluar Gemini, OpenAI y Claude sobre los mismos casos. Sigue pendiente validar Codex como proveedor dentro de Silo.
- Verificar recuperación externa, renovación de Google, entregas y controles táctiles en un teléfono físico.
- Para la fase conectada, integrar las fuentes en la conversación. Para la proactiva, permitir elegir horario y silenciar avisos. Para la autónoma, probar aislamiento, cuotas, cancelación y reintentos antes de habilitar agentes. Avisar desde Telegram cuando un encargo termine o necesite respuesta y permitir corregirlo o cancelarlo desde el mismo detalle.

### Piloto de precios en pausa

El adaptador de tres tiendas sigue desconectado. Al retomar la investigación abierta, usar la MacBook como caso de prueba. Revisar las condiciones de cada fuente y pedir autorización antes de la primera consulta real. Probar primero con respuestas grabadas.

Comparar variantes equivalentes, separar monedas y mostrar enlace, fecha, antigüedad y datos faltantes de envío o cuotas. Ante un fallo parcial, identificar la fuente ausente. Si fallan todas, bloquear con motivo. Mantener separados los resultados reales y ficticios en ambos canales. Con la integración apagada no debe salir ninguna consulta. Sin compras, sesiones ni reservas.

## Punto de partida

- El servidor ejecuta Silo, PostgreSQL y la cola de trabajos. En equipos modestos conviene mantener allí la coordinación y usar modelos remotos. Posponer la inferencia local.
- Compras y Finanzas ya están en producción. El asistente financiero y la consulta general tienen recorridos separados. Ver el [diseño de integración](asistente-integrado.md).
- Gemini directo ya tiene modelos alternativos y métricas diarias. Las primeras mediciones mostraron una proporción alta de intentos fallidos en el modelo principal. Una tarea puede provocar varios intentos. La telemetría ya permite medir causas y tasas por tarea. Falta analizar una muestra representativa.
- La facturación de Gemini API debe estar en prepago, sin recarga automática, con créditos promocionales verificados en el mismo proyecto que usa la clave. No sumar créditos de otras cuentas al saldo operativo.
- Se ensayó la restauración aislada de datos. Sigue pendiente verificar la recuperación desde la copia externa y la custodia separada de la clave antes de ampliar escrituras autónomas.

## Criterios técnicos de referencia por tema

### 1. Medir y limitar el consumo

Vincular cada tarea a sus intentos, modelo, operación, duración, motivo de error, tokens y coste estimado. Distinguir consumo desconocido de consumo cero. Evitar guardar prompts, datos bancarios y secretos en la telemetría. Mostrar en Sistema → IA el consumo diario y mensual, los reintentos, la tasa de tareas resueltas y la fecha de actualización.

Avance del 21 de diciembre: el registro por tarea e intento está en producción. También el panel, la telemetría de los comandos manuales y el límite de gasto, este último apagado. Falta contrastar las estimaciones con AI Studio. Detalle en [Sistema](SISTEMA.md).

Proponer un límite interno inicial de USD 3 al mes, compartido por los trabajos de IA de Silo. Alertar al 80 %. Reservar coste antes de cada intento, incluidos los alternativos, y conciliar después. Si falta una tarifa o no se puede acotar el gasto, pausar el trabajo autónomo. Mantener operativos los recordatorios y las reglas locales. No aumentar el límite automáticamente al recibir créditos.

**Criterio de cierre.** Dos trabajos simultáneos no pueden comprometer el mismo saldo. Un fallo seguido de éxito cuenta como una tarea resuelta y dos intentos. Contrastar las estimaciones con AI Studio antes de escalar.

### 2. Elegir el modelo según la tarea

Centralizar las llamadas en una capa común. Resolver primero con reglas locales cuando alcance. Evaluar Gemini Lite para clasificación y extracción, y modelos más capaces para razonamiento complejo. Limitar reintentos, distinguir errores de cuota, red y configuración, y suspender temporalmente modelos con fallos repetidos.

**Criterio de cierre.** Comparar calidad, latencia y coste por tarea resuelta sobre los mismos casos anonimizados. Conservar PDF, imágenes, búsqueda semántica y respuestas estructuradas. Evaluar OpenRouter solo si mejora un caso medido y cumple las condiciones de privacidad y presupuesto.

### 3. Unificar memoria y consultas

Compartir herramientas de lectura entre web, Finanzas y Telegram autorizado. Validar identidad, ámbito y permisos por fuente. Calcular importes localmente y mostrar período, moneda, origen, antigüedad e incertidumbre. Distinguir preferencias confirmadas de hipótesis y permitir corregirlas o borrarlas.

**Criterio de cierre.** «¿Puedo hacer la compra y mantener mi ahorro?» devuelve las mismas cifras por canal autorizado. «¿Y el mes próximo?» conserva la intención y recalcula el período. El ámbito laboral no accede a datos personales.

### 3.1. Delegar un encargo de compra en modo lectura

Al retomar el piloto de [comparación de MacBook](ENCARGOS.md), mantener el modo de solo lectura. Validar fuentes, cancelación, recuperación tras reinicio y entrega única.

### 4. Incorporar iniciativa sin saturar

Empezar con el resumen matinal, tareas, calendario y fallos de procesos. Clasificar cada evento por urgencia, impacto, confianza y posibilidad de actuar. Interrumpir solo ante riesgo concreto con plazo cercano. Agrupar el resto, respetar horarios de silencio y ofrecer posponer, descartar o marcar como resuelto. Mantener en pausa la importación financiera por Gmail hasta confirmar la recepción y habilitarla expresamente.

**Criterio de cierre.** Un aviso de baja de cuenta incluye fuente, fecha, consecuencias y opción de ignorarlo. Un fallo recurrente antes de una ejecución compara antecedentes y separa evidencia de hipótesis. Resolver el aviso en un canal evita repetirlo en otro. Medir avisos útiles, descartados y duplicados.

### 5. Preparar correcciones en GitHub

Piloto con un repositorio autorizado y un fallo reproducible. Desde el servidor, reunir logs depurados, comparar ejecuciones y lanzar un trabajo aislado con límites de tiempo y coste. Tratar correos, incidencias y logs como datos sin autoridad. Sin credenciales de producción ni acceso general al servidor. Preparar parche, pruebas y plan de reversión. Publicar una PR solo con autorización para ese repositorio. Mantener aprobación humana para fusionar y desplegar.

**Criterio de cierre.** Reproducir con datos ficticios un fallo de selector en un formulario externo, demostrar que la prueba falla antes y pasa después, y verificar que un reintento no genera otra PR. Si falta evidencia, entregar diagnóstico y detenerse.

## Próxima revisión

Tras 30 días de telemetría completa, revisar coste por tarea útil, errores finales, gasto real, saldo y créditos aplicados. Decidir entonces si conviene ampliar el presupuesto, incorporar un segundo proveedor o extender la automatización a más repositorios. Bienestar y nuevas integraciones quedan para una etapa posterior.

Referencias de facturación: [beneficios de Google](https://developers.google.com/profile/help/benefits) y [prepago de Gemini API](https://ai.google.dev/gemini-api/docs/billing).

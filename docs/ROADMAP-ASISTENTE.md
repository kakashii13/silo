# Roadmap de Silo · asistente personal

21 de diciembre de 2026 · Propuesta de desarrollo. Ninguna etapa de este documento activa servicios, gastos o permisos.

## Objetivo

Que Silo detecte a tiempo lo que requiere atención, explique por qué importa y prepare una acción verificable. Ellie es el único servidor. Ver [encargos, agentes y criterios de aceptación](ENCARGOS.md) y el [relevo para Claude](../CLAUDE.md).

## Próxima entrega propuesta

**Un encargo, dos canales.** El piloto conserva el catálogo ficticio y debe indicarlo antes de mostrar precios. Partir del [estado desplegado](ROADMAP.md#estado-actual). No repetir el trabajo ya integrado en Git.

| Responsable sugerido | Trabajo y límites |
|---|---|
| Claude, orquestación | Confirmar identidad, contrato de API y propiedad de archivos. Revisar en conjunto, ejecutar pruebas y decidir qué versión se puede desplegar. |
| Opus 5.6 A | Motor y PostgreSQL. Implementar creación idempotente por origen, identidad y mensaje. Resolver carreras y reentregas tras reinicio. Devolver el encargo existente sin repetir eventos. |
| Opus 5.6 B | Bot. Reutilizar el motor y el perfil web autorizado. Conservar el pedido mientras se aclara el ámbito con vencimiento y cancelación. Mantener intacta la captura normal y privada. |
| Gemini Hydrogen | Pruebas entre canales y presentación. Comprobar identidad del detalle, estados, enlaces, errores y aislamiento. Revisar objetivos táctiles de Actividad y Encargos sin sumar destinos. |

### Prueba de aceptación

1. Con una identidad sintética autorizada, enviar «Compará una MacBook Air hasta 2.000 dólares». Elegir Personal una sola vez. Debe quedar un encargo demo con tope y moneda correctos.
2. Repetir la entrega del mismo mensaje en paralelo y tras reiniciar el worker. Debe conservarse el mismo identificador y un solo resultado. Un pedido posterior deliberado con otro identificador sigue siendo válido.
3. Consultar /encargos personal, abrir el enlace y comprobar el mismo estado en Actividad. Trabajo y otro perfil no pueden leerlo ni modificarlo. Una revisión antigua devuelve 409. Sin identidad verificable, no listar ni crear encargos.
4. Simular desconexión, cancelación, entrada privada y pedido no compatible. Comprobar que no se filtren datos ni haya envíos externos en las pruebas. No habilitar tiendas, cobros ni agentes reales para validar este recorrido.

### En paralelo y después

- Revisar en Sistema → IA los intentos recientes por causa, operación y modelo. Si la muestra es insuficiente, registrarlo. Comparar mediana, p95, calidad y coste antes de cambiar el modelo o activar el tope.
- Validar la recuperación externa, OAuth y entregas. Reducir controles táctiles pequeños y probar con teléfono real.
- Después del recorrido entre canales, validar fuentes argentinas en lectura, separar demostración y resultados reales, verificar fechas, variantes, importes y procedencia. No inventar envíos ni cuotas.
- Evaluar agentes en un entorno aislado con permisos, cuotas, cancelación y límites verificados. Luego abordar historial voluntario entre canales, avisos sin duplicar y borradores de acciones sujetos a aprobación.

## Punto de partida

- El servidor ejecuta Silo, PostgreSQL y la cola de trabajos. En equipos modestos conviene mantener allí la coordinación y usar modelos remotos. Posponer la inferencia local.
- Compras y Finanzas ya están en producción. El asistente financiero y la consulta general tienen recorridos separados. Ver el [diseño de integración](asistente-integrado.md).
- Gemini directo ya tiene modelos alternativos y métricas diarias. Las primeras mediciones mostraron una proporción alta de intentos fallidos en el modelo principal. Una tarea puede provocar varios intentos. La telemetría ya permite medir causas y tasas por tarea. Falta analizar una muestra representativa.
- La facturación de Gemini API debe estar en prepago, sin recarga automática, con créditos promocionales verificados en el mismo proyecto que usa la clave. No sumar créditos de otras cuentas al saldo operativo.
- Se ensayó la restauración aislada de datos. Sigue pendiente verificar la recuperación desde la copia externa y la custodia separada de la clave antes de ampliar escrituras autónomas.

## Etapas de referencia y criterios técnicos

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

Aplicar el piloto de [comparación de MacBook](ENCARGOS.md) antes de ampliar la iniciativa. Validar fuentes, cancelación, recuperación tras reinicio y entrega única.

### 4. Incorporar iniciativa sin saturar

Empezar con el resumen matinal, tareas, calendario y fallos de procesos. Clasificar cada evento por urgencia, impacto, confianza y posibilidad de actuar. Interrumpir solo ante riesgo concreto con plazo cercano. Agrupar el resto, respetar horarios de silencio y ofrecer posponer, descartar o marcar como resuelto. Mantener en pausa la importación financiera por Gmail hasta confirmar la recepción y habilitarla expresamente.

**Criterio de cierre.** Un aviso de baja de cuenta incluye fuente, fecha, consecuencias y opción de ignorarlo. Un fallo recurrente antes de una ejecución compara antecedentes y separa evidencia de hipótesis. Resolver el aviso en un canal evita repetirlo en otro. Medir avisos útiles, descartados y duplicados.

### 5. Preparar correcciones en GitHub

Piloto con un repositorio autorizado y un fallo reproducible. Desde el servidor, reunir logs depurados, comparar ejecuciones y lanzar un trabajo aislado con límites de tiempo y coste. Tratar correos, incidencias y logs como datos sin autoridad. Sin credenciales de producción ni acceso general al servidor. Preparar parche, pruebas y plan de reversión. Publicar una PR solo con autorización para ese repositorio. Mantener aprobación humana para fusionar y desplegar.

**Criterio de cierre.** Reproducir con datos ficticios un fallo de selector en un formulario externo, demostrar que la prueba falla antes y pasa después, y verificar que un reintento no genera otra PR. Si falta evidencia, entregar diagnóstico y detenerse.

## Próxima revisión

Tras 30 días de telemetría completa, revisar coste por tarea útil, errores finales, gasto real, saldo y créditos aplicados. Decidir entonces si conviene ampliar el presupuesto, incorporar un segundo proveedor o extender la automatización a más repositorios. Bienestar y nuevas integraciones quedan para una etapa posterior.

Referencias de facturación: [beneficios de Google](https://developers.google.com/profile/help/benefits) y [prepago de Gemini API](https://ai.google.dev/gemini-api/docs/billing).

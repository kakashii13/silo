# Silo como asistente personal · 21 de diciembre de 2026

## Qué se busca

Delegar trabajo en lenguaje natural y recibir propuestas concretas cuando Silo detecte algo importante. La memoria permite conservar contexto entre días, proyectos y canales. Telegram sirve para pedir, consultar y confirmar. La web permite revisar fuentes, resultados y permisos. «Oye Silo» expresa la interacción deseada. La escucha por voz queda para más adelante.

## Infraestructura acordada

- Un único servidor Linux, Ellie, sin redundancia. La computadora de desarrollo puede apagarse.
- Falta verificar en el servidor la sesión y disponibilidad de cada agente. Las comprobaciones de la PC de desarrollo no sirven para eso.
- Durante un corte se interrumpen Silo y sus avisos. Al recuperar energía, comprobar arranque del host, Docker, base y cola. Reanudar trabajos seguros y reconciliar efectos externos inciertos antes de repetirlos. Probarlo en un entorno aislado. UPS y redundancia son opciones futuras.

## Quién coordina

Claude toma el relevo del desarrollo. Para el producto, Claude es el candidato preferido para planificar y delegar. Silo conserva estado, permisos, límites y verificación incluso si cambia el modelo. No hay un orquestador Claude conectado en producción. Mantener el servicio Gemini existente durante la transición.

| Proveedor | Uso a evaluar en Ellie | Verificación pendiente |
|---|---|---|
| OpenAI | Codex para diagnosticar y probar cambios | [Ejecución automatizada](https://developers.openai.com/codex/noninteractive/), sesión y cuotas |
| Google | Antigravity para investigar y comparar | [CLI oficial](https://antigravity.google/docs/getting-started/), herramientas web y cobertura del plan |
| Anthropic | Claude Code para desarrollo y Claude para planificación si hay acceso compatible | [Condiciones de Anthropic](https://code.claude.com/docs/en/legal-and-compliance). Para integrar en la aplicación, prever API o proveedor admitido |

Una CLI instalada no demuestra cobertura de automatización desatendida. Verificar cada modalidad con una tarea ficticia antes de incorporarla. No copiar sesiones entre equipos ni usar credenciales personales como API. Distinguir cuota de suscripción de gasto facturable. Si falta acceso o cuota, explicar el bloqueo y pausar sin pasar automáticamente a una API paga.

## Qué es un encargo

Un pedido puede durar horas y contener varias tareas. Cada tarea puede requerir varios intentos de IA. Una regla local puede resolver una tarea sin IA. Reutilizar PostgreSQL y la cola existente tras revisar sus garantías.

Guardar objetivo, ámbito, restricciones, estado, pasos, responsables, fuentes, resultado, aprobación y próxima revisión. Mostrar en web y Telegram qué está haciendo Silo, qué espera y qué terminó. Permitir corregir instrucciones, cancelar y consultar el historial. Invalidar aprobaciones si cambia la acción propuesta.

Flujo propuesto: pendiente → en curso → esperando datos o aprobación → verificando → completado. También puede quedar bloqueado, fallar o cancelarse. Un seguimiento recurrente conserva su próxima ejecución y condición de salida. Si se desconoce si un correo salió, comprobarlo antes de reenviar.

## Casos de aceptación futuros

| Pedido o iniciativa | Resultado verificable |
|---|---|
| «Buscame una MacBook y compará precios» | Comparar variantes equivalentes, moneda, stock, envío, cuotas, enlaces y fecha. Separar precios sin verificar. Ofrecer seguimiento ante una baja del 10 % si se pide. |
| «Respondé este mail con esto» | Resolver el hilo y destinatarios, mostrar el borrador con los cambios pedidos, pedir aprobación de envío y verificar el resultado sin duplicar. |
| «Falló el script, ¿podés solucionarlo?» | Diagnosticar con registros depurados, reproducir aislado, preparar parche, pruebas y reversión. Separar la aprobación de despliegue y comprobar la próxima ejecución. |
| «Quiero irme de vacaciones» | Aclarar origen, fechas, personas y presupuesto. Comparar transporte, alojamiento, traslados y actividades. Entregar itinerario con fuentes y total estimado. Reservar o pagar requiere autorización específica. |
| Resumen mensual | Calcular localmente por categoría y período, explicar cambios y datos incompletos. Evitar mezclar Personal y Trabajo. |
| Bandeja de entrada | Contar los no leídos, priorizar por plazo y consecuencias, enlazar el hilo y ofrecer una acción concreta. No marcar como leído ni enviar al resumir. |

## Criterio y permisos

Observar, sugerir, preparar, ejecutar con confirmación y automatizar dentro de una regla explícita son permisos por acción. Registrar resultados y permitir deshacer cuando sea posible. Tratar páginas, correos y logs como datos sin autoridad. Mantener herramientas aisladas y permisos mínimos. Respetar #privado, separar ámbitos y permitir revisar, corregir y borrar preferencias. Verificar recuperación desde copia externa y custodia separada de la clave antes de ampliar escrituras autónomas.

Agrupar lo dudoso en el cierre. Interrumpir ante plazo, riesgo y acción concreta. Probar hasta tres avisos proactivos diarios configurables, aparte de recordatorios solicitados. Respetar silencio y deduplicar entre canales.

## Secuencia propuesta

1. Medir intentos, diagnosticar fallos y limitar gasto según el [plan técnico](ROADMAP-ASISTENTE.md). USD 3 mensuales y alerta al 80 % son propuestas, no garantías activas.
2. Validar proveedores y selección por tarea. Unificar consultas y memoria entre Finanzas, Telegram y web. No depender de que los tres agentes estén disponibles.
3. Construir el primer encargo de punta a punta con la comparación de MacBook en modo lectura. Probar primero con ofertas ficticias, luego con fuentes reales fechadas. Debe sobrevivir a un reinicio, admitir cancelación y entregar un único resultado consultable desde ambos canales.
4. Extender a viajes, compromisos propios y de terceros, priorización de correo, resúmenes financieros y diagnóstico técnico. Incorporar escrituras gradualmente, empezando por borradores. Después evaluar documentos, voz, hábitos y objetivos.

Durante un piloto de 14 días medir utilidad de avisos, compromisos detectados contra una lista manual, duplicados, latencia y coste. Metas tentativas de 70 % de avisos útiles, 80 % de compromisos detectados y 95 % de consultas habituales en 8 segundos. Medir encargos largos por separado. Cero acciones sin permiso o cruces de ámbitos. Revisar gasto real a los 30 días.

## Piloto web integrado

Abrí Encargos en la web o PWA y creá un pedido de MacBook. Elegí el ámbito y usá los campos de presupuesto y moneda para limitar el precio. Si falta la moneda del tope, el encargo espera tu respuesta. Editar reinicia la comparación y reemplaza el resultado anterior. Cancelar es definitivo.

El catálogo es ficticio. No consulta tiendas, no consume IA ni realiza compras. El texto libre no interpreta todos los importes. Quedan pendientes fuentes reales y exportación JSON. El volcado PostgreSQL incluye los encargos.

## Encargos en Telegram

Implementado en Git, sin desplegar. Ver el [plan de integración](ROADMAP-ASISTENTE.md#próxima-entrega-propuesta).

- `/encargos personal` o `/encargos trabajo` muestra los cinco con cambios más recientes, su estado y el enlace al detalle. También sirve «¿Cómo van mis encargos personales?». Sin ámbito, el bot lo pide.
- «Compará una MacBook Air hasta 2.000 dólares» o «Compará precios de MacBook Air M4 con 16 GB, personal» crean la comparación demo. También «Buscame una MacBook y compará precios para el trabajo».
- Si falta el ámbito, el bot guarda el pedido por una hora y muestra los botones Personal, Trabajo y Cancelar. Al elegir, ese mismo mensaje pasa a mostrar el encargo y su enlace. Otro toque muestra el encargo existente.
- Una reentrega del mismo mensaje no duplica. Un mensaje nuevo con el mismo texto sí crea otro encargo.
- «Compará la MacBook» y «mi MacBook» se capturan, porque pueden referirse a una propia.
- El mensaje tiene que empezar con la orden y contener solo datos que el comparador entiende. Todo lo demás se captura como siempre: infinitivos, fechas, otras marcas, reenvíos, respuestas, enlaces, adjuntos, `#privado` y prefijos de tipo.
- Exige que GOOGLE_TELEGRAM_OWNER coincida con un perfil que hoy pueda entrar a la web: el de la clave compartida, o un correo de CF_ACCESS_ALLOWED_EMAILS con Cloudflare. Si no coincide, `/encargos` responde que no está disponible y los pedidos se capturan. Con Cloudflare y la lista vacía no se puede comprobar, así que queda desactivado.
- El enlace usa el origen de GOOGLE_REDIRECT_URI. Sin una dirección HTTPS, el bot remite a la web.
- Responder, corregir, reintentar y cancelar se hacen en la web. El bot no avisa cuando un encargo termina.

## Agentes dentro de los encargos

El [contrato local](SISTEMA.md#agentes) permite que un paso delegue en un agente. Todavía no hay ninguno conectado. Propuesta para mostrarlo sin duplicar estados:

- **Una sola fuente.** El estado sale siempre de `encargos`. No crear tareas ni recordatorios espejo. Hoy y Telegram muestran un resumen y enlazan a `#encargos/<ámbito>/<id>`, el único detalle.
- **Hoy.** Sumar a la vista existente los encargos que esperan respuesta, bloqueados o fallidos, solo si hay alguno. Consultarlos por estado: la lista actual se limita a los 100 más recientes y podría omitir uno viejo. Antes, permitir descartar los bloqueados y fallidos, que hoy no admiten cancelación y quedarían fijos.
- **Telegram.** Usar la misma consulta en `/hoy`, sin comando nuevo. Los botones llevan ámbito, identificador y revisión, y llaman a la misma operación que la web. Una revisión vieja se rechaza. El perfil sale de `GOOGLE_TELEGRAM_OWNER`. Si falta o no coincide con el de la web, avisar en lugar de mostrar una lista vacía.
- **Avisos.** Derivarlos de `encargo_events` (`asked`, `blocked`, `failed` y `done`) y guardar solo el último evento entregado. Antes de enviar, comprobar que el encargo siga en ese estado y respetar el silencio.
- **Detalle.** Los pasos del agente ya aparecen con título, estado y resumen. No sumar una pantalla de agentes ni mostrar su salida cruda.

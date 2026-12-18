# Auditoría de estabilidad · 17 de diciembre de 2026

Base 9ffb37a de main y 27 archivos locales de implementación (15 modificados y 12 nuevos). La compilación con pnpm build, npm run typecheck y 288 pruebas en 21 archivos pasaron sobre el conjunto local. Un clon de main todavía carece de los conectores, el asistente y los avisos nuevos.

## Decisión de entrega

Mantener abierta la versión 1.0. Primero conservar los permisos elegidos al renovar y separar las capacidades de escritura. Después verificar aislamiento y entrega de avisos. Incluir los archivos nuevos y sus pruebas en la misma entrega que los módulos que los importan. Repetir la compilación y las pruebas desde un clon limpio antes de desplegar.

## Hallazgos y pruebas de aceptación

1. **Alta · Renovación y escritura de Google.** En [google.ts](../src/http/google.ts#L153) la renovación solicita Calendar, Gmail y Drive incluso para una cuenta conectada solo a Calendar. El usuario aún tiene que conceder el acceso. Las líneas 123, 184 y 195 acoplan ambos permisos de escritura en un único indicador. Renovar una cuenta de solo lectura y comparar los permisos solicitados. Probar por separado solo eventos, solo borradores, ambos y ninguno. Denegar una capacidad debe impedir esa operación en el servidor y mantener las lecturas autorizadas. Verificar también cuentas ya guardadas con el indicador anterior.
2. **Alta · Avisos perdidos.** [briefs.ts](../src/reminders/briefs.ts#L46) persiste el envío antes de llamar a Telegram. Si falla el envío, el siguiente intento omite ese aviso. El horario exige coincidencia de minuto. Simular un fallo en el segundo fragmento, reiniciar y reintentar. Registrar el progreso por canal y fragmento, evitar repetir la entrada web y definir qué hacer ante una respuesta incierta de Telegram. Probar también una caída que abarque el minuto programado.
3. **Alta · Aislamiento por verificar.** [workspace.ts](../src/http/workspace.ts#L54) filtra cuentas por ámbito. [Telegram](../src/bot/bot.ts#L131) arranca en todos los ámbitos y conserva la última pregunta en memoria. El bot admite un único usuario privado. En la web, quienes comparten token comparten identidad. Probar dos cuentas con asuntos distinguibles, cambiar de ámbito y repreguntar. Revisar respuesta, contexto enviado a IA, historial, avisos y borradores. No se confirmó una fuga entre cuentas.
4. **Media · Cobertura de las respuestas.** [Gmail](../src/http/google.ts#L409) pide cinco mensajes por cuenta. El [asistente](../src/http/workspace.ts#L231) entrega a la IA hasta 20 registros de 3000 caracteres y devuelve sources vacío aunque pide citas numeradas. Probar seis correos y una consulta mixta con más de 20 resultados. Mostrar recortes, permitir paginar y vincular cada cita con su fuente.
5. **Media · Alcance y mantenimiento.** Google Tasks sigue disponible en el conector y la API pese a quedar fuera del plan. Revisar cuentas existentes antes de retirar esa opción. Centralizar la renovación de tokens repetida en google.ts para manejar revocaciones por cuenta y distinguirlas de fallos transitorios.

## Qué reutilizar

Conservar el cifrado por identidad, la comprobación de estado OAuth y PKCE, la confirmación explícita de escritura y el control de versión de eventos. Extender las pruebas de workspace, insights y http-web. Reutilizar el cálculo de cruces y huecos de agenda para planificación diaria. Los resúmenes programados llaman al asistente sin modelo de IA.

## Costos y operación

[El servicio de IA](../src/ai/service.ts#L232) no conserva el consumo por operación. No hay base para dar un costo real en dinero. Una consulta de Google con IA puede clasificar la intención y después generar una respuesta. Un borrador usa generación. La búsqueda vectorial y la indexación usan embeddings individuales o por lote.

Registrar operación, proveedor, modelo efectivo, intentos, tokens de entrada y salida, unidades de embeddings, duración y resultado, sin guardar contenido. Calcular el costo de cada intento con la tarifa vigente del modelo y sumar por operación. Marcar como desconocido el consumo ausente. Contrastar una semana con la facturación y medir RAM y latencia p95 antes de ampliar Drive.

## Verificación externa pendiente

Docker Desktop no respondió y el entorno local no tenía las variables de Google completas. No se verificaron la imagen en uso, las cuentas reales ni el funcionamiento sostenido. Comparar el identificador de la imagen desplegada con el commit de entrega y validar una instalación limpia con datos de prueba.

[Google documenta](https://developers.google.com/identity/protocols/oauth2#expiration) que una aplicación externa en pruebas con estos permisos recibe tokens de actualización de siete días. Confirmar el estado real del proyecto y los requisitos aplicables antes de cambiarlo. Tras renovar, verificar lectura al octavo día y revocar una cuenta de prueba sin interrumpir la otra.

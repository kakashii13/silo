# Google en la vista Hoy

Silo usa el mismo acceso web autenticado de la PWA. Con WEB_AUTH_MODE=none el conector queda deshabilitado. Una instalación con token compartido comparte todas las cuentas entre quienes conozcan el token. Con Cloudflare Access las conexiones se separan por identidad. El túnel por sí solo no autentica usuarios.

1. En Google Cloud habilitá Calendar API, Gmail API y Drive API. Configurá el consentimiento para usuarios externos si vas a usar cuentas personales y Workspace. En pruebas agregá cada correo como usuario de prueba. El administrador de Workspace puede tener que permitir la aplicación.
2. Creá un cliente OAuth de aplicación web con la URI exacta `https://silo.gnrx.ar/api/google/callback`. Conservá la protección de Cloudflare en esa ruta y desactivá el caché para /api/*.
3. Completá GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y GOOGLE_REDIRECT_URI en el entorno privado del servidor. Para GOOGLE_VAULT_KEY generá una clave independiente con `openssl rand -base64 32`. Conservá la clave fuera de la base y del repositorio. Perderla requiere volver a vincular las cuentas.
4. Tras desplegar y recrear el contenedor de la aplicación con las variables, abrí Configuración → Google Workspace → Agregar cuenta. Elegí Personal o Trabajo y autorizá solo los servicios deseados. Repetí por cada cuenta. Volver a conectar una cuenta reemplaza su selección. Completá cada autorización en menos de diez minutos y sin reiniciar el servidor.
5. Probá la lectura de cada servicio. Desconectar elimina la vinculación local. Para revocar permisos usá también la sección de conexiones de la cuenta de Google.

Las credenciales persistentes se cifran con AES-256-GCM en la tabla settings existente. Las copias de seguridad pueden incluir los valores cifrados. No hay migraciones nuevas. El estado OAuth temporal vive en una única instancia de Silo.

## Configuración OAuth

Para consultas de lectura, declaramos openid, userinfo.email, gmail.readonly, calendar.events.readonly y drive.metadata.readonly. Para habilitar escritura en Google Auth Platform → Acceso a los datos, agregá estos permisos opcionales y guardá.

- https://www.googleapis.com/auth/calendar.events
- https://www.googleapis.com/auth/gmail.compose

Después, en Silo → Configuración, elegí cada cuenta, abrí Permisos y reconexión y seleccioná los servicios y la escritura que necesites. Pulsá Reconectar con estos permisos. Comprobar permisos consulta la autorización vigente, sin leer mensajes ni eventos. Para revocar permisos anteriores en Google, usá las conexiones de tu cuenta de Google y volvé a vincularla. Google puede solicitar autorización administrativa para Workspace. El permiso de Gmail también habilita envío en la API de Google. Silo solo guarda borradores sin destinatario. No envía correos. La renovación de permisos ya no solicita Tasks.

Google limita a siete días los tokens de actualización de aplicaciones externas en pruebas que piden estos permisos. La aplicación de Silo ya se publicó en producción desde Google Auth Platform → Público. No se publica desde Silo. Las cuentas autorizadas antes del cambio deben volver a autorizarse. Las tres cuentas renovadas no muestran caducidad semanal. Falta comprobar que sigan accediendo al octavo día. La publicación no equivale a verificación y los permisos restringidos pueden requerir revisión de Google.

Para comprobarlo al octavo día, abrí Configuración → Google Workspace y usá Comprobar permisos en cada cuenta. Después probá una lectura de Calendar y de Gmail. Si una cuenta aparece vencida o revocada, reconectala desde Permisos y reconexión y registrá la fecha.

## Consultas

Desde Hoy o Telegram probá «Agenda de mañana», «¿Cuándo estoy libre esta semana?», «Correos sin responder del trabajo», «Resumen del día» y «Correos y reuniones de hoy». Se admite ayer, hoy, mañana, semanas, meses, últimos N días y fechas AAAA-MM-DD hasta 93 días. Los huecos se calculan en calendarios principales de 9 a 18, con un mínimo de 30 minutos. Los eventos transparentes y rechazados no bloquean horarios.

En Hoy → Explorar Gmail, elegí una cuenta y buscá por remitente, fechas, etiqueta, adjuntos y estado de lectura. Más resultados trae otra página de diez hilos. El filtro de posibles pendientes se aplica a cada página y es una estimación. Ver conversación muestra hasta 30 mensajes recientes sin borradores. Los mensajes de más de 750 KB se muestran como extractos. El explorador no guarda resultados ni los envía a la IA.

Las preguntas directas de Gmail consultan hasta 15 mensajes por cuenta y los resúmenes diarios hasta cinco. Se agrupan por conversación y se leen hasta cinco cuerpos por cuenta en modo detallado. Sin responder significa que no se encontró un mensaje posterior en Enviados en el mismo hilo. Los mensajes de hasta 750 KB pueden aportar hasta 8000 caracteres de texto, sin adjuntos. Para resumir con IA se usan hasta 3000 caracteres por registro, con un máximo de 20 registros. Preparar respuesta permite revisar y copiar el texto antes de guardar un borrador. El dictado de voz puede usar servicios del navegador.

La opción de IA se activa por consulta. En Telegram usá /preguntar con IA: resumí los correos sin leer. Sin memoria persistente, Hoy conserva seis intercambios en la vista y el contexto temporal dura diez minutos.

## Memoria opcional

En Hoy → Memoria, activá Guardar conversaciones para el ámbito seleccionado. Todo, Personal y Trabajo tienen historiales independientes. Se guardan hasta 20 intercambios cifrados por perfil y ámbito, con hasta 6000 caracteres de respuesta. La ventana de contexto es de 24 horas. La preferencia de estilo se aplica a respuestas generadas con IA. Olvidar quita una entrada. Limpiar conversación borra los intercambios y conserva las preferencias. Desactivar la memoria borra también esas preferencias. Las copias anteriores conservan los datos cifrados hasta su rotación.

El perfil vinculado a Telegram comparte el historial con la web. Usá /memoria trabajo para ver las últimas cinco preguntas y /olvidar trabajo para borrar el historial de Silo. También admiten personal y todo. El borrado no modifica los mensajes originales de Telegram. Al cambiar las vinculaciones de Google, Silo excluye las respuestas anteriores de Google del historial disponible.

## Automatizaciones

En Configuración → Automatizaciones y correo, elegí hasta cinco horarios diarios, ámbito, días hábiles y destino. Por defecto no hay horarios ni avisos de reunión. Los resúmenes automáticos no usan IA. Se respeta el silencio del servidor. Las opciones son independientes del informe de Silo preexistente. Los últimos cinco avisos web se guardan cifrados. El perfil habilitado es el que coincide con GOOGLE_TELEGRAM_OWNER. Solo se envía al chat privado configurado si se selecciona Telegram o ambos destinos.

La edición de eventos se limita a título y horario de eventos propios sin invitados y sin recurrencia. Se comprueba la versión del evento antes de aplicar cambios. Para vincularlo a un proyecto, seleccioná el proyecto y creá una tarea desde la agenda. La tarea conserva el enlace y la hora del evento. Los cambios posteriores no se propagan automáticamente.

## Ámbitos y cuentas

Personal y Trabajo filtran búsquedas, fuentes de respuestas y consultas de Google. Todo combina las cuentas del mismo perfil. Los ámbitos son filtros de organización y no equivalen a usuarios con permisos distintos. La paleta y el buscador mantienen el ámbito actual. La web comprueba identificador, correo y ámbito antes de guardar eventos y borradores.

En Telegram, indicá «personal» o «de trabajo» en la consulta. Sin ámbito, una pregunta nueva busca en ambos. Una repregunta puede conservar el ámbito temporal de Telegram por diez minutos. Para continuar después, indicá el ámbito explícitamente. Al cambiar explícitamente de ámbito se conserva solo el servicio. Los avisos programados usan el ámbito configurado en automatizaciones, independiente del filtro de la web.

## Consultas combinadas

En Hoy o Buscar → Preguntar, activá **Combinar fuentes**, elegí al menos dos y, si querés, indicá un tema o proyecto. En Telegram, probá «¿Qué dicen mis notas y correos sobre Atlas?». Para pedir una síntesis al proveedor de IA, usá la casilla o escribí `/preguntar con ia: notas y correos sobre Atlas`. Cada consulta requiere su propia autorización para usar IA.

Se muestran hasta cuatro resultados por fuente en consultas breves y hasta ocho en consultas complejas o de planificación, con extractos de Gmail y solo metadatos de Drive. Las notas se filtran por actualización y las tareas por vencimiento. Sin fechas, Calendar cubre los últimos 30 días y los próximos 14. Las sugerencias no ejecutan acciones. La memoria opcional puede guardar la respuesta cifrada.

### Sprint 2.4

La selección pondera coincidencias, vencimientos, prioridad y cercanía temporal dentro de los resultados recuperados. La síntesis comprueba el formato y la existencia de cada cita, no su exactitud semántica. Si falla la validación se permite una segunda generación con el mismo contexto. En Sistema se separan los tokens de combined_initial y combined_retry. Los eventos combined.valid y combined.failed miden tiempo acumulado, cantidad de registros, citas distintas o etapa del fallo sin incluir texto.

### Sprint 2.5 · Contexto operativo

En Hoy y Buscar, combiná fuentes con IA. Cada tarjeta agrupa hechos, inferencias, propuestas y compromisos por ámbito y proyecto. Se usan la asignación del ítem y los nombres y alias de proyectos activos. Cuando falta proyecto, la IA puede proponer una organización o cliente mencionado literalmente en la evidencia. Un posible cierre es una estimación. Ninguna tarjeta cambia los originales.

**Crear tarea** permite revisar título, proyecto y prioridad antes de confirmar. **Corregir** guarda proyecto, estado y prioridad si está activa la memoria del ámbito. Se conservan hasta 200 correcciones cifradas por perfil y ámbito. Se aplican al mismo tipo de punto y conjunto de fuentes. Pueden dejar de coincidir si cambian los registros o la clasificación. Se pueden borrar individualmente o al limpiar o desactivar la memoria. Un cambio en los vínculos de Google también invalida las correcciones.

En consultas combinadas se filtran patrones comunes de DNI, CUIT, correo, teléfono y nombres precedidos por ciertos roles antes de la síntesis. Se omiten enlaces, remitentes e identificadores de cuenta del contexto del modelo. El filtro no garantiza anonimato. Los enlaces originales de las fuentes pueden identificar la cuenta. Para datos sensibles, evitá activar la IA y marcá las capturas privadas.

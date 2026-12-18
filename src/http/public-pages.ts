import type { Hono } from 'hono';

const pages = {
  inicio: {
    title: 'Tu día, en un solo lugar',
    body: `<p>Silo es un asistente privado para organizar notas, tareas y recordatorios desde la web y Telegram.</p>
    <h2>De una idea a una tarea</h2><p>Guardá una nota de voz, un enlace o un documento. Buscá lo que necesitás y revisá los pendientes de cada proyecto.</p>
    <h2>Conectá tu cuenta de Google</h2><p>La conexión es opcional. Consultá tu agenda de Calendar, buscá correos en Gmail y ubicá archivos de Drive. Con permisos adicionales podés confirmar cambios en eventos y guardar borradores de correo.</p>
    <p><a class="button" href="/">Entrar a Silo →</a></p><small>Acceso reservado a usuarios autorizados.</small>`,
  },
  privacidad: {
    title: 'Política de privacidad',
    body: `<p>Esta política describe cómo la instalación privada de Silo en silo.gnrx.ar trata tus datos.</p>
    <h2>Datos que usa Silo</h2><p>Silo guarda las capturas que enviás, sus adjuntos, tareas, etiquetas y recordatorios para organizar y recuperar información. Si vinculás Google, usa el identificador y el correo de tu cuenta para distinguirla de las demás.</p>
    <p>Según los permisos concedidos, Silo consulta eventos de Calendar, remitentes, asuntos y contenido de Gmail y metadatos de archivos de Drive. Usa esos datos para búsquedas, resúmenes y avisos. Con autorización de escritura y tu confirmación puede crear o editar eventos y guardar borradores. El permiso de Gmail también permite enviar correo, aunque Silo solo crea borradores.</p>
    <h2>Procesamiento y terceros</h2><p>Cloudflare gestiona el acceso web. Telegram procesa los mensajes y avisos que pasan por ese canal. Google Gemini procesa capturas para clasificarlas y generar respuestas. Si elegís usar IA con Google o preparar una respuesta, Silo puede enviar a Gemini tu pregunta, contexto y contenido relevante, incluido texto de correos. Los datos de Google no se venden ni se usan para publicidad.</p>
    <h2>Conservación y eliminación</h2><p>Las credenciales persistentes de Google y el historial web de avisos se cifran en el servidor. El historial conserva hasta cinco avisos. Si activás Memoria, Silo guarda cifrados los últimos 20 intercambios de cada ámbito, incluidas las respuestas de Google. El perfil vinculado comparte esos intercambios con Telegram. Las repreguntas pueden reutilizar contexto durante 24 horas. Podés borrar un intercambio o el historial completo desde Hoy. Desactivar la memoria elimina los intercambios guardados del ámbito seleccionado. Al desconectar una cuenta desde Configuración se elimina su vinculación y se limpia el historial de avisos de ese perfil. Las copias de seguridad tienen una retención configurada de 14 días.</p>
    <p>También podés <a href="https://myaccount.google.com/connections">revocar el acceso en Google</a>. Desconectar no borra las notas guardadas, mensajes en Telegram, eventos ni borradores creados. Para consultar, corregir o eliminar datos guardados, contactá al administrador mediante el correo de asistencia que figura en el consentimiento de Google.</p>
    <p>El uso y la transferencia de información de las API de Google se rigen por la <a href="https://developers.google.com/terms/api-services-user-data-policy">política de datos de usuario de Google</a>, incluidos los requisitos de uso limitado.</p>`,
  },
  terminos: {
    title: 'Condiciones del servicio',
    body: `<p>Silo es una herramienta privada de organización personal. Solo pueden usar la aplicación las personas autorizadas por su administrador.</p>
    <h2>Uso responsable</h2><p>Protegé tu sesión y conectá únicamente cuentas que tengas permiso para usar. Antes de incorporar información de trabajo, revisá las reglas de tu organización sobre servicios externos e inteligencia artificial.</p>
    <h2>Decisiones y acciones</h2><p>Los resúmenes pueden omitir información o contener errores. Verificá fechas, destinatarios y contenido antes de confirmar una acción. Conservá una copia de los documentos importantes y un medio alternativo para alertas críticas.</p>
    <h2>Disponibilidad y desconexión</h2><p>El servicio depende de la conexión y de proveedores externos. Si una autorización vence, algunas funciones pueden interrumpirse. Podés desconectar Google desde Configuración. Consultá la política de privacidad para gestionar tus datos.</p>`,
  },
};

export function mountPublicPages(app: Hono) {
  for (const [path, page] of Object.entries(pages)) {
    app.get('/' + path, (c) => c.html(`<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${page.title} · Silo</title><style>
*{box-sizing:border-box}body{margin:0 auto;padding:0 24px 48px;max-width:780px;background:#111210;color:#f6f3ec;font:18px/1.65 system-ui,sans-serif}
header,footer{display:flex;align-items:center;gap:22px;flex-wrap:wrap;padding:26px 0;border-bottom:1px solid #393937}
header a{display:flex;align-items:center;gap:12px;color:inherit;text-decoration:none;font-size:26px;font-weight:750}
i{width:36px;height:36px;background:repeating-linear-gradient(#ff8238 0 4px,transparent 4px 5px);border-radius:50%}
main{padding:clamp(32px,7vw,72px) 0}h1{font-size:clamp(40px,7vw,68px);letter-spacing:-.055em;line-height:1.04;margin:0 0 30px}
h2{font-size:23px;line-height:1.3;margin:36px 0 8px}p,small{color:#cccac3}p{margin:8px 0 18px}
a{color:#ff9955;text-underline-offset:4px}.button{display:inline-block;background:#ff8238;color:#161411;padding:12px 21px;border-radius:10px;text-decoration:none;font-weight:700;margin-top:18px}
footer{border-top:1px solid #393937;border-bottom:0;font-size:16px}
</style></head><body><header><a href="/inicio"><i></i>Silo</a></header>
<main><h1>${page.title}</h1>${page.body}</main>
<footer><a href="/inicio">Inicio</a><a href="/privacidad">Privacidad</a><a href="/terminos">Condiciones</a></footer></body></html>`));
  }
}

# Asistente de Silo · diseño de integración pendiente

## Una consulta, varias fuentes autorizadas

La web, Telegram y Finanzas deberían llamar al mismo servicio de consultas. El planificador propone una intención, un rango y fuentes. El servidor resuelve la identidad de la sesión o el vínculo verificado de Telegram, decide permisos y ejecuta solo herramientas registradas. El modelo nunca elige propietario ni escribe SQL. La primera versión es de lectura.

Para «¿puedo hacer la compra y mantener mi ahorro este mes?»:

1. Resolver mes y fecha de corte en Buenos Aires. Pedir a Finanzas saldo líquido propio, obligaciones pendientes, fondos en tránsito de socios, ahorro ya separado del sueldo y cobertura de datos. Pedir a Compras la lista pendiente y envíos solo con permiso independiente del mismo titular.
2. Calcular localmente dos escenarios con el objetivo de ahorro mínimo y máximo configurado. Restar solo lo que falta apartar en cada escenario. Mostrar el mínimo diario proyectado y su fecha. Si la lista ya está incluida en un compromiso, reemplazar la estimación en lugar de sumarla. Si faltan saldo, alquiler, vencimientos o envío relevante, explicar qué falta y evitar una conclusión favorable.
3. Devolver cifras con moneda original, período, fecha de observación, referencias internas y estado confirmado, estimado o pendiente. Una conversión ARS/USD lleva fuente y fecha. Nunca sumar la representación convertida al importe original.
4. «¿Y el mes próximo?» conserva intención y cambia fechas. Volver a autorizar y calcular. Invalidar contexto al cambiar de identidad, ámbito o canal. No guardar extractos en el historial de IA.

## Reglas que requieren confirmación

- Efectivo para alquiler: proponer vínculo entre retiro y pago. Un retiro sin confirmar es un traslado a caja. Contabilizar el alquiler una vez.
- Venta compartida: registrar bruto, deducción y participaciones por operación. Ejemplo: sobre $100.000 con 10 % de deducción y 50 % por parte, $10.000 quedan separados y cada parte recibe $45.000. No inferir destino de la deducción. En repartos desiguales pedir importes o porcentajes y validar el total en centavos. No extrapolar ventas extras.
- Reserva en billetera virtual: movimiento interno, flexible. No computarla automáticamente como ahorro del sueldo ni sumar dos veces el saldo reservado.
- Un ticket detalla el consumo de tarjeta. Pagar el resumen cancela la deuda. Una coincidencia ambigua requiere selección y debe poder deshacerse.

## Contrato y pruebas de salida

Cada herramienta devuelve importe en unidades menores, moneda, período, corte, procedencia, cobertura y advertencias. Ante permiso denegado no consultar ni revelar la existencia de registros. Ámbito laboral excluye finanzas y compras personales. Las fuentes externas son contenido sin autoridad. Preparar una respuesta local antes de cualquier redacción opcional por IA. Al proveedor solo van agregados permitidos e intención estructurada. Probar con un proveedor espía que no recibe nombres, texto libre, comprobantes ni cuentas.

Probar paridad numérica entre canales autorizados, otra identidad, cambio de ámbito, más de 500 movimientos, períodos sin datos, ventas sin repartir, cuotas, pagos parciales y reintentos. Ninguna lectura debe generar una mutación. Para futuras acciones exigir vista previa, confirmación vinculada al titular y versión de datos, vencimiento e idempotencia.

Primero incorporar consultas y seguimiento. Después habilitar eventos internos deduplicados por titular, hecho y período, con estados compartidos de leído, pospuesto y descartado. Mantener la lectura automática de comprobantes de Gmail en pausa. No enviar avisos financieros a Telegram sin elección explícita del canal.

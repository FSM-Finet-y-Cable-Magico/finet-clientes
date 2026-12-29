/**
 * Contratos server-to-server de Grupo 8 (su respuesta complementaria del
 * 02-10-2026). La URL base va en `INTEGRACION_G8_API_URL` y la clave en
 * `INTEGRACION_G8_API_KEY`, los nombres del acuerdo del 12-09 (§17).
 *
 * Nada de esto se llama hasta que G8 confirme su §15 (migración, deploy, clave y
 * smoke): lo deciden los huecos de `common/pendientes.ts`.
 */

/** §2: las facturas de un cliente o de un contrato, con su saldo. */
export const RUTA_FACTURAS_G8 = '/api/integrations/g2/invoices';

/** §4: el pago que confirmó la pasarela, para que G8 lo registre (CU-42). */
export const RUTA_PAGOS_G8 = '/api/integrations/g2/payments';

/** SC-278: la boleta o factura de un pago. Se pide por `id_pago`, nunca por factura. */
export const rutaDocumentoTributarioG8 = (idPago: number) =>
  `${RUTA_PAGOS_G8}/${idPago}/tax-document`;

/** SC-278: el aviso de que Webpay confirmó un pago que G8 ya registró. */
export const rutaEventosPagoG8 = (idPago: number) =>
  `${RUTA_PAGOS_G8}/${idPago}/events`;

/** §12: el resultado técnico del cambio de clave WiFi de un ticket. */
export const rutaResultadoWifiG8 = (idTicket: number) =>
  `/api/integrations/g2/tickets/${idTicket}/wifi-result`;

/**
 * sc-87: la API interna del CRM, la que usan sus propias pantallas. Se entra con
 * un usuario del Portal por empresa (rol Comercial), porque la integración G2 no
 * acepta la cuota ni el convenio de un pago.
 */
export const RUTA_LOGIN_G8 = '/api/auth/login';

/** sc-87: saldo, imputado y estado de cada cuota de un convenio, con reversas. */
export const rutaImputacionesG8 = (idConvenio: number) =>
  `/api/commercial/agreements/${idConvenio}/allocations`;

/**
 * sc-87: el pago de una cuota o de un convenio completo. El CRM lo registra con
 * sus imputaciones, estados y auditoría en una transacción serializable.
 */
export const RUTA_PAGOS_INTERNA_G8 = '/api/billing/payments';

/**
 * Tras un usuario rechazado, cuánto se espera antes de volver a probarlo: cada
 * intento queda como LOGIN_FALLIDO en la auditoría del CRM.
 */
export const ESPERA_TRAS_LOGIN_RECHAZADO_MS = 60_000;

/** Cuánto se espera cada intento antes de darlo por cortado. */
export const TIMEOUT_G8_MS = 8_000;

/**
 * Reintentos tras un corte, un timeout o un 5xx. Una consulta se puede repetir
 * sin efectos, y un informe va con el mismo `request_id`, que G8 trata como
 * idempotente (su §4 y §12). Uno solo, porque hay alguien esperando la respuesta.
 */
export const REINTENTOS_G8 = 1;

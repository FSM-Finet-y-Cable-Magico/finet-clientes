import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import {
  REINTENTOS_G8,
  RUTA_FACTURAS_G8,
  RUTA_PAGOS_G8,
  TIMEOUT_G8_MS,
  rutaDocumentoTributarioG8,
  rutaEventosPagoG8,
  rutaResultadoWifiG8,
} from './g8-integracion.constantes.js';

/**
 * Llama a la API server-to-server de Grupo 8 con los contratos de su respuesta
 * del 02-10. La clave de API vive solo en el backend (acuerdo v2.0 §12) y no
 * pasa por ningún mensaje ni log.
 */

/** Las facturas se piden por cliente, siempre dentro de una empresa (§2). */
export type SelectorFacturasG8 = { idEmpresa: number; idCliente: number };

/**
 * Lo que usamos de cada factura (§2). El saldo y el vencimiento los calcula G8,
 * y el portal no los reconstruye (su ratificación del 02-10, §2 y §4):
 * - `saldoExigible`: "el monto actualmente cobrable";
 * - `fechaVencimientoEfectiva`: el vencimiento con la prórroga aprobada
 *   (`YYYY-MM-DD`);
 * - `aceptaPagos`: si G8 permite registrar un pago de esa factura.
 *
 * Los dos últimos pueden faltar: una factura sin ellos no dispara ningún aviso,
 * pero su saldo se suma igual.
 */
export type FacturaG8 = {
  idFactura: number;
  saldoExigible: number;
  fechaVencimientoEfectiva: string | null;
  aceptaPagos: boolean | null;
};

const respuestaFacturas = z.object({
  items: z.array(
    z.object({
      idFactura: z.number(),
      saldoExigible: z.number(),
      fechaVencimientoEfectiva: z.string().nullish(),
      aceptaPagos: z.boolean().nullish(),
    }),
  ),
});

/**
 * sc-87: del detalle de una factura (`GET …/invoices/:id`) se lee solo lo que se
 * usa: qué convenios tiene (las cuotas, para saber el id de cada una) y el
 * código de transacción de sus pagos, para no registrar dos veces el mismo. Si
 * el detalle no se puede leer, las facturas con convenio no se cobran (P2): por
 * eso no se exige nada más.
 */
const detalleFactura = z.object({
  convenios: z.array(
    z.object({
      idConvenio: z.number(),
      estado: z.string(),
      cuotas: z.array(z.object({ idCuota: z.number(), numero: z.number() })),
    }),
  ),
  pagos: z.array(
    z.object({
      idPago: z.number(),
      codigoTransaccion: z.string().nullish(),
    }),
  ),
});

export type DetalleFacturaG8 = {
  convenios: {
    idConvenio: number;
    estado: string;
    cuotas: { idCuota: number; numero: number }[];
  }[];
  pagos: { idPago: number; codigoTransaccion: string | null }[];
};

/**
 * §4: el pago que la pasarela confirmó. G8 lo valida (factura, empresa, saldo,
 * sobrepago y duplicidad) y lo registra; G2 no toca Factura ni Pago.
 * `requestId` y `codigoTransaccion` lo hacen idempotente: repetirlo no crea un
 * segundo pago.
 */
export type PagoG8 = {
  requestId: string;
  idEmpresa: number;
  idFactura: number;
  monto: number;
  /** La fecha y hora que confirmó la pasarela (ISO 8601). */
  fechaPago: string;
  codigoAutorizacion: string;
  codigoTransaccion: string;
  pasarela: string;
};

/** Lo que importa de la respuesta: si el pago ya estaba registrado. */
export type RegistroPagoG8 = { idPago: number; duplicado: boolean };

const respuestaPago = z.object({
  success: z.literal(true),
  data: z.object({
    id_pago: z.number(),
    duplicado: z.boolean().nullish(),
  }),
});

/**
 * SC-278: la boleta o factura de un pago. `estado` es PENDIENTE, EN_PROCESO,
 * GENERADO, FALLIDO o RESULTADO_INDETERMINADO, y `motivo` dice qué impide
 * emitirla. Se leen como texto: un valor nuevo no puede botar la consulta.
 */
const respuestaDocumento = z.object({
  success: z.literal(true),
  data: z.object({
    id_pago: z.number(),
    estado: z.string(),
    motivo: z.string().nullish(),
    tipo_documento: z.enum(['BOLETA', 'FACTURA']).nullish(),
    folio: z.string().nullish(),
    fecha_emision: z.string().nullish(),
    documento_url: z.string().nullish(),
  }),
});

export type DocumentoTributarioG8 = {
  estado: string;
  motivo: string | null;
  tipoDocumento: 'BOLETA' | 'FACTURA' | null;
  folio: string | null;
  fechaEmision: string | null;
  /** La del proveedor: no sale del servidor. */
  url: string | null;
};

/**
 * SC-278: el aviso de un pago que Webpay confirmó, con los nombres del contrato
 * de G8 (`docs/sc-278-conciliacion-webpay.md` del CRM). Los datos tienen que ser
 * los mismos con que se registró el pago: G8 los compara.
 */
export type EventoPagoG8 = {
  id_evento: string;
  tipo: 'CONFIRMACION';
  id_empresa: number;
  id_pago: number;
  id_factura: number;
  codigo_transaccion: string;
  codigo_autorizacion: string;
  monto: number;
  fecha_pago: string;
  estado_webpay: 'AUTHORIZED';
  codigo_respuesta: 0;
};

const respuestaEvento = z.object({
  success: z.literal(true),
  data: z.object({ id_evento: z.string(), id_pago: z.number() }),
});

/**
 * §12: los tres resultados del cambio de clave WiFi. `APLICADO` cierra el ticket
 * (Resuelto); los otros dos lo dejan Escalado.
 */
export type ResultadoWifiG8 =
  | 'APLICADO'
  | 'REQUIERE_ATENCION_MANUAL'
  | 'ERROR_TECNICO';

/**
 * Lo que se le informa a G8 del ticket WiFi. Nunca lleva la clave, el ciphertext
 * ni nada técnico de G3 (§12 y acuerdo v2.0 §6.5).
 */
export type InformeResultadoWifi = {
  idTicket: number;
  idEmpresa: number;
  requestId: string;
  traceId: string;
  resultado: ResultadoWifiG8;
  detalleSaneado: string;
};

/**
 * G8 no respondió o rechazó el pedido. `status` es su código HTTP, o `null` si
 * no hubo respuesta (falta configuración, corte o timeout). El mensaje nunca
 * trae la clave de API.
 */
export class ErrorIntegracionG8 extends Error {
  constructor(
    readonly status: number | null,
    mensaje: string,
  ) {
    super(mensaje);
    this.name = 'ErrorIntegracionG8';
  }
}

/**
 * Un pedido a G8 con su reintento. Un 4xx no se arregla reintentando: se
 * informa con su código y sin el cuerpo, que podría repetir datos del pedido.
 * `autorizacion` es la clave de API o el token de sesión (sc-87): nunca sale en
 * un mensaje.
 */
export async function pedirAG8(
  url: URL,
  init: RequestInit,
  autorizacion: Record<string, string>,
): Promise<Response> {
  let ultimoError = new ErrorIntegracionG8(null, 'G8 no respondió');
  for (let intento = 0; intento <= REINTENTOS_G8; intento++) {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...autorizacion,
        },
        // La clave de API no sigue redirecciones hacia otro host.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_G8_MS),
      });
    } catch (error) {
      ultimoError = new ErrorIntegracionG8(
        null,
        `G8 no respondió (${error instanceof Error ? error.name : 'error de red'})`,
      );
      continue;
    }

    if (res.status >= 500) {
      ultimoError = new ErrorIntegracionG8(
        res.status,
        `G8 respondió ${res.status}`,
      );
      continue;
    }
    if (!res.ok) {
      throw new ErrorIntegracionG8(res.status, `G8 respondió ${res.status}`);
    }
    return res;
  }
  throw ultimoError;
}

@Injectable()
export class G8IntegracionService {
  constructor(private readonly config: ConfigService) {}

  /** §2: `GET /api/integrations/g2/invoices?id_empresa=…&id_cliente=…`. */
  async facturas(selector: SelectorFacturasG8): Promise<FacturaG8[]> {
    const { base, apiKey } = this.configuracion();
    const url = new URL(RUTA_FACTURAS_G8, base);
    url.searchParams.set('id_empresa', String(selector.idEmpresa));
    url.searchParams.set('id_cliente', String(selector.idCliente));

    const res = await this.pedir(url, { method: 'GET' }, apiKey);
    const json: unknown = await res.json().catch(() => null);
    const leido = respuestaFacturas.safeParse(json);
    if (!leido.success) {
      throw new ErrorIntegracionG8(
        res.status,
        `G8 respondió ${res.status} sin las facturas de su contrato`,
      );
    }
    return leido.data.items.map((f) => ({
      idFactura: f.idFactura,
      saldoExigible: f.saldoExigible,
      fechaVencimientoEfectiva: f.fechaVencimientoEfectiva ?? null,
      aceptaPagos: f.aceptaPagos ?? null,
    }));
  }

  /** sc-87: los convenios y pagos de una factura. */
  async detalleFactura(
    idEmpresa: number,
    idFactura: number,
  ): Promise<DetalleFacturaG8> {
    const { base, apiKey } = this.configuracion();
    const url = new URL(`${RUTA_FACTURAS_G8}/${idFactura}`, base);
    url.searchParams.set('id_empresa', String(idEmpresa));

    const res = await this.pedir(url, { method: 'GET' }, apiKey);
    const json: unknown = await res.json().catch(() => null);
    const leido = detalleFactura.safeParse(json);
    if (!leido.success) {
      throw new ErrorIntegracionG8(
        res.status,
        `G8 respondió ${res.status} sin el detalle de la factura`,
      );
    }
    return {
      convenios: leido.data.convenios.map((c) => ({
        idConvenio: c.idConvenio,
        estado: c.estado,
        cuotas: c.cuotas.map((q) => ({ idCuota: q.idCuota, numero: q.numero })),
      })),
      pagos: leido.data.pagos.map((p) => ({
        idPago: p.idPago,
        codigoTransaccion: p.codigoTransaccion ?? null,
      })),
    };
  }

  /**
   * §4: `POST /api/integrations/g2/payments`. Si la respuesta no se puede leer,
   * se informa como error aunque sea 2xx: no se puede saber si quedó registrado.
   */
  async registrarPago(pago: PagoG8): Promise<RegistroPagoG8> {
    const { base, apiKey } = this.configuracion();
    const url = new URL(RUTA_PAGOS_G8, base);
    const body = JSON.stringify({
      request_id: pago.requestId,
      id_empresa: pago.idEmpresa,
      id_factura: pago.idFactura,
      monto: pago.monto,
      fecha_pago: pago.fechaPago,
      codigo_autorizacion: pago.codigoAutorizacion,
      codigo_transaccion: pago.codigoTransaccion,
      pasarela: pago.pasarela,
    });

    const res = await this.pedir(url, { method: 'POST', body }, apiKey);
    const json: unknown = await res.json().catch(() => null);
    const leido = respuestaPago.safeParse(json);
    if (!leido.success) {
      throw new ErrorIntegracionG8(
        res.status,
        `G8 respondió ${res.status} sin el pago registrado`,
      );
    }
    return {
      idPago: leido.data.data.id_pago,
      duplicado: leido.data.data.duplicado ?? false,
    };
  }

  /**
   * SC-278: `GET /api/integrations/g2/payments/{idPago}/tax-document`. Solo lee.
   * Una respuesta ilegible o de otro pago es un error: no se muestra nada de ella.
   */
  async consultarDocumentoTributario(
    idEmpresa: number,
    idPago: number,
  ): Promise<DocumentoTributarioG8> {
    const { base, apiKey } = this.configuracion();
    const url = new URL(rutaDocumentoTributarioG8(idPago), base);
    url.searchParams.set('id_empresa', String(idEmpresa));

    const res = await this.pedir(url, { method: 'GET' }, apiKey);
    const json: unknown = await res.json().catch(() => null);
    const leido = respuestaDocumento.safeParse(json);
    if (!leido.success || leido.data.data.id_pago !== idPago) {
      throw new ErrorIntegracionG8(
        res.status,
        `G8 respondió ${res.status} sin el documento tributario de ese pago`,
      );
    }
    const d = leido.data.data;
    return {
      estado: d.estado,
      motivo: d.motivo ?? null,
      tipoDocumento: d.tipo_documento ?? null,
      folio: d.folio ?? null,
      fechaEmision: d.fecha_emision ?? null,
      url: d.documento_url ?? null,
    };
  }

  /**
   * SC-278: `POST /api/integrations/g2/payments/{idPago}/events`. Repetirlo con
   * los mismos datos no tiene efecto. Un 200 que no se puede leer no cuenta como
   * recibido.
   */
  async informarEventoPago(evento: EventoPagoG8): Promise<void> {
    const { base, apiKey } = this.configuracion();
    const url = new URL(rutaEventosPagoG8(evento.id_pago), base);
    const res = await this.pedir(
      url,
      { method: 'POST', body: JSON.stringify(evento) },
      apiKey,
    );
    const json: unknown = await res.json().catch(() => null);
    const leido = respuestaEvento.safeParse(json);
    if (
      !leido.success ||
      leido.data.data.id_evento !== evento.id_evento ||
      leido.data.data.id_pago !== evento.id_pago
    ) {
      throw new ErrorIntegracionG8(
        res.status,
        `G8 respondió ${res.status} sin confirmar el aviso`,
      );
    }
  }

  /** §12: `POST /api/integrations/g2/tickets/{idTicket}/wifi-result`. */
  async informarResultadoWifi(informe: InformeResultadoWifi): Promise<void> {
    const { base, apiKey } = this.configuracion();
    const url = new URL(rutaResultadoWifiG8(informe.idTicket), base);
    const body = JSON.stringify({
      request_id: informe.requestId,
      trace_id: informe.traceId,
      id_empresa: informe.idEmpresa,
      resultado: informe.resultado,
      detalle_saneado: informe.detalleSaneado,
    });
    await this.pedir(url, { method: 'POST', body }, apiKey);
  }

  private pedir(url: URL, init: RequestInit, apiKey: string) {
    return pedirAG8(url, init, { 'X-API-KEY': apiKey });
  }

  /**
   * Las dos variables de G8. Si falta alguna no se llama: se nombra la que
   * falta, nunca su valor.
   */
  private configuracion(): { base: string; apiKey: string } {
    const base = this.config.get<string>('INTEGRACION_G8_API_URL')?.trim();
    const apiKey = this.config.get<string>('INTEGRACION_G8_API_KEY')?.trim();
    if (!base || !apiKey) {
      const faltan = [
        !base && 'INTEGRACION_G8_API_URL',
        !apiKey && 'INTEGRACION_G8_API_KEY',
      ].filter(Boolean);
      throw new ErrorIntegracionG8(
        null,
        `Falta configurar ${faltan.join(', ')}`,
      );
    }
    return { base, apiKey };
  }
}

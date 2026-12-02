import { z } from 'zod';
import { ConsultaDeudaRutDto } from '../../deuda-publica/dto/deuda-publica.dto.js';
import { IDS_MEDIOS_PAGO, type MedioPago } from '../pagos.constantes.js';

/**
 * A quién se le paga: por RUT (CU-39) o por el enlace firmado del aviso de corte
 * o del portal (RNF-50.1). Exactamente uno.
 */
const identificadorShape = {
  rut: ConsultaDeudaRutDto.shape.rut.optional(),
  t: z.string().min(1).max(100).optional(),
};

const unoSolo = (v: { rut?: string; t?: string }) =>
  [v.rut, v.t].filter((x) => x !== undefined).length === 1;

const MENSAJE_UNO_SOLO = 'Indica tu RUT o tu enlace de pago';

export const IdentificadorPagoDto = z
  .object(identificadorShape)
  .refine(unoSolo, { message: MENSAJE_UNO_SOLO });
export type IdentificadorPagoDto = z.infer<typeof IdentificadorPagoDto>;

/**
 * Se paga la factura que el cliente elige (`id_factura` obligatorio, §4 de G8):
 * entera o, si tiene convenio, una de sus cuotas (sc-87). No hay campo de monto:
 * lo calcula el servidor con lo que da G8.
 */
export const IniciarPagoDto = z
  .object({
    ...identificadorShape,
    id_factura: z.number().int().positive(),
    medio: z.enum(IDS_MEDIOS_PAGO),
    id_convenio: z.number().int().positive().optional(),
    id_cuota: z.number().int().positive().optional(),
  })
  .refine(unoSolo, { message: MENSAJE_UNO_SOLO })
  .refine((v) => v.id_cuota === undefined || v.id_convenio !== undefined, {
    message: 'Indica el convenio de la cuota',
  });
export type IniciarPagoDto = z.infer<typeof IniciarPagoDto>;

/** El token de una transacción de Webpay: 64 caracteres. */
const tokenWebpay = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9]+$/, 'Token de Webpay inválido');

/**
 * Lo que manda Webpay al volver, por GET o por POST según el caso (su
 * documentación de Webpay Plus):
 * - pago aprobado o rechazado: solo `token_ws`;
 * - el cliente anuló en el formulario: `TBK_TOKEN`, `TBK_ORDEN_COMPRA` y
 *   `TBK_ID_SESION`;
 * - se le acabó el tiempo: solo `TBK_ORDEN_COMPRA` y `TBK_ID_SESION`;
 * - error en el formulario: los cuatro.
 */
export const RetornoWebpayDto = z.object({
  token_ws: tokenWebpay.optional(),
  TBK_TOKEN: tokenWebpay.optional(),
  TBK_ORDEN_COMPRA: z.string().max(26).optional(),
  TBK_ID_SESION: z.string().max(61).optional(),
});
export type RetornoWebpayDto = z.infer<typeof RetornoWebpayDto>;

export const ResultadoWebpayDto = z.object({ token_ws: tokenWebpay });
export type ResultadoWebpayDto = z.infer<typeof ResultadoWebpayDto>;

export interface MedioPagoDto {
  id: MedioPago;
  nombre: string;
  descripcion: string;
  disponible: boolean;
}

export interface ResumenPagoDto {
  encontrado: boolean;
  cliente: {
    nombre: string;
    /** Enmascarado: al que llega por el enlace no se le muestra el RUT entero. */
    rut: string | null;
  } | null;
  /** Lo que deja G8. `null` mientras no se sepa dónde (ver pendientes.ts). */
  saldo: number | null;
  /** Las que G8 deja pagar (`aceptaPagos` y saldo). `null` igual que `saldo`. */
  facturas: FacturaPagableDto[] | null;
  medios: MedioPagoDto[];
}

/** Una factura que se puede pagar, con los datos de G8 (su §2 del 02-10). */
export interface FacturaPagableDto {
  id_factura: number;
  /** El `saldoExigible`: lo que se cobra. */
  saldo: number;
  /** El vencimiento con prórroga (`YYYY-MM-DD`), si G8 lo dio. */
  vence: string | null;
  /**
   * sc-87: los convenios aprobados con cuotas por pagar, con los saldos que da
   * el CRM. Hay que elegir uno, aunque sea el único.
   */
  convenios?: {
    id_convenio: number;
    /** Lo que falta del convenio. */
    saldo: number;
    /** Se puede pagar la factura completa con este convenio. */
    completa: boolean;
    /** No cuadra con la factura: no se cobra nada de él. */
    revision: boolean;
    cuotas: {
      id_cuota: number;
      numero: number;
      /** El de la cuota en el CRM (`YYYY-MM-DD`). */
      vence: string;
      /** Lo que falta. `null` si el CRM la deja en revisión. */
      saldo: number | null;
      /** Ya tiene un abono. */
      parcial: boolean;
      pagable: boolean;
    }[];
  }[];
  /**
   * No se pudo consultar si tiene convenio (P2): no se cobra hasta reintentar.
   * No es lo mismo que no tenerlo.
   */
  convenio_no_disponible?: true;
}

/** Para ir a Webpay: su formulario y el token que se le manda por POST. */
export interface InicioPagoDto {
  url: string;
  token: string;
}

/** El resultado de un pago, consultado a Transbank. */
export interface ResultadoWebpayRespuestaDto {
  estado: 'aprobado' | 'anulado' | 'rechazado' | 'error';
  monto: number;
  /** Fecha y hora de la autorización (ISO 8601). */
  fecha: string | null;
  /** Solo si fue aprobado. */
  codigo_autorizacion: string | null;
  orden: string;
  id_factura: number;
  /** sc-87: si fue de un convenio. `cuota: null` es la factura completa. */
  convenio?: { id_convenio: number; cuota: number | null };
}

import type { CuotaImputadaG8 } from '../g8/g8-interno.service.js';

/**
 * sc-87: lo que se puede pagar de los convenios de una factura. Cuánto falta de
 * cada cuota lo dicen las imputaciones del CRM (aplicaciones menos reversas): el
 * Portal no reparte pagos por su cuenta (revisión del CRM del 02-12, P1). El
 * destino del pago queda escrito en la orden de compra (`codigo_transaccion`).
 */

/** Las imputaciones de un convenio aprobado de la factura, como las da el CRM. */
export type ImputacionesDeConvenio = {
  idConvenio: number;
  estadoConvenio: string;
  cuotas: CuotaImputadaG8[];
};

export type CuotaConvenio = {
  idCuota: number;
  numero: number;
  /** `AAAA-MM-DD`, el de la cuota en el CRM (la prórroga es de la factura). */
  vence: string;
  /** Lo que falta, en pesos. `null` si el CRM la deja en revisión. */
  saldo: number | null;
  /** Ya tiene un abono imputado. */
  parcial: boolean;
  /** Se cobra en línea: el CRM sabe su saldo y es en pesos enteros (Webpay). */
  pagable: boolean;
};

export type ConvenioAbierto = {
  idConvenio: number;
  /** Las que faltan, en orden de vencimiento. */
  cuotas: CuotaConvenio[];
  /** Lo que falta del convenio, según el CRM. */
  saldo: number;
  /**
   * Se puede pagar la factura completa con este convenio: el CRM liquida sus
   * cuotas y aplica lo que sobre a la factura. Solo si es el único abierto: si
   * no, la factura quedaría pagada con cuotas del otro pendientes.
   */
  completa: boolean;
  /** No cuadra con la factura: no se cobra nada de él. */
  revision: boolean;
};

/**
 * Lo que se puede hacer con una factura: sin convenio (se paga como siempre),
 * con convenios (se elige uno, explícitamente), o no se pudo saber (P2): no es lo
 * mismo que no tenerlo, y entonces no se cobra.
 */
export type EstadoConvenio =
  | { tipo: 'sin_convenio' }
  | { tipo: 'convenios'; convenios: ConvenioAbierto[] }
  | { tipo: 'no_disponible' };

const dia = (fecha: string) => fecha.slice(0, 10);
const centavos = (monto: number) => Math.round(monto * 100);
const sumar = (montos: number[]) => montos.reduce((a, b) => a + b, 0);

export function estadoConvenios(
  imputaciones: ImputacionesDeConvenio[],
  saldoExigible: number,
): EstadoConvenio {
  const abiertos = imputaciones
    .filter((c) => c.estadoConvenio === 'APROBADO')
    .map((c) => ({
      idConvenio: c.idConvenio,
      cuotas: c.cuotas
        .filter((q) => q.estado !== 'PAGADA')
        .sort(
          (a, b) =>
            dia(a.fechaVencimiento).localeCompare(dia(b.fechaVencimiento)) ||
            a.numero - b.numero,
        )
        .map(cuotaDe),
    }))
    .filter((c) => c.cuotas.length > 0);
  if (abiertos.length === 0) return { tipo: 'sin_convenio' };

  // Los convenios no pueden deber más que la factura. Si pasa, hay pagos de la
  // factura sin imputar a sus cuotas: se deja para revisión, sin regularizar.
  const saldoDe = (cuotas: CuotaConvenio[]) =>
    sumar(cuotas.map((q) => q.saldo ?? 0));
  const deuda = sumar(abiertos.map((c) => saldoDe(c.cuotas)));
  const noCuadra = centavos(deuda) > centavos(saldoExigible);

  return {
    tipo: 'convenios',
    convenios: abiertos.map(({ idConvenio, cuotas }) => {
      const saldo = saldoDe(cuotas);
      return {
        idConvenio,
        cuotas: noCuadra
          ? cuotas.map((q) => ({ ...q, pagable: false }))
          : cuotas,
        saldo,
        completa:
          !noCuadra &&
          abiertos.length === 1 &&
          cuotas.every((q) => q.pagable) &&
          Number.isInteger(saldoExigible),
        revision: noCuadra,
      };
    }),
  };
}

function cuotaDe(q: CuotaImputadaG8): CuotaConvenio {
  const conSaldo = q.estado === 'PENDIENTE' || q.estado === 'PARCIAL';
  const saldo = conSaldo ? q.saldo : null;
  return {
    idCuota: q.idCuota,
    numero: q.numero,
    vence: dia(q.fechaVencimiento),
    saldo,
    parcial: q.estado === 'PARCIAL',
    pagable: saldo !== null && saldo > 0 && Number.isInteger(saldo),
  };
}

/** Qué se paga de un convenio. `cuota: null` es la factura completa. */
export type DestinoPago = { idConvenio: number; cuota: number | null };

/**
 * El destino dentro de la orden de compra: `C<convenio en base36>Q<número>`,
 * con `Q0` para la factura completa.
 */
export function marcaDestino({ idConvenio, cuota }: DestinoPago): string {
  return `C${idConvenio.toString(36)}Q${cuota ?? 0}`;
}

export function destinoDeOrden(
  orden: string | null,
): (DestinoPago & { idFactura: number }) | null {
  const partes = orden?.match(/^F(\d+)-C([0-9a-z]+)Q(\d+)-/);
  if (!partes) return null;
  return {
    idFactura: Number(partes[1]),
    idConvenio: parseInt(partes[2], 36),
    cuota: Number(partes[3]) || null,
  };
}

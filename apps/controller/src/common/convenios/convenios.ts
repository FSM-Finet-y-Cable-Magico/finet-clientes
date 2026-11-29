import type { DetalleFacturaG8 } from '../g8/g8-integracion.service.js';

/**
 * sc-87: cuotas de un convenio, calculadas con lo que G8 ya entrega en el
 * detalle de una factura. G8 no informa el saldo por cuota ni recibe la cuota al
 * registrar un pago (ver docs/pendientes-crm-sc-87.md), así que el portal:
 *
 * - reparte en orden (vencimiento y número) los pagos hechos a la factura desde
 *   el día en que se aprobó el convenio: lo que no alcanza a cubrir es el saldo;
 * - da por pagada toda cuota que G8 tenga `PAGADA`;
 * - deja el destino escrito en la orden de compra (`codigo_transaccion`).
 */

export type CuotaPendiente = {
  idCuota: number;
  numero: number;
  /** `AAAA-MM-DD`. */
  vence: string;
  /** Lo que falta, en pesos enteros. */
  saldo: number;
};

/**
 * Lo que se puede hacer con una factura: sin convenio (se paga como siempre),
 * con uno (cuotas pendientes, la primera es la que toca) o con datos que no
 * cuadran, y entonces no se cobra.
 */
export type EstadoConvenio =
  | { tipo: 'sin_convenio' }
  | { tipo: 'convenio'; idConvenio: number; cuotas: CuotaPendiente[] }
  | { tipo: 'revision' };

const dia = (fecha: string) => fecha.slice(0, 10);

export function estadoConvenio(
  detalle: DetalleFacturaG8,
  saldoExigible: number,
): EstadoConvenio {
  const abiertos = detalle.convenios.filter(
    (c) =>
      c.estado === 'APROBADO' && c.cuotas.some((q) => q.estado !== 'PAGADA'),
  );
  if (abiertos.length === 0) return { tipo: 'sin_convenio' };
  // ponytail: con dos convenios abiertos en la misma factura no se sabe a cuál
  // fue cada pago. Se resuelve cuando G8 informe el saldo por cuota.
  if (abiertos.length > 1) return { tipo: 'revision' };

  const [convenio] = abiertos;
  if (convenio.cuotas.some((q) => q.estado === 'CANCELADA')) {
    return { tipo: 'revision' };
  }

  const desde = dia(convenio.fechaAprobacion ?? convenio.fechaRegistro);
  let abonado = detalle.pagos
    .filter((p) => dia(p.fechaPago) >= desde)
    .reduce((total, p) => total + p.monto, 0);

  // El redondeo se acumula: con cuotas con decimales no quedan saldos de $1.
  let exacto = 0;
  let repartido = 0;
  const cuotas: CuotaPendiente[] = [];
  const enOrden = [...convenio.cuotas].sort(
    (a, b) =>
      dia(a.fechaVencimiento).localeCompare(dia(b.fechaVencimiento)) ||
      a.numero - b.numero,
  );
  for (const q of enOrden) {
    const cubierto = Math.min(abonado, q.monto);
    abonado -= cubierto;
    if (q.estado === 'PAGADA') continue;
    exacto += q.monto - cubierto;
    const saldo = Math.round(exacto) - repartido;
    if (saldo <= 0) continue;
    repartido += saldo;
    cuotas.push({
      idCuota: q.idCuota,
      numero: q.numero,
      vence: dia(q.fechaVencimiento),
      saldo,
    });
  }

  if (cuotas.length === 0) return { tipo: 'sin_convenio' };
  // Las cuotas no pueden deber más que la factura.
  if (repartido > Math.round(saldoExigible)) return { tipo: 'revision' };
  return { tipo: 'convenio', idConvenio: convenio.idConvenio, cuotas };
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

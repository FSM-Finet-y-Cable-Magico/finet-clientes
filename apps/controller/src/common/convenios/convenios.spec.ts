import { describe, expect, it } from '@jest/globals';
import type { DetalleFacturaG8 } from '../g8/g8-integracion.service.js';
import { destinoDeOrden, estadoConvenio, marcaDestino } from './convenios.js';

type Cuota = DetalleFacturaG8['convenios'][number]['cuotas'][number];

const cuota = (numero: number, monto: number, estado = 'PENDIENTE'): Cuota => ({
  idCuota: 10 + numero,
  numero,
  monto,
  fechaVencimiento: `2026-1${numero - 1}-05T00:00:00.000Z`,
  estado,
});

function detalle(
  cuotas: Cuota[],
  pagos: [number, string][] = [],
  estado = 'APROBADO',
): DetalleFacturaG8 {
  return {
    convenios: [
      {
        idConvenio: 5,
        estado,
        fechaAprobacion: '2026-09-10T15:00:00.000Z',
        fechaRegistro: '2026-09-10T15:00:00.000Z',
        cuotas,
      },
    ],
    pagos: pagos.map(([monto, fechaPago]) => ({ monto, fechaPago })),
  };
}

const saldos = (d: DetalleFacturaG8, saldoExigible: number) => {
  const e = estadoConvenio(d, saldoExigible);
  return e.tipo === 'convenio' ? e.cuotas.map((q) => q.saldo) : e.tipo;
};

const DOS = [cuota(1, 3500), cuota(2, 3500)];

describe('estadoConvenio', () => {
  it('sin pagos: cada cuota debe su monto', () => {
    expect(saldos(detalle(DOS), 7000)).toEqual([3500, 3500]);
  });

  it('pagada la primera, queda la segunda (caso de la historia)', () => {
    const d = detalle(DOS, [[3500, '2026-10-01T12:00:00.000Z']]);
    expect(estadoConvenio(d, 3500)).toMatchObject({
      cuotas: [{ numero: 2, saldo: 3500 }],
    });
  });

  it('un pago parcial descuenta solo lo que falta', () => {
    const d = detalle(DOS, [[1000, '2026-10-01T12:00:00.000Z']]);
    expect(saldos(d, 6000)).toEqual([2500, 3500]);
  });

  it('los pagos anteriores al convenio no cuentan', () => {
    const d = detalle(DOS, [[3000, '2026-09-01T12:00:00.000Z']]);
    expect(saldos(d, 7000)).toEqual([3500, 3500]);
  });

  it('una cuota que G8 tiene PAGADA no se vuelve a cobrar ni se descuenta dos veces', () => {
    const d = detalle(
      [cuota(1, 3500, 'PAGADA'), cuota(2, 3500)],
      [[3500, '2026-10-01T12:00:00.000Z']],
    );
    expect(saldos(d, 3500)).toEqual([3500]);
  });

  it('con decimales no quedan saldos de $1', () => {
    const tres = [cuota(1, 3333.33), cuota(2, 3333.33), cuota(3, 3333.34)];
    expect(saldos(detalle(tres), 10000)).toEqual([3333, 3334, 3333]);
    const d = detalle(tres, [
      [3333, '2026-10-01T12:00:00.000Z'],
      [3334, '2026-11-01T12:00:00.000Z'],
    ]);
    expect(saldos(d, 3333)).toEqual([3333]);
  });

  it('cuotas que suman más que la factura: revisión', () => {
    expect(saldos(detalle(DOS), 5000)).toBe('revision');
  });

  it('una cuota cancelada: revisión', () => {
    const d = detalle([cuota(1, 3500, 'CANCELADA'), cuota(2, 3500)]);
    expect(saldos(d, 7000)).toBe('revision');
  });

  it('dos convenios abiertos: revisión', () => {
    const d = detalle(DOS);
    d.convenios.push({ ...d.convenios[0], idConvenio: 6 });
    expect(saldos(d, 14000)).toBe('revision');
  });

  it('un convenio sin aprobar o ya cubierto no cambia el pago', () => {
    expect(saldos(detalle(DOS, [], 'PENDIENTE'), 7000)).toBe('sin_convenio');
    const cubierto = detalle(DOS, [[7000, '2026-10-01T12:00:00.000Z']]);
    expect(saldos(cubierto, 1000)).toBe('sin_convenio');
  });
});

describe('destino en la orden de compra', () => {
  it('va y vuelve', () => {
    const orden = `F101-${marcaDestino({ idConvenio: 500, cuota: 2 })}-ab12`;
    expect(destinoDeOrden(orden)).toEqual({
      idFactura: 101,
      idConvenio: 500,
      cuota: 2,
    });
    expect(destinoDeOrden('F101-C5Q0-ab12')?.cuota).toBeNull();
  });

  it('una orden sin convenio no tiene destino', () => {
    expect(destinoDeOrden('F101-mh2k9x1a2b3c')).toBeNull();
    expect(destinoDeOrden(null)).toBeNull();
  });
});

import { describe, expect, it } from '@jest/globals';
import type { CuotaImputadaG8 } from '../g8/g8-interno.service.js';
import {
  destinoDeOrden,
  estadoConvenios,
  marcaDestino,
  type ImputacionesDeConvenio,
} from './convenios.js';

/** Una cuota como la entrega el CRM en sus imputaciones. */
const cuota = (
  numero: number,
  saldo: number | null,
  estado = 'PENDIENTE',
  monto = 3500,
): CuotaImputadaG8 => ({
  idCuota: 10 + numero,
  numero,
  fechaVencimiento: `2026-1${numero}-05T00:00:00.000Z`,
  monto,
  imputado: saldo === null ? 0 : monto - saldo,
  saldo,
  estado,
});

const convenio = (
  cuotas: CuotaImputadaG8[],
  idConvenio = 5,
  estadoConvenio = 'APROBADO',
): ImputacionesDeConvenio => ({ idConvenio, estadoConvenio, cuotas });

/** Lo que se ofrece de cada cuota: su saldo, o `revision`. */
function ofrecido(convenios: ImputacionesDeConvenio[], saldoExigible: number) {
  const e = estadoConvenios(convenios, saldoExigible);
  if (e.tipo !== 'convenios') return e.tipo;
  return e.convenios.map((c) => ({
    id: c.idConvenio,
    completa: c.completa,
    revision: c.revision,
    cuotas: c.cuotas.map((q) => (q.pagable ? q.saldo : 'revision')),
  }));
}

/**
 * sc-87: lo que se puede pagar de los convenios de una factura sale de las
 * imputaciones del CRM, no de repartir pagos por fecha (revisión del 02-12, P1).
 */
describe('estadoConvenios', () => {
  it('sin convenios abiertos: se paga como siempre', () => {
    expect(ofrecido([], 7000)).toBe('sin_convenio');
  });

  describe('los cuatro casos de la revisión (§5)', () => {
    it('convenio de 2 × $3.500 sin pagos: las dos cuotas por $3.500', () => {
      expect(
        ofrecido([convenio([cuota(1, 3500), cuota(2, 3500)])], 7000),
      ).toEqual([
        { id: 5, completa: true, revision: false, cuotas: [3500, 3500] },
      ]);
    });

    it('primera cuota pagada e imputada: solo la segunda por $3.500', () => {
      const c = convenio([cuota(1, 0, 'PAGADA'), cuota(2, 3500)]);
      expect(ofrecido([c], 3500)).toEqual([
        { id: 5, completa: true, revision: false, cuotas: [3500] },
      ]);
    });

    it('A: pago del mismo día, anterior a la aprobación: las dos cuotas siguen pendientes', () => {
      // Factura de $10.500, abono de $3.500 a las 08:00 y convenio a las 20:00:
      // el abono no está imputado a ninguna cuota del convenio.
      const c = convenio([cuota(1, 3500), cuota(2, 3500)]);
      expect(ofrecido([c], 7000)).toEqual([
        { id: 5, completa: true, revision: false, cuotas: [3500, 3500] },
      ]);
    });

    it('B: pago imputado a la segunda cuota: se ofrece la primera por $3.500', () => {
      const c = convenio([cuota(1, 3500), cuota(2, 0, 'PAGADA')]);
      expect(ofrecido([c], 3500)).toEqual([
        { id: 5, completa: true, revision: false, cuotas: [3500] },
      ]);
    });
  });

  it('un abono parcial (neto de reversas, según el CRM) deja solo lo que falta', () => {
    const e = estadoConvenios(
      [convenio([cuota(1, 2500, 'PARCIAL'), cuota(2, 3500)])],
      6000,
    );
    expect(e).toMatchObject({
      tipo: 'convenios',
      convenios: [
        {
          saldo: 6000,
          cuotas: [
            { idCuota: 11, numero: 1, saldo: 2500, parcial: true },
            { idCuota: 12, numero: 2, saldo: 3500, parcial: false },
          ],
        },
      ],
    });
  });

  it('cualquier cuota con saldo se puede pagar, no solo la primera', () => {
    const c = convenio([cuota(1, 3500), cuota(2, 3500), cuota(3, 3500)]);
    expect(ofrecido([c], 10500)).toEqual([
      { id: 5, completa: true, revision: false, cuotas: [3500, 3500, 3500] },
    ]);
  });

  it('una cuota que el CRM deja en revisión no se paga; las otras sí, la factura completa no', () => {
    const c = convenio([cuota(1, null, 'REQUIERE_REVISION'), cuota(2, 3500)]);
    expect(ofrecido([c], 7000)).toEqual([
      { id: 5, completa: false, revision: false, cuotas: ['revision', 3500] },
    ]);
  });

  it('Webpay cobra pesos enteros: una cuota con centavos queda en revisión', () => {
    const c = convenio([cuota(1, 3333.33), cuota(2, 3500)]);
    expect(ofrecido([c], 6833.33)).toEqual([
      { id: 5, completa: false, revision: false, cuotas: ['revision', 3500] },
    ]);
  });

  it('la factura debe más que el convenio ($10.000 y $7.000): se puede pagar completa', () => {
    const c = convenio([cuota(1, 3500), cuota(2, 3500)]);
    expect(ofrecido([c], 10000)).toEqual([
      { id: 5, completa: true, revision: false, cuotas: [3500, 3500] },
    ]);
  });

  it('lo que sobra tiene centavos: la factura completa no, porque Webpay cobra pesos enteros', () => {
    const c = convenio([cuota(1, 3500), cuota(2, 3500)]);
    expect(ofrecido([c], 10000.5)).toEqual([
      { id: 5, completa: false, revision: false, cuotas: [3500, 3500] },
    ]);
  });

  it('con una cuota en revisión, la factura completa no se paga aunque deba más', () => {
    const c = convenio([cuota(1, null, 'REQUIERE_REVISION'), cuota(2, 3500)]);
    expect(ofrecido([c], 10000)).toEqual([
      { id: 5, completa: false, revision: false, cuotas: ['revision', 3500] },
    ]);
  });

  it('el convenio debe más que la factura (pagos sin imputar): revisión, no se paga nada', () => {
    const c = convenio([cuota(1, 3500), cuota(2, 3500)]);
    expect(ofrecido([c], 3500)).toEqual([
      {
        id: 5,
        completa: false,
        revision: true,
        cuotas: ['revision', 'revision'],
      },
    ]);
  });

  it('dos convenios: se ofrece cada uno, y ninguno paga la factura completa', () => {
    const a = convenio([cuota(1, 3500)], 5);
    const b = convenio([cuota(1, 2000, 'PENDIENTE', 2000)], 6);
    for (const saldoFactura of [5500, 10000]) {
      expect(ofrecido([a, b], saldoFactura)).toEqual([
        { id: 5, completa: false, revision: false, cuotas: [3500] },
        { id: 6, completa: false, revision: false, cuotas: [2000] },
      ]);
    }
  });

  it('un convenio ya pagado o que el CRM no tiene aprobado no cambia el pago', () => {
    const pagado = convenio([cuota(1, 0, 'PAGADA'), cuota(2, 0, 'PAGADA')]);
    const anulado = convenio([cuota(1, 3500)], 6, 'ANULADO');
    expect(ofrecido([pagado, anulado], 7000)).toBe('sin_convenio');
  });

  it('cada cuota trae su propio vencimiento, el que tiene en el CRM', () => {
    const propia = {
      ...cuota(1, 3500),
      fechaVencimiento: '2026-12-20T00:00:00.000Z',
    };
    const e = estadoConvenios([convenio([propia])], 3500);
    expect(e).toMatchObject({
      convenios: [{ cuotas: [{ vence: '2026-12-20' }] }],
    });
  });

  it('las cuotas van en orden de vencimiento', () => {
    const tarde = {
      ...cuota(1, 3500),
      fechaVencimiento: '2027-02-05T00:00:00.000Z',
    };
    const e = estadoConvenios([convenio([tarde, cuota(2, 3500)])], 7000);
    expect(e).toMatchObject({
      convenios: [{ cuotas: [{ numero: 2 }, { numero: 1 }] }],
    });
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

import { jest, beforeEach, describe, it, expect } from '@jest/globals';
import {
  ErrorIntegracionG8,
  type G8IntegracionService,
} from '../common/g8/g8-integracion.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  AVISO_CERRADO,
  AVISO_PENDIENTE,
  AvisoPagoService,
} from './aviso-pago.service.js';

const PAGO = {
  requestId: 'x',
  idEmpresa: 1,
  idFactura: 4,
  monto: 19990,
  fechaPago: '2026-10-02T14:30:00Z',
  codigoAutorizacion: '123456',
  codigoTransaccion: 'F4-qa001',
  pasarela: 'webpay',
};
const EVENTO = {
  id_evento: 'confirmacion-9001',
  tipo: 'CONFIRMACION',
  id_empresa: 1,
  id_pago: 9001,
  id_factura: 4,
  codigo_transaccion: 'F4-qa001',
  codigo_autorizacion: '123456',
  monto: 19990,
  fecha_pago: '2026-10-02T14:30:00Z',
  estado_webpay: 'AUTHORIZED',
  codigo_respuesta: 0,
};

/** SC-278: el aviso a G8 de un pago confirmado. */
describe('AvisoPagoService', () => {
  let filas: { accion: string; valor_nuevo: { resultado?: string } }[];
  let create: jest.Mock<(a: { data: (typeof filas)[0] }) => Promise<void>>;
  let queryRaw: jest.Mock<() => Promise<{ evento: unknown }[]>>;
  let informar: jest.Mock<(e: unknown) => Promise<void>>;
  let service: AvisoPagoService;

  beforeEach(() => {
    filas = [];
    create = jest.fn((a: { data: (typeof filas)[0] }) => {
      filas.push(a.data);
      return Promise.resolve();
    });
    queryRaw = jest.fn(() => Promise.resolve([]));
    informar = jest.fn(() => Promise.resolve());
    service = new AvisoPagoService(
      {
        log_auditoria: { create, findMany: () => Promise.resolve([...filas]) },
        $queryRaw: queryRaw,
      } as unknown as PrismaService,
      { informarEventoPago: informar } as unknown as G8IntegracionService,
    );
  });

  const acciones = () => filas.map((f) => f.accion);

  it('lo anota antes de mandarlo, y lo cierra cuando G8 lo recibe', async () => {
    informar.mockImplementation(() => {
      expect(acciones()).toEqual([AVISO_PENDIENTE]);
      return Promise.resolve();
    });

    await service.confirmar(PAGO, 9001);

    expect(informar).toHaveBeenCalledWith(EVENTO);
    expect(filas[0].valor_nuevo).toEqual(EVENTO);
    expect(acciones()).toEqual([AVISO_PENDIENTE, AVISO_CERRADO]);
    expect(filas[1].valor_nuevo.resultado).toBe('RECIBIDO');
  });

  it.each([null, 401, 403, 500, 200])(
    'si G8 responde %s queda pendiente, y al recargar se manda sin anotarlo de nuevo',
    async (status) => {
      informar.mockRejectedValueOnce(new ErrorIntegracionG8(status, 'x'));

      await service.confirmar(PAGO, 9001);
      expect(acciones()).toEqual([AVISO_PENDIENTE]);

      await service.confirmar(PAGO, 9001);
      expect(acciones()).toEqual([AVISO_PENDIENTE, AVISO_CERRADO]);
      expect(informar.mock.calls[1]).toEqual(informar.mock.calls[0]);
    },
  );

  it.each([
    [404, 'FUERA_DE_PILOTO'],
    [400, 'REQUIERE_REVISION'],
    [409, 'REQUIERE_REVISION'],
  ])('un %s es definitivo: %s', async (status, resultado) => {
    informar.mockRejectedValue(new ErrorIntegracionG8(status, 'x'));

    await service.confirmar(PAGO, 9001);
    await service.confirmar(PAGO, 9001);

    expect(informar).toHaveBeenCalledTimes(1);
    expect(filas[1].valor_nuevo.resultado).toBe(resultado);
  });

  it('si la base falla no lanza, e intenta mandarlo igual', async () => {
    create.mockRejectedValue(new Error('base caída'));

    await expect(service.confirmar(PAGO, 9001)).resolves.toBeUndefined();
    expect(informar).toHaveBeenCalledTimes(1);
  });

  it('la pasada reenvía los pendientes, y se detiene si G8 no contesta', async () => {
    const otro = (id_pago: number) => ({ evento: { ...EVENTO, id_pago } });
    queryRaw.mockResolvedValue([otro(1), otro(2), otro(3)]);
    informar
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new ErrorIntegracionG8(null, 'corte'));

    await service.reintentar();

    expect(informar).toHaveBeenCalledTimes(2);
    expect(acciones()).toEqual([AVISO_CERRADO]);
  });
});

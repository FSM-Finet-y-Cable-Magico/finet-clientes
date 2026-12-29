import { jest, beforeEach, describe, it, expect } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PagosService,
  enmascararRut,
  idPedidoPago,
  ordenDeCompra,
} from './pagos.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EnlacePagoService } from '../common/enlaces/enlace-pago.service.js';
import { SaldoClienteService } from '../common/saldo/saldo-cliente.service.js';
import {
  ErrorIntegracionG8,
  G8IntegracionService,
} from '../common/g8/g8-integracion.service.js';
import { G8InternoService } from '../common/g8/g8-interno.service.js';
import { ConfirmacionPagoService } from '../notificaciones/confirmacion-pago.service.js';
import { AvisoPagoService } from './aviso-pago.service.js';
import { WebpayService, type TransaccionWebpay } from './webpay.service.js';
import {
  IdentificadorPagoDto,
  IniciarPagoDto,
  RetornoWebpayDto,
} from './dto/pagos.dto.js';

const ANA = {
  id_cliente: 10,
  id_empresa: 1,
  nombre_completo: 'Ana Pérez',
  rut: '123456785',
};

/** Las facturas de Ana según G8: solo la 101 se puede pagar. */
const FACTURAS = [
  {
    idFactura: 101,
    saldoExigible: 14990,
    fechaVencimientoEfectiva: '2026-10-15',
    aceptaPagos: true,
  },
  {
    idFactura: 102,
    saldoExigible: 5000,
    fechaVencimientoEfectiva: '2026-11-15',
    aceptaPagos: false,
  },
  {
    idFactura: 103,
    saldoExigible: 0,
    fechaVencimientoEfectiva: '2026-09-15',
    aceptaPagos: true,
  },
];

const SESION = { idEmpresa: 1, idCliente: 10, idFactura: 101 };
const TOKEN =
  'tokendepruebatokendepruebatokendepruebatokendepruebatokendeprueb';
const RESULTADO = 'https://portal.test/pagar/resultado';

/** Lo que responde Webpay al commit de un pago aprobado (su ejemplo, adaptado). */
const APROBADA: TransaccionWebpay = {
  estado: 'AUTHORIZED',
  codigoRespuesta: 0,
  monto: 14990,
  ordenCompra: 'F101-mh2k9x1a2b3c',
  sesion: 's.firmada',
  codigoAutorizacion: '1213',
  fecha: '2026-10-29T16:41:21.063Z',
};

/** Con los dos interruptores prendidos: la pasarela y el registro de G8. */
const ENCENDIDOS = { pasarela: true, registro: true };

/**
 * CU-42 (Webpay, por factura). Cada test nombra la condición del caso de uso,
 * del contrato de G8 o de la decisión que comprueba.
 */
describe('PagosService', () => {
  let service: PagosService;
  let prisma: {
    cliente: { findUnique: jest.Mock; findFirst: jest.Mock };
    log_auditoria: { create: jest.Mock };
  };
  let saldos: { facturasDe: jest.Mock };
  let enlaces: {
    verificarEnlacePago: jest.Mock;
    firmarSesionPago: jest.Mock;
    verificarSesionPago: jest.Mock;
  };
  let g8: { registrarPago: jest.Mock; detalleFactura: jest.Mock };
  let crm: { imputaciones: jest.Mock; registrarPago: jest.Mock };
  let webpay: {
    crear: jest.Mock;
    confirmar: jest.Mock;
    estado: jest.Mock;
    anular: jest.Mock;
  };
  let confirmacion: { confirmar: jest.Mock };
  let avisos: { confirmar: jest.Mock };

  beforeEach(async () => {
    prisma = {
      cliente: {
        findUnique: jest.fn().mockResolvedValue(ANA),
        findFirst: jest.fn().mockResolvedValue(ANA),
      },
      log_auditoria: { create: jest.fn().mockResolvedValue({}) },
    };
    saldos = { facturasDe: jest.fn().mockResolvedValue(FACTURAS) };
    enlaces = {
      verificarEnlacePago: jest.fn().mockReturnValue(10),
      firmarSesionPago: jest.fn().mockReturnValue('s.firmada'),
      verificarSesionPago: jest.fn().mockReturnValue(SESION),
    };
    g8 = {
      detalleFactura: jest.fn().mockResolvedValue({ convenios: [], pagos: [] }),
      registrarPago: jest
        .fn()
        .mockResolvedValue({ idPago: 9001, duplicado: false }),
    };
    crm = { imputaciones: jest.fn(), registrarPago: jest.fn() };
    webpay = {
      crear: jest.fn().mockResolvedValue({
        url: 'https://webpay3gint.transbank.cl/webpayserver/initTransaction',
        token: TOKEN,
      }),
      confirmar: jest.fn().mockResolvedValue(APROBADA),
      estado: jest.fn().mockResolvedValue(APROBADA),
      anular: jest.fn().mockResolvedValue(true),
    };
    confirmacion = { confirmar: jest.fn().mockResolvedValue('enviado') };
    avisos = { confirmar: jest.fn().mockResolvedValue(undefined) };
    const config = {
      getOrThrow: (clave: string) => {
        if (clave !== 'FRONTEND_URL') throw new Error(clave);
        return 'https://portal.test';
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PagosService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        { provide: SaldoClienteService, useValue: saldos },
        { provide: EnlacePagoService, useValue: enlaces },
        { provide: G8IntegracionService, useValue: g8 },
        { provide: G8InternoService, useValue: crm },
        { provide: WebpayService, useValue: webpay },
        { provide: ConfirmacionPagoService, useValue: confirmacion },
        { provide: AvisoPagoService, useValue: avisos },
      ],
    }).compile();
    service = module.get(PagosService);
  });

  /** La fila de log_auditoria que se escribió con esa acción. */
  function auditoria(accion: string) {
    const llamada = prisma.log_auditoria.create.mock.calls.find(
      ([a]) => (a as { data: { accion: string } }).data.accion === accion,
    );
    return llamada?.[0] as
      | { data: { id_entidad_afectada: number; valor_nuevo: object } }
      | undefined;
  }

  // ─── Convenios ───

  /** La factura 101 con un convenio de dos cuotas, según el detalle G2. */
  const CONVENIO = {
    convenios: [
      {
        idConvenio: 5,
        estado: 'APROBADO',
        fechaAprobacion: '2026-10-01T00:00:00.000Z',
        fechaRegistro: '2026-10-01T00:00:00.000Z',
        cuotas: [],
      },
    ],
    pagos: [],
  };

  /** Sus imputaciones en el CRM: dos cuotas que suman el saldo de la factura. */
  const IMPUTACIONES = {
    estadoConvenio: 'APROBADO',
    cuotas: [
      [1, 7000],
      [2, 7990],
    ].map(([numero, monto]) => ({
      idCuota: 10 + numero,
      numero,
      fechaVencimiento: `2026-1${numero}-05T00:00:00.000Z`,
      monto,
      imputado: 0,
      saldo: monto,
      estado: 'PENDIENTE',
    })),
  };

  describe('convenios (sc-87)', () => {
    const pagar = (eleccion: { idConvenio?: number; idCuota?: number }) =>
      service.iniciar(
        { rut: '123456785' },
        101,
        'webpay',
        ENCENDIDOS,
        eleccion,
      );
    beforeEach(() => {
      g8.detalleFactura.mockResolvedValue(CONVENIO);
      crm.imputaciones.mockResolvedValue(IMPUTACIONES);
    });

    it('el resumen trae cada convenio con los saldos reales del CRM', async () => {
      const r = await service.resumen({ rut: '123456785' }, ENCENDIDOS);

      expect(g8.detalleFactura).toHaveBeenCalledWith(1, 101);
      expect(crm.imputaciones).toHaveBeenCalledWith(1, 5);
      expect(r.facturas?.[0].convenios).toEqual([
        {
          id_convenio: 5,
          saldo: 14990,
          completa: true,
          revision: false,
          cuotas: [
            {
              id_cuota: 11,
              numero: 1,
              vence: '2026-11-05',
              saldo: 7000,
              parcial: false,
              pagable: true,
            },
            {
              id_cuota: 12,
              numero: 2,
              vence: '2026-12-05',
              saldo: 7990,
              parcial: false,
              pagable: true,
            },
          ],
        },
      ]);
    });

    it.each([
      ['la primera', 11, /^F101-C5Q1-[0-9a-f]{8}$/, 7000],
      ['la segunda, sin pagar antes la primera', 12, /^F101-C5Q2-/, 7990],
    ])(
      'una cuota (%s): cobra su saldo del CRM y deja el destino en la orden',
      async (_caso, idCuota, orden, monto) => {
        await pagar({ idConvenio: 5, idCuota });

        expect(webpay.crear).toHaveBeenCalledWith(
          expect.stringMatching(orden),
          's.firmada',
          monto,
        );
      },
    );

    it('la factura completa con su convenio: cobra el saldo de la factura', async () => {
      await pagar({ idConvenio: 5 });

      expect(webpay.crear).toHaveBeenCalledWith(
        expect.stringMatching(/^F101-C5Q0-/),
        's.firmada',
        14990,
      );
    });

    it.each([
      ['sin elegir convenio', {}],
      ['otro convenio', { idConvenio: 6 }],
      ['una cuota que no es del convenio', { idConvenio: 5, idCuota: 99 }],
    ])('%s: 409 y no se cobra', async (_caso, eleccion) => {
      await expect(pagar(eleccion)).rejects.toBeInstanceOf(ConflictException);
      expect(webpay.crear).not.toHaveBeenCalled();
    });

    it('una cuota que el CRM deja en revisión no se cobra', async () => {
      crm.imputaciones.mockResolvedValue({
        ...IMPUTACIONES,
        cuotas: [
          {
            ...IMPUTACIONES.cuotas[0],
            saldo: null,
            estado: 'REQUIERE_REVISION',
          },
          IMPUTACIONES.cuotas[1],
        ],
      });

      await expect(
        pagar({ idConvenio: 5, idCuota: 11 }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(webpay.crear).not.toHaveBeenCalled();
    });

    it('la factura debe más que el convenio: la completa se cobra en un solo pago, y la cuota también', async () => {
      saldos.facturasDe.mockResolvedValue([
        { ...FACTURAS[0], saldoExigible: 20000 },
      ]);

      await pagar({ idConvenio: 5 });
      await pagar({ idConvenio: 5, idCuota: 11 });
      expect(webpay.crear.mock.calls).toEqual([
        [expect.stringMatching(/^F101-C5Q0-/), 's.firmada', 20000],
        [expect.stringMatching(/^F101-C5Q1-/), 's.firmada', 7000],
      ]);
      // Sigue haciendo falta elegir el convenio.
      await expect(pagar({})).rejects.toBeInstanceOf(ConflictException);
    });

    it('el convenio debe más que la factura (pagos sin imputar): no se cobra nada de él', async () => {
      saldos.facturasDe.mockResolvedValue([
        { ...FACTURAS[0], saldoExigible: 9000 },
      ]);

      await expect(
        pagar({ idConvenio: 5, idCuota: 11 }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(webpay.crear).not.toHaveBeenCalled();
    });

    describe('P2: no pudimos consultar el convenio ≠ no tiene convenio', () => {
      it.each([
        [
          'el detalle de la factura',
          () =>
            g8.detalleFactura.mockRejectedValue(
              new ErrorIntegracionG8(null, 'G8 no respondió'),
            ),
        ],
        [
          'las imputaciones del CRM (o falta su usuario)',
          () =>
            crm.imputaciones.mockRejectedValue(
              new ErrorIntegracionG8(null, 'Falta configurar'),
            ),
        ],
      ])(
        'si falla %s: el resumen lo dice y la factura no se cobra (503)',
        async (_caso, fallar) => {
          fallar();

          const r = await service.resumen({ rut: '123456785' }, ENCENDIDOS);
          expect(r.facturas?.[0]).toMatchObject({
            id_factura: 101,
            convenio_no_disponible: true,
          });
          expect(r.facturas?.[0].convenios).toBeUndefined();

          await expect(pagar({})).rejects.toBeInstanceOf(
            ServiceUnavailableException,
          );
          expect(webpay.crear).not.toHaveBeenCalled();
        },
      );

      it('si el CRM confirma que no tiene convenio: se paga como siempre, sin entrar al CRM', async () => {
        g8.detalleFactura.mockResolvedValue({ convenios: [], pagos: [] });

        const r = await service.resumen({ rut: '123456785' }, ENCENDIDOS);
        expect(r.facturas?.[0]).toEqual({
          id_factura: 101,
          saldo: 14990,
          vence: '2026-10-15',
        });
        await pagar({});

        expect(crm.imputaciones).not.toHaveBeenCalled();
        expect(webpay.crear).toHaveBeenCalledWith(
          expect.stringMatching(/^F101-[0-9a-z]+$/),
          's.firmada',
          14990,
        );
      });
    });

    /**
     * P1 de registro y de concurrencia: el CRM registra el pago con sus
     * imputaciones y estados en una sola transacción (`POST /api/billing/payments`).
     */
    describe('registro en el CRM, en una sola operación', () => {
      const ORDEN_CUOTA = 'F101-C5Q2-ab12cd34';
      /** El detalle G2 de la factura 101: el convenio 5 con sus dos cuotas. */
      const DETALLE = {
        convenios: [
          {
            idConvenio: 5,
            estado: 'APROBADO',
            cuotas: [
              { idCuota: 11, numero: 1 },
              { idCuota: 12, numero: 2 },
            ],
          },
        ],
        pagos: [{ idPago: 9050, codigoTransaccion: null }],
      };
      const conElPago = (codigoTransaccion: string) => ({
        ...DETALLE,
        pagos: [...DETALLE.pagos, { idPago: 9100, codigoTransaccion }],
      });
      const rechazo = (status: number | null) =>
        new ErrorIntegracionG8(status, `G8 respondió ${status}`);
      /** Vuelve de Webpay con el pago aprobado de esa orden. */
      const volver = (ordenCompra = ORDEN_CUOTA, monto = 7990) => {
        webpay.confirmar.mockResolvedValue({ ...APROBADA, ordenCompra, monto });
        return service.retorno({ token_ws: TOKEN }, ENCENDIDOS);
      };

      beforeEach(() => {
        g8.detalleFactura.mockResolvedValue(DETALLE);
        crm.registrarPago.mockResolvedValue({
          idPago: 9002,
          duplicado: false,
        });
      });

      it('una cuota: el CRM la registra en esa cuota, sin pasar por G2, y sale la confirmación', async () => {
        const url = await volver();

        expect(g8.detalleFactura).toHaveBeenCalledWith(1, 101);
        expect(crm.registrarPago).toHaveBeenCalledWith({
          idEmpresa: 1,
          idFactura: 101,
          imputar: { idCuota: 12 },
          monto: 7990,
          fechaPago: '2026-10-29T16:41:21.063Z',
          codigoAutorizacion: '1213',
          codigoTransaccion: ORDEN_CUOTA,
          pasarela: 'webpay',
        });
        expect(g8.registrarPago).not.toHaveBeenCalled();
        expect(confirmacion.confirmar).toHaveBeenCalledWith(
          expect.objectContaining({ idPago: 9002, monto: 7990 }),
        );
        expect(auditoria('PAGO_CUOTA_POR_IMPUTAR')).toBeUndefined();
        expect(url).toBe(`${RESULTADO}?resultado=aprobado&token_ws=${TOKEN}`);
      });

      it('la factura completa: el CRM la reparte entre las cuotas del convenio', async () => {
        await volver('F101-C5Q0-ab12cd34', 14990);

        expect(crm.registrarPago).toHaveBeenCalledWith(
          expect.objectContaining({ imputar: { idConvenio: 5 }, monto: 14990 }),
        );
      });

      it('reintento o recarga: se manda lo mismo, el CRM dice que ya lo tiene y no se confirma otra vez', async () => {
        await volver();
        // La segunda vez el commit falla, y los datos los da el estado.
        webpay.estado.mockResolvedValue({
          ...APROBADA,
          ordenCompra: ORDEN_CUOTA,
          monto: 7990,
        });
        webpay.confirmar.mockRejectedValue(new Error('ya confirmada'));
        crm.registrarPago.mockResolvedValue({ idPago: 9002, duplicado: true });
        g8.detalleFactura.mockResolvedValue(conElPago(ORDEN_CUOTA));

        const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

        const [primero, segundo] = crm.registrarPago.mock.calls;
        expect(segundo).toEqual(primero);
        expect(webpay.anular).not.toHaveBeenCalled();
        expect(confirmacion.confirmar).toHaveBeenCalledTimes(1);
        expect(url).toContain('resultado=aprobado');
      });

      it('409 con el mismo código en la factura (datos distintos): no se da por registrado ni se anula', async () => {
        crm.registrarPago.mockRejectedValue(rechazo(409));
        g8.detalleFactura.mockResolvedValue(conElPago(ORDEN_CUOTA));

        const url = await volver();

        expect(webpay.anular).not.toHaveBeenCalled();
        expect(confirmacion.confirmar).not.toHaveBeenCalled();
        expect(url).toContain('resultado=pendiente');
      });

      it.each([
        ['supera el saldo de la cuota, porque otro pago la ganó (400)', 400],
        ['la factura no existe (404)', 404],
        ['no es válido (422)', 422],
      ])('el CRM lo rechaza, %s: se anula', async (_caso, status) => {
        crm.registrarPago.mockRejectedValue(rechazo(status));

        const url = await volver();

        expect(webpay.anular).toHaveBeenCalledWith(TOKEN, 7990);
        expect(auditoria('PAGO_ANULADO')?.data.valor_nuevo).toMatchObject({
          codigoTransaccion: ORDEN_CUOTA,
          idConvenio: 5,
          cuota: 2,
          status_g8: status,
          anulado: true,
        });
        expect(confirmacion.confirmar).not.toHaveBeenCalled();
        expect(url).toBe(`${RESULTADO}?resultado=anulado&token_ws=${TOKEN}`);
      });

      it('la cuota ya no está en el convenio: no se registra y se anula', async () => {
        g8.detalleFactura.mockResolvedValue({ ...DETALLE, convenios: [] });

        const url = await volver();

        expect(crm.registrarPago).not.toHaveBeenCalled();
        expect(webpay.anular).toHaveBeenCalledWith(TOKEN, 7990);
        expect(url).toContain('resultado=anulado');
      });

      it.each([
        [
          'el CRM rechaza el usuario del Portal (401)',
          () => crm.registrarPago.mockRejectedValue(rechazo(401)),
        ],
        [
          'el usuario del Portal no tiene permiso (403)',
          () => crm.registrarPago.mockRejectedValue(rechazo(403)),
        ],
        [
          'el CRM lo rechaza (400), pero el cargo ya figura en la factura',
          () => {
            crm.registrarPago.mockRejectedValue(rechazo(400));
            g8.detalleFactura.mockResolvedValue(conElPago(ORDEN_CUOTA));
          },
        ],
        [
          'el CRM lo rechaza (400) y no se puede comprobar en la factura',
          () => {
            crm.registrarPago.mockRejectedValue(rechazo(400));
            g8.detalleFactura
              .mockResolvedValueOnce(DETALLE)
              .mockRejectedValueOnce(rechazo(null));
          },
        ],
        [
          'el CRM no responde',
          () => crm.registrarPago.mockRejectedValue(rechazo(null)),
        ],
        [
          'el CRM falla (5xx)',
          () => crm.registrarPago.mockRejectedValue(rechazo(502)),
        ],
        [
          'no se puede leer la factura',
          () => g8.detalleFactura.mockRejectedValue(rechazo(null)),
        ],
        [
          'responde 409 (otro retorno puede estar registrándolo)',
          () => crm.registrarPago.mockRejectedValue(rechazo(409)),
        ],
      ])(
        '%s: pudo quedar registrado, así que no se anula y queda pendiente',
        async (_caso, preparar) => {
          preparar();

          const url = await volver();

          expect(webpay.anular).not.toHaveBeenCalled();
          expect(
            auditoria('PAGO_SIN_REGISTRAR')?.data.valor_nuevo,
          ).toMatchObject({
            codigoTransaccion: ORDEN_CUOTA,
            idConvenio: 5,
            cuota: 2,
          });
          expect(url).toContain('resultado=pendiente');
        },
      );

      it('una factura sin convenio sigue por G2, sin entrar al CRM', async () => {
        await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

        expect(g8.registrarPago).toHaveBeenCalled();
        expect(g8.detalleFactura).not.toHaveBeenCalled();
        expect(crm.registrarPago).not.toHaveBeenCalled();
      });
    });
  });

  // ─── Resumen ─────────────────────────────────────────────────────────────

  describe('resumen', () => {
    it('por RUT: la cuenta, el saldo de G8 y solo las facturas que G8 deja pagar', async () => {
      const r = await service.resumen({ rut: '12345678-5' }, ENCENDIDOS);

      expect(prisma.cliente.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { rut: { in: ['123456785', '12345678-5'] } },
        }),
      );
      expect(saldos.facturasDe).toHaveBeenCalledWith(
        expect.objectContaining({ idCliente: 10 }),
      );
      expect(r).toEqual({
        encontrado: true,
        cliente: { nombre: 'Ana Pérez', rut: 'XX.XXX.678-5' },
        saldo: 19990,
        facturas: [{ id_factura: 101, saldo: 14990, vence: '2026-10-15' }],
        medios: [expect.objectContaining({ id: 'webpay', disponible: true })],
      });
    });

    it('sin el registro de pagos de G8, Webpay se muestra como no disponible', async () => {
      const r = await service.resumen(
        { rut: '123456785' },
        { pasarela: true, registro: false },
      );

      expect(r.medios).toContainEqual(
        expect.objectContaining({ id: 'webpay', disponible: false }),
      );
    });

    it('por enlace firmado (aviso de corte o portal)', async () => {
      await service.resumen({ t: 'p.a.b.c.d' });

      expect(enlaces.verificarEnlacePago).toHaveBeenCalledWith('p.a.b.c.d');
      expect(prisma.cliente.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id_cliente: 10 } }),
      );
    });

    it('un enlace alterado o vencido es como una cuenta que no existe', async () => {
      enlaces.verificarEnlacePago.mockReturnValue(null);

      const r = await service.resumen({ t: 'falso' });

      expect(r).toEqual({
        encontrado: false,
        cliente: null,
        saldo: null,
        facturas: null,
        medios: [],
      });
      expect(prisma.cliente.findUnique).not.toHaveBeenCalled();
      expect(prisma.cliente.findFirst).not.toHaveBeenCalled();
    });

    it('cuenta que no existe: no se le pregunta a G8', async () => {
      prisma.cliente.findFirst.mockResolvedValue(null);

      const r = await service.resumen({ rut: '123456785' });

      expect(r.encontrado).toBe(false);
      expect(saldos.facturasDe).not.toHaveBeenCalled();
    });

    it('sin el saldo de G8, ni saldo ni facturas: nunca un total inventado', async () => {
      saldos.facturasDe.mockResolvedValue(null);

      const r = await service.resumen({ rut: '123456785' });

      expect(r.saldo).toBeNull();
      expect(r.facturas).toBeNull();
    });

    it('la deuda la calcula G8: mientras no confirme su deploy, no se le pregunta', async () => {
      const facturas = { facturas: jest.fn() };
      const real = new SaldoClienteService(
        prisma as unknown as PrismaService,
        facturas as unknown as G8IntegracionService,
      );

      await expect(real.saldoDe({ idCliente: 10 }, false)).resolves.toBeNull();
      expect(facturas.facturas).not.toHaveBeenCalled();
    });
  });

  // ─── Iniciar: precondición, Excepción 1 y la transacción ─────────────────

  describe('iniciar', () => {
    it('cuenta que no existe: 404', async () => {
      prisma.cliente.findFirst.mockResolvedValue(null);

      await expect(
        service.iniciar({ rut: '123456785' }, 101, 'webpay', ENCENDIDOS),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sin el saldo de G8 no hay "deuda pendiente identificada": no se cobra nada', async () => {
      saldos.facturasDe.mockResolvedValue(null);

      await expect(
        service.iniciar({ rut: '123456785' }, 101, 'webpay', ENCENDIDOS),
      ).rejects.toThrow('No pudimos obtener tu deuda en este momento');
      expect(webpay.crear).not.toHaveBeenCalled();
    });

    it.each([
      ['que no es del cliente', 999],
      ['que G8 no deja pagar', 102],
      ['sin saldo', 103],
    ])('una factura %s: 409', async (_caso, idFactura) => {
      await expect(
        service.iniciar({ rut: '123456785' }, idFactura, 'webpay', ENCENDIDOS),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(webpay.crear).not.toHaveBeenCalled();
    });

    it.each([
      ['sin pasarela', { pasarela: false, registro: true }],
      ['sin el registro de pagos de G8', { pasarela: true, registro: false }],
    ])(
      'Excepción 1 %s: Webpay no puede utilizarse temporalmente',
      async (_caso, interruptores) => {
        const intento = service.iniciar(
          { rut: '123456785' },
          101,
          'webpay',
          interruptores,
        );

        await expect(intento).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        await expect(intento).rejects.toThrow(
          'Webpay no puede utilizarse temporalmente',
        );
        expect(webpay.crear).not.toHaveBeenCalled();
      },
    );

    it('crea la transacción por el saldo de G8 de esa factura, con la sesión firmada', async () => {
      const r = await service.iniciar(
        { rut: '123456785' },
        101,
        'webpay',
        ENCENDIDOS,
      );

      expect(enlaces.firmarSesionPago).toHaveBeenCalledWith(SESION);
      const [orden, sesion, monto] = webpay.crear.mock.calls[0];
      expect(orden).toMatch(/^F101-[0-9a-z]+$/);
      expect(sesion).toBe('s.firmada');
      expect(monto).toBe(14990);
      expect(r).toEqual({
        url: 'https://webpay3gint.transbank.cl/webpayserver/initTransaction',
        token: TOKEN,
      });
    });

    it('si Webpay no responde: Excepción 1', async () => {
      webpay.crear.mockRejectedValue(new Error('Webpay no respondió'));

      await expect(
        service.iniciar({ rut: '123456785' }, 101, 'webpay', ENCENDIDOS),
      ).rejects.toThrow('Webpay no puede utilizarse temporalmente');
    });

    it('un cliente sin empresa no se puede registrar en G8: Excepción 1', async () => {
      prisma.cliente.findFirst.mockResolvedValue({ ...ANA, id_empresa: null });

      await expect(
        service.iniciar({ rut: '123456785' }, 101, 'webpay', ENCENDIDOS),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(webpay.crear).not.toHaveBeenCalled();
    });
  });

  // ─── Retorno de Webpay ───────────────────────────────────────────────────

  describe('retorno', () => {
    it('aprobado: se le manda a G8 el pago exacto y sale la confirmación del CU-69', async () => {
      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(webpay.confirmar).toHaveBeenCalledWith(TOKEN);
      expect(g8.registrarPago).toHaveBeenCalledWith({
        requestId: idPedidoPago('F101-mh2k9x1a2b3c'),
        idEmpresa: 1,
        idFactura: 101,
        monto: 14990,
        fechaPago: '2026-10-29T16:41:21.063Z',
        codigoAutorizacion: '1213',
        codigoTransaccion: 'F101-mh2k9x1a2b3c',
        pasarela: 'webpay',
      });
      expect(confirmacion.confirmar).toHaveBeenCalledTimes(1);
      expect(confirmacion.confirmar).toHaveBeenCalledWith({
        // El id que devuelve G8: con él se arma el comprobante adjunto.
        idPago: 9001,
        idCliente: 10,
        monto: 14990,
        fecha: new Date('2026-10-29T16:41:21.063Z'),
        codigoAutorizacion: '1213',
      });
      expect(url).toBe(`${RESULTADO}?resultado=aprobado&token_ws=${TOKEN}`);
      // SC-278: el aviso lleva los mismos datos con que se registró.
      expect(avisos.confirmar).toHaveBeenCalledWith(
        g8.registrarPago.mock.calls[0][0],
        9001,
      );
    });

    it('un cliente de Cable Mágico vuelve a la pantalla de resultado de su sitio', async () => {
      enlaces.verificarSesionPago.mockReturnValue({ ...SESION, idEmpresa: 2 });

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(url).toBe(
        `https://portal.test/cable-magico/pagar/resultado?resultado=aprobado&token_ws=${TOKEN}`,
      );
    });

    it('un cliente de Cable Mágico que anula en Webpay también vuelve a su sitio', async () => {
      enlaces.verificarSesionPago.mockReturnValue({ ...SESION, idEmpresa: 2 });

      const url = await service.retorno(
        {
          TBK_TOKEN: TOKEN,
          TBK_ORDEN_COMPRA: 'F101-x',
          TBK_ID_SESION: 's.firmada',
        },
        ENCENDIDOS,
      );

      expect(url).toBe(
        'https://portal.test/cable-magico/pagar/resultado?resultado=cancelado',
      );
    });

    it('si G8 ya lo tenía (duplicado), no se confirma de nuevo', async () => {
      g8.registrarPago.mockResolvedValue({ idPago: 9001, duplicado: true });

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(confirmacion.confirmar).not.toHaveBeenCalled();
      // SC-278: pero se recupera el aviso, por si había quedado a medias.
      expect(avisos.confirmar).toHaveBeenCalledTimes(1);
      expect(url).toContain('resultado=aprobado');
    });

    it('un pago que G8 no registró no se avisa (SC-278)', async () => {
      g8.registrarPago.mockRejectedValue(new ErrorIntegracionG8(null, 'corte'));

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(url).toContain('resultado=pendiente');
      expect(avisos.confirmar).not.toHaveBeenCalled();
    });

    it('al recargar, el commit falla pero el estado dice cómo terminó', async () => {
      webpay.confirmar.mockRejectedValue(new Error('ya confirmada'));

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(webpay.estado).toHaveBeenCalledWith(TOKEN);
      expect(g8.registrarPago).toHaveBeenCalled();
      expect(url).toContain('resultado=aprobado');
    });

    it.each([
      ['FAILED', { estado: 'FAILED', codigoRespuesta: -1 }],
      ['autorización con código distinto de 0', { codigoRespuesta: -1 }],
    ])(
      'Excepción 3, %s: rechazado, y no se le manda nada a G8',
      async (_caso, cambio) => {
        webpay.confirmar.mockResolvedValue({ ...APROBADA, ...cambio });

        const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

        expect(g8.registrarPago).not.toHaveBeenCalled();
        expect(url).toBe(`${RESULTADO}?resultado=rechazado&token_ws=${TOKEN}`);
      },
    );

    it('si Webpay no responde ni al commit ni al estado: error', async () => {
      webpay.confirmar.mockRejectedValue(new Error('caído'));
      webpay.estado.mockRejectedValue(new Error('caído'));

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(g8.registrarPago).not.toHaveBeenCalled();
      expect(url).toBe(`${RESULTADO}?resultado=error`);
    });

    it('una transacción que no creó el portal no se registra', async () => {
      enlaces.verificarSesionPago.mockReturnValue(null);

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(g8.registrarPago).not.toHaveBeenCalled();
      expect(url).toBe(`${RESULTADO}?resultado=error`);
    });

    it.each([
      [
        'anuló en el formulario',
        {
          TBK_TOKEN: TOKEN,
          TBK_ORDEN_COMPRA: 'F101-x',
          TBK_ID_SESION: 's.firmada',
        },
        'anulado',
      ],
      [
        'se le acabó el tiempo',
        { TBK_ORDEN_COMPRA: 'F101-x', TBK_ID_SESION: 's.firmada' },
        'tiempo_agotado',
      ],
      [
        'falló el formulario',
        {
          token_ws: TOKEN,
          TBK_TOKEN: TOKEN,
          TBK_ORDEN_COMPRA: 'F101-x',
          TBK_ID_SESION: 's.firmada',
        },
        'error_formulario',
      ],
    ])(
      'Excepción 2, el cliente %s: no se confirma y queda el intento no completado',
      async (_caso, datos, motivo) => {
        const url = await service.retorno(datos, ENCENDIDOS);

        expect(webpay.confirmar).not.toHaveBeenCalled();
        expect(g8.registrarPago).not.toHaveBeenCalled();
        expect(auditoria('PAGO_NO_COMPLETADO')?.data).toMatchObject({
          id_entidad_afectada: 10,
          valor_nuevo: { orden: 'F101-x', id_factura: 101, motivo },
        });
        expect(url).toBe(`${RESULTADO}?resultado=cancelado`);
      },
    );

    it('un intento no completado con una sesión ajena no se registra', async () => {
      enlaces.verificarSesionPago.mockReturnValue(null);

      await service.retorno(
        { TBK_ORDEN_COMPRA: 'F101-x', TBK_ID_SESION: 'falsa' },
        ENCENDIDOS,
      );

      expect(prisma.log_auditoria.create).not.toHaveBeenCalled();
    });

    it.each([
      ['sin nada', {}],
      ['con un token que no es de Webpay', { token_ws: '<script>' }],
      ['con un parámetro repetido', { token_ws: [TOKEN, TOKEN] }],
    ])('un retorno %s: error', async (_caso, datos) => {
      const url = await service.retorno(datos, ENCENDIDOS);

      expect(webpay.confirmar).not.toHaveBeenCalled();
      expect(url).toBe(`${RESULTADO}?resultado=error`);
    });

    it('G8 lo rechaza (422): se anula en Webpay y no se confirma', async () => {
      g8.registrarPago.mockRejectedValue(
        new ErrorIntegracionG8(422, 'G8 respondió 422'),
      );

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(webpay.anular).toHaveBeenCalledWith(TOKEN, 14990);
      expect(confirmacion.confirmar).not.toHaveBeenCalled();
      expect(auditoria('PAGO_ANULADO')?.data.valor_nuevo).toMatchObject({
        idFactura: 101,
        codigoAutorizacion: '1213',
        status_g8: 422,
        anulado: true,
      });
      expect(url).toBe(`${RESULTADO}?resultado=anulado&token_ws=${TOKEN}`);
    });

    it.each([
      [
        'el cargo ya figura en la factura',
        () =>
          g8.detalleFactura.mockResolvedValue({
            convenios: [],
            pagos: [{ idPago: 9001, codigoTransaccion: APROBADA.ordenCompra }],
          }),
      ],
      [
        'no se puede comprobar',
        () =>
          g8.detalleFactura.mockRejectedValue(
            new ErrorIntegracionG8(404, 'G8 respondió 404'),
          ),
      ],
    ])(
      'G8 lo rechaza (422), pero %s: no se anula y queda pendiente',
      async (_caso, preparar) => {
        preparar();
        g8.registrarPago.mockRejectedValue(
          new ErrorIntegracionG8(422, 'G8 respondió 422'),
        );

        const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

        expect(webpay.anular).not.toHaveBeenCalled();
        expect(auditoria('PAGO_SIN_REGISTRAR')?.data.valor_nuevo).toMatchObject(
          {
            status_g8: 422,
            motivo: expect.stringContaining('figura en la factura'),
          },
        );
        expect(url).toContain('resultado=pendiente');
      },
    );

    it.each([
      ['la fecha', { fecha: null }],
      ['el código de autorización', { codigoAutorizacion: null }],
    ])(
      'Webpay aprueba sin %s: no se inventa, no se registra y queda pendiente',
      async (_caso, cambio) => {
        webpay.confirmar.mockResolvedValue({ ...APROBADA, ...cambio });

        const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

        expect(g8.registrarPago).not.toHaveBeenCalled();
        expect(webpay.anular).not.toHaveBeenCalled();
        expect(auditoria('PAGO_SIN_REGISTRAR')).toBeDefined();
        expect(url).toContain('resultado=pendiente');
      },
    );

    it('G8 lo rechaza y Webpay no deja anular: queda para revisar', async () => {
      g8.registrarPago.mockRejectedValue(
        new ErrorIntegracionG8(422, 'G8 respondió 422'),
      );
      webpay.anular.mockResolvedValue(false);

      const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

      expect(auditoria('PAGO_SIN_REGISTRAR')).toBeDefined();
      expect(url).toContain('resultado=pendiente');
    });

    it.each([
      ['no responde', null],
      ['falla (5xx)', 502],
      ['responde conflicto (409)', 409],
      ['rechaza nuestra clave (401)', 401],
      ['no nos da permiso (403)', 403],
    ])(
      'G8 %s: pudo quedar registrado, así que no se anula',
      async (_caso, status) => {
        g8.registrarPago.mockRejectedValue(
          new ErrorIntegracionG8(status, 'G8 no respondió'),
        );

        const url = await service.retorno({ token_ws: TOKEN }, ENCENDIDOS);

        expect(webpay.anular).not.toHaveBeenCalled();
        expect(auditoria('PAGO_SIN_REGISTRAR')?.data.valor_nuevo).toMatchObject(
          {
            requestId: idPedidoPago('F101-mh2k9x1a2b3c'),
            codigoTransaccion: 'F101-mh2k9x1a2b3c',
            status_g8: status,
          },
        );
        expect(url).toContain('resultado=pendiente');
      },
    );

    it('sin el registro de G8 no se le manda nada: queda pendiente', async () => {
      const url = await service.retorno(
        { token_ws: TOKEN },
        { pasarela: true, registro: false },
      );

      expect(g8.registrarPago).not.toHaveBeenCalled();
      expect(auditoria('PAGO_SIN_REGISTRAR')).toBeDefined();
      expect(url).toContain('resultado=pendiente');
    });
  });

  // ─── Resultado para la pantalla ──────────────────────────────────────────

  describe('resultado', () => {
    it('lo que dice Transbank de un pago aprobado', async () => {
      await expect(service.resultado(TOKEN)).resolves.toEqual({
        estado: 'aprobado',
        monto: 14990,
        fecha: '2026-10-29T16:41:21.063Z',
        codigo_autorizacion: '1213',
        orden: 'F101-mh2k9x1a2b3c',
        id_factura: 101,
      });
      expect(webpay.estado).toHaveBeenCalledWith(TOKEN);
    });

    it('rechazado o anulado: sin código de autorización', async () => {
      webpay.estado.mockResolvedValue({ ...APROBADA, estado: 'REVERSED' });

      await expect(service.resultado(TOKEN)).resolves.toMatchObject({
        estado: 'anulado',
        codigo_autorizacion: null,
      });
    });

    it('una transacción que no creó el portal: 404', async () => {
      enlaces.verificarSesionPago.mockReturnValue(null);

      await expect(service.resultado(TOKEN)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('si Webpay no responde: 503', async () => {
      webpay.estado.mockRejectedValue(new Error('caído'));

      await expect(service.resultado(TOKEN)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  // ─── Identificadores del pago ────────────────────────────────────────────

  describe('identificadores', () => {
    it('la orden de compra cabe en Webpay (26) y usa solo caracteres que acepta', () => {
      const orden = ordenDeCompra(2_147_483_647);

      expect(orden.length).toBeLessThanOrEqual(26);
      expect(orden).toMatch(/^[A-Za-z0-9|_=&%.,~:/?[+!@()>-]+$/);
    });

    it('la orden de compra es única para la misma factura', () => {
      expect(ordenDeCompra(101)).not.toBe(ordenDeCompra(101));
    });

    it('el request_id para G8 es un UUID que sale siempre igual de la misma orden', () => {
      const id = idPedidoPago('F101-mh2k9x1a2b3c');

      expect(id).toBe(idPedidoPago('F101-mh2k9x1a2b3c'));
      expect(id).not.toBe(idPedidoPago('F101-otra'));
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    });
  });

  // ─── Lo que se acepta desde afuera ───────────────────────────────────────

  describe('validación', () => {
    it('exige exactamente un identificador', () => {
      expect(IdentificadorPagoDto.safeParse({}).success).toBe(false);
      expect(
        IdentificadorPagoDto.safeParse({ rut: '123456785', t: 'p.a.b.c.d' })
          .success,
      ).toBe(false);
      expect(IdentificadorPagoDto.safeParse({ t: 'p.a.b.c.d' }).success).toBe(
        true,
      );
    });

    it('rechaza un RUT con dígito verificador incorrecto', () => {
      expect(IdentificadorPagoDto.safeParse({ rut: '123456780' }).success).toBe(
        false,
      );
    });

    it('se paga una factura entera: no hay campo de monto', () => {
      const r = IniciarPagoDto.parse({
        rut: '123456785',
        id_factura: 101,
        medio: 'webpay',
        monto: 1000,
      });

      expect(r).not.toHaveProperty('monto');
    });

    it('exige la factura (G8, 02-10, §4: id_factura obligatorio)', () => {
      expect(
        IniciarPagoDto.safeParse({ rut: '123456785', medio: 'webpay' }).success,
      ).toBe(false);
      expect(
        IniciarPagoDto.safeParse({
          rut: '123456785',
          id_factura: -1,
          medio: 'webpay',
        }).success,
      ).toBe(false);
    });

    it.each(['paypal', 'mercadopago'])(
      'solo acepta Webpay: "%s" no (Mercado Pago no se construye)',
      (medio) => {
        expect(
          IniciarPagoDto.safeParse({
            rut: '123456785',
            id_factura: 101,
            medio,
          }).success,
        ).toBe(false);
      },
    );

    it('del retorno de Webpay solo acepta tokens alfanuméricos de hasta 64', () => {
      expect(RetornoWebpayDto.safeParse({ token_ws: TOKEN }).success).toBe(
        true,
      );
      expect(
        RetornoWebpayDto.safeParse({ token_ws: `${TOKEN}0` }).success,
      ).toBe(false);
      expect(RetornoWebpayDto.safeParse({ token_ws: 'a b' }).success).toBe(
        false,
      );
    });
  });

  it('enmascara el RUT: lo justo para que el cliente reconozca su cuenta', () => {
    expect(enmascararRut('123456785')).toBe('XX.XXX.678-5');
    expect(enmascararRut('93456787')).toBe('X.XXX.678-7');
  });
});

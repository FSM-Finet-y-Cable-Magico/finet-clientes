import {
  jest,
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
} from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import {
  ErrorIntegracionG8,
  G8IntegracionService,
} from './g8-integracion.service.js';

const API_KEY = 'b'.repeat(64);

/** El ejemplo de la respuesta complementaria de G8 (02-10-2026, §2), tal cual. */
const FACTURAS_EJEMPLO_G8 = {
  items: [
    {
      idFactura: 101,
      idContrato: 456,
      monto: 19990,
      fechaLimitePago: '2026-10-10',
      pagado: 5000,
      saldo: 14990,
      saldoFavor: 0,
      saldoExigible: 14990,
      fechaVencimientoEfectiva: '2026-10-15',
      diasAtraso: 0,
      estadoCalculado: 'Parcial',
      aceptaPagos: true,
    },
  ],
};

const respuesta = (status: number, cuerpo: unknown) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

/** Los contratos S2S de G8 de su respuesta del 02-10. */
describe('G8IntegracionService', () => {
  let service: G8IntegracionService;
  let config: Record<string, string | undefined>;
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    config = {
      INTEGRACION_G8_API_URL: 'https://g8.test/',
      INTEGRACION_G8_API_KEY: API_KEY,
    };
    service = new G8IntegracionService({
      get: (k: string) => config[k],
    } as unknown as ConfigService);
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  describe('facturas (§2)', () => {
    it('pide las de un cliente dentro de su empresa, con la clave en X-API-KEY', async () => {
      fetchMock.mockResolvedValue(respuesta(200, FACTURAS_EJEMPLO_G8));

      const facturas = await service.facturas({ idEmpresa: 1, idCliente: 123 });

      expect(facturas).toEqual([
        {
          idFactura: 101,
          saldoExigible: 14990,
          fechaVencimientoEfectiva: '2026-10-15',
          aceptaPagos: true,
        },
      ]);
      const [url, init] = fetchMock.mock.calls[0];
      expect((url as URL).href).toBe(
        'https://g8.test/api/integrations/g2/invoices?id_empresa=1&id_cliente=123',
      );
      expect(init?.method).toBe('GET');
      expect((init?.headers as Record<string, string>)['X-API-KEY']).toBe(
        API_KEY,
      );
      expect(init?.redirect).toBe('error');
    });

    it('sin vencimiento efectivo ni aceptaPagos, la factura igual se lee (con null)', async () => {
      fetchMock.mockResolvedValue(
        respuesta(200, { items: [{ idFactura: 7, saldoExigible: 1000 }] }),
      );

      await expect(
        service.facturas({ idEmpresa: 1, idCliente: 123 }),
      ).resolves.toEqual([
        {
          idFactura: 7,
          saldoExigible: 1000,
          fechaVencimientoEfectiva: null,
          aceptaPagos: null,
        },
      ]);
    });

    it('una respuesta sin `items` o sin `saldoExigible` es un error, no "sin deuda"', async () => {
      fetchMock.mockResolvedValue(
        respuesta(200, { items: [{ idFactura: 101, saldo: 14990 }] }),
      );

      await expect(
        service.facturas({ idEmpresa: 1, idCliente: 123 }),
      ).rejects.toBeInstanceOf(ErrorIntegracionG8);
    });

    it('un 5xx se reintenta una vez', async () => {
      fetchMock
        .mockResolvedValueOnce(respuesta(503, {}))
        .mockResolvedValueOnce(respuesta(200, FACTURAS_EJEMPLO_G8));

      await expect(
        service.facturas({ idEmpresa: 1, idCliente: 123 }),
      ).resolves.toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('un 4xx no se reintenta y se informa con su código', async () => {
      fetchMock.mockResolvedValue(respuesta(403, { message: 'scope' }));

      await expect(
        service.facturas({ idEmpresa: 3, idCliente: 123 }),
      ).rejects.toMatchObject({ status: 403 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('si G8 no responde, el error no trae la clave', async () => {
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));

      const error = await service
        .facturas({ idEmpresa: 1, idCliente: 123 })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorIntegracionG8);
      expect((error as ErrorIntegracionG8).status).toBeNull();
      expect((error as Error).message).not.toContain(API_KEY);
    });

    it('sin configuración no se llama y se nombra la variable, no su valor', async () => {
      config.INTEGRACION_G8_API_KEY = undefined;

      await expect(
        service.facturas({ idEmpresa: 1, idCliente: 123 }),
      ).rejects.toThrow('Falta configurar INTEGRACION_G8_API_KEY');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('informarResultadoWifi (§12)', () => {
    const INFORME = {
      idTicket: 77,
      idEmpresa: 1,
      requestId: '47fa3f36-9f27-4a77-a3e0-0f602c080426',
      traceId: 'd80359ef-8999-46d8-80e6-699215f783c2',
      resultado: 'REQUIERE_ATENCION_MANUAL' as const,
      detalleSaneado: 'Solicitud registrada para atención por técnico.',
    };

    it('manda el body del contrato de G8 a la ruta del ticket', async () => {
      fetchMock.mockResolvedValue(respuesta(200, { success: true }));

      await service.informarResultadoWifi(INFORME);

      const [url, init] = fetchMock.mock.calls[0];
      expect((url as URL).href).toBe(
        'https://g8.test/api/integrations/g2/tickets/77/wifi-result',
      );
      expect(init?.method).toBe('POST');
      // El request de referencia del §12 de G8, campo por campo.
      expect(JSON.parse(init?.body as string)).toEqual({
        request_id: INFORME.requestId,
        trace_id: INFORME.traceId,
        id_empresa: 1,
        resultado: 'REQUIERE_ATENCION_MANUAL',
        detalle_saneado: 'Solicitud registrada para atención por técnico.',
      });
      expect((init?.headers as Record<string, string>)['X-API-KEY']).toBe(
        API_KEY,
      );
    });

    it('tras un corte reintenta con el mismo body (mismo request_id)', async () => {
      fetchMock
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockResolvedValueOnce(respuesta(200, { success: true }));

      await service.informarResultadoWifi(INFORME);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][1]?.body).toBe(
        fetchMock.mock.calls[0][1]?.body,
      );
    });

    it('un rechazo de G8 se informa con su código', async () => {
      fetchMock.mockResolvedValue(respuesta(409, { message: 'conflicto' }));

      await expect(
        service.informarResultadoWifi(INFORME),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  describe('detalleFactura (sc-87)', () => {
    /** `GET …/g2/invoices/101?id_empresa=1` del CRM (`e4e4239`), recortado. */
    const DETALLE = {
      idFactura: 101,
      monto: '14990.00',
      saldoExigible: 7990,
      convenios: [
        {
          idConvenio: 5,
          idEmpresa: 1,
          estado: 'APROBADO',
          fechaAprobacion: '2026-10-01T20:00:00.000Z',
          fechaRegistro: '2026-10-01T19:00:00.000Z',
          cuotas: [
            {
              idCuota: 11,
              numero: 1,
              monto: '7000.00',
              fechaVencimiento: '2026-11-05T00:00:00.000Z',
              estado: 'PAGADA',
            },
            {
              idCuota: 12,
              numero: 2,
              monto: '7990.00',
              fechaVencimiento: '2026-12-05T00:00:00.000Z',
              estado: 'PENDIENTE',
            },
          ],
        },
      ],
      pagos: [
        {
          idPago: 9100,
          monto: '7000.00',
          fechaPago: '2026-11-01T12:00:00.000Z',
          pasarela: 'webpay',
          codigoTransaccion: 'F101-C5Q1-ab12cd34',
        },
        {
          idPago: 9050,
          monto: '5000.00',
          fechaPago: '2026-10-20T12:00:00.000Z',
          pasarela: 'Caja',
          codigoTransaccion: null,
        },
      ],
      prorrogas: [],
      cargos: [],
    };

    it('lee los convenios con sus cuotas y los pagos con su código de transacción', async () => {
      fetchMock.mockResolvedValue(respuesta(200, DETALLE));

      const detalle = await service.detalleFactura(1, 101);

      const [url, init] = fetchMock.mock.calls[0];
      expect((url as URL).href).toBe(
        'https://g8.test/api/integrations/g2/invoices/101?id_empresa=1',
      );
      expect((init?.headers as Record<string, string>)['X-API-KEY']).toBe(
        API_KEY,
      );
      expect(detalle).toEqual({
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
        pagos: [
          { idPago: 9100, codigoTransaccion: 'F101-C5Q1-ab12cd34' },
          { idPago: 9050, codigoTransaccion: null },
        ],
      });
    });

    it('solo exige lo que usa: si cambia otro campo, las facturas se siguen pagando', async () => {
      fetchMock.mockResolvedValue(
        respuesta(200, {
          convenios: [
            {
              idConvenio: 5,
              estado: 'APROBADO',
              cuotas: [{ idCuota: 12, numero: 2 }],
            },
          ],
          pagos: [{ idPago: 9100 }],
        }),
      );

      await expect(service.detalleFactura(1, 101)).resolves.toEqual({
        convenios: [
          {
            idConvenio: 5,
            estado: 'APROBADO',
            cuotas: [{ idCuota: 12, numero: 2 }],
          },
        ],
        pagos: [{ idPago: 9100, codigoTransaccion: null }],
      });
    });

    it('sin los convenios o sin los pagos es un error: no se sabe si tiene convenio', async () => {
      fetchMock.mockResolvedValue(
        respuesta(200, { idFactura: 101, convenios: [] }),
      );

      await expect(service.detalleFactura(1, 101)).rejects.toMatchObject({
        status: 200,
      });
    });
  });

  describe('consultarDocumentoTributario (SC-278)', () => {
    /** El ejemplo del documento de coordinación del CRM. */
    const DOCUMENTO = {
      id_pago: 9001,
      estado: 'GENERADO',
      motivo: null,
      tipo_documento: 'BOLETA',
      folio: '123456',
      fecha_emision: '2026-10-02',
      email_estado: 'PENDIENTE',
      documento_url: null,
    };

    it('pregunta por el pago dentro de su empresa', async () => {
      fetchMock.mockResolvedValue(
        respuesta(200, { success: true, data: DOCUMENTO }),
      );

      await expect(
        service.consultarDocumentoTributario(1, 9001),
      ).resolves.toEqual({
        estado: 'GENERADO',
        motivo: null,
        tipoDocumento: 'BOLETA',
        folio: '123456',
        fechaEmision: '2026-10-02',
        url: null,
      });
      expect((fetchMock.mock.calls[0][0] as URL).href).toBe(
        'https://g8.test/api/integrations/g2/payments/9001/tax-document?id_empresa=1',
      );
    });

    it.each([
      ['de otro pago', { success: true, data: { ...DOCUMENTO, id_pago: 1 } }],
      ['sin success', { data: DOCUMENTO }],
      ['folio numérico', { success: true, data: { ...DOCUMENTO, folio: 1 } }],
    ])('una respuesta %s es un error', async (_caso, cuerpo) => {
      fetchMock.mockResolvedValue(respuesta(200, cuerpo));

      await expect(
        service.consultarDocumentoTributario(1, 9001),
      ).rejects.toBeInstanceOf(ErrorIntegracionG8);
    });
  });

  describe('informarEventoPago (SC-278)', () => {
    /** El ejemplo de `docs/sc-278-conciliacion-webpay.md` del CRM. */
    const EVENTO = {
      id_evento: 'qa-confirmacion-9001',
      tipo: 'CONFIRMACION' as const,
      id_empresa: 1,
      id_pago: 9001,
      id_factura: 4,
      codigo_transaccion: 'F4-qa001',
      codigo_autorizacion: '123456',
      monto: 19990,
      fecha_pago: '2026-10-02T14:30:00Z',
      estado_webpay: 'AUTHORIZED' as const,
      codigo_respuesta: 0 as const,
    };
    const RECIBIDO = {
      success: true,
      data: {
        id_evento: 'qa-confirmacion-9001',
        id_pago: 9001,
        duplicado: false,
        decision: 'RECEIPT_CANDIDATE',
        ambiente: 'simulate',
      },
    };

    it('manda el aviso tal cual a la ruta del pago', async () => {
      fetchMock.mockResolvedValue(respuesta(200, RECIBIDO));

      await service.informarEventoPago(EVENTO);

      const [url, init] = fetchMock.mock.calls[0];
      expect((url as URL).href).toBe(
        'https://g8.test/api/integrations/g2/payments/9001/events',
      );
      expect(init?.method).toBe('POST');
      expect(JSON.parse(init?.body as string)).toEqual(EVENTO);
    });

    it('un 200 que no confirma ese aviso no cuenta como recibido', async () => {
      fetchMock.mockResolvedValue(respuesta(200, { success: true }));

      await expect(service.informarEventoPago(EVENTO)).rejects.toMatchObject({
        status: 200,
      });
    });
  });

  describe('registrarPago (§4)', () => {
    /** Los valores del request de referencia de G8 (02-10-2026, §4). */
    const PAGO = {
      requestId: '550e8400-e29b-41d4-a716-446655440000',
      idEmpresa: 1,
      idFactura: 101,
      monto: 14990,
      fechaPago: '2026-10-02T18:15:00Z',
      codigoAutorizacion: 'AUTH-987654',
      codigoTransaccion: 'PORTAL-20261002-000001',
      pasarela: 'PORTAL_G2',
    };
    /** La respuesta de referencia del mismo §4. */
    const REGISTRADO = {
      success: true,
      data: {
        id_pago: 9001,
        id_factura: 101,
        monto: 14990,
        fecha_pago: '2026-10-02T18:15:00Z',
        codigo_autorizacion: 'AUTH-987654',
        codigo_transaccion: 'PORTAL-20261002-000001',
        duplicado: false,
        saldo: 0,
        saldo_exigible: 0,
        estado_factura: 'Pagada',
      },
    };

    it('manda el body del contrato de G8 y devuelve el pago registrado', async () => {
      fetchMock.mockResolvedValue(respuesta(200, REGISTRADO));

      const registro = await service.registrarPago(PAGO);

      const [url, init] = fetchMock.mock.calls[0];
      expect((url as URL).href).toBe(
        'https://g8.test/api/integrations/g2/payments',
      );
      expect(init?.method).toBe('POST');
      expect(JSON.parse(init?.body as string)).toEqual({
        request_id: PAGO.requestId,
        id_empresa: 1,
        id_factura: 101,
        monto: 14990,
        fecha_pago: '2026-10-02T18:15:00Z',
        codigo_autorizacion: 'AUTH-987654',
        codigo_transaccion: 'PORTAL-20261002-000001',
        pasarela: 'PORTAL_G2',
      });
      expect((init?.headers as Record<string, string>)['X-API-KEY']).toBe(
        API_KEY,
      );
      expect(registro).toEqual({ idPago: 9001, duplicado: false });
    });

    it('un reintento idéntico vuelve como duplicado', async () => {
      fetchMock.mockResolvedValue(
        respuesta(200, {
          ...REGISTRADO,
          data: { ...REGISTRADO.data, duplicado: true },
        }),
      );

      await expect(service.registrarPago(PAGO)).resolves.toEqual({
        idPago: 9001,
        duplicado: true,
      });
    });

    it('tras un corte reintenta con el mismo request_id', async () => {
      fetchMock
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockResolvedValueOnce(respuesta(200, REGISTRADO));

      await service.registrarPago(PAGO);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][1]?.body).toBe(
        fetchMock.mock.calls[0][1]?.body,
      );
    });

    it('un rechazo de G8 (sobrepago, factura cerrada…) se informa con su código', async () => {
      fetchMock.mockResolvedValue(respuesta(422, { message: 'sobrepago' }));

      await expect(service.registrarPago(PAGO)).rejects.toMatchObject({
        status: 422,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('una respuesta 2xx que no se puede leer es un error: no se sabe si quedó registrado', async () => {
      fetchMock.mockResolvedValue(respuesta(200, { ok: 'quizás' }));

      const intento = service.registrarPago(PAGO);

      await expect(intento).rejects.toBeInstanceOf(ErrorIntegracionG8);
      await expect(intento).rejects.toMatchObject({ status: 200 });
    });
  });
});

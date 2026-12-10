import {
  jest,
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
} from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import { ErrorIntegracionG8 } from './g8-integracion.service.js';
import { G8InternoService } from './g8-interno.service.js';

const CLAVE_FINET = 'clave-finet-que-no-sale';
const CLAVE_CABLE = 'clave-cable-que-no-sale';

/** `GET /api/commercial/agreements/5/allocations` del CRM (`e4e4239`), recortado. */
const IMPUTACIONES = {
  idConvenio: 5,
  idEmpresa: 1,
  idFactura: 101,
  estadoConvenio: 'APROBADO',
  puedeImputar: false,
  cuotas: [
    {
      idCuota: 11,
      numero: 1,
      fechaVencimiento: '2026-12-05T00:00:00.000Z',
      monto: '3500.00',
      imputado: '1000.00',
      saldo: '2500.00',
      estado: 'PARCIAL',
      estadoRegistrado: 'PENDIENTE',
      fechaPago: null,
    },
    {
      idCuota: 12,
      numero: 2,
      fechaVencimiento: '2027-01-05T00:00:00.000Z',
      monto: '3500.00',
      imputado: '0.00',
      saldo: null,
      estado: 'REQUIERE_REVISION',
      estadoRegistrado: 'CANCELADA',
      fechaPago: null,
    },
  ],
  pagos: [],
  operaciones: [],
};

const respuesta = (status: number, cuerpo: unknown) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const href = (url: unknown) => (url instanceof URL ? url.href : String(url));

/** El JSON que se mandó en un pedido. */
const cuerpo = (init?: RequestInit): unknown =>
  JSON.parse(init?.body as string);

/** sc-87: la API interna del CRM, con un usuario del Portal por empresa. */
describe('G8InternoService', () => {
  let service: G8InternoService;
  let config: Record<string, string | undefined>;
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let tokens: number;

  /** El CRM de mentira: entra y responde las imputaciones. */
  function crm(
    imputaciones: () => Response = () => respuesta(200, IMPUTACIONES),
  ) {
    fetchMock.mockImplementation((url) => {
      if (href(url).endsWith('/api/auth/login')) {
        tokens += 1;
        return Promise.resolve(
          respuesta(201, { accessToken: `token-${tokens}`, user: {} }),
        );
      }
      return Promise.resolve(imputaciones());
    });
  }

  const logins = () =>
    fetchMock.mock.calls.filter(([url]) => href(url).endsWith('/auth/login'));

  beforeEach(() => {
    tokens = 0;
    config = {
      INTEGRACION_G8_API_URL: 'https://g8.test/',
      INTEGRACION_G8_FINET_USUARIO: 'portal.finet@g8.test',
      INTEGRACION_G8_FINET_CLAVE: CLAVE_FINET,
      INTEGRACION_G8_CABLE_MAGICO_USUARIO: 'portal.cable@g8.test',
      INTEGRACION_G8_CABLE_MAGICO_CLAVE: CLAVE_CABLE,
    };
    service = new G8InternoService({
      get: (k: string) => config[k],
    } as unknown as ConfigService);
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  it('entra con el usuario de la empresa y lee las imputaciones con su token', async () => {
    crm();

    const leidas = await service.imputaciones(1, 5);

    const [login, pedido] = fetchMock.mock.calls;
    expect(href(login[0])).toBe('https://g8.test/api/auth/login');
    expect(login[1]?.method).toBe('POST');
    expect(cuerpo(login[1])).toEqual({
      email: 'portal.finet@g8.test',
      password: CLAVE_FINET,
    });
    expect(href(pedido[0])).toBe(
      'https://g8.test/api/commercial/agreements/5/allocations',
    );
    expect(pedido[1]?.headers).toMatchObject({
      Authorization: 'Bearer token-1',
    });
    expect(leidas).toEqual({
      estadoConvenio: 'APROBADO',
      cuotas: [
        {
          idCuota: 11,
          numero: 1,
          fechaVencimiento: '2026-12-05T00:00:00.000Z',
          monto: 3500,
          imputado: 1000,
          saldo: 2500,
          estado: 'PARCIAL',
        },
        {
          idCuota: 12,
          numero: 2,
          fechaVencimiento: '2027-01-05T00:00:00.000Z',
          monto: 3500,
          imputado: 0,
          saldo: null,
          estado: 'REQUIERE_REVISION',
        },
      ],
    });
  });

  it('reutiliza el token: un segundo pedido no vuelve a entrar', async () => {
    crm();

    await service.imputaciones(1, 5);
    await service.imputaciones(1, 6);

    expect(logins()).toHaveLength(1);
  });

  it('dos pedidos a la vez entran una sola vez', async () => {
    crm();

    await Promise.all([service.imputaciones(1, 5), service.imputaciones(1, 6)]);

    expect(logins()).toHaveLength(1);
  });

  it('cada empresa entra con su propio usuario', async () => {
    crm();

    await service.imputaciones(2, 7);

    expect(cuerpo(logins()[0][1])).toEqual({
      email: 'portal.cable@g8.test',
      password: CLAVE_CABLE,
    });
  });

  it('si el token venció (401), entra de nuevo una vez y repite el pedido', async () => {
    let pedidos = 0;
    crm(() =>
      ++pedidos === 1 ? respuesta(401, {}) : respuesta(200, IMPUTACIONES),
    );

    await expect(service.imputaciones(1, 5)).resolves.toMatchObject({
      estadoConvenio: 'APROBADO',
    });
    expect(logins()).toHaveLength(2);
    expect(fetchMock.mock.calls.at(-1)?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer token-2',
    });
  });

  it('dos 401 seguidos: no insiste más', async () => {
    crm(() => respuesta(401, {}));

    const error = await service.imputaciones(1, 5).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ErrorIntegracionG8);
    expect((error as ErrorIntegracionG8).status).toBe(401);
    expect(logins()).toHaveLength(2);
  });

  it('un 403 (el usuario no tiene el rol) no se arregla entrando de nuevo', async () => {
    crm(() => respuesta(403, {}));

    await expect(service.imputaciones(1, 5)).rejects.toMatchObject({
      status: 403,
    });
    expect(logins()).toHaveLength(1);
  });

  it('sin usuario o clave de la empresa: no llama y nombra la variable, nunca su valor', async () => {
    delete config.INTEGRACION_G8_CABLE_MAGICO_CLAVE;
    crm();

    const error = await service.imputaciones(2, 7).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ErrorIntegracionG8);
    expect((error as Error).message).toContain(
      'INTEGRACION_G8_CABLE_MAGICO_CLAVE',
    );
    expect((error as Error).message).not.toContain('portal.cable@g8.test');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('una empresa desconocida no usa el usuario de otra', async () => {
    crm();

    await expect(service.imputaciones(3, 7)).rejects.toBeInstanceOf(
      ErrorIntegracionG8,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('usuario rechazado: no se reintenta durante un minuto, y nunca sale la clave', async () => {
    fetchMock.mockResolvedValue(
      respuesta(401, { message: 'Credenciales invalidas' }),
    );
    let ahora = 1_000_000;
    service.ahora = () => ahora;

    const error = await service.imputaciones(1, 5).catch((e: unknown) => e);
    expect((error as Error).message).not.toContain(CLAVE_FINET);
    expect((error as Error).message).not.toContain('portal.finet@g8.test');

    await expect(service.imputaciones(1, 5)).rejects.toBeInstanceOf(
      ErrorIntegracionG8,
    );
    expect(logins()).toHaveLength(1);

    ahora += 61_000;
    await expect(service.imputaciones(1, 5)).rejects.toBeInstanceOf(
      ErrorIntegracionG8,
    );
    expect(logins()).toHaveLength(2);
  });

  it('un login que no trae el token es un error, sin reintentos infinitos', async () => {
    fetchMock.mockResolvedValue(respuesta(201, { user: {} }));

    await expect(service.imputaciones(1, 5)).rejects.toBeInstanceOf(
      ErrorIntegracionG8,
    );
    expect(logins()).toHaveLength(1);
  });

  it('imputaciones sin el formato esperado: error con el código', async () => {
    crm(() => respuesta(200, { cuotas: 'nada' }));

    await expect(service.imputaciones(1, 5)).rejects.toMatchObject({
      status: 200,
    });
  });

  describe('registrarPago', () => {
    /** El pago que aprobó Webpay, a la cuota 12 de la factura 101. */
    const PAGO = {
      idEmpresa: 1,
      idFactura: 101,
      imputar: { idCuota: 12 },
      monto: 7990,
      fechaPago: '2026-10-29T16:41:21.063Z',
      codigoAutorizacion: '1213',
      codigoTransaccion: 'F101-C5Q2-ab12cd34',
      pasarela: 'webpay',
    };
    /** `POST /api/billing/payments` del CRM (`e4e4239`), recortado. */
    const REGISTRADO = {
      payment: { idPago: 9002, idFactura: 101, monto: '7990' },
      paidInFull: false,
      saldoPendiente: 7000,
      reactivatedServiceIds: [],
      duplicate: false,
    };
    const pedidos = () =>
      fetchMock.mock.calls.filter(([url]) =>
        href(url).endsWith('/api/billing/payments'),
      );

    it('manda solo los campos que acepta el CRM, con el token de la empresa', async () => {
      crm(() => respuesta(201, REGISTRADO));

      await expect(service.registrarPago(PAGO)).resolves.toEqual({
        idPago: 9002,
        duplicado: false,
      });

      const [[url, init]] = pedidos();
      expect(href(url)).toBe('https://g8.test/api/billing/payments');
      expect(init?.method).toBe('POST');
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-1' });
      // El CRM rechaza cualquier campo de más (forbidNonWhitelisted).
      expect(cuerpo(init)).toEqual({
        idFactura: 101,
        idCuota: 12,
        monto: 7990,
        fechaPago: '2026-10-29T16:41:21.063Z',
        codigoAutorizacion: '1213',
        codigoTransaccion: 'F101-C5Q2-ab12cd34',
        pasarela: 'webpay',
      });
    });

    it.each([
      ['ya tenía ese pago', true, true],
      ['no lo dice (una versión anterior)', undefined, false],
    ])('el CRM %s: duplicado', async (_caso, duplicate, duplicado) => {
      crm(() => respuesta(201, { ...REGISTRADO, duplicate }));

      await expect(service.registrarPago(PAGO)).resolves.toEqual({
        idPago: 9002,
        duplicado,
      });
    });

    it('el convenio completo va con idConvenio, sin idCuota', async () => {
      crm(() => respuesta(201, REGISTRADO));

      await service.registrarPago({ ...PAGO, imputar: { idConvenio: 5 } });

      const enviado = cuerpo(pedidos()[0][1]);
      expect(enviado).toMatchObject({ idConvenio: 5 });
      expect(enviado).not.toHaveProperty('idCuota');
    });

    it('Cable Mágico registra con su propio usuario', async () => {
      crm(() => respuesta(201, REGISTRADO));

      await service.registrarPago({ ...PAGO, idEmpresa: 2 });

      expect(cuerpo(logins()[0][1])).toMatchObject({
        email: 'portal.cable@g8.test',
      });
    });

    it.each([400, 403, 409])(
      'un rechazo del CRM (%i) se informa con su código y no se repite',
      async (status) => {
        crm(() => respuesta(status, { message: 'no' }));

        await expect(service.registrarPago(PAGO)).rejects.toMatchObject({
          status,
        });
        expect(pedidos()).toHaveLength(1);
      },
    );

    it('una respuesta 2xx que no se puede leer es un error: no se sabe si quedó registrado', async () => {
      crm(() => respuesta(201, { ok: 'quizás' }));

      await expect(service.registrarPago(PAGO)).rejects.toMatchObject({
        status: 201,
      });
    });
  });
});

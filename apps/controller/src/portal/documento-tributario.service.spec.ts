import {
  jest,
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
} from '@jest/globals';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  ErrorIntegracionG8,
  type DocumentoTributarioG8,
  type G8IntegracionService,
} from '../common/g8/g8-integracion.service.js';
import { pagosDelCliente } from '../common/comprobantes/comprobante-pago.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  DocumentoTributarioService,
  TOPE_DOCUMENTO_BYTES,
} from './documento-tributario.service.js';

const CLIENTE = { id_cliente: 10, id_empresa: 1 };
const URL_PDF = 'https://www.facturacion.cl/sistema/descargar.php?id=secreto';
const BOLETA: DocumentoTributarioG8 = {
  estado: 'GENERADO',
  motivo: null,
  tipoDocumento: 'BOLETA',
  folio: '123456',
  fechaEmision: '2026-10-02',
  url: URL_PDF,
};
const pago = (id_cliente: number | null, contrato: object | null) => ({
  id_cliente,
  factura: { contrato },
});
const PROPIO = pago(10, { id_cliente: 10, id_empresa: 1 });

/** SC-278: la boleta o factura de un pago. */
describe('DocumentoTributarioService', () => {
  let findFirst: jest.Mock<(a: unknown) => Promise<unknown>>;
  let consultarG8: jest.Mock<
    (idEmpresa: number, idPago: number) => Promise<DocumentoTributarioG8>
  >;
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let service: DocumentoTributarioService;

  beforeEach(() => {
    findFirst = jest.fn(() => Promise.resolve(PROPIO as unknown));
    consultarG8 = jest.fn(() => Promise.resolve(BOLETA));
    fetchMock = jest.spyOn(globalThis, 'fetch');
    service = new DocumentoTributarioService(
      { pago: { findFirst } } as unknown as PrismaService,
      {
        consultarDocumentoTributario: consultarG8,
      } as unknown as G8IntegracionService,
    );
  });

  afterEach(() => fetchMock.mockRestore());

  it('entrega solo lo que se muestra, sin la URL del proveedor', async () => {
    await expect(service.consultar(CLIENTE, 9001)).resolves.toEqual({
      id_pago: 9001,
      estado: 'GENERADO',
      tipo_documento: 'BOLETA',
      folio: '123456',
      fecha_emision: '2026-10-02',
      descarga_disponible: true,
    });
    expect(consultarG8).toHaveBeenCalledWith(1, 9001);
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id_pago: 9001, ...pagosDelCliente(10) },
      }),
    );
  });

  it.each([
    ['no existe o es de otro cliente', null],
    [
      'es de un contrato de otra empresa',
      pago(10, { id_cliente: 10, id_empresa: 2 }),
    ],
    [
      'es de un contrato de otro cliente',
      pago(10, { id_cliente: 11, id_empresa: 1 }),
    ],
    ['tiene otro titular', pago(11, { id_cliente: 10, id_empresa: 1 })],
    ['no tiene contrato', pago(10, null)],
  ])(
    'un pago que %s: 404 en las dos rutas, sin preguntarle a G8',
    async (_caso, fila) => {
      findFirst.mockResolvedValue(fila);

      await expect(service.consultar(CLIENTE, 9001)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.descargar(CLIENTE, 9001)).rejects.toThrow(
        NotFoundException,
      );
      expect(consultarG8).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([0, -1, 2147483648])(
    'el id %s es 404, sin ir a la base',
    async (id) => {
      await expect(service.consultar(CLIENTE, id)).rejects.toThrow(
        NotFoundException,
      );
      expect(findFirst).not.toHaveBeenCalled();
    },
  );

  it('un pago histórico sin titular directo se consulta: decide G8', async () => {
    findFirst.mockResolvedValue(pago(null, { id_cliente: 10, id_empresa: 1 }));
    consultarG8.mockRejectedValue(new ErrorIntegracionG8(404, 'x'));

    await expect(service.consultar(CLIENTE, 9001)).resolves.toMatchObject({
      estado: 'NO_DISPONIBLE',
      descarga_disponible: false,
    });
  });

  it.each<[string, Partial<DocumentoTributarioG8>, string]>([
    ['PENDIENTE', { estado: 'PENDIENTE' }, 'EN_PROCESO'],
    ['EN_PROCESO', { estado: 'EN_PROCESO' }, 'EN_PROCESO'],
    [
      'PENDIENTE con motivo',
      { estado: 'PENDIENTE', motivo: 'EMISION_NO_HABILITADA' },
      'NO_DISPONIBLE',
    ],
    ['FALLIDO', { estado: 'FALLIDO' }, 'EN_REVISION'],
    [
      'RESULTADO_INDETERMINADO',
      { estado: 'RESULTADO_INDETERMINADO' },
      'EN_REVISION',
    ],
    ['un estado nuevo', { estado: 'OTRO' }, 'EN_REVISION'],
    ['GENERADO sin folio', { folio: null }, 'EN_REVISION'],
  ])('%s: no muestra folio ni descarga', async (_caso, cambio, estado) => {
    consultarG8.mockResolvedValue({ ...BOLETA, ...cambio });

    await expect(service.consultar(CLIENTE, 9001)).resolves.toEqual({
      id_pago: 9001,
      estado,
      tipo_documento: null,
      folio: null,
      fecha_emision: null,
      descarga_disponible: false,
    });
  });

  it('si G8 no responde: 503', async () => {
    consultarG8.mockRejectedValue(new ErrorIntegracionG8(null, 'corte'));

    await expect(service.consultar(CLIENTE, 9001)).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it.each([
    null,
    'no es una url',
    'http://www.facturacion.cl/sistema/descargar.php?id=1',
    'https://www.facturacion.cl.malo.cl/sistema/descargar.php',
    'https://www.facturacion.cl:8443/sistema/descargar.php',
    'https://a:b@www.facturacion.cl/sistema/descargar.php',
    'https://www.facturacion.cl/otra.php',
    'https://127.0.0.1/sistema/descargar.php',
  ])('con el enlace %s muestra el folio y no descarga', async (url) => {
    consultarG8.mockResolvedValue({ ...BOLETA, url });

    await expect(service.consultar(CLIENTE, 9001)).resolves.toMatchObject({
      folio: '123456',
      descarga_disponible: false,
    });
    await expect(service.descargar(CLIENTE, 9001)).rejects.toThrow(
      NotFoundException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('descarga el PDF sin credenciales ni redirecciones', async () => {
    consultarG8.mockResolvedValue({ ...BOLETA, folio: '12"\r\n3' });
    fetchMock.mockResolvedValue(new Response('%PDF-1.4 boleta'));

    const r = await service.descargar(CLIENTE, 9001);

    expect(r.archivo.toString()).toBe('%PDF-1.4 boleta');
    expect(r.nombreArchivo).toBe('boleta-123.pdf');
    const [url, init] = fetchMock.mock.calls[0];
    expect((url as URL).href).toBe(URL_PDF);
    expect(init?.redirect).toBe('error');
    expect(init?.headers).toBeUndefined();
  });

  it.each([
    ['otro tipo de archivo', () => new Response('<html>')],
    ['un error', () => new Response('%PDF-', { status: 500 })],
    [
      'más de 5 MiB',
      () => new Response('%PDF-'.padEnd(TOPE_DOCUMENTO_BYTES + 1, 'x')),
    ],
  ])('si el proveedor entrega %s: 503', async (_caso, entrega) => {
    fetchMock.mockResolvedValue(entrega());

    await expect(service.descargar(CLIENTE, 9001)).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});

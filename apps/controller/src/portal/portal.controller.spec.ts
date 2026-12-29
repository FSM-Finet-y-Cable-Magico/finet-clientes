import { jest, beforeEach, describe, it, expect } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { PortalController } from './portal.controller.js';
import { PortalService } from './portal.service.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { EnlacePagoService } from '../common/enlaces/enlace-pago.service.js';
import { ComprobantePagoService } from '../common/comprobantes/comprobante-pago.service.js';
import { DocumentoTributarioService } from './documento-tributario.service.js';
import { StreamableFile } from '@nestjs/common';

const CLIENTE_MOCK = {
  id_cliente: 1,
  nombre_completo: 'Juan Pérez',
  rut: '123456789',
  email: 'juan@example.com',
  telefono: '+56912345678',
  estado: 'activo',
};

const PANEL_MOCK = {
  cliente: CLIENTE_MOCK,
  contratos: [],
  resumen_deuda: {
    tiene_deuda: false,
    saldo_total: 0,
    facturas_pendientes: [],
  },
  tickets_recientes: [],
};

describe('PortalController', () => {
  let controller: PortalController;
  let service: jest.Mocked<PortalService>;
  let enlaces: { crearEnlacePago: jest.Mock };
  let comprobantes: { delCliente: jest.Mock };
  let documentos: { consultar: jest.Mock; descargar: jest.Mock };

  beforeEach(async () => {
    documentos = {
      consultar: jest.fn().mockResolvedValue({ id_pago: 5 }),
      descargar: jest.fn().mockResolvedValue({
        archivo: Buffer.from('%PDF-1.4 boleta'),
        nombreArchivo: 'boleta-123456.pdf',
      }),
    };
    const mockService = {
      getPanelPrincipal: jest.fn().mockResolvedValue(PANEL_MOCK),
      getEstadoContratos: jest.fn().mockResolvedValue([]),
      getContratosVigentes: jest.fn().mockResolvedValue([]),
      getResumenDeuda: jest.fn().mockResolvedValue({
        tiene_deuda: false,
        saldo_total: 0,
        facturas_pendientes: [],
      }),
      getTickets: jest
        .fn()
        .mockResolvedValue({ total: 0, tiene_tickets: false, tickets: [] }),
      getCategoriasTicket: jest.fn().mockResolvedValue([]),
      solicitarCambioContrasenaWifi: jest.fn().mockResolvedValue({
        id_solicitud: 7,
        id_contrato: 1,
        estado: 'PENDIENTE',
        fecha_solicitud: '2024-01-15T00:00:00.000Z',
      }),
      crearTicket: jest.fn().mockResolvedValue({
        id_ticket: 42,
        codigo_seguimiento: 'FIN-2026-000042',
      }),
    };
    const module = await Test.createTestingModule({
      controllers: [PortalController],
      providers: [
        { provide: DocumentoTributarioService, useValue: documentos },
        { provide: PortalService, useValue: mockService },
        {
          provide: EnlacePagoService,
          useValue: { crearEnlacePago: jest.fn().mockReturnValue('p.a.b.c.d') },
        },
        {
          provide: ComprobantePagoService,
          useValue: {
            delCliente: jest.fn().mockResolvedValue({
              archivo: Buffer.from('%PDF-1.3 prueba'),
              nombreArchivo: 'comprobante-cable-magico-5.pdf',
            }),
          },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(PortalController);
    service = module.get(PortalService);
    enlaces = module.get(EnlacePagoService);
    comprobantes = module.get(ComprobantePagoService);
  });

  it('GET /portal/panel llama getPanelPrincipal con el id del cliente autenticado', async () => {
    await controller.getPanelPrincipal(CLIENTE_MOCK as any);
    expect(service.getPanelPrincipal).toHaveBeenCalledWith(1);
  });

  it('GET /portal/contratos/estado llama getEstadoContratos con el id del cliente', async () => {
    await controller.getEstadoContratos(CLIENTE_MOCK as any);
    expect(service.getEstadoContratos).toHaveBeenCalledWith(1);
  });

  it('GET /portal/contratos/vigentes llama getContratosVigentes con el id del cliente', async () => {
    await controller.getContratosVigentes(CLIENTE_MOCK as any);
    expect(service.getContratosVigentes).toHaveBeenCalledWith(1);
  });

  it('GET /portal/deuda llama getResumenDeuda con el id del cliente', async () => {
    await controller.getResumenDeuda(CLIENTE_MOCK as any);
    expect(service.getResumenDeuda).toHaveBeenCalledWith(1);
  });

  it('GET /portal/tickets sin query llama getTickets con limite undefined', async () => {
    await controller.getTickets(CLIENTE_MOCK as any, undefined);
    expect(service.getTickets).toHaveBeenCalledWith(1, undefined);
  });

  it('GET /portal/tickets?limite=3 parsea el string a número y llama getTickets con 3', async () => {
    await controller.getTickets(CLIENTE_MOCK as any, '3');
    expect(service.getTickets).toHaveBeenCalledWith(1, 3);
  });

  it('GET /portal/tickets/categorias lista las categorias disponibles', async () => {
    await controller.getCategoriasTicket();
    expect(service.getCategoriasTicket).toHaveBeenCalledTimes(1);
  });

  it('POST /portal/tickets registra la solicitud del cliente autenticado', async () => {
    const body = { id_categoria: 3, descripcion: 'Sin conexion' };

    await controller.crearTicket(CLIENTE_MOCK as any, body);

    expect(service.crearTicket).toHaveBeenCalledWith(1, body);
  });

  // CU-31 + CU-32: el endpoint solo registra la solicitud; la ejecucion en el
  // equipo del cliente es CU-33 y la hace el CRM.
  it('POST /portal/wifi/password registra la solicitud del cliente autenticado', async () => {
    const body = { id_contrato: 1, password: 'MiRedNueva2026' };

    const respuesta = await controller.solicitarCambioContrasenaWifi(
      CLIENTE_MOCK as any,
      body,
    );

    expect(service.solicitarCambioContrasenaWifi).toHaveBeenCalledWith(1, body);
    expect(respuesta).toEqual(
      expect.objectContaining({ estado: 'PENDIENTE', id_solicitud: 7 }),
    );
  });

  // ─── CU-42: pagar desde el portal ────────────────────────────────────────

  it('GET /portal/enlace-pago devuelve el enlace firmado para el cliente autenticado', () => {
    const r = controller.enlacePago(CLIENTE_MOCK as any);

    expect(enlaces.crearEnlacePago).toHaveBeenCalledWith(1);
    expect(r).toEqual({ enlace: '/pagar?t=p.a.b.c.d' });
  });

  it('GET /portal/enlace-pago responde 503 si no se puede firmar el enlace', () => {
    enlaces.crearEnlacePago.mockImplementation(() => {
      throw new Error('ENLACE_PAGO_SECRET no está configurada');
    });

    expect(() => controller.enlacePago(CLIENTE_MOCK as any)).toThrow(
      'El pago en línea no está disponible por ahora.',
    );
  });

  // CU-52: el comprobante del pago, como archivo para descargar.
  it('GET /portal/pagos/:id/comprobante entrega el PDF del cliente como descarga', async () => {
    const r = await controller.getComprobante(CLIENTE_MOCK as any, 5);

    expect(comprobantes.delCliente).toHaveBeenCalledWith(1, 5);
    expect(r).toBeInstanceOf(StreamableFile);
    expect(r.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="comprobante-cable-magico-5.pdf"',
      length: 15,
    });
  });

  // SC-278: la empresa sale de la sesión, no del navegador.
  it('GET /portal/pagos/:id/documento-tributario consulta con el cliente de la sesión', async () => {
    await controller.getDocumentoTributario(CLIENTE_MOCK as any, 5);
    expect(documentos.consultar).toHaveBeenCalledWith(CLIENTE_MOCK, 5);
  });

  it('GET /portal/pagos/:id/documento-tributario/pdf entrega el PDF como descarga', async () => {
    const r = await controller.getDocumentoTributarioPdf(
      CLIENTE_MOCK as any,
      5,
    );

    expect(documentos.descargar).toHaveBeenCalledWith(CLIENTE_MOCK, 5);
    expect(r.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="boleta-123456.pdf"',
    });
  });
});

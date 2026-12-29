// ─── CU-23: Estado operativo del contrato ─────────────────────────────────────
export interface ContratoEstadoDto {
  id_contrato: number;
  estado: string; // 'activo' | 'suspendido' | 'cortado' | 'inactivo'
  fecha_inicio: string;
  fecha_suspension: string | null;
}

// ─── CU-24: Panel principal del Portal Cliente ────────────────────────────────
export interface PanelPrincipalDto {
  cliente: {
    id_cliente: number;
    nombre_completo: string;
    rut: string | null;
    email: string | null;
    telefono: string | null;
  };
  contratos: ContratoResumenDto[];
  resumen_deuda: ResumenDeudaDto | null; // null: el saldo de G8 no está disponible
  tickets_recientes: TicketResumenDto[];
}

// ─── CU-25 / CU-26: Plan(es) vigente(s) ──────────────────────────────────────
export interface ContratoResumenDto {
  id_contrato: number;
  estado: string;
  fecha_inicio: string;
  dia_vencimiento: number;
  plan: {
    id_plan: number;
    nombre_comercial: string;
    tipo_plan: string;
    velocidad_mbps: number | null;
    precio_mensual: number;
  } | null;
}

// ─── CU-27 / CU-28: Estado de deuda ──────────────────────────────────────────
export interface ResumenDeudaDto {
  tiene_deuda: boolean;
  saldo_total: number; // suma del saldo exigible que entrega G8
  saldo_confirmado: boolean; // false si el saldo es inconsistente o inválido (CU-27 Excepción 3)
  facturas_pendientes: FacturaPendienteDto[];
}

export interface FacturaPendienteDto {
  id_factura: number;
  periodo: string | null; // ej: "Mayo 2026"; null si la factura no está en la base
  monto: number; // saldo exigible de G8
  fecha_limite_pago: string | null; // vencimiento efectivo de G8; null si no vino
  estado: string;
  dias_vencida: number | null; // null si aún no vence
}

// ─── CU-52: Pagos anteriores y su comprobante ────────────────────────────────
// El cliente ve sus pagos y descarga el comprobante del que quiera. El PDF lo
// genera el portal (common/comprobantes/); `comprobante_disponible` lo dice.
export interface PagosAnterioresDto {
  comprobante_disponible: boolean;
  pagos: PagoAnteriorDto[];
}

export interface PagoAnteriorDto {
  id_pago: number;
  fecha_pago: string; // ISO 8601: es un instante, la vista lo muestra en hora de Chile
  periodo: string | null; // "Abril 2026"; null si el pago no tiene factura asociada
  monto: number;
  pasarela: string; // "Webpay"; otro valor va tal cual (el §11.15 no define el enum)
}

// ─── SC-278: La boleta o factura de un pago ──────────────────────────────────
// La emite G8. Al navegador va solo lo que se muestra: ni la URL del proveedor
// ni el motivo interno.
//   GENERADO       hay folio
//   EN_PROCESO     G8 todavía no la emite
//   NO_DISPONIBLE  G8 no la va a emitir por ahora (datos o emisión no habilitada)
//   EN_REVISION    no se sabe cómo terminó: se puede consultar más tarde
export interface DocumentoTributarioDto {
  id_pago: number;
  estado: 'GENERADO' | 'EN_PROCESO' | 'NO_DISPONIBLE' | 'EN_REVISION';
  tipo_documento: 'BOLETA' | 'FACTURA' | null;
  folio: string | null;
  fecha_emision: string | null; // YYYY-MM-DD
  descarga_disponible: boolean;
}

// ─── CU-29 / CU-30: Tickets de soporte ───────────────────────────────────────
export interface TicketsResponseDto {
  total: number;
  tiene_tickets: boolean; // false → CU-29 estado vacío
  tickets: TicketResumenDto[];
}

export interface TicketResumenDto {
  id_ticket: number;
  codigo_seguimiento: string | null;
  estado: string;
  prioridad: string;
  descripcion: string | null;
  fecha_creacion: string;
  fecha_cierre: string | null;
  categoria: string;
  origen: string | null;
}

// CU-71: Registro de solicitud de soporte desde el portal.
export interface CategoriaTicketDto {
  id_categoria: number;
  nombre: string;
}

export interface CrearTicketResponseDto {
  id_ticket: number;
  codigo_seguimiento: string;
}

// ─── CU-32: Solicitud de cambio de contrasena de la red WiFi ────────────────
// El portal solo registra la solicitud: aplicarla en el equipo del cliente es
// el CU-33, de Grupo 3. Por eso la respuesta confirma la creacion de la
// solicitud y no un cambio ya aplicado. En el flujo v2 (acuerdo v2.0 §6.4),
// id_solicitud, estado y fecha son los que devuelve G3.
//
// La clave nunca vuelve en la respuesta: el cliente ya la conoce.
export interface SolicitudContrasenaWifiResponseDto {
  id_solicitud: number;
  id_contrato: number;
  estado: string;
  fecha_solicitud: string | null;
}

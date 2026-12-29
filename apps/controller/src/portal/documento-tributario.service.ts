import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  pagosDelCliente,
  type ArchivoComprobante,
} from '../common/comprobantes/comprobante-pago.service.js';
import {
  ErrorIntegracionG8,
  G8IntegracionService,
  type DocumentoTributarioG8,
} from '../common/g8/g8-integracion.service.js';
import type { DocumentoTributarioDto } from './dto/portal-response.dto.js';

/** De dónde deja G8 bajar el PDF: las mismas rutas que valida el CRM. */
const ORIGEN_PDF = 'https://www.facturacion.cl';
const RUTAS_PDF = ['/sistema/descargar.php', '/plano/descargar.php'];

/** Lo acordado en SC-278: un PDF de más de 5 MiB no se acepta. */
export const TOPE_DOCUMENTO_BYTES = 5 * 1024 * 1024;
const TIMEOUT_DESCARGA_MS = 15_000;

/** El cliente de la sesión: su empresa nunca viene del navegador. */
type ClienteSesion = { id_cliente: number; id_empresa: number | null };

/**
 * SC-278: la boleta o factura de un pago. La emite G8; el portal comprueba que
 * el pago sea del cliente, se la pregunta por `id_pago` y descarga el PDF en el
 * servidor. Una falla acá nunca toca el pago ni su comprobante (CU-52).
 */
@Injectable()
export class DocumentoTributarioService {
  private readonly logger = new Logger(DocumentoTributarioService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly g8: G8IntegracionService,
  ) {}

  async consultar(
    cliente: ClienteSesion,
    idPago: number,
  ): Promise<DocumentoTributarioDto> {
    const documento = await this.documentoDe(cliente, idPago);
    const estado = estadoDe(documento);
    const generado = estado === 'GENERADO';
    return {
      id_pago: idPago,
      estado,
      tipo_documento: generado ? documento!.tipoDocumento : null,
      folio: generado ? documento!.folio : null,
      fecha_emision: generado ? documento!.fechaEmision : null,
      descarga_disponible: generado && urlPermitida(documento!.url) !== null,
    };
  }

  async descargar(
    cliente: ClienteSesion,
    idPago: number,
  ): Promise<ArchivoComprobante> {
    const documento = await this.documentoDe(cliente, idPago);
    const url =
      estadoDe(documento) === 'GENERADO' ? urlPermitida(documento!.url) : null;
    if (!url) {
      throw new NotFoundException(
        'El documento de este pago todavía no se puede descargar',
      );
    }

    try {
      const archivo = await bajarPdf(url);
      const tipo = documento!.tipoDocumento!.toLowerCase();
      // Va en una cabecera: del folio solo quedan letras, números y guiones.
      const folio = documento!.folio!.replace(/[^\w-]/g, '');
      return { archivo, nombreArchivo: `${tipo}-${folio}.pdf` };
    } catch (error) {
      // Sin la URL: sus parámetros dan acceso al documento.
      this.logger.warn(
        `[SC-278] no se pudo descargar el documento del pago ${idPago}: ${mensaje(error)}`,
      );
      throw new ServiceUnavailableException(
        'No pudimos descargar el documento en este momento. Intenta más tarde.',
      );
    }
  }

  /** `null` si G8 no reconoce el pago (por ejemplo, uno histórico sin titular). */
  private async documentoDe(
    cliente: ClienteSesion,
    idPago: number,
  ): Promise<DocumentoTributarioG8 | null> {
    const idEmpresa = await this.empresaDelPago(cliente, idPago);
    try {
      return await this.g8.consultarDocumentoTributario(idEmpresa, idPago);
    } catch (error) {
      if (error instanceof ErrorIntegracionG8 && error.status === 404) {
        return null;
      }
      this.logger.warn(
        `[SC-278] no se pudo consultar el documento del pago ${idPago}: ${mensaje(error)}`,
      );
      throw new ServiceUnavailableException(
        'No pudimos consultar tu boleta o factura en este momento. Intenta más tarde.',
      );
    }
  }

  /**
   * El pago tiene que ser del cliente, y su contrato, del cliente y de su
   * empresa. Si algo no calza responde 404, igual que un pago que no existe, y a
   * G8 no se le pregunta nada.
   */
  private async empresaDelPago(
    { id_cliente, id_empresa }: ClienteSesion,
    idPago: number,
  ): Promise<number> {
    const pago =
      idPago > 0 && idPago <= 2147483647
        ? await this.prisma.pago.findFirst({
            where: { id_pago: idPago, ...pagosDelCliente(id_cliente) },
            select: {
              id_cliente: true,
              factura: {
                select: {
                  contrato: { select: { id_cliente: true, id_empresa: true } },
                },
              },
            },
          })
        : null;
    const contrato = pago?.factura?.contrato;
    if (
      !pago ||
      !contrato ||
      id_empresa === null ||
      contrato.id_empresa !== id_empresa ||
      contrato.id_cliente !== id_cliente ||
      (pago.id_cliente !== null && pago.id_cliente !== id_cliente)
    ) {
      throw new NotFoundException('No encontramos ese pago');
    }
    return id_empresa;
  }
}

function estadoDe(
  d: DocumentoTributarioG8 | null,
): DocumentoTributarioDto['estado'] {
  if (!d) return 'NO_DISPONIBLE';
  if (d.estado === 'GENERADO') {
    return d.folio && d.tipoDocumento ? 'GENERADO' : 'EN_REVISION';
  }
  if (d.estado === 'PENDIENTE' || d.estado === 'EN_PROCESO') {
    return d.motivo ? 'NO_DISPONIBLE' : 'EN_PROCESO';
  }
  return 'EN_REVISION';
}

function urlPermitida(texto: string | null): URL | null {
  if (!texto || !URL.canParse(texto)) return null;
  const url = new URL(texto);
  const permitida =
    url.origin === ORIGEN_PDF &&
    RUTAS_PDF.includes(url.pathname) &&
    !url.username &&
    !url.password;
  return permitida ? url : null;
}

/** Sin credenciales, sin seguir redirecciones y cortando al pasar el tope. */
async function bajarPdf(url: URL): Promise<Buffer> {
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_DESCARGA_MS),
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`el proveedor respondió ${res.status}`);
  }
  const partes: Uint8Array[] = [];
  let total = 0;
  // Salir del ciclo con un error cancela la descarga.
  for await (const parte of res.body as AsyncIterable<Uint8Array>) {
    total += parte.length;
    if (total > TOPE_DOCUMENTO_BYTES) throw new Error('pesa más de 5 MiB');
    partes.push(parte);
  }
  const archivo = Buffer.concat(partes);
  if (archivo.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('el proveedor no entregó un PDF');
  }
  return archivo;
}

function mensaje(error: unknown): string {
  return error instanceof Error ? error.message : 'error desconocido';
}

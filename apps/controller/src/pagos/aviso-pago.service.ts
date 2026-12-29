import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  ErrorIntegracionG8,
  G8IntegracionService,
  type EventoPagoG8,
  type PagoG8,
} from '../common/g8/g8-integracion.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const AVISO_PENDIENTE = 'AVISO_PAGO_PENDIENTE';
export const AVISO_CERRADO = 'AVISO_PAGO_CERRADO';

/**
 * G8 contestó y repetir lo mismo no cambia nada. 404 es que la empresa no está
 * en su piloto (o que su versión no tiene la ruta), y no admite pagos hechos
 * antes de prenderlo. 401 y 403 no están: son nuestra clave, y se arregla.
 */
const DEFINITIVOS = [400, 404, 409, 422];

/** Lo que alcanza a mandar una pasada. */
const AVISOS_POR_PASADA = 50;

/**
 * SC-278: le avisa a G8 que Webpay confirmó un pago que ya registró, para que
 * decida su boleta. El pago no depende de esto: nada de acá lo repite, lo anula
 * ni cambia lo que ve el cliente.
 *
 * Los avisos por mandar quedan en `log_auditoria`, porque la base es compartida
 * y no hay tabla propia: una fila al anotarlo y otra al cerrarlo. No se modifica
 * ninguna. Si G8 no contesta, se manda el mismo aviso cada diez minutos.
 */
@Injectable()
export class AvisoPagoService {
  private readonly logger = new Logger(AvisoPagoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly g8: G8IntegracionService,
  ) {}

  /** No lanza: quien llama no lo espera. */
  async confirmar(pago: PagoG8, idPago: number): Promise<void> {
    const evento: EventoPagoG8 = {
      // Sale del pago: el mismo en cada reintento, y uno solo por pago.
      id_evento: `confirmacion-${idPago}`,
      tipo: 'CONFIRMACION',
      id_empresa: pago.idEmpresa,
      id_pago: idPago,
      id_factura: pago.idFactura,
      codigo_transaccion: pago.codigoTransaccion,
      codigo_autorizacion: pago.codigoAutorizacion,
      monto: pago.monto,
      fecha_pago: pago.fechaPago,
      estado_webpay: 'AUTHORIZED',
      codigo_respuesta: 0,
    };
    try {
      // El cliente puede recargar el retorno de Webpay: no se anota dos veces.
      const anotados = await this.prisma.log_auditoria.findMany({
        where: {
          accion: { in: [AVISO_PENDIENTE, AVISO_CERRADO] },
          entidad_afectada: 'pago',
          id_entidad_afectada: idPago,
        },
        select: { accion: true },
      });
      if (anotados.some((a) => a.accion === AVISO_CERRADO)) return;
      if (anotados.length === 0) {
        await this.anotar(AVISO_PENDIENTE, idPago, evento);
      }
    } catch (error) {
      // Sin la fila no hay reintento, pero se intenta mandar igual.
      this.logger.error(
        `[SC-278] no se pudo anotar el aviso del pago ${idPago}: ${mensaje(error)}`,
      );
    }
    await this.enviar(evento);
  }

  /**
   * Los avisos sin cerrar de los últimos 30 días. Dos instancias a la vez no
   * hacen daño: para G8 un aviso repetido es el mismo.
   */
  @Cron('*/10 * * * *', { name: 'AVISOS_PAGO_G8' })
  async reintentar(): Promise<void> {
    try {
      // ponytail: recorre log_auditoria sin índice por accion; si crece mucho,
      // pedirle a G8 un índice (accion, id_entidad_afectada).
      const filas = await this.prisma.$queryRaw<{ evento: EventoPagoG8 }[]>`
        SELECT p.valor_nuevo AS evento
        FROM log_auditoria p
        WHERE p.accion = ${AVISO_PENDIENTE}
          AND p.entidad_afectada = 'pago'
          AND p.fecha_hora > now() - interval '30 days'
          AND NOT EXISTS (
            SELECT 1 FROM log_auditoria c
            WHERE c.accion = ${AVISO_CERRADO}
              AND c.entidad_afectada = 'pago'
              AND c.id_entidad_afectada = p.id_entidad_afectada
          )
        ORDER BY p.id_log
        LIMIT ${AVISOS_POR_PASADA}`;
      for (const { evento } of filas) {
        // Si G8 no contesta o rechaza la clave, el resto daría lo mismo.
        if (!(await this.enviar(evento))) return;
      }
    } catch (error) {
      this.logger.error(
        `[SC-278] no se pudieron revisar los avisos pendientes: ${mensaje(error)}`,
      );
    }
  }

  /** `false` si quedó pendiente. */
  private async enviar(evento: EventoPagoG8): Promise<boolean> {
    let resultado = 'RECIBIDO';
    try {
      await this.g8.informarEventoPago(evento);
    } catch (error) {
      const status = error instanceof ErrorIntegracionG8 ? error.status : null;
      if (status === null || !DEFINITIVOS.includes(status)) {
        this.logger.warn(
          `[SC-278] el aviso del pago ${evento.id_pago} queda pendiente: ${mensaje(error)}`,
        );
        return false;
      }
      resultado = status === 404 ? 'FUERA_DE_PILOTO' : 'REQUIERE_REVISION';
      if (status !== 404) {
        this.logger.error(
          `[SC-278] G8 no aceptó el aviso del pago ${evento.id_pago} (${status}): hay que revisarlo con ellos`,
        );
      }
    }
    try {
      await this.anotar(AVISO_CERRADO, evento.id_pago, {
        id_evento: evento.id_evento,
        resultado,
      });
    } catch (error) {
      // Se volverá a mandar igual, y G8 lo trata como repetido.
      this.logger.error(
        `[SC-278] no se pudo cerrar el aviso del pago ${evento.id_pago}: ${mensaje(error)}`,
      );
    }
    return true;
  }

  private async anotar(
    accion: string,
    idPago: number,
    valor: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.prisma.log_auditoria.create({
      data: {
        accion,
        entidad_afectada: 'pago',
        id_entidad_afectada: idPago,
        valor_nuevo: valor,
      },
    });
  }
}

function mensaje(error: unknown): string {
  return error instanceof Error ? error.message : 'error desconocido';
}

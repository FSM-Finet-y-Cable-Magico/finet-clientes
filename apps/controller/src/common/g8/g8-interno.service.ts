import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { EMPRESAS, esEmpresaConocida } from '../constants/empresas.js';
import {
  ESPERA_TRAS_LOGIN_RECHAZADO_MS,
  RUTA_LOGIN_G8,
  RUTA_PAGOS_INTERNA_G8,
  rutaImputacionesG8,
} from './g8-integracion.constantes.js';
import {
  ErrorIntegracionG8,
  pedirAG8,
  type RegistroPagoG8,
} from './g8-integracion.service.js';

/**
 * sc-87: la API interna del CRM (G8), la de sus propias pantallas. La
 * integración G2 no acepta la cuota ni el convenio de un pago, ni entrega el
 * saldo real de cada cuota; esta API sí, y el Portal se adapta a ella sin
 * cambios en el CRM.
 *
 * Se entra con un usuario del Portal por empresa (rol Comercial, lo crea el
 * CRM). Su clave vive solo en el `.env` y el token solo en memoria: ninguno de
 * los dos sale en un mensaje ni en un log.
 */

/** Una cuota según las imputaciones del CRM. Los montos llegan como texto. */
export type CuotaImputadaG8 = {
  idCuota: number;
  numero: number;
  /** ISO 8601: el de la cuota (la prórroga es de la factura). */
  fechaVencimiento: string;
  monto: number;
  /** Lo imputado neto: aplicaciones menos reversas. */
  imputado: number;
  /** Lo que falta. `null` si el CRM la deja en revisión. */
  saldo: number | null;
  /** PENDIENTE, PARCIAL, PAGADA o REQUIERE_REVISION. */
  estado: string;
};

export type ImputacionesConvenioG8 = {
  estadoConvenio: string;
  cuotas: CuotaImputadaG8[];
};

/**
 * El pago que aprobó la pasarela, para una cuota o para el convenio completo (el
 * CRM lo reparte entre sus cuotas). La orden de compra va como
 * `codigoTransaccion`, que el CRM no deja repetir.
 */
export type PagoConvenioG8 = {
  idEmpresa: number;
  idFactura: number;
  imputar: { idCuota: number } | { idConvenio: number };
  monto: number;
  /** La fecha y hora que confirmó la pasarela (ISO 8601). */
  fechaPago: string;
  codigoAutorizacion: string;
  codigoTransaccion: string;
  pasarela: string;
};

const respuestaLogin = z.object({ accessToken: z.string().min(1) });

const respuestaPago = z.object({
  payment: z.object({ idPago: z.number() }),
  duplicate: z.boolean().nullish(),
});

const respuestaImputaciones = z.object({
  estadoConvenio: z.string(),
  cuotas: z.array(
    z.object({
      idCuota: z.number(),
      numero: z.number(),
      fechaVencimiento: z.string(),
      monto: z.coerce.number(),
      imputado: z.coerce.number(),
      saldo: z.coerce.number().nullable(),
      estado: z.string(),
    }),
  ),
});

@Injectable()
export class G8InternoService {
  /** Una sesión por empresa; dos pedidos a la vez comparten el mismo login. */
  private readonly sesiones = new Map<number, Promise<string>>();
  /** Cuándo rechazó el CRM el usuario de cada empresa. */
  private readonly rechazos = new Map<number, number>();

  /** El reloj, para las pruebas. */
  ahora = () => Date.now();

  constructor(private readonly config: ConfigService) {}

  /** `GET /api/commercial/agreements/:id/allocations`. */
  async imputaciones(
    idEmpresa: number,
    idConvenio: number,
  ): Promise<ImputacionesConvenioG8> {
    const res = await this.pedirConSesion(
      idEmpresa,
      rutaImputacionesG8(idConvenio),
      { method: 'GET' },
    );
    const json: unknown = await res.json().catch(() => null);
    const leido = respuestaImputaciones.safeParse(json);
    if (!leido.success) {
      throw new ErrorIntegracionG8(
        res.status,
        `El CRM respondió ${res.status} sin las imputaciones del convenio`,
      );
    }
    return {
      estadoConvenio: leido.data.estadoConvenio,
      cuotas: leido.data.cuotas.map((q) => ({
        idCuota: q.idCuota,
        numero: q.numero,
        fechaVencimiento: q.fechaVencimiento,
        monto: q.monto,
        imputado: q.imputado,
        saldo: q.saldo,
        estado: q.estado,
      })),
    };
  }

  /**
   * `POST /api/billing/payments`: el pago, sus imputaciones, los estados de las
   * cuotas y la auditoría, en una sola transacción del CRM. Si ya tenía ese mismo
   * pago, responde `duplicate`; si el código es de otro, 409. Si la respuesta no
   * se puede leer es un error aunque sea 2xx: no se sabe si quedó registrado.
   */
  async registrarPago(pago: PagoConvenioG8): Promise<RegistroPagoG8> {
    const { imputar } = pago;
    // Campo por campo: el CRM rechaza cualquiera que no conozca.
    const body = JSON.stringify({
      idFactura: pago.idFactura,
      ...('idCuota' in imputar
        ? { idCuota: imputar.idCuota }
        : { idConvenio: imputar.idConvenio }),
      monto: pago.monto,
      fechaPago: pago.fechaPago,
      codigoAutorizacion: pago.codigoAutorizacion,
      codigoTransaccion: pago.codigoTransaccion,
      pasarela: pago.pasarela,
    });
    const res = await this.pedirConSesion(
      pago.idEmpresa,
      RUTA_PAGOS_INTERNA_G8,
      { method: 'POST', body },
    );
    const json: unknown = await res.json().catch(() => null);
    const leido = respuestaPago.safeParse(json);
    if (!leido.success) {
      throw new ErrorIntegracionG8(
        res.status,
        `El CRM respondió ${res.status} sin el pago registrado`,
      );
    }
    return {
      idPago: leido.data.payment.idPago,
      duplicado: leido.data.duplicate ?? false,
    };
  }

  /**
   * Un pedido con el token de la empresa. Si el CRM lo rechaza (401: venció o
   * se cerró la sesión), se entra de nuevo una sola vez.
   */
  protected async pedirConSesion(
    idEmpresa: number,
    ruta: string,
    init: RequestInit,
  ): Promise<Response> {
    const url = new URL(ruta, this.base());
    for (let intento = 0; ; intento++) {
      const sesion = this.sesion(idEmpresa);
      const token = await sesion;
      try {
        return await pedirAG8(url, init, { Authorization: `Bearer ${token}` });
      } catch (error) {
        const vencido =
          error instanceof ErrorIntegracionG8 && error.status === 401;
        if (!vencido || intento > 0) throw error;
        if (this.sesiones.get(idEmpresa) === sesion) {
          this.sesiones.delete(idEmpresa);
        }
      }
    }
  }

  private sesion(idEmpresa: number): Promise<string> {
    const abierta = this.sesiones.get(idEmpresa);
    if (abierta) return abierta;
    const nueva = this.entrar(idEmpresa);
    this.sesiones.set(idEmpresa, nueva);
    nueva.catch(() => {
      if (this.sesiones.get(idEmpresa) === nueva) {
        this.sesiones.delete(idEmpresa);
      }
    });
    return nueva;
  }

  /** `POST /api/auth/login` con el usuario de la empresa. */
  private async entrar(idEmpresa: number): Promise<string> {
    const { usuario, clave } = this.credenciales(idEmpresa);
    const rechazado = this.rechazos.get(idEmpresa);
    if (
      rechazado !== undefined &&
      this.ahora() - rechazado < ESPERA_TRAS_LOGIN_RECHAZADO_MS
    ) {
      throw new ErrorIntegracionG8(
        401,
        `El CRM rechazó hace poco el usuario de la empresa ${idEmpresa}; se espera antes de volver a probar`,
      );
    }

    try {
      const res = await pedirAG8(
        new URL(RUTA_LOGIN_G8, this.base()),
        {
          method: 'POST',
          body: JSON.stringify({ email: usuario, password: clave }),
        },
        {},
      );
      const json: unknown = await res.json().catch(() => null);
      const leido = respuestaLogin.safeParse(json);
      if (!leido.success) {
        throw new ErrorIntegracionG8(
          res.status,
          `El CRM respondió ${res.status} sin la sesión`,
        );
      }
      this.rechazos.delete(idEmpresa);
      return leido.data.accessToken;
    } catch (error) {
      if (error instanceof ErrorIntegracionG8 && error.status === 401) {
        this.rechazos.set(idEmpresa, this.ahora());
      }
      throw error;
    }
  }

  private base(): string {
    const base = this.config.get<string>('INTEGRACION_G8_API_URL')?.trim();
    if (!base) {
      throw new ErrorIntegracionG8(
        null,
        'Falta configurar INTEGRACION_G8_API_URL',
      );
    }
    return base;
  }

  /**
   * El usuario y la clave de la empresa: `INTEGRACION_G8_FINET_USUARIO`,
   * `INTEGRACION_G8_CABLE_MAGICO_CLAVE`… Si falta alguno se nombra la variable,
   * nunca su valor. Una empresa desconocida no usa el usuario de otra.
   */
  private credenciales(idEmpresa: number): { usuario: string; clave: string } {
    if (!esEmpresaConocida(idEmpresa)) {
      throw new ErrorIntegracionG8(
        null,
        `La empresa ${idEmpresa} no tiene usuario en el CRM`,
      );
    }
    const alias = EMPRESAS[idEmpresa].slug.toUpperCase().replace(/-/g, '_');
    const nombres = {
      usuario: `INTEGRACION_G8_${alias}_USUARIO`,
      clave: `INTEGRACION_G8_${alias}_CLAVE`,
    };
    const usuario = this.config.get<string>(nombres.usuario)?.trim();
    const clave = this.config.get<string>(nombres.clave);
    if (!usuario || !clave) {
      const faltan = [!usuario && nombres.usuario, !clave && nombres.clave]
        .filter(Boolean)
        .join(', ');
      throw new ErrorIntegracionG8(null, `Falta configurar ${faltan}`);
    }
    return { usuario, clave };
  }
}

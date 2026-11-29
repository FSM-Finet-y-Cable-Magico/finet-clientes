"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Lock,
  RefreshCw,
} from "lucide-react";
import { api } from "@/app/utils/api";
import { fechaCalendario, formatPrecio } from "@/app/_lib/formato";
import { useMarca } from "@/app/_lib/marca";
import IdentificarCuenta from "./IdentificarCuenta";
import RedireccionWebpay from "./RedireccionWebpay";
import { rutaMarca } from "@/app/_lib/company";

export type Identificador = { rut: string } | { t: string };

type MedioId = "webpay";

type Medio = {
  id: MedioId;
  nombre: string;
  descripcion: string;
  disponible: boolean;
};

/** Una factura que G8 deja pagar, con su saldo y su vencimiento efectivo. */
type FacturaPagable = {
  id_factura: number;
  saldo: number;
  vence: string | null;
  /** El convenio de la factura, con sus cuotas pendientes en orden. */
  convenio?: {
    id_convenio: number;
    cuotas: {
      id_cuota: number;
      numero: number;
      vence: string;
      saldo: number;
      pagable: boolean;
    }[];
  };
  /** Los datos del convenio no cuadran: no se cobra en línea. */
  requiere_revision?: true;
};

/** Algo que se puede elegir: una factura completa o una cuota. */
type Opcion = {
  clave: string;
  titulo: string;
  detalle: string | null;
  monto: number;
  disponible: boolean;
  envio: { id_factura: number; id_convenio?: number; id_cuota?: number };
};

function opcionesDe(f: FacturaPagable): Opcion[] {
  const vence = f.vence ? `Vence el ${fechaCalendario(f.vence, "larga")}` : null;
  const completa: Opcion = {
    clave: `${f.id_factura}`,
    titulo: `Factura N° ${f.id_factura}`,
    detalle: vence,
    monto: f.saldo,
    disponible: !f.requiere_revision,
    envio: { id_factura: f.id_factura },
  };
  if (f.requiere_revision) {
    return [
      { ...completa, detalle: "Su convenio necesita revisión: escríbenos antes de pagar." },
    ];
  }
  if (!f.convenio) return [completa];
  const { id_convenio, cuotas } = f.convenio;
  return [
    ...cuotas.map((c) => ({
      clave: `${f.id_factura}-${c.id_cuota}`,
      titulo: `Cuota ${c.numero} · Convenio N° ${id_convenio} · Factura N° ${f.id_factura}`,
      detalle: `Vence el ${fechaCalendario(c.vence, "larga")}${
        c.pagable ? "" : " · Disponible después de la cuota anterior"
      }`,
      monto: c.saldo,
      disponible: c.pagable,
      envio: { id_factura: f.id_factura, id_convenio, id_cuota: c.id_cuota },
    })),
    {
      ...completa,
      titulo: `Factura N° ${f.id_factura} completa · Convenio N° ${id_convenio}`,
      envio: { id_factura: f.id_factura, id_convenio },
    },
  ];
}

type Resumen = {
  encontrado: boolean;
  cliente: {
    nombre: string;
    rut: string | null;
  } | null;
  /** Lo da G8. `null` mientras no se pueda obtener. */
  saldo: number | null;
  /** Las que se pueden pagar, según G8. `null` igual que `saldo`. */
  facturas: FacturaPagable[] | null;
  medios: Medio[];
};

type Estado =
  | { tipo: "cargando" }
  | { tipo: "error" }
  | { tipo: "listo"; resumen: Resumen };

const ICONO_MEDIO: Record<MedioId, typeof CreditCard> = {
  webpay: CreditCard,
};

/**
 * CU-42. El resumen se pide desde el navegador y no desde el servidor
 * de Next: el backend limita los intentos por IP, y desde el servidor todos los
 * clientes compartirían la misma.
 */
export default function PortalDePagos({
  identificador,
}: {
  identificador: Identificador | null;
}) {
  const consulta = identificador
    ? new URLSearchParams(identificador).toString()
    : null;
  const [estado, setEstado] = useState<Estado>({ tipo: "cargando" });

  const cargar = useCallback(async () => {
    if (!consulta) return;
    setEstado({ tipo: "cargando" });
    try {
      const resumen = await api.get<Resumen>(`/pagos/resumen?${consulta}`);
      setEstado({ tipo: "listo", resumen });
    } catch {
      setEstado({ tipo: "error" });
    }
  }, [consulta]);

  useEffect(() => {
    const t = setTimeout(() => void cargar(), 0);
    return () => clearTimeout(t);
  }, [cargar]);

  return (
    <div className="mx-auto max-w-xl">
      <section className="overflow-hidden rounded-3xl border border-border bg-background shadow-[0_12px_24px_rgba(47,174,201,0.08)]">
        <Encabezado
          resumen={estado.tipo === "listo" ? estado.resumen : null}
          conCuenta={!!identificador}
        />
        {!identificador ? (
          <div className="p-6">
            <p className="mb-5 text-sm text-muted">
              Paga tus facturas con tu RUT. No necesitas iniciar sesión.
            </p>
            <IdentificarCuenta />
          </div>
        ) : estado.tipo === "cargando" ? (
          <Cargando />
        ) : estado.tipo === "error" ? (
          <Aviso tono="error" titulo="No pudimos cargar tu cuenta">
            <button
              type="button"
              onClick={() => void cargar()}
              className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium underline"
            >
              <RefreshCw size={14} aria-hidden />
              Reintentar
            </button>
          </Aviso>
        ) : (
          <Cuenta resumen={estado.resumen} identificador={identificador} />
        )}
      </section>
      <p className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted">
        <Lock size={12} aria-hidden />
        El pago se hace en el sitio seguro de Webpay.
      </p>
    </div>
  );
}

function Encabezado({
  resumen,
  conCuenta,
}: {
  resumen: Resumen | null;
  conCuenta: boolean;
}) {
  const marca = useMarca();
  const cliente = resumen?.cliente;
  return (
    <header className="relative overflow-hidden bg-foreground px-6 pb-6 pt-7 text-background">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-20 -top-24 h-60 w-60 rounded-full border-[10px] border-primary/20"
      />
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">
        Portal de pagos
      </p>
      <h1 className="mt-1 text-2xl font-bold">Paga tu cuenta</h1>
      {cliente ? (
        <div className="mt-3 text-sm text-background/80">
          <p>
            Cuenta de{" "}
            <strong className="font-semibold text-background">
              {cliente.nombre}
            </strong>
          </p>
          {cliente.rut ? (
            <p className="mt-0.5 font-mono text-xs">RUT {cliente.rut}</p>
          ) : null}
        </div>
      ) : null}
      {conCuenta ? (
        <Link
          href={rutaMarca(marca, "/pagar")}
          className="relative mt-4 inline-block text-xs font-medium text-primary underline-offset-4 hover:underline"
        >
          Pagar otra cuenta
        </Link>
      ) : null}
    </header>
  );
}

function Cuenta({
  resumen,
  identificador,
}: {
  resumen: Resumen;
  identificador: Identificador;
}) {
  const { whatsappUrl } = useMarca();
  if (!resumen.encontrado) {
    return (
      <Aviso tono="neutro" titulo="No encontramos una cuenta con esos datos">
        <p className="mt-1">Revisa el RUT.</p>
      </Aviso>
    );
  }
  // Precondición del CU-42: "una deuda pendiente identificada", que da G8.
  if (resumen.saldo === null || resumen.facturas === null) {
    return (
      <Aviso tono="alerta" titulo="No pudimos obtener tu deuda en este momento">
        <p className="mt-1">Intenta más tarde.</p>
      </Aviso>
    );
  }
  if (resumen.saldo <= 0) {
    return (
      <div className="p-8 text-center">
        <CheckCircle2 size={36} className="mx-auto text-success" aria-hidden />
        <p className="mt-3 text-lg font-semibold text-success">Estás al día</p>
        <p className="mt-1 text-sm text-muted">No tienes deuda pendiente.</p>
      </div>
    );
  }
  if (resumen.facturas.length === 0) {
    return (
      <Aviso tono="alerta" titulo="Tu deuda no se puede pagar en línea">
        <p className="mt-1">
          Escríbenos por{" "}
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline"
          >
            WhatsApp
            <span className="sr-only"> (se abre en una pestaña nueva)</span>
          </a>{" "}
          y te ayudamos.
        </p>
      </Aviso>
    );
  }
  return (
    <Pago
      facturas={resumen.facturas}
      medios={resumen.medios}
      identificador={identificador}
    />
  );
}

function Pago({
  facturas,
  medios,
  identificador,
}: {
  facturas: FacturaPagable[];
  medios: Medio[];
  identificador: Identificador;
}) {
  const [clave, setClave] = useState<string | null>(null);
  const [medio, setMedio] = useState<MedioId | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState("");
  const [webpay, setWebpay] = useState<{ url: string; token: string } | null>(
    null,
  );
  const opciones = facturas.flatMap(opcionesDe);
  const elegida = opciones.find((o) => o.clave === clave) ?? null;

  async function pagar() {
    if (!elegida || !medio) return;
    setEnviando(true);
    setAviso("");
    try {
      // Se manda qué se paga, no el monto: lo que se cobra lo dice G8.
      const inicio = await api.post<{ url: string; token: string }>(
        "/pagos/iniciar",
        { ...identificador, ...elegida.envio, medio },
      );
      setWebpay(inicio);
    } catch (e) {
      // Excepción 1 del CU-42: el medio no está disponible.
      setAviso(
        (e as { message?: string }).message ??
          "No pudimos iniciar el pago. Intenta más tarde.",
      );
      setEnviando(false);
    }
  }

  if (webpay) return <RedireccionWebpay url={webpay.url} token={webpay.token} />;

  return (
    <>
      <ol className="divide-y divide-border">
        <li className="p-6">
          <fieldset>
            <legend className="contents">
              <Paso numero={1} titulo="Elige la factura" />
            </legend>
            <div className="mt-4 grid gap-3">
              {opciones.map((o) => (
                <label
                  key={o.clave}
                  className="flex cursor-pointer items-center gap-4 rounded-2xl border border-border px-4 py-3.5 transition-all hover:border-primary has-[:checked]:border-primary has-[:checked]:bg-surface has-[:checked]:shadow-[0_12px_24px_rgba(47,174,201,0.08)] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
                >
                  <input
                    type="radio"
                    name="factura"
                    value={o.clave}
                    checked={clave === o.clave}
                    disabled={!o.disponible}
                    onChange={() => {
                      setClave(o.clave);
                      setAviso("");
                    }}
                    className="h-4 w-4 accent-primary-bright"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-foreground">
                      {o.titulo}
                    </span>
                    {o.detalle ? (
                      <span className="mt-0.5 block text-xs text-muted">
                        {o.detalle}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-base font-bold text-foreground">
                    {formatPrecio(o.monto)}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </li>
        <li className="p-6">
          <fieldset>
            <legend className="contents">
              <Paso numero={2} titulo="Elige un medio de pago" />
            </legend>
            <div className="mt-4 grid gap-3">
              {medios.map((m) => {
                const Icono = ICONO_MEDIO[m.id];
                return (
                  <label
                    key={m.id}
                    className="flex cursor-pointer items-center gap-4 rounded-2xl border border-border px-4 py-3.5 transition-all hover:border-primary has-[:checked]:border-primary has-[:checked]:bg-surface has-[:checked]:shadow-[0_12px_24px_rgba(47,174,201,0.08)]"
                  >
                    <input
                      type="radio"
                      name="medio"
                      value={m.id}
                      checked={medio === m.id}
                      onChange={() => {
                        setMedio(m.id);
                        setAviso("");
                      }}
                      className="h-4 w-4 accent-primary-bright"
                    />
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-deep text-primary-bright">
                      <Icono size={20} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-semibold text-foreground">
                          {m.nombre}
                        </span>
                        {m.disponible ? null : (
                          <span className="rounded-full bg-warning-container px-2 py-0.5 text-[11px] font-semibold text-on-warning-container">
                            No disponible
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted">
                        {m.descripcion}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div aria-live="polite">
            {aviso ? (
              <p
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl bg-warning-container px-4 py-3 text-sm text-on-warning-container"
              >
                <AlertCircle size={18} className="mt-0.5 shrink-0" aria-hidden />
                {aviso}
              </p>
            ) : null}
          </div>
        </li>
      </ol>
      <footer className="sticky bottom-0 flex items-center justify-between gap-4 border-t border-border bg-background/95 px-6 py-4 backdrop-blur">
        <div>
          <p className="text-xs text-muted">Total a pagar</p>
          <p className="text-2xl font-extrabold text-foreground">
            {elegida ? formatPrecio(elegida.monto) : "—"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void pagar()}
          disabled={!elegida || !medio || enviando}
          className="min-w-32 rounded-xl bg-accent px-7 py-3 text-base font-bold text-on-accent shadow-sm transition-all hover:shadow-md hover:brightness-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {enviando ? "Un momento…" : "Pagar"}
        </button>
      </footer>
    </>
  );
}

function Paso({ numero, titulo }: { numero: number; titulo: string }) {
  return (
    <h2 className="flex items-center gap-3 text-base font-semibold text-foreground">
      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-primary-bright text-sm font-bold text-background">
        {numero}
      </span>
      {titulo}
    </h2>
  );
}

function Cargando() {
  return (
    <div className="animate-pulse space-y-4 p-6" aria-busy="true">
      <div className="h-4 w-32 rounded bg-border" />
      <div className="h-20 rounded-2xl bg-border" />
      <div className="h-4 w-44 rounded bg-border" />
      <div className="h-16 rounded-2xl bg-border" />
      <span className="sr-only">Cargando tu cuenta…</span>
    </div>
  );
}

const TONO_AVISO = {
  error: "bg-error-container text-on-error-container",
  alerta: "bg-warning-container text-on-warning-container",
  neutro: "bg-surface text-foreground",
} as const;

function Aviso({
  tono,
  titulo,
  children,
}: {
  tono: keyof typeof TONO_AVISO;
  titulo: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="p-6">
      <div className={`flex items-start gap-3 rounded-2xl p-5 text-sm ${TONO_AVISO[tono]}`}>
        <AlertCircle size={20} className="mt-0.5 shrink-0" aria-hidden />
        <div>
          <p className="font-semibold">{titulo}</p>
          {children}
        </div>
      </div>
    </div>
  );
}

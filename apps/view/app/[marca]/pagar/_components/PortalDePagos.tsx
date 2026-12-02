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

/** Una cuota de un convenio, con lo que falta según el CRM (sc-87). */
type CuotaConvenio = {
  id_cuota: number;
  numero: number;
  vence: string;
  /** Lo que falta. `null` si el CRM la deja en revisión. */
  saldo: number | null;
  /** Ya tiene un abono. */
  parcial: boolean;
  pagable: boolean;
};

type Convenio = {
  id_convenio: number;
  saldo: number;
  /** Se puede pagar la factura completa con este convenio. */
  completa: boolean;
  /** No cuadra con la factura: no se cobra nada de él. */
  revision: boolean;
  cuotas: CuotaConvenio[];
};

/** Una factura que G8 deja pagar, con su saldo y su vencimiento efectivo. */
type FacturaPagable = {
  id_factura: number;
  saldo: number;
  vence: string | null;
  /** Sus convenios con cuotas por pagar: se elige uno, aunque sea el único. */
  convenios?: Convenio[];
  /** No se pudo consultar su convenio: no se cobra hasta reintentar. */
  convenio_no_disponible?: true;
};

/** Algo que se puede elegir: una factura completa o una cuota. */
type Opcion = {
  clave: string;
  titulo: string;
  detalle: string | null;
  /** `null` si no se sabe cuánto falta (una cuota en revisión). */
  monto: number | null;
  disponible: boolean;
  envio: { id_factura: number; id_convenio?: number; id_cuota?: number };
};

const CONVENIO_EN_REVISION =
  "Este convenio necesita revisión: escríbenos antes de pagar.";

function opcionesDe(f: FacturaPagable): Opcion[] {
  const vence = f.vence ? `Vence el ${fechaCalendario(f.vence, "larga")}` : null;
  const completa: Opcion = {
    clave: `${f.id_factura}`,
    titulo: `Factura N° ${f.id_factura}`,
    detalle: vence,
    monto: f.saldo,
    disponible: true,
    envio: { id_factura: f.id_factura },
  };
  // No saber si tiene convenio no es lo mismo que no tenerlo: no se cobra.
  if (f.convenio_no_disponible) {
    return [
      {
        ...completa,
        detalle:
          "No pudimos consultar su convenio. Intenta de nuevo en unos minutos.",
        disponible: false,
      },
    ];
  }
  if (!f.convenios?.length) return [completa];
  return f.convenios.flatMap((c) => [
    ...c.cuotas.map((q) => opcionCuota(f.id_factura, c, q)),
    {
      ...completa,
      clave: `${f.id_factura}-${c.id_convenio}`,
      titulo: `Factura N° ${f.id_factura} completa · Convenio N° ${c.id_convenio}`,
      detalle: c.revision
        ? CONVENIO_EN_REVISION
        : c.completa
          ? vence
          : "Para pagar la factura completa, escríbenos.",
      disponible: !c.revision && c.completa,
      envio: { id_factura: f.id_factura, id_convenio: c.id_convenio },
    },
  ]);
}

/** Cualquier cuota con saldo se puede pagar, no solo la primera. */
function opcionCuota(
  idFactura: number,
  c: Convenio,
  q: CuotaConvenio,
): Opcion {
  const disponible = !c.revision && q.pagable && q.saldo !== null;
  const estado = c.revision
    ? CONVENIO_EN_REVISION
    : !disponible
      ? "Necesita revisión: escríbenos antes de pagarla."
      : q.parcial
        ? "Ya tiene un abono: pagas lo que falta."
        : null;
  return {
    clave: `${idFactura}-${c.id_convenio}-${q.id_cuota}`,
    titulo: `Cuota ${q.numero} · Convenio N° ${c.id_convenio} · Factura N° ${idFactura}`,
    detalle: [`Vence el ${fechaCalendario(q.vence, "larga")}`, estado]
      .filter(Boolean)
      .join(" · "),
    monto: q.saldo,
    disponible,
    envio: { id_factura: idFactura, id_convenio: c.id_convenio, id_cuota: q.id_cuota },
  };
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
          <Cuenta
            resumen={estado.resumen}
            identificador={identificador}
            onReintentar={() => void cargar()}
          />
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
  onReintentar,
}: {
  resumen: Resumen;
  identificador: Identificador;
  onReintentar: () => void;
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
      onReintentar={onReintentar}
    />
  );
}

function Pago({
  facturas,
  medios,
  identificador,
  onReintentar,
}: {
  facturas: FacturaPagable[];
  medios: Medio[];
  identificador: Identificador;
  onReintentar: () => void;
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
                  {o.monto === null ? null : (
                    <span className="text-base font-bold text-foreground">
                      {formatPrecio(o.monto)}
                    </span>
                  )}
                </label>
              ))}
            </div>
            {facturas.some((f) => f.convenio_no_disponible) ? (
              <button
                type="button"
                onClick={onReintentar}
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium underline"
              >
                <RefreshCw size={14} aria-hidden />
                Reintentar
              </button>
            ) : null}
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
            {elegida && elegida.monto !== null ? formatPrecio(elegida.monto) : "—"}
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

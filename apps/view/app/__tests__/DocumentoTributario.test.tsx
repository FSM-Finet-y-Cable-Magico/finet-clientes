import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DocumentoTributario from '@/app/_components/portal/DocumentoTributario';
import PagosAnteriores from '@/app/_components/portal/PagosAnteriores';

const GENERADO = {
  id_pago: 9001,
  estado: 'GENERADO',
  tipo_documento: 'BOLETA',
  folio: '123456',
  fecha_emision: '2026-10-02',
  descarga_disponible: true,
};
const SIN_DOCUMENTO = {
  ...GENERADO,
  tipo_documento: null,
  folio: null,
  fecha_emision: null,
  descarga_disponible: false,
};
const respuesta = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: () => Promise.resolve(body),
  blob: () => Promise.resolve(new Blob(['%PDF-'])),
});
const fetchMock = () => global.fetch as jest.Mock;

/** SC-278: la boleta o factura de un pago. */
describe('DocumentoTributario', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
  });

  async function consultar(body: unknown, status = 200) {
    const user = userEvent.setup();
    fetchMock().mockResolvedValueOnce(respuesta(body, status));
    render(<DocumentoTributario idPago={9001} fecha="02/10/2026" />);
    await user.click(
      screen.getByRole('button', { name: /consultar boleta o factura/i }),
    );
    return user;
  }

  it('al abrir el historial no consulta nada, y el comprobante sigue ahí', async () => {
    const user = userEvent.setup();
    fetchMock().mockResolvedValueOnce(
      respuesta({
        comprobante_disponible: true,
        pagos: [1, 2].map((id_pago) => ({
          id_pago,
          fecha_pago: `2026-10-0${id_pago}T15:00:00.000Z`,
          periodo: 'Octubre 2026',
          monto: 9995,
          pasarela: 'Webpay',
        })),
      }),
    );
    render(<PagosAnteriores />);
    const tabla = within(await screen.findByRole('table'));
    expect(fetchMock()).toHaveBeenCalledTimes(1);
    expect(
      tabla.getAllByRole('link', { name: /descargar comprobante/i }),
    ).toHaveLength(2);

    fetchMock().mockResolvedValueOnce(respuesta(GENERADO));
    await user.click(
      tabla.getByRole('button', { name: /consultar.*02\/10\/2026/i }),
    );
    expect(await tabla.findByText(/boleta n° 123456/i)).toBeInTheDocument();
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(fetchMock().mock.calls[1][0]).toMatch(
      /\/portal\/pagos\/2\/documento-tributario$/,
    );
  });

  it('con el archivo, ofrece la descarga según el tipo', async () => {
    await consultar({ ...GENERADO, tipo_documento: 'FACTURA' });

    expect(await screen.findByText(/factura n° 123456/i)).toBeInTheDocument();
    expect(screen.getByText(/emitida el 02\/10\/2026/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /descargar factura/i }),
    ).toBeEnabled();
  });

  it('con folio y sin archivo, lo dice y deja consultar de nuevo', async () => {
    await consultar({ ...GENERADO, descarga_disponible: false });

    expect(await screen.findByText(/todavía no está disponible/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: /descargar/i })).toBeNull();
    expect(screen.getByRole('button', { name: /de nuevo/i })).toBeEnabled();
  });

  it.each([
    ['EN_PROCESO', 'En proceso', true],
    ['EN_REVISION', /consulta más tarde/i, true],
    ['NO_DISPONIBLE', 'Documento no disponible', false],
  ])('%s', async (estado, texto, seConsulta) => {
    await consultar({ ...SIN_DOCUMENTO, estado });

    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: /de nuevo/i })).toHaveLength(
      seConsulta ? 1 : 0,
    );
  });

  it('si falla la consulta, se puede reintentar', async () => {
    const user = await consultar({ message: 'x' }, 503);

    expect(await screen.findByText(/no pudimos consultarla/i)).toBeVisible();
    fetchMock().mockResolvedValueOnce(respuesta(GENERADO));
    await user.click(screen.getByRole('button', { name: /consultar/i }));
    expect(await screen.findByText(/boleta n° 123456/i)).toBeVisible();
    expect(screen.queryByText(/no pudimos/i)).toBeNull();
  });

  it('descarga el PDF, y si falla lo dice sin sacar al cliente del portal', async () => {
    URL.createObjectURL = jest.fn(() => 'blob:x');
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const user = await consultar(GENERADO);
    const boton = await screen.findByRole('button', { name: /descargar/i });

    fetchMock().mockResolvedValueOnce(respuesta({}, 503));
    await user.click(boton);
    expect(await screen.findByText(/no pudimos descargarla/i)).toBeVisible();
    expect(click).not.toHaveBeenCalled();

    fetchMock().mockResolvedValueOnce(respuesta({}));
    await user.click(boton);
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(fetchMock()).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/9001\/documento-tributario\/pdf$/),
      { credentials: 'include' },
    );
    click.mockRestore();
  });
});

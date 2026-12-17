import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import i18n from "../i18n/index.js";
import DetalleProyecto from "../components/DetalleProyecto.jsx";
import {
  calcularYield,
  obtenerAportacion,
  obtenerBalanceMXNe,
  obtenerProyecto,
} from "../stellar/contrato";

vi.mock("../stellar/contrato", () => ({
  CONFIG: {
    YIELD_CETES_BPS: 5000000,
    YIELD_AMM_BPS: 2000000,
  },
  contribuir: vi.fn(),
  retirarPrincipal: vi.fn(),
  retiroAnticipado: vi.fn(),
  reclamarYield: vi.fn(),
  abandonarProyecto: vi.fn(),
  solicitarContinuar: vi.fn(),
  obtenerAportacion: vi.fn(),
  calcularYield: vi.fn(),
  obtenerProyecto: vi.fn(),
  obtenerBalanceMXNe: vi.fn(),
  mxneAStroops: vi.fn((mxne) => BigInt(Math.round(Number(mxne) * 10_000_000))),
  stroopsAMXNe: vi.fn((stroops) => {
    const value = Number(stroops ?? 0) / 10_000_000;
    return `${value.toLocaleString("es-MX", { minimumFractionDigits: 2 })} MXNe`;
  }),
}));

// ─── Utilidades ───────────────────────────────────────────────────────────────

const DIRECCION = "GBACKER000000000000000000000000000000000000000000000";
const AHORA_MS = Date.UTC(2026, 5, 1, 12, 0, 0);
const AHORA_S = Math.floor(AHORA_MS / 1000);
const SEGUNDOS_MEDICION = 10;

function proyecto(overrides = {}) {
  return {
    id: 1,
    nombre: "Huerto Comunitario",
    descripcion: "Alimentos para familias",
    estado: "EnProgreso",
    dueno: "GOWNER0000000000000000000000000000000000000000000000",
    meta: 1_000_000_000n,
    aportado: 250_000_000n,
    yield_entregado: 0n,
    timestamp_inicio: AHORA_S - 86_400,
    timestamp_vencimiento: 0,
    tiempo_meses: 12,
    capital_en_cetes: 0n,
    capital_en_amm: 0n,
    doc_hash: "cid1|cid2|cid3",
    ...overrides,
  };
}

function renderDetalle(alRender = () => {}) {
  return render(
    <MemoryRouter initialEntries={["/proyectos/1"]}>
      <I18nextProvider i18n={i18n}>
        <Routes>
          <Route
            path="/proyectos/:id"
            element={
              <Profiler id="DetalleProyecto" onRender={alRender}>
                <DetalleProyecto
                  direccion={DIRECCION}
                  onCerrar={vi.fn()}
                  onError={vi.fn()}
                  onToast={vi.fn()}
                />
              </Profiler>
            }
          />
        </Routes>
      </I18nextProvider>
    </MemoryRouter>,
  );
}

// RTL no detecta los fake timers de Vitest (findBy/waitFor se colgarían), así
// que vaciamos las promesas de los mocks avanzando 0 ms dentro de act.
async function vaciarPromesas() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

// Avanza segundo a segundo, cada uno en su propio act: un único act agruparía
// todas las actualizaciones en un solo commit y ocultaría el tic por segundo.
async function avanzar(ms) {
  for (let restante = ms; restante > 0; restante -= 1000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(1000, restante));
    });
  }
}

function ponerOculto(oculto) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => oculto });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (oculto ? "hidden" : "visible"),
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function cargar(overrides, alRender) {
  obtenerProyecto.mockResolvedValue(proyecto(overrides));
  renderDetalle(alRender);
  await vaciarPromesas();
  expect(screen.getByRole("heading", { name: "Huerto Comunitario", level: 1 })).toBeInTheDocument();
}

function abrirPanelRetiro() {
  fireEvent.click(screen.getByRole("button", { name: "Retirar capital" }));
}

const AVISO_RETIRO = /Si retiras hoy, el proyecto dejará de recibir/;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(AHORA_MS);
  await i18n.changeLanguage("es");
  obtenerAportacion.mockResolvedValue(100_000_000n);
  calcularYield.mockResolvedValue(0n);
  obtenerBalanceMXNe.mockResolvedValue(10_000_000_000n);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.hidden;
  delete document.visibilityState;
});

// ─── Plazo de vencimiento ─────────────────────────────────────────────────────

describe("DetalleProyecto — plazo de vencimiento (#483)", () => {
  it("antes del vencimiento no muestra 'Vencido' y mantiene el aviso de retiro anticipado", async () => {
    await cargar({ timestamp_vencimiento: AHORA_S + 60 });
    abrirPanelRetiro();

    expect(screen.queryByText("Vencido")).not.toBeInTheDocument();
    expect(screen.getByText(AVISO_RETIRO)).toBeInTheDocument();
  });

  it("al cruzar el vencimiento con la página abierta pasa a estado vencido sin recargar", async () => {
    await cargar({ timestamp_vencimiento: AHORA_S + 30 });
    abrirPanelRetiro();
    expect(screen.queryByText("Vencido")).not.toBeInTheDocument();

    await avanzar(29_000);
    expect(screen.queryByText("Vencido")).not.toBeInTheDocument();

    await avanzar(1_000);
    expect(screen.getByText("Vencido")).toBeInTheDocument();
    expect(screen.queryByText(AVISO_RETIRO)).not.toBeInTheDocument();
    expect(obtenerProyecto).toHaveBeenCalledTimes(1);
  });

  it("un proyecto ya vencido se muestra vencido desde la carga", async () => {
    await cargar({ timestamp_vencimiento: AHORA_S - 1 });
    abrirPanelRetiro();

    expect(screen.getByText("Vencido")).toBeInTheDocument();
    expect(screen.queryByText(AVISO_RETIRO)).not.toBeInTheDocument();
  });

  it("con la pestaña oculta no hay temporizadores y al volver recalcula el estado", async () => {
    await cargar({ timestamp_vencimiento: AHORA_S + 30 });

    ponerOculto(true);
    expect(vi.getTimerCount()).toBe(0);

    await avanzar(60_000);
    expect(screen.queryByText("Vencido")).not.toBeInTheDocument();

    ponerOculto(false);
    expect(screen.getByText("Vencido")).toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ─── Medición con <Profiler> ──────────────────────────────────────────────────

describe("DetalleProyecto — medición con <Profiler> (#483)", () => {
  it(`no vuelve a renderizar en ${SEGUNDOS_MEDICION} s inactivo con un proyecto cargado`, async () => {
    const commits = [];
    await cargar(
      { timestamp_vencimiento: AHORA_S + 30 * 86_400 },
      (id, fase, actualDuration) => commits.push(actualDuration),
    );
    commits.length = 0;

    await avanzar(SEGUNDOS_MEDICION * 1000);

    const totalMs = commits.reduce((suma, d) => suma + d, 0);
    console.info(
      `[#483] ${SEGUNDOS_MEDICION} s inactivo: ${commits.length} commits, ` +
      `${totalMs.toFixed(1)} ms de render (${commits.length ? (totalMs / commits.length).toFixed(2) : "0.00"} ms/commit)`,
    );
    expect(commits).toHaveLength(0);
  });

  it("al cruzar el vencimiento dentro de la ventana hace un único commit", async () => {
    const commits = [];
    await cargar(
      { timestamp_vencimiento: AHORA_S + 5 },
      (id, fase, actualDuration) => commits.push(actualDuration),
    );
    commits.length = 0;

    await avanzar(SEGUNDOS_MEDICION * 1000);

    expect(commits).toHaveLength(1);
    expect(screen.getByText("Vencido")).toBeInTheDocument();
  });
});

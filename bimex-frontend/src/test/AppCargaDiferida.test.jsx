// Carga diferida de rutas en App.jsx (#486): la landing no debe importar las
// páginas internas ni @stellar/freighter-api; cada ruta muestra `Cargando`
// mientras llega su chunk.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";

const DIRECCION = "GBIMEXTESTADDRESS000000000000000000000000000000000000AB";

// Registra qué módulos llegó a importar la app: la factory del mock corre en
// el primer import, igual que el import() de lazy(). Cada test parte de un
// registro de módulos limpio (vi.resetModules en beforeEach), así que el orden
// de los tests no importa.
const importados = vi.hoisted(() => new Set());
const crearGate = () => {
  let liberar;
  let fallar;
  const listo = new Promise((resolve, reject) => { liberar = resolve; fallar = reject; });
  return { listo, liberar: () => liberar(), fallar: (err) => fallar(err) };
};
// Retienen el chunk de Terminos / DetalleProyecto hasta que el test lo libere
const gates = vi.hoisted(() => ({ terminos: null, detalle: null }));
const setAllowedMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));


vi.mock("../stellar/contrato", () => ({
  obtenerTodosLosProyectos: vi.fn().mockResolvedValue([]),
  stroopsAMXNe: vi.fn(() => "0.00 MXNe"),
  mintearMXNePrueba: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../hooks/useCetesRate", () => ({
  useCetesRate: () => ({ rate: null, error: null }),
}));

vi.mock("../components/ConectarWallet", () => ({
  default: ({ onConectado, inNavbar = false }) => (
    <button type="button" onClick={() => onConectado(DIRECCION)}>
      {inNavbar ? "Conectar" : "Conectar con Freighter"}
    </button>
  ),
}));

// vi.mock cachea el resultado de su factory aunque se llame a vi.resetModules;
// vi.doMock se registra de nuevo en cada test, así cada import se vuelve a anotar.
function registrarMocksRastreados() {
  vi.doMock("@stellar/freighter-api", () => {
    importados.add("@stellar/freighter-api");
    return { setAllowed: setAllowedMock };
  });
  vi.doMock("../components/ListaProyectos", async () => {
    importados.add("ListaProyectos");
    const { useNavigate } = await import("react-router");
    return {
      default: function ListaMock() {
        const navigate = useNavigate();
        return (
          <div>
            <p>Lista mock</p>
            <button type="button" onClick={() => navigate("/proyectos/1")}>Ver detalle</button>
          </div>
        );
      },
    };
  });
  vi.doMock("../components/DetalleProyecto", async () => {
    importados.add("DetalleProyecto");
    await gates.detalle.listo;
    return { default: () => <h1>Detalle mock</h1> };
  });
  vi.doMock("../components/MiCuenta", () => {
    importados.add("MiCuenta");
    return { default: () => null };
  });
  vi.doMock("../components/CasosDeExito", () => {
    importados.add("CasosDeExito");
    return { default: () => null };
  });
  vi.doMock("../components/Changelog", () => {
    importados.add("Changelog");
    return { default: () => null };
  });
  vi.doMock("../components/Terminos", async () => {
    importados.add("Terminos");
    await gates.terminos.listo;
    return { default: () => <h1>Términos mock</h1> };
  });
  vi.doMock("../components/Privacidad", () => {
    importados.add("Privacidad");
    return { default: () => null };
  });
  vi.doMock("../components/AvisosLegalesMexico", () => {
    importados.add("AvisosLegalesMexico");
    return { default: () => null };
  });
  vi.doMock("../components/OnboardingTour", () => {
    importados.add("OnboardingTour");
    return { default: () => null };
  });
}

vi.mock("../components/Recompensas", () => ({ default: () => null }));

vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));

let App;

function renderApp(ruta = "/") {
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  importados.clear();
  gates.terminos = crearGate();
  gates.detalle = crearGate();
  setAllowedMock.mockClear();
  vi.resetModules();
  registrarMocksRastreados();
  ({ default: App } = await import("../App.jsx"));
  const { default: i18n } = await import("../i18n/index.js");
  await i18n.changeLanguage("es");
  // Sin tour: así OnboardingTour no se pide al conectar
  localStorage.setItem("bimex.tour.completed", "true");
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("App — carga diferida (#486)", () => {
  it("la landing no importa rutas internas, páginas legales ni freighter-api", async () => {
    renderApp("/");

    expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
    expect([...importados]).toEqual([]);
  });

  it("muestra Cargando mientras llega el chunk de la ruta y luego la página", async () => {
    renderApp("/terminos");

    expect(await screen.findByText("Cargando...")).toBeInTheDocument();
    expect(screen.queryByText("Términos mock")).not.toBeInTheDocument();

    gates.terminos.liberar();

    expect(await screen.findByRole("heading", { name: "Términos mock" })).toBeInTheDocument();
    expect(screen.queryByText("Cargando...")).not.toBeInTheDocument();
  });

  it("al navegar de la lista al detalle muestra Cargando en vez de dejar la lista", async () => {
    const user = userEvent.setup();
    renderApp("/proyectos");

    await user.click(await screen.findByRole("button", { name: "Ver detalle" }));

    // react-router navega dentro de startTransition: sin `key` por ruta, React
    // reutilizaría el Suspense y mantendría la lista visible con la URL nueva.
    expect(await screen.findByText("Cargando...")).toBeInTheDocument();
    expect(screen.queryByText("Lista mock")).not.toBeInTheDocument();

    gates.detalle.liberar();

    expect(await screen.findByRole("heading", { name: "Detalle mock" })).toBeInTheDocument();
  });

  it("muestra Cargando según el idioma activo", async () => {
    const { default: i18n } = await import("../i18n/index.js");
    await i18n.changeLanguage("en");
    renderApp("/terminos");

    expect(await screen.findByText("Loading...")).toBeInTheDocument();
  });

  it("si el chunk de una ruta falla muestra un error con Recargar y se recupera al navegar", async () => {
    // React registra el error capturado por el límite; no ensuciar la salida
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();
    renderApp("/terminos");

    gates.terminos.fallar(new Error("Failed to fetch dynamically imported module"));

    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("No se pudo cargar esta sección");
    expect(screen.getByRole("button", { name: "Recargar" })).toBeInTheDocument();
    // La navbar sigue montada: el error queda acotado a las rutas
    expect(screen.getByRole("button", { name: "Mi cuenta" })).toBeInTheDocument();

    // /cuenta sin wallet redirige a "/": el límite se reinicia y pinta la landing
    await user.click(screen.getByRole("button", { name: "Mi cuenta" }));

    expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("importa @stellar/freighter-api solo al cerrar sesión", async () => {
    const user = userEvent.setup();
    renderApp("/");

    const [conectar] = await screen.findAllByRole("button", { name: "Conectar con Freighter" });
    await user.click(conectar);
    expect(await screen.findByText("Lista mock")).toBeInTheDocument();
    expect(importados.has("@stellar/freighter-api")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Salir" }));

    await waitFor(() => expect(setAllowedMock).toHaveBeenCalledWith(false));
    expect(importados.has("@stellar/freighter-api")).toBe(true);
    expect(await screen.findByRole("heading", { level: 1 })).toBeInTheDocument();
  });
});

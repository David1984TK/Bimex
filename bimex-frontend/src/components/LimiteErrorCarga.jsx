import { Component } from "react";

/**
 * Límite de error para rutas y componentes con carga diferida (#486).
 *
 * Si el chunk de un `lazy()` falla (red caída, deploy nuevo con otros hashes),
 * muestra `fallback` en lugar de desmontar toda la app. Se reinicia cuando
 * cambia `resetKey` (p. ej. el pathname), sin remontar a los hijos como haría
 * un `key` de React.
 */
export default class LimiteErrorCarga extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prevProps, prevState) {
    // Solo si el error ya se mostraba antes del cambio: un error recién capturado
    // al llegar a la ruta nueva no debe borrarse en el mismo commit.
    if (this.state.error && prevState.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) return this.props.fallback ?? null;
    return this.props.children;
  }
}

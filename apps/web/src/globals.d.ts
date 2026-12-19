/** The version this page was built from (vite.config.ts "define"). */
declare const __APP_VERSION__: string | undefined;

// Minimal types until @xterm/addon-webgl is installed (the real package types replace this).
declare module "@xterm/addon-webgl" {
  /** GPU renderer addon for xterm. */
  export class WebglAddon {
    constructor(preserveDrawingBuffer?: boolean);
    activate(terminal: unknown): void;
    onContextLoss(listener: () => void): { dispose(): void };
    dispose(): void;
  }
}

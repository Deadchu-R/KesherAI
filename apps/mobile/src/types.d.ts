/**
 * Minimal ambient declarations for `react` and `react-native`, used only while the real
 * packages are not installed (no network in the worktree). They are not a substitute
 * for the real modules: building the app still needs `react`, `react-native` and their types.
 */
declare module "react" {
  export function useState<S>(initial: S | (() => S)): [S, (v: S | ((p: S) => S)) => void];
  export function useEffect(effect: () => void | (() => void), deps?: unknown[]): void;
  export function useCallback<T extends (...args: never[]) => unknown>(fn: T, deps: unknown[]): T;
  export const Fragment: unknown;
}

declare module "react/jsx-runtime" {
  export function jsx(type: unknown, props: unknown, key?: string): unknown;
  export function jsxs(type: unknown, props: unknown, key?: string): unknown;
  export const Fragment: unknown;
}

declare module "react-native" {
  /** Any component that takes children and style props; typed loosely on purpose. */
  export type RNComponent = (props: { children?: unknown; style?: unknown; [k: string]: unknown }) => unknown;
  export const ActivityIndicator: RNComponent;
  export const Pressable: RNComponent;
  export const ScrollView: RNComponent;
  export const Text: RNComponent;
  export const TextInput: RNComponent;
  export const View: RNComponent;
  export const StyleSheet: { create<T extends Record<string, Record<string, unknown>>>(styles: T): T };
}

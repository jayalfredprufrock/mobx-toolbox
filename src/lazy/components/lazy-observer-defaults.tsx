import { createContext, useContext, useMemo } from "react";
import type React from "react";
import type { LazyObserverBaseProps } from "./lazy-observer";

/** What a {@link LazyObserverDefaults} can supply: the props that tend to be a house style. */
export type LazyObserverDefaultsValue = Pick<
  LazyObserverBaseProps,
  "placeholder" | "error" | "sustain"
>;

export const lazyObserverDefaultsContext = createContext<LazyObserverDefaultsValue>({});

/** The defaults in effect here, already merged with every provider above. */
export const useLazyObserverDefaults = (): LazyObserverDefaultsValue =>
  useContext(lazyObserverDefaultsContext);

export interface LazyObserverDefaultsProps extends LazyObserverDefaultsValue {
  children?: React.ReactNode;
}

/**
 * Sets `placeholder`, `error` and `sustain` for every `LazyObserver` below it, so the app's loader
 * is written once instead of at every call site.
 *
 * ```tsx
 * <LazyObserverDefaults placeholder={<Spinner />}>
 *   <App />
 * </LazyObserverDefaults>
 * ```
 *
 * Each prop resolves on its own: the observer's own prop, then the nearest provider that set it,
 * then the built-in default. Nested providers merge with their parent rather than replacing it, so
 * a section can change `sustain` and keep the app's spinner.
 *
 * "Set" means not `undefined`. `placeholder={null}` is a real value — render nothing — and
 * overrides a provider; leaving the prop off inherits.
 *
 * **A default `error` changes semantics, not just looks.** Without one, a load failure with
 * nothing to render is thrown to the nearest error boundary. With one, every observer below renders
 * the failure in place instead, and the boundary only ever sees bugs thrown while rendering
 * `children`.
 */
export function LazyObserverDefaults({
  children,
  placeholder,
  error,
  sustain,
}: LazyObserverDefaultsProps) {
  const parent = useLazyObserverDefaults();
  // Memoized so an unrelated re-render with the same props doesn't re-render every observer below.
  // Inline JSX for `placeholder` is a new element each render and defeats this — harmless in
  // practice, since a provider like this sits near the root and rarely renders.
  const value = useMemo<LazyObserverDefaultsValue>(
    () => ({
      placeholder: placeholder !== undefined ? placeholder : parent.placeholder,
      error: error !== undefined ? error : parent.error,
      sustain: sustain !== undefined ? sustain : parent.sustain,
    }),
    [parent, placeholder, error, sustain],
  );
  return (
    <lazyObserverDefaultsContext.Provider value={value}>
      {children}
    </lazyObserverDefaultsContext.Provider>
  );
}

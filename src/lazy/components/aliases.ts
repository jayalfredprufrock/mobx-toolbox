import type { Lazy as LazyValue } from "../lazy";
import { LazyObserver } from "./lazy-observer";
import { LazyObserverDefaults } from "./lazy-observer-defaults";

/**
 * Shorthand for `LazyObserver`.
 *
 * `Lazy` is also the type of the object `lazy()` returns. Both are declared here under one name —
 * TypeScript keeps values and types apart — so `<Lazy observe={users}>` renders the component and
 * `Lazy<User[]>` still names the object. The barrel re-exports this module's `Lazy` explicitly so
 * the two don't collide.
 */
export const Lazy = LazyObserver;
export type Lazy<T = any> = LazyValue<T>;

/** Shorthand for `LazyObserverDefaults`. */
export const LazyDefaults = LazyObserverDefaults;

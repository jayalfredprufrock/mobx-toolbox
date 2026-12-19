export * from "./lazy";
export * from "./use-lazy";
export * from "./components";
// `Lazy` is both the lazy object's type and the `LazyObserver` shorthand. `./components/aliases`
// declares the two together, so this explicit export carries both and settles the ambiguity.
export { Lazy } from "./components/aliases";

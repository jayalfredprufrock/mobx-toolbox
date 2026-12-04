import {
  action,
  computed,
  makeObservable,
  observable,
  untracked,
  observableRef,
  runInAction,
  toJS,
  type AnnotationMapEntry,
} from "mobx";
import {
  IsDiscriminatedUnion,
  findVariant,
  flattenVariants,
  type TDiscriminatedUnion,
  type UnionMember,
  type UnionSchema,
} from "../util/union-schema";
import { WeakRefMap } from "../util/weak-ref-map";
import * as T from "typebox";

// -----------------------------------------------------------------------------
// Public structural contract
// -----------------------------------------------------------------------------

/** What a model reports to its stores. Loads never emit — only mutations do. */
export type ModelEventType = "created" | "updated" | "deleted";

/**
 * The one thing a store exposes for a model to keep it in step. Stores register themselves with the
 * model class, held weakly, so a model needs no reference to any store — which is what lets several
 * stores over the same resource all stay consistent.
 */
export interface ModelListener {
  onModelEvent(type: ModelEventType, model: any): void;
}

/**
 * Root schema for a model: a single object (`makeModel`) or a discriminated
 * union of objects (`DiscriminatedUnion`) — nested at any depth, since a union of
 * unions is just a longer flat union. Shared by `makeModel` and by
 * `makeStore`, which accepts either.
 */
export type ModelSchema = T.TObject | UnionSchema;

/**
 * Fold several values into one map key. A lone value is handed back as it stands, so a numeric id
 * stays a number; several are joined on `\u0000`, which no real id contains — so no two different
 * combinations can spell the same key.
 *
 * Shared by the identity map and by a store's keyed collections, which is the point: a record and
 * the params that select it serialize the same way.
 */
export const serializeKey = (values: readonly unknown[]): string | number =>
  values.length === 1 ? (values[0] as string | number) : values.map(String).join("\u0000");

/**
 * @internal When a record's fields were last replaced. Stamped by `setData`, so every path that
 * loads a record — `instantiate` from a list, `get`, `reload`, `update`, a custom action — refreshes
 * it through one choke point.
 *
 * A symbol so it never collides with a schema field and never reaches `toJSON`, and deliberately
 * *not* observable: it is metadata read imperatively by `get`, and making it observable would
 * re-render every consumer of a record on each load for nothing.
 */
export const LOADED_AT = Symbol("loadedAt");

/** Per-instance raw payloads of nested fields, keyed by field — what `toJSON` serializes from. */
const NESTED_RAW = Symbol("nestedRaw");

/**
 * The property names an embedded schema node can carry — through an array's items and any union
 * member (a nullable object is a union with null) — so `toJSON` emits the embedded shape exactly.
 */
function embeddedKeys(node: any): Set<string> {
  const names = new Set<string>();
  const walk = (n: any): void => {
    if (!n || typeof n !== "object") return;
    if (n.type === "object" && n.properties)
      for (const k of Object.keys(n.properties)) names.add(k);
    if (n.items) walk(n.items);
    if (Array.isArray(n.anyOf)) n.anyOf.forEach(walk);
  };
  walk(node);
  return names;
}

/** The schema node for `field`, across every variant that declares it. */
function fieldSchemas(schema: ModelSchema, field: string): unknown[] {
  const objects = T.IsUnion(schema) ? flattenVariants(schema) : [schema];
  return objects.map((o) => o.properties[field]).filter((n) => n !== undefined);
}

/**
 * Internal: a static method listing the keys `cache` is holding strongly. For tests, which can't
 * observe retention through garbage collection; not part of the public API.
 */
export const RETAINED = Symbol("retained");

/** The registry key a singleton (`keys: []`) maps to. Prefixed so no real id can collide with it. */
const SINGLETON_KEY = "\u0000singleton";

/**
 * Every property name across the schema. For a union this is the merged set of
 * all variants' keys, so all of them are made observable up front — that keeps
 * `setData` reactive even when it switches the active variant. `toJSON` picks
 * only the keys of the variant its discriminator names.
 */
function getPropertyNames(schema: ModelSchema): string[] {
  if (!T.IsUnion(schema)) return Object.keys(schema.properties);
  const names = new Set<string>();
  for (const variant of flattenVariants(schema)) {
    for (const key of Object.keys(variant.properties)) names.add(key);
  }
  return [...names];
}

// -----------------------------------------------------------------------------
// Type plumbing
// -----------------------------------------------------------------------------

type Resource<S extends ModelSchema> = T.Static<S>;

/**
 * What `keys` may hold: the schema fields that identify one record, or `false` to declare that this
 * model has no identity at all. `[]` is neither of those — a resource with no identifying fields is
 * a singleton, so it identity-maps to exactly one instance.
 */
export type KeySpec<S extends ModelSchema> = readonly (keyof Resource<S>)[] | false;

/**
 * Every field name across the schema. For a union this is the union of *all* variants' keys, not
 * just the shared ones — `keyof` a union type resolves to the shared keys alone, but the
 * constructor annotates every variant's fields, so a variant-specific field is a real field at
 * runtime and must be nameable here.
 */
type FieldName<S extends ModelSchema> =
  Resource<S> extends infer R ? (R extends unknown ? keyof R & string : never) : never;

/**
 * Per-field observability overrides, keyed by schema field. Anything left out keeps the default of
 * `observableRef`.
 */
export type FieldAnnotations<S extends ModelSchema> = Partial<
  Record<FieldName<S>, AnnotationMapEntry>
>;

/**
 * A model class a schema field can be nested as. Structural, so any generated model class — or a
 * subclass of one — fits; whether its payload matches the field is checked separately, by
 * {@link NestedMustFit}, where the field is in view.
 */
export type NestedModelClass = { new (data: any): object; readonly keys: unknown };

/** Schema fields mapped to the model class each one is instantiated as. */
export type NestedSpec<S extends ModelSchema> = Partial<Record<FieldName<S>, NestedModelClass>>;

/** What `Cfg` declared for `nested`, or `{}`. */
type NestedOf<Cfg> = Cfg extends { nested: infer N } ? N : {};

/**
 * A field's type with its payload swapped for the nested model's instance. Distributes over the
 * field's own union, so `null` and `undefined` pass through and an array of payloads becomes an
 * array of instances.
 */
type SwapField<F, M> = M extends new (...args: any[]) => infer I
  ? F extends readonly any[]
    ? I[]
    : F extends null | undefined
      ? F
      : I
  : F;

/**
 * The resource as an instance sees it: every nested field holds its model rather than its payload.
 * Homomorphic, so optional and readonly modifiers survive; distributes over a union's variants; and
 * a model that nests nothing gets `R` back untouched, so it pays nothing for the feature.
 */
type WithNested<R, N> = [keyof N] extends [never]
  ? R
  : R extends any
    ? { [P in keyof R]: P extends keyof N ? SwapField<R[P], N[P]> : R[P] }
    : never;

/** A field's type across every variant that declares it. */
type FieldType<S extends ModelSchema, F> =
  Resource<S> extends infer R
    ? R extends any
      ? F extends keyof R
        ? R[F]
        : never
      : never
    : never;

/** The payload one element of a nested field carries: arrays and nullability unwrapped. */
type NestedPayload<F> = NonNullable<F> extends readonly (infer E)[] ? E : NonNullable<F>;

/** The nested fields whose payload the named model cannot be built from. */
type MisfitNested<S extends ModelSchema, N> = {
  [F in keyof N]-?: N[F] extends new (data: infer D) => any
    ? [NestedPayload<FieldType<S, F>>] extends [D]
      ? never
      : F
    : F;
}[keyof N];

/**
 * Rejects a `nested` entry whose field payload is not what the model's constructor accepts — an
 * embedded summary nested as the full model, say. Instantiating a partial payload through the full
 * model's identity map would wipe the fields it lacks on the one shared instance; declare a model
 * for the shape the endpoint actually embeds instead.
 *
 * Checked inside the `nested` slot rather than as a top-level brand, so the error lands on the
 * offending entry instead of the whole `makeModel` call.
 */
type NestedMustFit<S extends ModelSchema, Cfg> = Cfg extends { nested: infer N }
  ? [MisfitNested<S, N>] extends [never]
    ? unknown
    : {
        nested: {
          [F in keyof N]: F extends MisfitNested<S, N>
            ? {
                /** The name is the message: this field's payload cannot build this model. */
                readonly __payloadDoesNotFitThisModel: F;
              }
            : N[F];
        };
      }
  : unknown;

/** The identity-key names as a string union — `never` for a model that declared no identity. */
type KeyName<K> = K extends readonly (infer Name)[] ? Name & string : never;

/**
 * What `updateData` accepts on a single-object model: any schema field except the identity keys.
 *
 * Keys are excluded because the identity map is keyed on them and `updateData` does not re-register
 * — changing one locally would leave the instance filed under its old key, so `peek` and
 * `instantiate` would hand back a record whose id disagrees with theirs.
 */
type ObjectPatch<S extends ModelSchema, K, Cfg> = Partial<
  Omit<Resource<S>, KeyName<K> | keyof NestedOf<Cfg>>
> & { [F in keyof NestedOf<Cfg>]?: never };

/**
 * What `updateData` accepts on a union model, resolved against the *narrowed* instance.
 *
 * `Self` is the polymorphic `this`, so an un-narrowed instance exposes only the shared fields and a
 * patch can name only those. Passing through `is`/`as` first widens `this` to that variant, and its
 * fields become patchable — which is what stops a patch from grafting one variant's fields onto
 * another. The discriminator is excluded outright: changing it is a change of variant, which is a
 * whole-record replacement and so belongs to `setData`.
 */
type UnionPatchOf<FN extends PropertyKey, D extends PropertyKey, K, Self> = PatchOf<
  Self,
  FN,
  Exclude<Extract<FN, keyof Self>, D | KeyName<K>>
>;

// When nothing is patchable — a union whose only shared fields are the discriminator and identity
// keys, un-narrowed — `Partial<Pick<Self, never>>` would be `{}`, which accepts any value, so a
// variant field would slip through. That case names every field as unpatchable instead; otherwise
// the patch is exactly the patchable fields (which keeps a narrowed instance assignable where a
// wider one is expected).
type PatchOf<Self, FN extends PropertyKey, P extends keyof Self> = [P] extends [never]
  ? { [F in FN]?: never }
  : Partial<Pick<Self, P>>;

/**
 * The variant a union instance is currently known to be, resolved from `Self` — the polymorphic
 * `this`, whose discriminator narrows to a single literal once `is`/`as` has been through it.
 *
 * Inferred rather than indexed (`Self[D]`): the interface only constrains `D` against the
 * resource type, so TypeScript will not accept it as a key of `this`.
 */
type VariantOfR<R, D extends PropertyKey, Self> =
  Self extends Record<D, infer V> ? Extract<R, Record<D, V>> : R;

/**
 * Whether the model's methods take a leading params argument. True for both `keys: false` and
 * `keys: []`, which leave nothing to build params from.
 *
 * The empty-array case is asked through `K[number]` rather than `K extends readonly []` because an
 * inline `keys: []` infers as `never[]`, which is not assignable to `readonly []` and so would read
 * as keyed — leaving `buildParams()` typed `{}` and stripping the body argument off `update` and
 * every action. Via `K[number]`, `keys: []` and `keys: [] as const` are identical.
 */
type Keyless<K> = [K] extends [readonly any[]]
  ? [K[number]] extends [never]
    ? true
    : false
  : true;

/**
 * Whether the identity map is available. `keys: false` — and the config-less `makeModel(schema)`,
 * which resolves to the same `false` — drop `instantiate` and the rest of the registry statics off
 * the class type, so reaching for identity you never declared fails to compile rather than throwing.
 */
type HasIdentity<K> = [K] extends [false] ? false : true;

type KeyShape<S extends ModelSchema, K> =
  Keyless<K> extends true
    ? undefined
    : Pick<Resource<S>, K extends readonly any[] ? K[number] : never>;

type KeyedFn<S extends ModelSchema, K, R> =
  Keyless<K> extends true
    ? (...args: any[]) => Promise<R>
    : (params: KeyShape<S, K>, ...rest: any[]) => Promise<R>;

type KeyedBodyFn<S extends ModelSchema, K, R> =
  Keyless<K> extends true
    ? (body: any, ...rest: any[]) => Promise<R>
    : (params: KeyShape<S, K>, body: any, ...rest: any[]) => Promise<R>;

type IsAny<T> = 0 extends 1 & T ? true : false;

/**
 * The property names a config function's first parameter carries beyond the declared keys.
 *
 * Asked of the keys rather than by assignability, which is blind to this: `{ id }` and
 * `{ id; orgId? }` are *mutually* assignable, so a fetcher declaring more still satisfies the slot.
 *
 * `any` and an index signature say nothing about which fields exist, so neither is judged — a mock
 * or a loosely typed client passes through, and with it the risk this guards against.
 */
type ParamsBeyondKeys<S extends ModelSchema, K, F> = F extends (p: infer P, ...rest: any[]) => any
  ? IsAny<P> extends true
    ? never
    : string extends keyof P
      ? never
      : Exclude<keyof P, keyof KeyShape<S, K>>
  : never;

/**
 * Rejects a config function whose first parameter carries more than the declared keys.
 *
 * The invariant: the params that identify a record are the params every call uses. The instance
 * methods rebuild that argument from `buildParams()`, which knows only the keys — so a fetcher
 * taking anything else would be called by `reload()`, `update()`, `delete()` and the actions with
 * the rest missing, quietly addressing a different record than the load did. `reload()` can also
 * run on its own, from a background refresh under `optimistic`, so the divergence need not even be
 * traceable to a call you wrote.
 *
 * If a value scopes the record, declare it as a key — then it is part of identity and
 * `buildParams()` can rebuild it. If it doesn't, bind it in the config where it cannot drift:
 * `get: (params) => api.getUser({ ...params, expand: "roles" })`.
 */
type ParamsMustBeKeys<S extends ModelSchema, K, Cfg> =
  Keyless<K> extends true
    ? unknown
    : [
          | ParamsBeyondKeys<S, K, Cfg extends { get: infer F } ? F : never>
          | ParamsBeyondKeys<S, K, Cfg extends { delete: infer F } ? F : never>
          | ParamsBeyondKeys<S, K, Cfg extends { update: infer F } ? F : never>
          | (Cfg extends { actions: infer A }
              ? { [N in keyof A]: ParamsBeyondKeys<S, K, A[N]> }[keyof A]
              : never),
        ] extends [never]
      ? unknown
      : {
          /** The name is the message: TypeScript reports it as the property the config is missing. */
          readonly __firstParameterMustCarryOnlyTheDeclaredKeys: never;
        };

// Strip the first arg when keys is non-empty — model methods don't take the params.
type StripParams<K, F> =
  Keyless<K> extends true
    ? F
    : F extends (params: any, ...rest: infer R) => infer Ret
      ? (...args: R) => Ret
      : never;

// Replace a function's Promise return with Promise<R>.
type ReplaceReturn<F, R> = F extends (...args: infer A) => Promise<any>
  ? (...args: A) => Promise<R>
  : never;

type ReservedActionKey = "reload" | "update" | "delete" | "setData" | "toJSON";

type ActionsConfig<S extends ModelSchema, K> = {
  [name: string]: KeyedFn<S, K, Resource<S>>;
} & { [Key in ReservedActionKey]?: never };

/**
 * How long a loaded record stays usable without going back to the API. `false` (the default) always
 * fetches, `true` reuses a loaded record indefinitely, and `{ for: ms }` reuses one loaded within
 * that window.
 *
 * The identity map is the cache — there is no second store of records — so this is purely a policy
 * over what is already there. It only ever applies to a model that declared `keys`; without identity
 * there is nothing to reuse.
 */
export type CacheSpec = boolean | { for: number };

export interface ModelConfig<S extends ModelSchema, K> {
  /**
   * The schema fields that identify one record, or `false` for a model with no identity. `[]` marks
   * a singleton resource — one with no identifying fields, and so exactly one instance.
   */
  keys: K;
  /**
   * Override how individual schema fields are made observable. Every field defaults to
   * `observableRef`: a model is a projection of a server resource, replaced wholesale by
   * `setData`, so reassigning a field is reactive but mutating the value inside it is not. That
   * keeps `instantiate` cheap on a list of hundreds and stops in-place edits to nested data that
   * the next load would silently discard.
   *
   * Name a field here when it really is edited in place — a draft, a locally-managed array:
   *
   * ```ts
   * makeModel(UserSchema, { keys: ["id"], annotations: { tags: observable } })
   * ```
   *
   * `false` opts a field out of observability altogether. This is the only way to change a schema
   * field's annotation: mobx forbids re-annotating, so a subclass calling `makeObservable` for a
   * field the base already annotated throws. Subclasses annotate their *own* new members that way
   * — see the README.
   *
   * Only schema fields may be named; anything else is a typo and throws when the class is built.
   */
  annotations?: FieldAnnotations<S>;
  /**
   * Schema fields that embed another resource, and the model each is instantiated as. The field
   * then reads as that model — `post.author` is a `User` — while `setData`, `toJSON` and the
   * constructor keep taking and giving the payload. A model with `keys` is reached through
   * `instantiate`, so the embedded record is the same instance every other load of it holds.
   *
   * The field's payload must be what the model is built from; an embedded summary needs a model of
   * its own. Nested fields cannot be patched with `updateData` — edit the nested model itself.
   */
  nested?: NestedSpec<S>;
  /**
   * Fetch one record. Exposed as the static `Model.get(params)`, which returns the identity-mapped
   * instance, and used to derive the instance's `reload()` — so the endpoint is declared once.
   */
  get?: KeyedFn<S, K, Resource<S>>;
  /**
   * Whether `Model.get` may answer from the identity map instead of the API, and for how long.
   * Defaults to `false`. Requires `keys`, not `get`: without `get` it still decides how long
   * loaded records are held and what `Model.isFresh` reports.
   *
   * Only turn this on when this model's payload is the *same shape* wherever it is loaded from. A
   * list endpoint returning a projection and a detail endpoint returning the whole record are two
   * different models, not one cached model — see the note on `setData` being a full replace.
   *
   * `Model.reload()` ignores this and always goes to the API; `Model.peek()` reads the map without
   * one.
   */
  cache?: CacheSpec;
  /**
   * When `cache` has expired but the record is still in the identity map, hand back the record now
   * and refresh it in the background rather than making the caller wait. Defaults to `false`.
   *
   * The refreshed fields land on the same instance, so anything observing it re-renders when they
   * do. Only meaningful alongside `cache`: with nothing cached there is nothing to answer with.
   * Requires `get` — building a model with `optimistic` and no `get` throws.
   *
   * A background refresh that fails is logged and clears the record's load stamp, so the *next*
   * `get()` goes to the API and reports its failure through the normal path. Nothing new to catch.
   */
  optimistic?: boolean;
  /**
   * The schema field holding the record's server-assigned version — typically `updatedAt`. Declare
   * it and a payload *older* than the instance it lands on is skipped instead of applied, so a
   * response that arrives late (a slow `get` that started before an `update`, a lagging search
   * index) cannot put stale fields back.
   *
   * Only strictly older payloads are skipped: an equal version applies, exactly as without this
   * option. A missing version on either side applies too — what cannot be compared is not blocked.
   *
   * Values compare with `<`: numbers numerically, strings by character. ISO timestamps compare
   * correctly only in one consistent format (e.g. all `toISOString()` output); when they don't,
   * override the static `versionOf` to return a number.
   *
   * Guards every load — `instantiate`, `get`, `reload`, `update`, custom actions — but not
   * `setData` or `updateData`, which apply exactly what they are given.
   */
  versionKey?: keyof Resource<S> & string;
  /**
   * Create a record. Exposed as the static `Model.create(body)`.
   *
   * The body is deliberately unconstrained: its real type comes from whatever you attach or
   * annotate, and that flows through to `Model.create`. Defaulting it to a partial of the resource
   * looks more helpful but *rejects* any body sharing no field names with it — TypeScript's
   * weak-type rule — and a rejected slot makes the whole config fall back to its constraint,
   * silently removing every generated method.
   */
  create?: (body: any, ...rest: any[]) => Promise<Resource<S>>;
  update?: KeyedBodyFn<S, K, Resource<S>>;
  delete?: KeyedFn<S, K, any>;
  actions?: ActionsConfig<S, K>;
}

// Instance method shape from config. Self-mutating methods return Promise<any>;
// the instance is mutated in place via setData, so callers typically read fields
// off the same reference instead of chaining the return.
// `reload` is derived from `get`: refreshing an instance is the same endpoint as fetching one.
type ModelMethods<K, Cfg> = (Cfg extends { get: infer F }
  ? { reload: ReplaceReturn<StripParams<K, F>, any> }
  : {}) &
  (Cfg extends { update: infer F } ? { update: ReplaceReturn<StripParams<K, F>, any> } : {}) &
  (Cfg extends { delete: infer F } ? { delete: StripParams<K, F> } : {}) &
  (Cfg extends { actions: infer A }
    ? {
        [N in keyof A]: A[N] extends (...args: any[]) => any
          ? ReplaceReturn<StripParams<K, A[N]>, any>
          : never;
      }
    : {});

// -----------------------------------------------------------------------------
// Constructor type
// -----------------------------------------------------------------------------

// The instance types resolve through a conditional over `[Resource<S>]` (a one-element tuple, so a
// union never distributes) so that the resolved type carries no alias parameterized by the schema.
// Otherwise any generic inference that sees an instance — even `models.map((m) => m.name)` — relates
// two references by their alias arguments, which makes TS measure that alias's variance through
// TypeBox's `Static`: a one-off cost of ~400k instantiations. For the same reason the union members
// below are parameterized by the resolved resource `R` rather than the schema.
type ModelInstance<S extends ModelSchema, K, Cfg> = ModelInstanceOf<[Resource<S>], S, K, Cfg>;
type ModelInstanceOf<X, S extends ModelSchema, K, Cfg> = X extends [infer R]
  ? WithNested<R, NestedOf<Cfg>> & ModelInstanceMembers<S, K, Cfg>
  : never;
type ModelInstanceMembers<S extends ModelSchema, K, Cfg> = {
  setData(data: Resource<S>): void;
  /**
   * Apply a partial, purely local edit — every field in one action, so reactions see one
   * consistent change rather than a torn intermediate state.
   *
   * This is local only: no endpoint is called and no `updated` event is emitted, because a store
   * hearing one would mark its lists stale and refetch, discarding the very edit just made. Nor is
   * the load stamp refreshed — the record now disagrees with the server, and telling `cache`
   * otherwise would let a stale record look fresh. To persist an edit, go through `update`.
   *
   * Identity keys are not patchable; a key change is a different record, not an edit to this one.
   */
  updateData(patch: ObjectPatch<S, K, Cfg>): void;
  toJSON(): Resource<S>;
  buildParams(): KeyShape<S, K>;
} & ModelMethods<K, Cfg>;

/**
 * Mutation fan-out, which every model class has whatever it declared for `keys` — a model with no
 * identity still creates, updates and deletes records, and stores still need to hear about it.
 */
/** The version static, present on every model class. */
export interface ModelVersion<S extends ModelSchema, I extends object> {
  /**
   * The version of a payload or model, compared to decide whether a loaded payload is older than
   * the instance it would replace. Reads the `versionKey` field by default, and is `undefined` —
   * never blocking — without one. Override on a subclass to compute it, e.g. to parse timestamps
   * in mixed formats.
   */
  versionOf(source: Resource<S> | I): string | number | undefined;
}

export interface ModelEvents<I extends object> {
  /**
   * Start hearing about mutations to this resource. Held weakly, so registering never keeps a
   * listener alive — a store that goes out of scope is dropped on the next event. Called for you by
   * `makeStore`; only needed directly for something hand-rolled that has to stay in step.
   */
  addListener(listener: ModelListener): void;
  /** @internal Fan a mutation out to every live listener. */
  notifyListeners(type: ModelEventType, model: I): void;
}

/**
 * The identity-map statics. Present only on a model that declared identity — `keys: false`, and the
 * config-less `makeModel(schema)` that means the same thing, leave these off the class type.
 */
export interface ModelIdentity<S extends ModelSchema, K, I extends object> {
  readonly identityMap: WeakRefMap<string | number, I>;
  /**
   * The record for these params if it is already in the identity map, without ever fetching.
   * Synchronous, so it can answer during render.
   *
   * Presence, not freshness: a record `cache` would consider stale still comes back. Pair it with
   * `isFresh` to decide whether a fetch is needed, or use it alone to reach a record you know is
   * loaded.
   *
   * Typed through the class it is called on, like `instantiate`: `Admin.peek(...)` is an `Admin`.
   */
  peek<This extends new (...args: any[]) => any>(
    this: This,
    params: KeyShape<S, K>,
  ): InstanceType<This> | undefined;
  /**
   * Whether `cache` would answer with this record as it stands — the same predicate `get` uses. No
   * load stamp (never loaded, or a failed `optimistic` refresh) is never fresh; under `cache: false`
   * nothing is; under `true` every stamped record is; under `{ for }` one loaded within the window
   * is. `undefined` is never fresh, so `Model.isFresh(Model.peek(params))` reads in one step.
   *
   * Override on a subclass to change what `get` treats as fresh. Retention still follows the
   * declared `cache`.
   */
  isFresh(model: I | undefined): boolean;
  /** The registry key for a payload or model. Override on a subclass to scope identity. */
  identityOf(source: Resource<S> | I): string | number;
  /**
   * The one instance for this record — existing and updated, or newly created and registered.
   * Typed through the class it is called on, so a subclass's own members come through:
   * `Admin.instantiate(data)` is an `Admin`, not a base instance.
   */
  instantiate<This extends new (...args: any[]) => any>(
    this: This,
    data: Resource<S>,
  ): InstanceType<This>;
  /** Drop this record's entry so the next `instantiate` builds a fresh instance. */
  forget(source: Resource<S> | I): boolean;
  /** Forget every record. For teardown — a logout, or switching tenant. */
  clearIdentity(): void;
}

/**
 * Statics generated from the config slots that don't need an instance. Both are typed through the
 * class they are called on, exactly as `instantiate` is — a generated model class is always
 * subclassed, and a static that hardcoded the base instance would drop the subclass's own members:
 * `Admin.get(...)` is an `Admin`, not a base instance.
 */
type ModelStatics<Cfg> = (Cfg extends { get: (...args: infer A) => any }
  ? {
      /**
       * Fetch this record, or hand back the one in the identity map when `cache` allows — see the
       * `cache` and `optimistic` config.
       */
      get<This extends new (...args: any[]) => any>(
        this: This,
        ...args: A
      ): Promise<InstanceType<This>>;
      /**
       * Fetch this record from the API, whatever `cache` says, and apply it to the identity-mapped
       * instance. The static mirror of `instance.reload()`: same endpoint, params passed in rather
       * than read off a record you already hold.
       */
      reload<This extends new (...args: any[]) => any>(
        this: This,
        ...args: A
      ): Promise<InstanceType<This>>;
    }
  : {}) &
  (Cfg extends { create: (...args: infer A) => any }
    ? {
        create<This extends new (...args: any[]) => any>(
          this: This,
          ...args: A
        ): Promise<InstanceType<This>>;
      }
    : {});

export type ModelConstructor<S extends ModelSchema, K, Cfg> = {
  new (data: Resource<S>): ModelInstance<S, K, Cfg>;
  readonly schema: S;
  /** Exactly what was declared, so `Model.keys` reads back the tuple — or `false`. */
  readonly keys: K;
} & ModelEvents<ModelInstance<S, K, Cfg>> &
  ModelVersion<S, ModelInstance<S, K, Cfg>> &
  (HasIdentity<K> extends true ? ModelIdentity<S, K, ModelInstance<S, K, Cfg>> : {}) &
  ModelStatics<Cfg>;

// -----------------------------------------------------------------------------
// Shared class builder
// -----------------------------------------------------------------------------

// Builds the observable model class for both object and union schemas.
// Handles object and union schemas at runtime; the public factories layer the
// appropriate types (and, for unions, the `is`/`as` guards) on top.
function createModelClass(
  schema: ModelSchema,
  config?: ModelConfig<any, any>,
  variants?: readonly T.TObject[],
): any {
  // `keys: false` opts out of identity, and no config at all means the same thing. `keys: []` is a
  // different declaration: a resource with no identifying fields is a singleton, so it maps to one
  // instance under a fixed key rather than to none.
  const keySpec = (config?.keys ?? false) as readonly PropertyKey[] | false;
  const hasIdentity = Array.isArray(keySpec);
  const keys = (hasIdentity ? keySpec : []) as readonly PropertyKey[];
  const isSingleton = hasIdentity && keys.length === 0;
  const propertyNames = getPropertyNames(schema);

  // Per-field observability overrides, resolved once here rather than per instance. A name that is
  // not a schema field can only be a typo — mobx would report it as "Field not found" from inside a
  // constructor, so catch it while the class is being built, where the config is in view.
  const fieldAnnotations = (config?.annotations ?? {}) as Record<string, AnnotationMapEntry>;
  for (const key of Object.keys(fieldAnnotations)) {
    if (!propertyNames.includes(key)) {
      throw new Error(
        `[makeModel] annotations names "${key}", which is not a field of this schema. ` +
          `Known fields: ${propertyNames.join(", ")}. ` +
          `To annotate a member a subclass adds, call makeObservable in the subclass constructor.`,
      );
    }
  }

  // Nested fields, checked here for the same reason annotations are. Each is an accessor over a raw
  // payload rather than an annotated field, so it cannot also take an annotation, and it can be
  // neither an identity key nor the discriminator — both are read as plain values.
  const nestedSpec = (config?.nested ?? {}) as Record<string, any>;
  const nestedKeys = Object.keys(nestedSpec);
  const nestedShape = new Map<string, Set<string>>();
  for (const key of nestedKeys) {
    const Child = nestedSpec[key];
    if (!propertyNames.includes(key)) {
      throw new Error(
        `[makeModel] nested names "${key}", which is not a field of this schema. ` +
          `Known fields: ${propertyNames.join(", ")}.`,
      );
    }
    if (typeof Child !== "function") {
      throw new Error(
        `[makeModel] nested "${key}" is ${String(Child)}, not a model class. If the two models ` +
          `import each other, the import cycle left it undefined here.`,
      );
    }
    if (key in fieldAnnotations || keys.includes(key)) {
      throw new Error(
        `[makeModel] "${key}" is nested, so it cannot also be an identity key or take an annotation.`,
      );
    }
    const shape = new Set<string>();
    for (const node of fieldSchemas(schema, key)) for (const k of embeddedKeys(node)) shape.add(k);
    nestedShape.set(key, shape);
  }
  const plainNames = propertyNames.filter((key) => !(key in nestedSpec));

  /** A payload as its nested model: the identity-mapped instance when the model has keys. */
  const wrapNested = (Child: any, raw: any): any => {
    const one = (item: any) =>
      item == null ? item : Array.isArray(Child.keys) ? Child.instantiate(item) : new Child(item);
    return Array.isArray(raw) ? raw.map(one) : one(raw);
  };

  /**
   * A nested value back to the embedded payload: what the nested model holds now, for every field
   * the embedded shape declares, and the raw payload for anything the model does not carry. So it
   * is current where the model knows better and never grows or loses a field the schema declares.
   */
  const unwrapNested = (key: string, raw: any, model: any): any => {
    if (model == null || raw == null) return toJS(raw);
    if (Array.isArray(raw)) return raw.map((item, i) => unwrapNested(key, item, model[i]));
    const current = model.toJSON();
    const out: Record<string, any> = { ...toJS(raw) };
    for (const k of nestedShape.get(key)!) if (current[k] !== undefined) out[k] = current[k];
    return out;
  };

  const versionKey = config?.versionKey as string | undefined;
  if (versionKey !== undefined && !propertyNames.includes(versionKey)) {
    throw new Error(
      `[makeModel] versionKey names "${versionKey}", which is not a field of this schema. ` +
        `Known fields: ${propertyNames.join(", ")}.`,
    );
  }

  /**
   * Whether a loaded payload may replace a model's fields: anything but a strictly older version.
   * Read through the model's own class, so a subclass's `versionOf` override applies.
   */
  const supersedes = (model: any, data: any): boolean => {
    const Cls = model.constructor as { versionOf(source: any): string | number | undefined };
    const next = Cls.versionOf(data);
    const current = Cls.versionOf(model);
    if (next === undefined || current === undefined) return true;
    // A number against a string has no meaningful order; apply rather than guess.
    if (typeof next !== typeof current) return true;
    return !(next < current);
  };

  // `cache` is a policy over the identity map, so a model without identity has none. It does not
  // need `get`: records loaded by lists and `instantiate` are retained and judged fresh the same way.
  const cache = (hasIdentity ? (config?.cache ?? false) : false) as CacheSpec;
  // A background refresh needs an endpoint to refresh from. Silently ignoring the flag would leave
  // the author believing stale records refresh themselves.
  if (config?.optimistic && !config.get) {
    throw new Error(
      "[makeModel] `optimistic` refreshes a stale record through `get`, but this model declares no `get`. Remove `optimistic`, or declare `get`.",
    );
  }

  /**
   * Whether a record may be answered with as it stands. An absent stamp always means no — that is
   * how a failed background refresh forces the next `get` back to the API even under `cache: true`.
   */
  const isFresh = (model: any): boolean => {
    const loadedAt = model?.[LOADED_AT];
    if (loadedAt === undefined || cache === false) return false;
    return cache === true || Date.now() - loadedAt < cache.for;
  };

  /**
   * What a class tracks beside its identity map, kept per class as `identityMap` is — a subclass
   * has its own records, so it has its own of these too. `clearIdentity` discards it whole, which
   * is also how a fetch started before a teardown knows it landed after one.
   *
   * - `held`: records `cache` holds strongly. The identity map holds records weakly, so on its own
   *   it is no cache — a record nothing else holds could be collected at any moment, and `cache`
   *   would answer or miss depending on when the collector last ran. So a record is held exactly
   *   while `isFresh` says `cache` may answer with it, on one timer per class.
   * - `inflight`: `get` requests on their way, which a `get` for the same record joins. Each has
   *   its own signal, aborted once every caller waiting on it has aborted theirs.
   */
  type ClassState = {
    held: Map<string | number, any>;
    timer?: ReturnType<typeof setTimeout>;
    inflight: Map<string | number, Inflight>;
  };
  type Inflight = { promise: Promise<any>; controller: AbortController; waiters: number };
  const states = new WeakMap<object, ClassState>();
  const stateOf = (Cls: object): ClassState => {
    let state = states.get(Cls);
    if (!state) states.set(Cls, (state = { held: new Map(), inflight: new Map() }));
    return state;
  };

  /** Drop every held record that has gone stale, then wait for the next to. */
  const sweep = (state: ClassState): void => {
    state.timer = undefined;
    let next = Infinity;
    for (const [key, model] of state.held) {
      if (!isFresh(model)) state.held.delete(key);
      else next = Math.min(next, model[LOADED_AT]);
    }
    if (next !== Infinity) schedule(state, next);
  };
  const schedule = (state: ClassState, loadedAt: number): void => {
    const expiresIn = loadedAt + (cache as { for: number }).for - Date.now();
    state.timer = setTimeout(() => sweep(state), Math.max(0, expiresIn));
    // Never the reason a server process stays alive.
    (state.timer as { unref?: () => void }).unref?.();
  };

  /** Hold a just-loaded record while `cache` may answer with it, if it is the one its class maps. */
  const retain = (model: any): void => {
    if (cache === false) return;
    const Cls = model.constructor;
    const key = Cls.identityOf(model);
    if (Cls.identityMap.get(key) !== model) return;
    const state = stateOf(Cls);
    state.held.set(key, model);
    if (cache !== true && state.timer === undefined) schedule(state, model[LOADED_AT]);
  };

  /** Apply a loaded payload unless it is older than what the model holds. */
  const applyLoaded = (model: any, data: any): void => {
    if (supersedes(model, data)) {
      runInAction(() => model.setData(data));
      retain(model);
    }
  };

  abstract class BaseModel {
    static readonly schema = schema;
    static readonly keys = keySpec;

    /**
     * Identity registry for this class. Created per class on first access — via an own property
     * rather than an inherited one — so a subclass never shares its parent's registry and can
     * never be handed a parent instance in its place.
     */
    static get identityMap(): WeakRefMap<string | number, any> {
      if (!Object.hasOwn(this, "_identityMap")) {
        Object.defineProperty(this, "_identityMap", {
          value: new WeakRefMap<string | number, any>(),
          configurable: true,
        });
      }
      return (this as any)._identityMap;
    }

    /**
     * The registry key for a payload or a model — both expose the schema's fields. Override on a
     * subclass to scope identity, e.g. to fold in a tenant id so ids from different tenants can't
     * collide.
     */
    /**
     * The version of a payload or model, read from `versionKey`. Override on a subclass to compute
     * it. `undefined` never blocks a load.
     */
    static versionOf(source: any): string | number | undefined {
      return versionKey === undefined ? undefined : source[versionKey];
    }

    static identityOf(source: any): string | number {
      if (!hasIdentity) {
        throw new Error(
          "This model has no identity — it was declared with `keys: false`, or with no config at all. Use `new Model(data)` for a detached instance, or declare `keys` to identity-map it.",
        );
      }
      // A singleton has no identifying fields to read, and only ever occupies this one entry.
      if (isSingleton) return SINGLETON_KEY;
      return serializeKey(keys.map((key) => source[key as keyof typeof source]));
    }

    /**
     * The one instance for this record: the existing one with `data` applied to it, or a new one
     * registered for next time. Use in place of `new Model(...)` so every part of the app that
     * loads the same record ends up holding the same object.
     */
    static instantiate(data: any): any {
      const key = this.identityOf(data);
      const existing = this.identityMap.get(key);
      if (existing) {
        // An older payload leaves the instance — and its load stamp — untouched: nothing newer
        // was loaded.
        if (supersedes(existing, data)) {
          existing.setData(data);
          retain(existing);
        }
        return existing;
      }
      const model = this.identityMap.add(key, new (this as any)(data));
      retain(model);
      return model;
    }

    /**
     * The instance already registered for these params, or `undefined`. Never fetches, so it is
     * safe to call during render.
     */
    static peek(params?: any): any {
      return this.identityMap.get(this.identityOf(params));
    }

    /**
     * Whether `cache` would answer with this record as it stands — the predicate `get` uses.
     * `undefined` (a `peek` miss) is never fresh. Override on a subclass to change what `get`
     * treats as fresh; retention still follows the declared `cache`.
     */
    static isFresh(model: any): boolean {
      return isFresh(model);
    }

    /**
     * Drop a record's registry entry, so the next `instantiate` builds a fresh instance rather
     * than reviving this one. Called automatically by `delete()`.
     */
    static forget(source: any): boolean {
      const key = this.identityOf(source);
      const state = stateOf(this);
      state.held.delete(key);
      // A `get` after this sends its own request rather than joining one from before.
      state.inflight.delete(key);
      return this.identityMap.delete(key);
    }

    static [RETAINED](): (string | number)[] {
      return [...stateOf(this).held.keys()];
    }

    /** Forget every record. For teardown — a logout, or switching tenant. */
    static clearIdentity(): void {
      this.identityMap.clear();
      // Releases every held record and request in flight at once; a load started before this sees
      // a different state when it lands, and stays out of the map.
      clearTimeout(states.get(this)?.timer);
      states.delete(this);
    }

    /**
     * Listeners, held weakly and per class, exactly as `identityMap` is. Weak because the model
     * class outlives everything: a strong set would keep every store ever created alive, which for
     * a scoped store means leaking it and every model in its collections.
     */
    static get listeners(): Set<WeakRef<ModelListener>> {
      if (!Object.hasOwn(this, "_listeners")) {
        Object.defineProperty(this, "_listeners", {
          value: new Set<WeakRef<ModelListener>>(),
          configurable: true,
        });
      }
      return (this as any)._listeners;
    }

    static addListener(listener: ModelListener): void {
      this.listeners.add(new WeakRef(listener));
    }

    /** Fan a mutation out, pruning any listener that has since been collected. */
    static notifyListeners(type: ModelEventType, model: any): void {
      for (const ref of this.listeners) {
        const listener = ref.deref();
        if (listener) listener.onModelEvent(type, model);
        else this.listeners.delete(ref);
      }
    }

    constructor(data: any) {
      // Make every property of every variant observable up front, so `setData`
      // stays reactive even when it switches the active variant. Foreign-variant
      // fields sit as `undefined`; TypeScript hides them, and `toJSON` cleans them out.
      const annotations: Record<string, any> = {};
      for (const key of plainNames) {
        Object.defineProperty(this, key, {
          value: (data as any)[key],
          enumerable: true,
          configurable: true,
          writable: true,
        });
        annotations[key] = fieldAnnotations[key] ?? observableRef;
      }

      // The constructor populates fields directly rather than through `setData`, so it carries its
      // own stamp — a record built from a payload is loaded as of now, however it was built.
      // Non-enumerable so it never rides along in a spread of the instance.
      Object.defineProperty(this, LOADED_AT, {
        value: Date.now(),
        writable: true,
        configurable: true,
        enumerable: false,
      });

      // Each nested field is an accessor over a raw box. The getter is a kept-alive computed, so the
      // payload becomes a model once per payload rather than once per read; `untracked`, so it
      // depends on this record's payload alone — never on the nested model's own fields, which would
      // also leave that model holding a reference back to this one. The setter writes the box,
      // which is what lets `setData` assign every field the same way.
      if (nestedKeys.length > 0) {
        const raws: Record<string, any> = {};
        for (const key of nestedKeys) {
          const Child = nestedSpec[key];
          const box = observable.box((data as any)[key], { deep: false });
          const model = computed(
            () => {
              const raw = box.get();
              return untracked(() => wrapNested(Child, raw));
            },
            { keepAlive: true },
          );
          raws[key] = box;
          Object.defineProperty(this, key, {
            get: () => model.get(),
            set: (value: any) => box.set(value),
            enumerable: true,
            configurable: true,
          });
        }
        Object.defineProperty(this, NESTED_RAW, { value: raws, enumerable: false });
      }

      makeObservable(this, { ...annotations, setData: action });
    }

    /**
     * Replace the model's data with a complete resource. Every property is
     * reassigned (fields absent from `data` — e.g. another variant's — become
     * `undefined`), so the model always holds a coherent, whole variant rather
     * than a partial merge that could mix fields across the union.
     */
    setData(data: any): void {
      for (const key of propertyNames) {
        (this as any)[key] = (data as any)[key];
      }
      // Refresh the stamp: every load of an *existing* record lands here, as the constructor does
      // for a new one.
      (this as any)[LOADED_AT] = Date.now();
    }

    /**
     * Apply a partial, purely local edit. One action, so several fields land as one change and no
     * reaction ever observes a torn intermediate state.
     *
     * Deliberately not a mutation in the API sense: no endpoint, no `updated` event — a store
     * hearing one would mark its lists stale and refetch, throwing away this very edit — and no
     * load-stamp refresh, since the record now disagrees with the server and `cache` must not treat
     * it as freshly loaded.
     */
    updateData(patch: any): void {
      const data = this as any;
      const discriminator = (this.constructor as { discriminator?: string }).discriminator;

      // The types forbid four things here; only two of them are worth re-checking at runtime, and
      // they are the two that say *which record this is* rather than what it holds:
      //
      // - an identity key: the record stays filed under its old key while `buildParams` starts
      //   reporting the new one, so `reload`/`update`/`delete` would address a different record.
      // - the discriminator: the record then matches no variant, and `toJSON` emits a payload that
      //   is invalid against the schema.
      //
      // The other two need no guard, because nothing downstream is fooled: an unknown field is
      // ignored by `toJSON`, and a foreign variant's field is dropped by its variant lookup — which
      // that lookup already exists to do. Checking either would cost a schema or variant lookup per
      // key to prevent a no-op.
      const identifying = (key: string): boolean => key === discriminator || keys.includes(key);

      // Checked in full before anything is written: a mobx action batches notifications but does
      // not roll back, so assigning as we go would leave a rejected patch half-applied *and* would
      // notify observers of that torn state.
      const patchKeys = Object.keys(patch);
      for (const key of patchKeys) {
        if (key in nestedSpec) {
          throw new Error(
            `[updateData] "${key}" is a nested model and cannot be patched here: patching its payload ` +
              `would push a local edit into the one shared instance. Edit the nested model itself.`,
          );
        }
        if (identifying(key)) {
          throw new Error(
            `[updateData] "${key}" identifies which record this is and cannot be patched. ` +
              `To make this a different record, pass a whole resource to setData.`,
          );
        }
      }
      runInAction(() => {
        for (const key of patchKeys) data[key] = patch[key];
      });
    }

    /**
     * Build the params object passed as the first arg to keyed API methods.
     * Default extracts each property in `keys` from the model. Override on a
     * subclass when the model field name differs from the API param name, or
     * to construct composite params from derived values.
     */
    buildParams(): any {
      if (keys.length === 0) return undefined;
      const data = this as any;
      return Object.fromEntries(keys.map((k) => [k, data[k]]));
    }

    toJSON(): any {
      const data = this as any;
      // For a union, emit only the keys of the variant the discriminator names — a stale field left
      // over from a previous variant is dropped. Found by its tag rather than matched structurally:
      // structural matching costs a full union check per call, and gives up (returning everything)
      // when the record satisfies no variant, which is exactly when a stale field is likeliest.
      const discriminator = (this.constructor as { discriminator?: string }).discriminator;
      const variant = variants && findVariant(variants, discriminator!, data[discriminator!]);
      const names = variant ? Object.keys(variant.properties) : propertyNames;
      const snapshot = names.reduce(
        (obj, key) => {
          if (key in nestedSpec) {
            const raw = data[NESTED_RAW][key].get();
            if (raw !== undefined) obj[key] = unwrapNested(key, raw, data[key]);
          } else if (data[key] !== undefined) obj[key] = toJS(data[key]);
          return obj;
        },
        {} as Record<string, any>,
      );
      return snapshot;
    }
  }

  const proto = BaseModel.prototype as any;

  if (config?.get) {
    const get = config.get as (...args: any[]) => Promise<any>;
    const optimistic = config.optimistic ?? false;

    (BaseModel as any).reload = function (this: any, ...args: any[]) {
      // Without identity there is nothing to map through, and the opt-out was explicit — so hand
      // back a detached instance rather than throwing.
      if (!hasIdentity) return get(...args).then((data: any) => new this(data));

      const state = stateOf(this);
      return get(...args).then((data: any) =>
        stateOf(this) === state ? this.instantiate(data) : new this(data),
      );
    };

    /**
     * The signal a `get` brings to a shared request, or `null` when the call can't share: only one
     * with nothing beyond the params, or just a `{ signal }` bag (what `useModel` passes), asks for
     * the same response as any other. Anything else may ask for a different one.
     */
    const sharingSignal = (rest: any[]): AbortSignal | undefined | null => {
      if (rest.length === 0) return undefined;
      const [bag] = rest;
      const onlySignal =
        rest.length === 1 &&
        typeof bag === "object" &&
        bag !== null &&
        Object.keys(bag).every((k) => k === "signal");
      return onlySignal ? bag.signal : null;
    };

    /**
     * Join the request in flight for `key`, or start one with `send` and record it. The request
     * carries its own signal, so no one caller's abort cancels it for the others: a caller whose
     * signal aborts rejects alone and stops waiting, and the request itself aborts only once no
     * one is left. A caller with no signal waits until it settles.
     */
    const shared = (
      Cls: object,
      key: string | number,
      signal: AbortSignal | undefined,
      send: (signal: AbortSignal) => Promise<any>,
    ): Promise<any> => {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const { inflight } = stateOf(Cls);
      let entry = inflight.get(key);
      if (!entry) {
        const controller = new AbortController();
        const started: Inflight = { controller, waiters: 0, promise: send(controller.signal) };
        started.promise
          .finally(() => {
            if (inflight.get(key) === started) inflight.delete(key);
          })
          .catch(() => {}); // the waiters handle the outcome; this branch only tidies up
        inflight.set(key, (entry = started));
      }
      entry.waiters++;
      if (!signal) return entry.promise;

      const joined = entry;
      return new Promise((resolve, reject) => {
        const leave = () => {
          reject(signal.reason);
          if (--joined.waiters > 0) return;
          joined.controller.abort();
          if (inflight.get(key) === joined) inflight.delete(key);
        };
        signal.addEventListener("abort", leave, { once: true });
        joined.promise
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", leave));
      });
    };

    (BaseModel as any).get = function (this: any, ...args: any[]) {
      if (!hasIdentity) return this.reload(...args);

      // A keyed model is called as `get(params, ...rest)`; a singleton has no params, so every
      // argument is rest. `identityOf` ignores its source for a singleton either way.
      const params = keys.length === 0 ? [] : [args[0]];
      const rest = args.slice(params.length);
      const key = this.identityOf(args[0]);
      const signal = sharingSignal(rest);
      // A shared request is sent with its own signal, in the bag the caller used, or none.
      const restWith = (own: AbortSignal) => (rest.length > 0 ? [{ signal: own }] : []);

      if (cache !== false) {
        const existing = this.identityMap.get(key);

        if (existing) {
          if (this.isFresh(existing)) return Promise.resolve(existing);

          if (optimistic) {
            // Answer now, refresh behind. A failure has nowhere to surface — this promise has
            // already resolved — so it clears the stamp instead, which sends the next `get` to the
            // API where the error can be reported normally.
            const refresh = (rest: any[]) =>
              existing.reload(...rest).catch((cause: unknown) => {
                console.error(cause);
                existing[LOADED_AT] = undefined;
              });
            // Joined with no signal: nobody waits on a background refresh, so no caller's abort
            // (an unmount, say) may cancel it. The handler is part of the shared request, so a
            // refresh several `get`s joined is logged once.
            if (signal === null) void refresh(rest);
            else void shared(this, key, undefined, (own) => refresh(restWith(own)));
            return Promise.resolve(existing);
          }
        }
      }

      if (signal === null) return this.reload(...args);
      return shared(this, key, signal, (own) => this.reload(...params, ...restWith(own)));
    };
  }

  if (config?.create) {
    const create = config.create as (...args: any[]) => Promise<any>;
    (BaseModel as any).create = function (this: any, ...args: any[]) {
      return create(...args).then((data: any) => {
        const model = hasIdentity ? this.instantiate(data) : new this(data);
        this.notifyListeners("created", model);
        return model;
      });
    };
  }

  // One endpoint declaration serves both: `Model.get(params)` and the instance's `reload()`.
  if (config?.get) {
    const reload = config.get as (...args: any[]) => Promise<any>;
    proto.reload = async function (...rest: any[]) {
      const params = this.buildParams();
      const data = params === undefined ? await reload(...rest) : await reload(params, ...rest);
      applyLoaded(this, data);
      return this;
    };
  }

  if (config?.update) {
    const update = config.update as (...args: any[]) => Promise<any>;
    proto.update = async function (body: any, ...rest: any[]) {
      const params = this.buildParams();
      const data =
        params === undefined ? await update(body, ...rest) : await update(params, body, ...rest);
      applyLoaded(this, data);
      (this.constructor as typeof BaseModel).notifyListeners("updated", this);
      return this;
    };
  }

  if (config?.delete) {
    const del = config.delete as (...args: any[]) => Promise<any>;
    proto.delete = async function (...rest: any[]) {
      const params = this.buildParams();
      const result = params === undefined ? await del(...rest) : await del(params, ...rest);
      // Every store listening to this model drops it, and a later payload for its key must not
      // revive the instance.
      (this.constructor as typeof BaseModel).notifyListeners("deleted", this);
      if (hasIdentity) (this.constructor as typeof BaseModel).forget(this);
      return result;
    };
  }

  if (config?.actions) {
    for (const [name, fn] of Object.entries(config.actions)) {
      const call = fn as (...args: any[]) => Promise<any>;
      proto[name] = async function (body?: any, ...rest: any[]) {
        const params = this.buildParams();
        let data: any;
        if (params === undefined) {
          data = body === undefined ? await call() : await call(body, ...rest);
        } else {
          data = body === undefined ? await call(params) : await call(params, body, ...rest);
        }
        applyLoaded(this, data);
        (this.constructor as typeof BaseModel).notifyListeners("updated", this);
        return this;
      };
    }
  }

  return BaseModel;
}

// -----------------------------------------------------------------------------
// makeModel
// -----------------------------------------------------------------------------

/** The class a configured `makeModel` returns, by schema kind. */
type ConfiguredModel<S extends ModelSchema, K, Cfg> = S extends T.TObject
  ? ModelConstructor<S, K, Cfg>
  : S extends TDiscriminatedUnion<string, UnionMember[]>
    ? UnionModelConstructor<S, DiscriminatorOf<S>, K, Cfg>
    : never;

// No config means no identity, which is exactly what `keys: false` declares — so it resolves to the
// same `false` rather than being a rule of its own.
export function makeModel<S extends T.TObject>(schema: S): ModelConstructor<S, false, {}>;
export function makeModel<S extends TDiscriminatedUnion<string, UnionMember[]>>(
  schema: S,
): UnionModelConstructor<S, DiscriminatorOf<S>, false, {}>;
// One signature for both schema kinds, not one each: a call matching no overload is reported
// against the *last* one, so a mistake in an object model's config surfaced as the union overload's
// complaint about the schema. With a single candidate the error lands on the offending entry.
export function makeModel<
  S extends ModelSchema,
  K extends KeySpec<S>,
  Cfg extends ModelConfig<S, K>,
>(
  schema: S,
  config: Cfg & { keys: K } & ParamsMustBeKeys<S, K, Cfg> & NestedMustFit<S, Cfg>,
): ConfiguredModel<S, K, Cfg>;
// Not generic: checking the overloads against a generic implementation
// signature relates `ModelConfig<S, …>` generically, through TypeBox's `Static` — expensive.
export function makeModel(schema: ModelSchema, config?: ModelConfig<any, any>): any {
  if (!T.IsUnion(schema)) return createModelClass(schema, config);

  if (!IsDiscriminatedUnion(schema)) {
    throw new Error(
      `[makeModel] a union schema needs a discriminator, so the model can tell its variants apart. ` +
        `Build it with \`DiscriminatedUnion("kind", [...])\` rather than \`T.Union([...])\`.`,
    );
  }
  const discriminator = schema.discriminator.propertyName;
  const ModelClass = createModelClass(schema, config, flattenVariants(schema));
  addUnionMembers(ModelClass, schema, discriminator);
  return ModelClass;
}

// -----------------------------------------------------------------------------
// union models (discriminated union schemas)
// -----------------------------------------------------------------------------

// The discriminator a schema is annotated with, as a key of its resource. `never` when the name isn't
// shared by every variant, which leaves `is`/`as` uncallable rather than wrongly typed.
type DiscriminatorOf<S extends TDiscriminatedUnion<string, UnionMember[]>> =
  S["discriminator"]["propertyName"] & keyof Resource<S>;

// Properties common to every variant (`keyof` a union resolves to shared keys).
type SharedFields<R> = Pick<R, keyof R>;

// The full static shape of the variant whose discriminator `D` equals `V`.
type VariantFields<R, D extends keyof R, V> = Extract<R, Record<D, V>>;

// `Self` once per variant, joined: a union a `switch` on the discriminator can narrow, where the
// single shared-fields instance type can't be. Distributes over `R`, the schema's variants.
type Variants<Self, R> = R extends any ? Self & R : never;

// The members a union model adds. An interface (not a type-alias literal) so the
// polymorphic `this` in `is`/`as` is allowed; at a call site `this` resolves to
// the full instance, so the guard reveals the variant's fields on it.
interface UnionModelMembers<
  R,
  Raw,
  D extends keyof R & keyof Raw,
  K,
  FN extends PropertyKey,
  KS,
  NK extends PropertyKey = never,
> {
  setData(data: Raw): void;
  /**
   * Apply a partial, purely local edit — every field in one action. Local only: no endpoint, no
   * `updated` event, and no load-stamp refresh (see the note on the single-object form).
   *
   * On a union, the patch is typed against the *narrowed* instance. Un-narrowed, only the shared
   * fields can be named; reach a variant's fields by narrowing first, which is what keeps a patch
   * from grafting one variant's fields onto another:
   *
   * ```ts
   * payment.updateData({ digits: ["4"] });        // ✗ not a shared field
   * payment.as("card")?.updateData({ digits: ["4"] }); // ✓
   * ```
   *
   * The discriminator is not patchable: changing variant replaces the whole record, so it goes
   * through `setData`. Identity keys are not patchable either.
   */
  updateData(patch: UnionPatchOf<FN, D | NK, K, this>): void;
  /**
   * The record as plain data, with any field outside its current variant stripped.
   *
   * The return type follows `this` the way `updateData`'s patch does, so a narrowed instance
   * yields that variant alone rather than the whole union — `payment.as("card")?.toJSON().digits`
   * compiles, where the un-narrowed `payment.toJSON().digits` correctly does not.
   */
  toJSON(): VariantOfR<Raw, D, this>;
  buildParams(): KS;
  /** Type guard: true when the discriminator equals `value`, revealing that variant's fields on this same instance. */
  is<V extends R[D]>(value: V): this is this & VariantFields<R, D, V>;
  /** This instance narrowed to the `value` variant (fields exposed directly), or `undefined` if it doesn't match. */
  as<V extends R[D]>(value: V): (this & VariantFields<R, D, V>) | undefined;
  /**
   * This same instance, typed as a union of its variants, so a `switch` on the discriminator
   * narrows it — with an exhaustiveness check if you want one:
   *
   * ```ts
   * switch (payment.variant.kind) {
   *   case "card": return payment.variant.cardNumber;
   *   case "bank": return payment.variant.routing;
   * }
   * ```
   *
   * Only this path narrows — `payment` itself keeps the shared type, so a variant's fields are read
   * through `payment.variant` inside each `case`.
   *
   * Not a copy and not data: it is the instance, with its methods and subclass members, typed
   * differently. The narrowing is re-checked on every access, so it holds anywhere you switch on it;
   * only after an `await`, or a call that replaces the record (`setData`, `reload`), inside the same
   * `case` should you check the discriminator again.
   */
  readonly variant: Variants<this, R>;
}

// Base instance exposes only the shared fields (a single object type, so it can
// be subclassed). Variant-specific fields exist at runtime but are revealed on
// the type only through `is`/`as`.
type UnionModelInstance<
  S extends UnionSchema,
  D extends keyof Resource<S>,
  K,
  Cfg,
> = UnionInstanceOf<[Resource<S>], D, K, Cfg, FieldName<S>, KeyShape<S, K>>;
type UnionInstanceOf<X, D, K, Cfg, FN extends PropertyKey, KS> = X extends [infer Raw]
  ? UnionInstanceFrom<WithNested<Raw, NestedOf<Cfg>>, Raw, D, K, Cfg, FN, KS>
  : never;
type UnionInstanceFrom<R, Raw, D, K, Cfg, FN extends PropertyKey, KS> = SharedFields<R> &
  UnionModelMembers<R, Raw, D & keyof R & keyof Raw, K, FN, KS, keyof NestedOf<Cfg>> &
  ModelMethods<K, Cfg>;

export type UnionModelConstructor<S extends UnionSchema, D extends keyof Resource<S>, K, Cfg> = {
  new (data: Resource<S>): UnionModelInstance<S, D, K, Cfg>;
  readonly schema: S;
  readonly discriminator: D;
  readonly keys: K;
} & ModelEvents<UnionModelInstance<S, D, K, Cfg>> &
  ModelVersion<S, UnionModelInstance<S, D, K, Cfg>> &
  (HasIdentity<K> extends true ? ModelIdentity<S, K, UnionModelInstance<S, D, K, Cfg>> : {}) &
  ModelStatics<Cfg>;

/** A union model class — what {@link ModelVariant} reads the discriminator and instance off. */
type AnyUnionModelClass = {
  readonly discriminator: PropertyKey;
  new (...args: any[]): { readonly variant: unknown };
};

/**
 * One variant of a union model, as `model.as(value)` returns it (minus the `undefined`) and as a
 * `case` of `switch (model.variant.kind)` sees it: the instance — subclass members included — with
 * that variant's fields.
 *
 * Takes the class, since that is where the discriminator's name lives, so only the value is yours
 * to give — and it is checked against the schema, so a misspelled one is an error rather than
 * `never`:
 *
 * ```ts
 * type CardPayment = ModelVariant<typeof Payment, "card">;
 * const renderCard = (card: CardPayment) => card.cardNumber;
 * ```
 *
 * For every variant at once, as a union a `switch` can narrow, index the instance:
 * `Payment["variant"]`.
 */
export type ModelVariant<
  C extends AnyUnionModelClass,
  V extends InstanceType<C>["variant"][C["discriminator"] & keyof InstanceType<C>["variant"]],
> = Extract<InstanceType<C>["variant"], Record<C["discriminator"], V>>;

// Adds the union members (`discriminator`, `is`/`as`, `variant`) to a class built from a
// discriminated union schema.
function addUnionMembers(ModelClass: any, schema: UnionSchema, discriminator: string): void {
  // `variant` is a member of every union model, so a schema field by that name would be shadowed on
  // every instance — and its type left contradictory. Refuse it here, where the schema is in view.
  const clash = flattenVariants(schema).some((variant) => "variant" in variant.properties);
  if (clash) {
    throw new Error(
      `[makeModel] the schema declares a field named "variant", which union models reserve: ` +
        `\`model.variant\` is the instance typed as a union of its variants. Rename the field.`,
    );
  }

  ModelClass.discriminator = discriminator;

  const proto = ModelClass.prototype as any;
  proto.is = function (value: unknown): boolean {
    return (this as any)[discriminator] === value;
  };
  proto.as = function (value: unknown): unknown {
    return (this as any)[discriminator] === value ? this : undefined;
  };
  // The instance itself — the union type is all there is to it.
  Object.defineProperty(proto, "variant", {
    get(this: unknown) {
      return this;
    },
    configurable: true,
  });
}

export type { AnnotationMapEntry };
export { WeakRefMap };

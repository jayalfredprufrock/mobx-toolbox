# @mobx-toolbox/model

Factory functions for MobX-observable model classes and the stores that list them, built from a TypeBox schema.

A **model** owns a resource: its schema, its endpoints, and its identity — one instance per record, shared by everything that loads it. A **store** owns a _list_ of them: a lazily-loaded observable array that stays in step with mutations. A resource usually has one model and as many stores as it has lists.

## Setup

```ts
import { createStore, makeModel } from "@jayalfredprufrock/mobx-toolbox/model";
import * as T from "typebox";
```

## Defining a model

`makeModel(schema, config?)` returns a class whose constructor accepts raw data and an optional store reference. Every property defined in the schema becomes an `observableRef` field, which `annotations` can override per field — see [Field observability](#field-observability). A field embedding another resource can read as that resource's model instead — see [Nested resources](#nested-resources--nested).

```ts
const UserSchema = T.Object({
  id: T.Number(),
  name: T.String(),
  email: T.String(),
});

const UserModel = makeModel(UserSchema, {
  keys: ["id"], // fields used to build API params
  get: (params) => api.getUser(params.id), // → UserModel.get({ id }), and derives reload()
  create: (body) => api.createUser(body), // → UserModel.create(body)
  update: (params, body) => api.updateUser(params.id, body),
  delete: (params) => api.deleteUser(params.id),
  actions: {
    activate: (params) => api.activateUser(params.id),
  },
});

type UserInstance = InstanceType<typeof UserModel>;
```

### `keys`

`keys` declares what identifies one record. Its values are bundled into a params object and passed
as the first argument to every API method, and they are what the identity map keys on. It carries
three declarations:

| `keys`   | Params to API methods | Identity                                        |
| -------- | --------------------- | ----------------------------------------------- |
| `["id"]` | `{ id }`              | One instance per `id`                           |
| `[]`     | none                  | Singleton — one instance, full stop             |
| `false`  | none                  | None — the identity statics aren't on the class |

`makeModel(schema)` with no config at all resolves to `keys: false`, so it means exactly what the
explicit spelling means rather than being a rule of its own.

**`[]` is a singleton, not "no identity".** A resource with no identifying fields is one you have
exactly one of — settings, the current session — so `Settings.get()` hands back the same instance
every time and anything observing it stays bound across refetches.

**`false` opts out.** `instantiate`, `forget` and `clearIdentity` are removed from the class type, so
reaching for identity you never declared is a compile error rather than a runtime throw. `get` and
`create` still work; they hand back a detached instance per call. The throw remains underneath for
JavaScript callers and `as any` escapes.

`as const` is not needed on the array: the property names are inferred as literals. It's only
required when the config is hoisted into its own variable, where TypeScript widens the array to
`string[]` before `makeModel` ever sees it — declare the config inline, or write
`keys: ["id"] as const` there.

**The params that identify a record are the params every call uses.** `get`, `update`, `delete` and
the actions take the declared keys as their first argument, and nothing else — a fetcher carrying
more is refused:

```ts
makeModel(UserSchema, {
  keys: ["id"],
  get: api.getUserExpanded, // ✗ (params: { id: number; expand?: string }) — `expand` is not a key
});
```

The reason is `reload()`. An instance rebuilds its params with `buildParams()`, which knows only the
keys, so a fetcher taking `expand` would be refreshed without it — hitting a different endpoint than
the load did, from a call nobody wrote, since a background refresh under
[`optimistic`](#optimistic) reloads on its own.

Two ways to say what you meant. If the value identifies the record, make it a key — then it's part
of identity and can be rebuilt. If it doesn't, bind it in the config, where it can't drift:

```ts
get: (params) => api.getUserExpanded({ ...params, expand: "roles" }),
```

`create`'s body is not params, so it carries whatever you like. A _narrower_ first argument is fine
too — a fetcher may ignore a key it doesn't need. And the rule can only see what's typed: a
parameter declared `any`, or one with an index signature, is attached without judgement.

### Statics — `get` and `create`

`get` and `create` don't need an instance, so they become statics on the class, returning
identity-mapped models:

```ts
const user = await UserModel.get({ id: 1 }); // → UserInstance
const created = await UserModel.create({ name: "Alice", email: "a@example.com" });
```

Each static mirrors its config function's signature exactly, so extra arguments pass through
(`UserModel.get({ id: 1 }, { expand: "roles" })`) and a resource with no key params reads naturally
(`get: () => api.getSettings()` → `Settings.get()`). Both are typed through the class they're called
on, so `Admin.get({ id: 1 })` is an `Admin` — see [Identity](#identity--one-instance-per-record).

**The fetch options are yours to declare.** `useModel` and the collection hooks call `get` with
`{ signal }` — the bag that aborts a superseded request. Because the signature passes through
untouched, whether a hand-written call has to supply one is decided by your own fetcher:

```ts
get: api.getSurvey,                                     // (params, init?: RequestInit) → Survey.get({ id })
get: ({ id }, o?: LazyObservableFetchOptions) => api.get(id, o),  // optional, so → Survey.get({ id })
get: ({ id }, o: LazyObservableFetchOptions) => api.get(id, o),   // required, so → Survey.get({ id }, o)
```

A generated client usually declares its options optional, which is why attaching one directly reads
well. Write the `?` yourself in a wrapper and it reads the same; leave it off and every caller has to
pass a bag it has nothing to put in — TypeScript gives a parameter its type from context, never its
optionality. Nothing is manufactured either way: the endpoint sees exactly the arguments the caller
passed, and a call you made by hand has nothing that could supersede it.

**Request bodies are typed by what you supply, not by the schema.** `create` and `update` leave the
body unconstrained, so any shape attaches — and whatever you attach or annotate is the type callers
see:

```ts
create: api.signUp,                                    // Model.create(body: { inviteToken: string })
update: api.updateUser,                                // user.update(body: UpdateUserBody)
create: (body: { name: string; password: string }) => api.signUp(body),
```

Constraining the body to `Partial<Resource>` was tried and reverted: TypeScript's weak-type rule
rejects any body sharing no field names with the resource (`{ inviteToken: string }`), and a rejected
slot makes the whole config fall back to its constraint — which silently removes _every_ generated
method. An unannotated inline body is `any`; annotate it, or attach a typed client function.

Two consequences worth knowing:

- **`reload()` is derived from `get`**, so the endpoint is declared once instead of appearing as both
  `get` and `reload`. There is no separate `reload` slot, and no `reload()` on a model without `get`.
  The same endpoint also backs the static `Model.reload(params)` — see
  [Caching a record](#caching-a-record).
- **No store is required.** A route loader can call `SurveyModel.get({ id })` directly. A model holds
  no reference to any store; stores listen to the _model class_, so a record fetched before any store
  existed is still removed from every list when it is deleted.

### Identity — one instance per record

A keyed model class is an identity map. `Model.instantiate(data)` returns the _same_ object
every time it sees the same record, applying the newer payload to it rather than building a second
copy:

```ts
const a = UserModel.instantiate({ id: 1, name: "Alice", email: "a@example.com" });
const b = UserModel.instantiate({ id: 1, name: "Renamed", email: "a@example.com" });
a === b; // true
a.name; // "Renamed"
```

Pass the **model class** to a store and this is wired up for you — every list, `get`, and `create`
hands back the same instance for a record, so a reference held by a detail panel keeps updating when
the list reloads, an edit through one reference is visible through all of them, and _separate stores
over the same model behave as one_:

```ts
const drafts = createStore(UserModel, { collections: { all: api.listDraftUsers } });
const active = createStore(UserModel, { collections: { all: api.listActiveUsers } });
// the same user in both lists is the same object
```

At scale this is also a performance feature: reloading a 50k-row list reuses the instances instead of
running `makeObservable` 50k more times, which measured ~10× faster (233ms → 24ms).

| Static               | Description                                                              |
| -------------------- | ------------------------------------------------------------------------ |
| `instantiate(data)`  | The one instance for this record, created or updated                     |
| `identityOf(source)` | The registry key for a payload or model — override to scope identity     |
| `versionOf(source)`  | The version compared by `versionKey` — override to compute it            |
| `forget(source)`     | Drop the entry, so the next `instantiate` builds a fresh instance        |
| `clearIdentity()`    | Forget every record — for logout or a tenant switch                      |
| `keys`, `schema`     | Exactly what was declared — the tuple, `[]`, or `false` — and the schema |

Notes:

- **Identity is opt-out, per class and per instance.** `keys: false` removes it from the class; on a
  model that has it, `new Model(data)` builds a detached instance that is never registered. Reach for
  the latter when you need two live copies of one record — a before/after diff, or history rows
  sharing an id — since `instantiate` would collapse them onto a single object.
- **Entries are weak.** The registry never keeps a model alive on its own: identity lasts exactly as
  long as something — a collection, your own code — holds the instance. Once nothing does, the entry
  goes and a later `instantiate` builds a fresh one, which is unobservable because nothing was
  holding the old one.
- **`delete()` gives up identity automatically.** The record is gone, so a later payload for its key
  must not revive the deleted instance.
- **Each subclass gets its own registry**, so `class Admin extends UserModel {}` never hands you a
  plain `UserModel` where an `Admin` was expected. `Admin.instantiate(data)` is typed as an `Admin`,
  and so are `Admin.get(...)` and `Admin.create(...)` — every static is typed through the class it
  is called on, so a subclass's own members come through.
- **Override `identityOf` to scope identity** — folding in a tenant id, say, so ids from different
  tenants cannot collide:

```ts
class TenantUser extends UserModel {
  static override identityOf(source: { id: number }) {
    return `${session.tenantId}:${source.id}`;
  }
}
```

- **Payload shapes must agree.** `instantiate` applies each payload with `setData`, which replaces
  every field. If a list endpoint returns a projection and the detail endpoint returns the whole
  record, a list refresh would wipe the detail-only fields — use separate models/stores for shapes
  that genuinely differ.

### Ordering payloads — `versionKey`

Every load applies its payload to the one instance, so by default the **last response to arrive
wins** — even when it is the oldest. A slow `get` that started before an `update` lands after it and
puts the old fields back; so does a search index that has not caught up with a write. Name the field
holding the server's version and an older payload is skipped instead:

```ts
export const PanelModel = makeModel(PanelSchema, {
  keys: ["id"],
  versionKey: "updatedAt",
});

const panel = PanelModel.instantiate({ id: 1, name: "Renamed", updatedAt: "2026-11-23T10:05:00Z" });
PanelModel.instantiate({ id: 1, name: "Old name", updatedAt: "2026-11-23T10:00:00Z" });
panel.name; // "Renamed"
```

- **Only strictly older payloads are skipped.** An equal version applies, exactly as without
  `versionKey` — so a field that changes without the version bumping (a background recount, say)
  still refreshes. A payload or instance with no version always applies.
- **Every load is guarded**: `instantiate`, and so every store list, `get`, `reload`, `update` and
  custom actions. A skipped payload leaves the load stamp alone, so `cache` does not count it as a
  fresh load. `update` and actions still emit `updated` — the mutation happened either way.
- **`setData` and `updateData` are not guarded.** They apply exactly what they are given, so
  optimistic edits and their rollback work as before.
- **Values compare with `<`**: numbers numerically, strings by character. ISO timestamps compare
  correctly only in one consistent format (e.g. all `toISOString()` output). When they don't, or
  the version needs computing, override the static `versionOf`, the same way `identityOf` is
  overridden:

```ts
class Panel extends PanelModel {
  static override versionOf(source: { updatedAt: string }) {
    return Date.parse(source.updatedAt);
  }
}
```

### Caching a record

The identity map is already a cache of records — `cache` decides whether `get` is allowed to answer
from it instead of calling the API.

```ts
export const StudyModel = makeModel(StudySchema, {
  keys: ["id"],
  get: api.getStudy,
  cache: { for: 30_000 },
  optimistic: true,
});
```

| `cache`           | `Model.get(params)`                       |
| ----------------- | ----------------------------------------- |
| `false` (default) | always calls the API                      |
| `true`            | reuses a loaded record until `forget`     |
| `{ for: ms }`     | reuses a record loaded within that window |

There is no second store of records and nothing to invalidate: the record `get` hands back is the
same instance every list, loader and other `get` holds, so a cache hit and a fresh fetch are
indistinguishable to everything downstream.

`cache` only ever applies to a model that declared `keys`. Without identity there is nothing to reuse,
and the setting is ignored. It does **not** need `get`: a model loaded only through lists or
`instantiate` can declare `cache` too, and its records are retained and judged fresh by the same
rules. `get`, `reload` and `optimistic` still need `get` — declaring `optimistic` without it throws.

**Three ways to reach a record**, so nothing needs a per-call cache flag:

```ts
StudyModel.peek({ id }); // sync — the loaded record or undefined, never fetches
StudyModel.isFresh(StudyModel.peek({ id })); // sync — would `get` answer with it as it stands?
StudyModel.get({ id }); // honors `cache`
StudyModel.reload({ id }); // always calls the API
```

`peek` reports _presence, not freshness_: a record `cache` would consider stale still comes back. It
is the one to use during render. For freshness, ask `isFresh` — the exact predicate `get` uses: no
load stamp (never loaded, or a failed `optimistic` refresh) is never fresh, `cache: false` never,
`true` always, `{ for }` within the window. It takes `undefined`, so a batch loader outside `get` can
skip records with `Model.isFresh(Model.peek(params))`. A subclass may override it to change what
`get` treats as fresh; retention still follows the declared `cache`. `reload` is the
static mirror of `instance.reload()` — same endpoint, params passed in rather than read off a record
you already hold — and it re-freshens the record, so the next `get` is cached again.

**Concurrent `get`s share one request.** A `get` for a record that is already being fetched joins
that request rather than sending another — two components mounting together cost one call, with or
without `cache`. A `get` shares when it passes nothing beyond the params, or only a `{ signal }` (as
`useModel` does); any other argument may ask for a different response, so that call sends its own.
The shared request carries its own signal: a caller whose signal aborts rejects alone, and the request
itself aborts only once every caller waiting on it has. `reload` never joins; it always calls the API.

**`cache` keeps what it promises.** The identity map holds records weakly, so on its own a record
nothing references could be collected and the next `get` would refetch. A model with `cache` therefore
also holds each loaded record for as long as `cache` would answer with it: for the window under
`{ for: ms }`, released when it passes, and until `forget` or `clearIdentity` under `true`. That makes
`cache: true` a real cost — memory grows with every distinct record loaded — so prefer a window unless
the set of records is small and bounded. Under `optimistic`, a record past its window is answered
stale only if something else still holds it; otherwise `get` waits for the API.

**A teardown is final.** A `get` still in flight when `clearIdentity` runs resolves its caller's
promise with a detached instance, but never puts the record back in the identity map — a slow
response can't carry the previous session's data past a logout. A single `delete()` is lighter: a
`get` after it always sends its own request, but one already in flight may still re-register the
record when it lands, as a list fetch in flight can.

#### `optimistic`

With `optimistic: true`, a `get` whose record has gone stale hands the record back **now** and
refreshes it in the background, instead of making the caller wait:

```ts
const study = await StudyModel.get({ id }); // resolves immediately with the stale record
// …fields update in place when the refresh lands
```

The refreshed fields land on that same instance, so anything observing it re-renders. It only fires
when there is something cached to answer with — a record that was never loaded is always awaited.

**A failed background refresh introduces no new error source.** The promise has already resolved, so
there is nowhere to throw. Instead the failure is logged and the record's load stamp is cleared, which
means the _next_ `get` goes to the API and reports its failure through the normal path. Repeated
failures simply degrade to `cache: false`. Clearing the stamp overrides even `cache: true` — a record
that could not be refreshed is never treated as fresh again.

#### When _not_ to turn `cache` on

Only when this model's payload is the same shape wherever it is loaded from. If a list endpoint
returns a projection and a detail endpoint returns the whole record, those are two models, not one
cached model — [`setData` replaces, it does not merge](#setdata-replaces-it-does-not-merge), so a
cached record could serve list-shaped data to a detail page with its extra fields permanently
`undefined`.

Compose the schemas and declare a second model instead:

```ts
const StudyDetailSchema = T.Composite([
  StudySchema,
  T.Object({ sections: T.Array(SectionSchema) }),
]);

export const StudyDetailModel = makeModel(StudyDetailSchema, {
  keys: ["id"],
  get: api.getStudyDetail,
  cache: { for: 60_000 },
});
```

The two have separate identity maps, so they are separate instances of one record — an `update`
through one does not show in the other without wiring
[`addListener`](#mutations-travel-by-event).

### Built-in instance methods

| Method                  | Description                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `reload(...rest)`       | Calls the `get` fn with this model's params, then `setData` (present only with `get`) |
| `update(body, ...rest)` | Calls the `update` fn with the body, then calls `setData`                             |
| `delete(...rest)`       | Calls the `delete` fn, tells every listener, then gives up identity                   |
| `setData(resource)`     | Replaces the model's data with a complete resource (full replace, not a merge)        |
| `updateData(patch)`     | Applies a partial, purely local edit in one action — no endpoint, no event            |
| `toJSON()`              | Returns a plain object with all schema-defined fields                                 |
| `buildParams()`         | Returns `{ [key]: this[key] }` for each configured key, or `undefined` if no keys     |

### Custom actions via `actions`

Each entry in `actions` generates an instance method that calls the function, then calls `setData` with the result:

```ts
await user.activate(); // calls activateFn({ id: user.id })
```

Actions that receive a body beyond the params still pass it through:

```ts
await user.sendMessage({ text: "Hello" }); // fn({ id }, { text: "Hello" })
```

### Extending via subclass

Subclass to add derived members and local state. The generated base constructor already ran
`makeObservable`, so a subclass annotates **its own** new members by calling `makeObservable` again
in its constructor — annotations only, no options object:

```ts
class UserInstance extends UserModel {
  note = "";

  constructor(data: User) {
    super(data);
    // annotations only — mobx rejects an options object on an already-observable instance
    makeObservable(this, { note: observable, label: true, setNote: true });
  }

  get label() {
    return `${this.name} <${this.email}>`;
  }

  setNote(note: string): void {
    this.note = note;
  }
}
```

A getter left unannotated still works, but recomputes on every read rather than memoizing — annotate
it to get a real `computed`.

This is the path for members the subclass _adds_. To change how an existing **schema field** is made
observable, use [`annotations`](#field-observability) in the config instead: mobx forbids
re-annotating, so `makeObservable(this, { tags: observable })` for a field the base already
annotated throws.

**`buildParams()` is not the place to rename params.** Its return type is `Pick<Resource, ...keys>`,
so an override returning a different shape doesn't typecheck — and it wouldn't help anyway, since the
config functions are typed from `keys` independently. When the API's param names differ from the
model's fields, map them where the endpoint is declared:

```ts
const UserModel = makeModel(UserSchema, {
  keys: ["id"],
  get: ({ id }) => api.getUser({ userId: id }), // ← the mapping lives here
  update: ({ id }, body) => api.updateUser({ userId: id }, body),
});
```

### Field observability

Every schema field is annotated `observableRef`. Reassigning a field is reactive; mutating the
value _inside_ it is not:

```ts
user.tags.push("new"); // ← not reactive
user.tags = [...user.tags, "new"]; // ← reactive
```

That default follows from what a model is: a projection of a server resource, replaced wholesale by
`setData`. Deep observability would recursively convert every nested object on every `instantiate` —
real cost when a collection lands hundreds of records — make `toJSON` do work instead of passing
through, and invite in-place edits to nested data that the next load silently discards.

When a field genuinely is edited in place — a draft, a locally-managed list — name it in
`annotations`:

```ts
const UserModel = makeModel(UserSchema, {
  keys: ["id"],
  annotations: { tags: observable }, // deep; every other field keeps observableRef
});
```

`false` opts a field out of observability altogether. Only schema fields may be named — anything
else is a typo and throws when the class is built, rather than surfacing as a mobx "Field not found"
from inside a constructor. For a union, any variant's fields may be named, not just the shared ones.

This is also the _only_ way to change a schema field's annotation. Mobx forbids re-annotating, so a
subclass calling `makeObservable` for a field the base already annotated throws; a subclass
annotates only the members it [adds itself](#extending-via-subclass).

### Nested resources — `nested`

When a payload embeds another resource, name the field in `nested` and it reads as that resource's
model:

```ts
const PostSchema = T.Object({
  id: T.Number(),
  author: UserSchema,
  reviewer: T.Union([UserSchema, T.Null()]),
  tags: T.Array(TagSchema),
});

export class Post extends makeModel(PostSchema, {
  keys: ["id"],
  nested: { author: User, reviewer: User, tags: Tag },
}) {}

post.author; // User — subclass members included
post.reviewer; // User | null
post.tags; // Tag[]
```

- **A nested model with `keys` is identity-mapped.** `post.author` is the same instance as
  `User.peek({ id })` and every other load of that user. Loading the post applies the embedded
  payload to that instance — `versionKey` included — so anything observing the user updates. A
  nested model without `keys` gets a fresh instance per payload.
- **Built once per payload.** The nested model is made when the post's payload arrives, not on each
  read, and the post depends on its own payload alone: the user changing never re-runs anything on
  the post.
- **Payloads in and out stay payloads.** The constructor, `instantiate` and `setData` take the
  embedded payload; `toJSON` gives it back in the embedded shape, taking each field from the nested
  model where it has one — so an edit made to the user shows in `post.toJSON()`.
- **Optional, nullable and array fields** carry through: `null` and `undefined` stay as they are, and
  an array of payloads becomes an array of models.
- **A nested field can't be patched with `updateData`.** Patching the payload would push a local edit
  into the one shared instance. Edit the nested model itself — `post.author.updateData(...)` — or
  replace the post's whole record with `setData`.

**The embedded payload must be what the model is built from.** Endpoints often embed a _summary_ —
`{ id, name }` where the user's own endpoint returns everything. Instantiating that through the full
model would wipe the fields it lacks on the shared instance, so it doesn't compile; the error lands on
the `nested` entry. Declare a model for the shape the endpoint actually embeds — it gets its own
identity map, so it never overwrites the full one:

```ts
const UserSummary = makeModel(UserSummarySchema, { keys: ["id"] });
makeModel(PostSchema, { keys: ["id"], nested: { author: UserSummary } });
```

Things to know:

- **Two models can't nest each other.** Each class would appear in the other's base expression,
  which TypeScript rejects. If an import cycle leaves the nested class `undefined` when the model is
  built, `makeModel` throws saying so.
- **A detached instance shares its nested models.** `new Post(data)` is not identity-mapped itself,
  but its `author` still goes through `User.instantiate`.
- **Reflection sees the model.** Spreading a post or reading `Object.keys` gives the nested instance,
  not the payload; use `toJSON()` for the payload.
- A nested field can't also be an identity key or take an `annotations` entry; either throws when the
  class is built.

### `setData` replaces, it does not merge

`setData` takes a **complete** resource and reassigns every field — fields absent from the argument become `undefined`. It deliberately does not accept a partial: a partial update could leave the model in an incoherent state (especially across a discriminated union — see below). To change a single field, assign it directly inside an action, or go through `update`/`actions` (which pass the full API response to `setData`).

```ts
// ❌ rejected at compile time
user.setData({ name: "Bob" });
// ✅ full resource
runInAction(() => user.setData({ id: 1, name: "Bob", email: "bob@example.com" }));
// ✅ single field
runInAction(() => (user.name = "Bob"));
```

### `updateData` — local edits

`updateData` applies a partial patch and nothing else: no endpoint is called, no `updated` event is
emitted, and the load stamp is not refreshed. It is the sugar for what you would otherwise write by
hand under `enforceActions`:

```ts
// instead of
runInAction(() => {
  user.name = "Bob";
  user.email = "bob@example.com";
});
// write
user.updateData({ name: "Bob", email: "bob@example.com" });
```

Everything in one patch lands in a single action, so a reaction reading two of those fields runs
once, on the finished state, rather than twice with a torn one in between.

Three deliberate omissions, each of which would be a bug rather than a convenience:

- **No `updated` event.** A store hearing one marks its lists stale and refetches — which would
  discard the local edit that just triggered it. `update()` emits the event because there the server
  really did change.
- **No load-stamp refresh.** The record now disagrees with the server. Stamping it would let
  [`cache`](#caching-a-record) hand out an edited record as freshly loaded.
- **Identity keys are not patchable.** The identity map is keyed on them and `updateData` does not
  re-register, so a key change would file the record under a key that no longer describes it. A
  different key is a different record.

To persist an edit, go through `update()` — or `updateData` first for an optimistic local change,
then `update()`, then `reload()` if it fails. That composition is why the missing event rarely
matters: `update()` emits `"updated"`, so lists reconcile a line later, once the server agrees.

#### What a local edit leaves drifting

`updateData` keeps the _record_ right everywhere — the instance is identity-mapped, so every
observer of it re-renders — but it cannot keep _list-level_ facts right, because those are the
server's to answer. Whether a record still matches a filtered list's query, or which page it belongs
on, is exactly what a refetch is for, and a refetch would overwrite the local edit.

In practice this is narrower than it sounds, because it depends on who owns ordering:

- **A table owns it reactively.** `TableModel` derives `clientFilteredRows` and `displayRows` as
  computeds over the rows, so a local edit re-sorts and re-filters immediately. This is the common
  case and it needs nothing.
- **A store's `sort` does not.** It is applied inside the fetch closure, so a collection sorted by
  the store and rendered directly stays in its fetched order until something refetches.
- **Server-side filtering and pagination cannot.** A collection fetching `search({ status:
"active" })` keeps listing a record you locally set to `archived`.

Where it does bite and you want lists to reconcile without persisting, say so explicitly with
[`invalidateCollections()`](#store-methods-and-properties) — a local edit is precisely "a change no
model event describes". Reach for it knowing it refetches, and so discards the edit.

#### On a union, the patch is typed against the narrowed instance

The patch type is derived from `this`, so it tracks whatever narrowing you have done. Un-narrowed,
only the shared fields can be named; a variant's fields become reachable once you have proved the
variant:

```ts
payment.updateData({ label: "Personal" }); // ✓ shared field
payment.updateData({ digits: "4242" }); // ✗ not a shared field
payment.as("card")?.updateData({ digits: "4242" }); // ✓
payment.as("card")?.updateData({ routing: "0000" }); // ✗ belongs to the bank variant
```

That is what makes an invalid record unrepresentable rather than merely discouraged: you cannot
graft one variant's fields onto another without first claiming to be that variant. The discriminator
itself is never patchable — changing variant replaces the whole record, so it goes through `setData`.

The types are the whole guard for variant fields. TypeScript's excess-property checking only
reaches fresh object literals, so a widened `Record<string, unknown>` can smuggle a foreign
variant's field through — and that is left unguarded on purpose, because nothing downstream is
fooled: `toJSON` strips any field outside the active variant, which is what its per-variant key lookup
already exists to do.

Two things _are_ re-checked at runtime, because they are the ones that survive to do damage: an
identity key and the discriminator. Both say which record this is rather than what it holds, so
patching either leaves a record that lies about its own identity. A patched key stays filed under
the old one while `buildParams()` reports the new one, so `reload`/`update` would address a
different record entirely; a patched discriminator makes the record match no variant, so `toJSON`
emits a payload that is invalid against the schema. Neither is a no-op, and neither costs more than
a comparison to catch.

## Discriminated unions

`makeModel` also accepts a union of objects, built with `DiscriminatedUnion(propertyName, variants)` so the schema itself records which field tells the variants apart. The instance exposes the **shared** fields directly; variant-specific fields are reached through `variant` or the `is`/`as` guards.

`DiscriminatedUnion` is `T.Union` plus OpenAPI's `discriminator: { propertyName }` annotation, kept in the type (`T.Union`'s own options don't reach its return type). Any schema of that shape works, whichever builder made it — handshake's `DiscriminatedUnion` included. A plain `T.Union` is refused: a type error, and a throw at runtime.

```ts
const PaymentSchema = DiscriminatedUnion("kind", [
  T.Object({ kind: T.Literal("card"), id: T.Number(), cardNumber: T.String() }),
  T.Object({ kind: T.Literal("bank"), id: T.Number(), routing: T.String() }),
]);

const PaymentModel = makeModel(PaymentSchema, { keys: ["id"] });
const payment = new PaymentModel({ kind: "card", id: 1, cardNumber: "4242" });

payment.id; // ✅ shared field
payment.kind; // ✅ discriminator
// payment.cardNumber          ← type error: variant field hidden until guarded

if (payment.is("card")) {
  payment.cardNumber; // ✅ same instance, variant field revealed
}

const card = payment.as("card"); // (this & CardVariant) | undefined
if (card) card.cardNumber;
```

### Why the instance isn't a union

Because **a union type cannot be a class base** (`class X extends Model {}` fails with TS2509). A union model keeps the base instance a single object type (shared fields + `is`/`as`), so models stay subclassable:

```ts
class Payment extends PaymentModel {
  get label() {
    switch (this.variant.kind) {
      case "card":
        return `card ${this.variant.cardNumber}`;
      case "bank":
        return `bank ${this.variant.routing}`;
    }
  }
}
```

### Switching on the variant — `variant`

`model.variant` is the same instance, typed as a union of its variants — the one shape TypeScript
narrows with a `switch`, which a class instance can't be. Switch on its discriminator and each
`case` sees that variant's fields, with subclass members and the narrowed `updateData` / `toJSON`
along with them:

```ts
switch (payment.variant.kind) {
  case "card":
    return <Card digits={payment.variant.cardNumber} />;
  case "bank":
    return <Bank routing={payment.variant.routing} />;
  default:
    return assertNever(payment.variant); // a new variant in the schema fails to compile here
}
```

Only that path is narrowed — `payment` itself keeps the shared type, so inside a `case` the
variant's fields are `payment.variant.cardNumber`, never `payment.cardNumber`. A case that uses
them a lot can take `const card = payment.variant` first; declared inside the `case`, it is
narrowed too.

It is a property rather than a method so that no variable is needed: TypeScript narrows the path
`payment.variant` itself, re-checking it on every access. The narrowing only goes stale inside a
`case`, after an `await` or a call that replaces the record (`setData`, `reload`) — check the
discriminator again there. It is not data: it never appears in `toJSON()`.

`variant` is reserved on union models, so a schema declaring a field by that name is refused when
the model is made.

#### Naming a variant's type — `ModelVariant`

To type a function or a prop that takes one variant, name it from the class — the value is checked
against the schema, and subclass members come along:

```ts
import type { ModelVariant } from "@jayalfredprufrock/mobx-toolbox/model";

type CardPayment = ModelVariant<typeof Payment, "card">; // what payment.as("card") returns, minus undefined

const CardDetails = ({ card }: { card: CardPayment }) => <span>{card.cardNumber}</span>;

switch (payment.variant.kind) {
  case "card":
    return <CardDetails card={payment.variant} />;
  // ...
}
```

For all of them at once — a parameter that switches for itself — index the instance:
`Payment["variant"]`.

### Guards

| Method      | Returns                                                               |
| ----------- | --------------------------------------------------------------------- |
| `is(value)` | Type guard — `true` reveals the variant's fields on the same instance |
| `as(value)` | The same instance narrowed to that variant, or `undefined`            |

Narrowing carries into the members whose shape depends on the variant. `updateData` accepts that
variant's fields, and `toJSON()` returns that variant alone:

```ts
block.toJSON().choices; // ✗ not on every variant
block.as("multiple-choice")?.toJSON().choices; // ✓
```

`setData` deliberately does _not_ narrow: it takes a whole resource and is the supported way to
switch a record from one variant to another, so it keeps accepting the full union even on a
narrowed instance.

### Unions of unions

Variants can be grouped and the groups composed, to any depth — a union of unions is just a longer
flat union:

```ts
const ElectronicSchema = T.Union([CardSchema, WireSchema]);
const ManualSchema = T.Union([BankSchema, CashSchema]);
const PaymentSchema = DiscriminatedUnion("kind", [ElectronicSchema, ManualSchema]);

const PaymentModel = makeModel(PaymentSchema, { keys: ["id"] });
```

Nothing about it is a special case: `T.Static` already reads nesting as one flat union, and
`makeModel` flattens `anyOf` to match, so every variant at every depth contributes its fields.
`is`/`as`, `keys`, `setData` and `toJSON` behave exactly as they do on a flat union — as does
`makeStore` over the same class. Two notes:

- **The discriminator must be a `T.Literal` in every leaf variant**, not just in every top-level
  member. There is no per-group discriminator; `DiscriminatedUnion` flattens the groups into one
  flat `anyOf`.
- **`Model.schema` is the schema you passed**, not a copy, so a schema shared with a form or a store
  is still the same object. Hand-built nested unions are flattened where `anyOf` is walked.

### Things to know

- **`keys`/`buildParams` are limited to shared fields.** `keyof` a union collapses to the keys present in every variant (e.g. `id`) — exactly what you want for a keyed resource. The discriminator must likewise be a shared key; `DiscriminatedUnion` rejects one that isn't.
- **All variants' fields are observable.** Every property across the union is made `observableRef` up front, so `setData` stays reactive even when it switches the active variant. `toJSON` emits only the fields of the variant the discriminator names, looked up from a table built once per class — so its cost tracks the variant, not the size of the union.
- **`setData` switches variants cleanly.** It takes the full resource and reassigns every field, so moving between variants clears the previous variant's fields on the live instance (not just in `toJSON`).
- **Reflection still sees every key.** `Object.keys`, spread, and `in` expose all union properties (inactive ones as `undefined`); only typed access (via the guards) and `toJSON` are variant-faithful. This is the deliberate trade for a subclassable, reactive model.

`makeStore` accepts a union model class too, so a store of union models is fully typed.

---

## Mutations travel by event

A model reports its own mutations, and stores listen on the **class** — so a model never references a
store, and every store over a resource stays in step regardless of which one loaded a record.

| event     | emitted by                      | what a store does by default                  |
| --------- | ------------------------------- | --------------------------------------------- |
| `created` | `Model.create` / `store.create` | marks its lists stale                         |
| `updated` | `update()` and custom `actions` | nothing — identity already shows the change   |
| `deleted` | `delete()`                      | removes the model from every list, no refetch |

Loads never emit, so a 50k-row refresh costs no notifications.

`updated` doing nothing is the identity map paying off: every list holding that record holds the
_same object_, so it already shows the new fields. Opt in per list when membership depends on a
mutable field:

```ts
createStore(SurveyModel, {
  collections: { drafts: api.listDrafts },
  invalidateOn: ["created", "updated"],
});
```

`"deleted"` may be listed too — the model is removed either way, so add it only when a deletion
changes the list in some _other_ way, a server-side count or ordering, say.

Set on the store it covers every collection, and a single one can still override it — see
[Options a collection inherits](#options-a-collection-inherits).

**What a list shows while it refetches** is `discardOnInvalidate`. By default the rows stay readable,
so a list doesn't blank on every mutation. Set it where stale rows would actively mislead — a
filtered list whose membership an `update` may have changed:

```ts
createStore(SurveyModel, {
  invalidateOn: ["created", "updated"],
  collections: {
    all: api.listSurveys,
    drafts: { fetch: api.listDraftSurveys, discardOnInvalidate: true },
  },
});
```

For a change no model event describes — a tenant switch, a filter reset, a refresh button —
`store.invalidateCollections()` marks every collection stale, honouring each list's
`discardOnInvalidate`; an explicit `{ discard: true }` overrides them all. It deliberately ignores
`invalidateOn`: that option governs which _events_ reach a list, not whether you can refetch one on
purpose.

It is named for what it covers. A subclass may hold lazies that aren't collections — `counts` in the
example below — and those are left alone; invalidate them wherever you already know they're stale.

Anything can listen, not just stores — a count, a chart, a hand-rolled feed:

```ts
class SurveyFeed implements ModelListener {
  constructor() {
    SurveyModel.addListener(this); // held weakly; nothing to dispose
  }
  onModelEvent(type: ModelEventType, model: SurveyInstance) {
    if (type === "deleted") this.rows.remove(model);
  }
}
```

Listeners live in a `WeakRef` set, pruned as they are collected, so registering never keeps a store or
a page model alive.

---

## Defining a store

A store is **lists over one resource**. There are two ways in, and which one you want depends only on
whether the store needs behaviour of its own:

- **`createStore(model, config)`** returns an instance, with its collections named in the config.
- **`makeStore(model, config?)`** returns the class, for when you want to subclass it. Every option
  is optional; collections are declared as fields.

```ts
export const surveys = createStore(SurveyModel, {
  collections: {
    drafts: (options) => api.listSurveys({ status: "draft", ...options }),
    published: api.listPublishedSurveys, // attached directly — see below
  },
});

surveys.drafts.getOrLoad();
```

Collections are named by you — there is no reserved `list`. They are the same thing whichever way
you declare them, so a store never mixes config-level lists with subclass-level ones: use
`createStore` until you need a subclass, then declare every collection as a field.

Several stores over one model is also a normal arrangement, and they behave as one: identity lives on
the model class, so the same record is the same object in every list, and mutations reach all of them
by event.

Models are built by the store from the class you hand it, so **to get a subclass in a list, pass the
subclass**: `createStore(Admin, …)` fills its collections with `Admin` instances.

### Declaring a collection

Each fetch receives `{ signal }`, which aborts when the request is superseded. A client whose own
first parameter is an options bag can be **attached directly**; one that takes query params spreads
it:

```ts
collections: {
  all: api.listSurveys,                                          // (options) => …
  drafts: (options) => api.listSurveys({ status: "draft", ...options }),
}
```

Each is a `LazyObservableArray<M>` that loads when first observed in a reactive context. For
imperative access, `await store.drafts.getOrLoad()`.

The verbose form adds that collection's own options — every lazy option, plus `invalidateOn` and
`sort`:

```ts
createStore(SurveyModel, {
  collections: {
    all: { fetch: api.listSurveys, reloadEvery: 30_000, keepOnUnobserved: { for: 10_000 } },
  },
});
```

### A collection holds nothing until it loads

`collection()` returns a `LazyObservableArray`, so `value` is `undefined` until the first load
rather than `[]`, and `loaded` narrows it:

```tsx
const Surveys = observer(() => {
  const list = surveyStore.all;
  if (!list.loaded) return <Spinner />;
  return <List items={list.value} />; // `value` is SurveyInstance[] here
});
```

The distinction matters for exactly one reason, and it is the one that used to cost every table
author an afternoon: `undefined` means _not known yet_, `[]` means _there are none_. See
[nothing yet is not the same as nothing](../lazy/README.md#nothing-yet-is-not-the-same-as-nothing).

A `discard` — from `invalidate({ discard: true })` or `discardOnInvalidate` — returns the collection
to holding nothing, not to an empty list.

### Options a collection inherits

Three options are declared on the store and overridden per collection, since the same answer usually
applies to every list over a resource. Each resolves the same way — the collection's own value, else
the store's, else the built-in default:

| Option                | Store-level default | What a collection can say                       |
| --------------------- | ------------------- | ----------------------------------------------- |
| `sort`                | unsorted            | its own comparator, or `false` for server order |
| `invalidateOn`        | `["created"]`       | its own event list, or `[]` to never refetch    |
| `optimisticCreate`    | `false`             | `true` to show a created record before it lands |
| `discardOnInvalidate` | `false`             | `true` to blank the list while it refetches     |

Everything else on the store config applies to it as a whole.

### `sort`

Ordering is usually the one thing standing between an API client and being attached directly, and the
same order almost always applies to every list over a resource — so declare it once on the store. It
runs over **model instances**, on every load:

```ts
createStore(SurveyModel, {
  sort: (a, b) => a.title.localeCompare(b.title),
  collections: { all: api.listSurveys, drafts: api.listDraftSurveys },
});
```

A single collection overrides it, or opts out with `sort: false` to keep server order — for a
relevance-ranked search, say:

```ts
class SurveySearch extends makeStore(SurveyModel, { sort: byTitle }) {
  results = this.collection(api.searchSurveys, { sort: false }); // server ranking wins
  recent = this.collection(api.recentSurveys, { sort: (a, b) => b.updatedAt - a.updatedAt });
}
```

When a list opts into `optimisticCreate`, a record from `create()` is inserted where the sort puts it
rather than at the top, so it doesn't visibly jump when the list next loads.

### `optimisticCreate`

Off by default: `create()` announces itself, every list that cares marks itself stale, and the row
appears when the refetch confirms it. Only the server knows whether a new record belongs in a given
list, so inserting into a filtered or searched collection would flash a row that doesn't belong
there.

Turn it on for the lists a new record certainly joins — store-wide, or per collection:

```ts
createStore(SurveyModel, {
  collections: {
    all: { fetch: api.listSurveys, optimisticCreate: true }, // a new survey is always in `all`
    drafts: api.listDraftSurveys, // …but only sometimes a draft
  },
});
```

Identity means the refetch reuses the same instance, so an optimistically inserted row moves into
place rather than flickering out and back.

### Collections on a subclass

`collection()` builds one, turning payloads into models and joining the store's mutation handling.
Call it in a field initializer — which is also how a list gets reactive parameters:

```ts
class SurveySearch extends makeStore(SurveyModel) {
  query = "";

  results = this.collection((options) => api.searchSurveys({ q: this.query, ...options }), {
    trackDependencies: { throttle: 300 },
  });

  constructor() {
    super();
    // annotations only — mobx rejects an options object on an already-observable instance
    makeObservable(this, { query: observable, setQuery: action });
  }

  setQuery(q: string) {
    this.query = q;
  }
}
```

Reading `this.query` inside the fetch is what makes it refetch; the throttle folds a burst of
keystrokes into one request, and the signal aborts what it supersedes. `createStore`'s `collections`
are built with the same `collection()`, so the two behave identically.

### Keyed collections — `collectionMap`

Some resources have to be fetched separately per tenant, per parent record, per page — keys you can't
enumerate when the store is written. `collectionMap` builds one list per key, on first use:

```ts
class Surveys extends makeStore(SurveyModel) {
  byOrg = this.collectionMap(["orgId"], ({ orgId }, options) =>
    api.listSurveys({ orgId, ...options }),
  );
}

surveys.byOrg({ orgId }).getOrLoad();
```

Name the fields that select a list and the fetch's params are typed from the schema, the same way a
model's `keys` type its statics. Key fields must hold a string or a number, and they serialize
through the same `serializeKey` the identity map uses — so only the declared fields reach the fetch,
and a whole record works as the key:

```ts
surveys.byOrg(survey); // the same list as surveys.byOrg({ orgId: survey.orgId })
```

Each list is an ordinary collection from the moment it exists: it joins the store's mutation
handling, `invalidateCollections()` reaches it, and a deletion drops the model from it.

When the key isn't a field on the resource — a page number, a filter of your own — pass the fetch
alone. A key that isn't already a string or a number needs a `keyOf` to say how it is spelled:

```ts
pages = this.collectionMap((page: number, options) => api.listSurveys({ page, ...options }));

byFilter = this.collectionMap((f: Filter) => api.listSurveys(f), {
  keyOf: (f) => `${f.orgId}/${f.status}`,
});
```

`collectionMap` is a subclass-only method; `createStore`'s config has no form for it.

**On growth.** The map never evicts on its own, but a key costs very little: `keepOnUnobserved`
defaults to `false`, so a list nobody is watching has already dropped its rows, and what stays behind
is an empty shell. When you know a key is finished with — an organization the user just left, a
logout — `forget(key)` drops that list and unregisters it from the store, and `clear()` drops them
all.

### Accumulating lists — `pagedCollection`

Some lists are too large to hand over whole. `pagedCollection` builds one that grows a page at a
time, and it is a collection in every respect that matters — payloads become identity-mapped
models, `invalidateCollections()` reaches it, a `created` event marks it stale, a deletion drops the
record from it:

```ts
class Surveys extends makeStore(SurveyModel) {
  all = this.collection(api.listSurveys);
  feed = this.pagedCollection(({ cursor, limit, signal }) =>
    api.listSurveys({ cursor, limit, signal }),
  );
}

surveys.feed.loadMore();
surveys.feed.hasMore;
surveys.feed.total;
```

What comes back is a [`lazyPages`](../lazy/README.md#lazypages), so `loadMore()` appends,
`reload()` starts over, and `setQuery()` requeries — the three operations a single-fetch collection
has no room for. `createStore` declares them under their own key, since the fetch is a different
shape:

```ts
export const surveys = createStore(SurveyModel, {
  collections: { drafts: api.listDraftSurveys },
  pagedCollections: { feed: { fetch: api.pageSurveys, pageSize: 25 } },
});
```

**The fetch resolves a page, not the list** — a bare array, or an envelope carrying `cursor`,
`total` or `hasMore`. The envelope is unwrapped, its items become models, and it is handed on
intact, so `total` is readable off the list and the paging fields still decide `hasMore`. That is
the whole of what a store had to add: `collection()` maps `R[] → M[]`, and this maps the `items`
inside whatever shape they arrived in. The "paginated envelopes" caveat is gone with it.

**Deduplication is on by default**, keyed on the model's `identityOf`. That is not a nicety. A
record served on two pages — a cursor over a non-unique sort key, an offset while rows are being
inserted — is _literally the same object_ under identity, so it would sit at two indices in one
array. A table keys its rows by identity, so that means two rows sharing a React key and one
selection toggle hitting both. Pass your own `dedupeBy` to override; a model with no identity gets
none, since there is nothing to key on.

**An invalidation restarts the list at page one.** That is what marking a _paged_ list stale has to
mean: the membership and ordering of every page after the first depend on the first.

Two options behave differently here, and both follow from pagination rather than being exceptions:

| Option             | On a paged collection                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sort`             | **Not available.** A comparator sees one page at a time, so ordering client-side would sort each page against itself and leave the list globally unordered. A store-level `sort` stops here. |
| `optimisticCreate` | Prepends, since there is no comparator to place by. The `created` event restarts the list a moment later, and identity means the row moves rather than flickering.                           |

### Component-scoped paged lists — `usePagedCollection`

The same thing for a list whose parameters are the component's own, mirroring
[`useCollection`](#component-scoped-collections--usecollection):

```tsx
const feed = usePagedCollection(
  CommentModel,
  ({ postId }, request) => api.listComments({ postId, ...request }),
  { params: { postId }, pageSize: 25 },
);
```

`params` restart the list when they change, leaving the rows readable while page one of the new one
loads. `discardOnChange: true` empties it instead, for a list a param picks — see
[`useCollection`](#what-a-param-change-does). Being component-scoped costs nothing global: identity and the event fan-out live on the model
class, so an edit here shows up in the app-wide store and vice versa, and nothing needs disposing.

**Driving a table with it is the whole of the consumer's code.** The table infers `mode: "server"`,
pushes its query in, and asks for the next page as the render window nears the end — see
[server-driven tables](../table/README.md#server-driven-tables):

```tsx
const feed = usePagedCollection<typeof SurveyModel, TableQuery>(SurveyModel, ({ query, ...page }) =>
  api.listSurveys({ where: query.filters, sort: query.sorts, ...page }),
);

const table = useTable({ data: feed, columns });
```

Name the query type and it is typed inside the fetch. Reach for `params` alongside it for the inputs
the _table_ doesn't own — a route param, a parent record. A discarding param change builds a new list,
and the table hands it the query on screen before it fetches, so the filters carry over.

### Component-scoped collections — `useCollection`

When a list's parameters are the component's own — a filter, a search box, a route param — a shared
store is the wrong home for them, since putting them on the store is what stops the store being
shared. `useCollection` builds a collection that belongs to one component instead:

```tsx
const list = useCollection(SurveyModel, (options) => api.listSurveys(options));
```

Pass `params` and they arrive as the fetch's first argument, ahead of the lazy's own options — the
same params-first shape `collectionMap` uses. They are plain React values, and their type is inferred
from what you pass:

```tsx
const Surveys = observer(({ orgId }: { orgId: string }) => {
  const [query, setQuery] = useState("");

  const list = useCollection(
    SurveyModel,
    ({ orgId, query }, options) => api.listSurveys({ orgId, q: query, ...options }),
    { params: { orgId, query }, debounce: 300 },
  );

  return (
    <LazyObserver observe={list} placeholder={<Spinner />}>
      {(rows) => rows.map((s) => <SurveyRow key={s.id} survey={s} />)}
    </LazyObserver>
  );
});
```

The hook keeps the params in an observable box the fetch reads through, so `useState` stays where it
is and a change refetches — leaving the current rows readable while the next set loads, and aborting
the request it supersedes. Params are compared structurally — arrays and nested objects by contents — so rebuilding the object every render costs
nothing.

#### What a param change does

Refetching in place is the default here, because filters over one list are what this hook is for. It
is the one place the default runs that way: `useModel` and the [lazy hooks](../lazy/README.md#what-a-change-does--discardonchange)
discard on a change, since their params usually say _which_ value.

When a param picks the list rather than filtering it — the members of an org, the comments on a post
— pass `discardOnChange: true`. A change then starts over with an empty list, so the previous org's
rows never show under the new one:

```tsx
const members = useCollection(
  MemberModel,
  ({ orgId }, options) => api.listMembers({ orgId, ...options }),
  { params: { orgId }, discardOnChange: true },
);
```

It builds a new list, and a new component-scoped store with it, so the previous list is not left
registered for mutation handling — it is garbage along with its store.

One flag covers all the params, so when they mix both kinds — an org and a search term, as in the
example above — pick by the worse mistake. If the previous org's rows under the new org would
mislead, discard, and accept that a keystroke blanks the list too; or keep the search refetching in
place and remount on the org by giving the component a `key={orgId}`.

Being component-scoped costs nothing global: the model's identity map still hands out one instance
per record and mutations still fan out, so an edit here shows up in the app-wide store and vice versa.
Nothing needs disposing either — the model holds its listeners weakly, so the store and its list are
garbage the moment the component unmounts.

### A single record in a component — `useModel`

A detail page loads one record, not a list, so there is no collection to build:

```tsx
const StudyPage = observer(({ studyId }: { studyId: string }) => {
  const study = useModel(StudyModel, { id: studyId });

  return (
    <LazyObserver observe={study} placeholder={<Spinner />}>
      {(s) => <StudyDetail study={s} />}
    </LazyObserver>
  );
});
```

What comes back is an ordinary `lazy` over the model's own `get`. It loads when something
observes it, honours whatever the model declared for [`cache`](#caching-a-record), aborts a request
it supersedes, and hands back the identity-mapped instance — so an edit made anywhere else in the app
shows up here.

**It is `useLazy` with the call written for you.** The params are typed from the model's `keys` and
handed to its `get`, so there is nothing to spell out:

```tsx
useLazy(({ id, orgId }, o) => StudyModel.get({ id, orgId }, o), { params: { id, orgId } });
useModel(StudyModel, { id, orgId }); // the same lazy
```

They are compared structurally (so rebuilding the object every render costs nothing), and key order is
not a change.

A model with **no key params** (`keys: []` or `keys: false`) takes no params argument at all — the
slot isn't there to fill:

```tsx
const settings = useModel(SettingsModel);
const settings = useModel(SettingsModel, { keepOnUnobserved: true }); // options move up
```

**A param change discards**, so the value starts empty and loads again — which is what you want for
a record: showing the study you navigated away from while the next one loads would be a lie. That is
the difference from `useCollection`'s `params`, and it is the difference between the two questions
being asked:

|                                | means                   | on change                              |
| ------------------------------ | ----------------------- | -------------------------------------- |
| `useModel(Model, params)`      | _which_ record this is  | value empties and reloads              |
| `useCollection(…, { params })` | filters over _one_ list | refetches in place, rows stay readable |

A study id changing makes it a different record. A search term changing does not make it a different
list. Both are defaults: `useModel` takes
[`discardOnChange: false`](../lazy/README.md#what-a-change-does--discardonchange), as `useLazy` does,
for params that refine one record rather than pick another.

**Pair it with `cache`.** With [`cache`](#caching-a-record) on the model, navigating back to a record
you have already seen resolves from the identity map and paints without a request.

#### When you'd still reach for `useLazy`

`useModel` covers a record fetched through the model's `get`, which is the case an app hits over and
over. For anything else — a count, a summary, an endpoint that isn't a model at all — reach past it
to [`useLazy`](../lazy/README.md#uselazy--uselazyarray), which knows nothing about models and takes
the same `params`:

```tsx
const stats = useLazy(({ studyId }, o) => api.getStudyStats({ studyId }, o), {
  params: { studyId },
});
```

The other case is a `get` this hook can't call. It calls `get(params, fetchOptions)` and nothing
else, so one options bag has to satisfy everything after the params — a fetcher with an argument in
between is unreachable from here, and says so at the hook rather than receiving the bag in the
wrong slot:

```ts
const Study = makeModel(StudySchema, {
  keys: ["id"],
  get: api.getStudy, // (params, expand: string, options?: RequestInit) => Promise<Study>
});

useModel(Study, { id }); // ✗ UseLazyInstead_GetTakesMoreThanParamsAndFetchOptions
```

Your client's own options type is fine here — `RequestInit`, `{ signal?: AbortSignal }`, anything a
bag can stand in for. What it can't be is an argument the bag isn't: marking `expand` optional
doesn't help either, because arguments are passed by position, so the bag would arrive as the
`expand` and the request would get no signal. Write the call yourself instead, passing everything
it reads as params — including `expand`, which `useModel` would never have known about:

```tsx
const study = useLazy(({ id, expand }, o) => Study.get({ id }, expand, o), {
  params: { id, expand },
});
```

Every other use of the model is unaffected — `Study.get({ id }, expand)` from a route loader, store
methods, identity, events. It is only this hook that has a fixed call shape, for the same reason
`lazy`, `collection` and `collectionMap` do: something has to own the request.

### Where a list should live

| The parameters are…                                              | Put the list…                                                 |
| ---------------------------------------------------------------- | ------------------------------------------------------------- |
| fixed                                                            | on a shared store — `collections`, or a field                 |
| global observable state that filters the list                    | on a shared store, read in the fetch with `trackDependencies` |
| global observable state that picks the list (the current tenant) | on a shared store — `collectionMap`, keyed on it              |
| varying per caller, and spellable as a key                       | on a shared store — `collectionMap`                           |
| the component's own React state                                  | in the component — `useCollection`                            |

And for a value that is one record rather than a list, `useModel` in the component — see
[above](#a-single-record-in-a-component--usemodel).

Orthogonal to all of that: if the list is too large to arrive whole, reach for the **paged** form of
whichever row applies — `pagedCollection` on a store, `usePagedCollection` in a component. Nothing
else about where it lives changes.

`collection()` has no `params` option on purpose. A store always has somewhere observable to read
from — `this`, or module state — so reading it inside the fetch _is_ the feature. React state is the
one place that isn't true, which is why `params` is a hook-only option.

### Store methods and properties

| Name                                    | Description                                                             |
| --------------------------------------- | ----------------------------------------------------------------------- |
| _your collection names_                 | `LazyObservableArray<M>` — one per entry in `collections`, or per field |
| `collection(fetch, options?)`           | Build another list on this store                                        |
| `pagedCollection(fetch, options?)`      | Build an accumulating list, fetched a page at a time                    |
| `collectionMap(keys?, fetch, options?)` | Build a family of lists, one per key                                    |
| `get(...args)`                          | Delegates to `Model.get`                                                |
| `create(...args)`                       | Delegates to `Model.create`; inserts into lists with `optimisticCreate` |
| `invalidateCollections(opts?)`          | Marks every collection stale, ignoring `invalidateOn`                   |
| `remove(model)`                         | Drops a model from every list on this store, without deleting anything  |
| `onModelEvent(type, model)`             | The mutation handler — override to extend it                            |

`get` and `create` exist only when the model declares them.

Extending `onModelEvent` is how anything else on the store joins in:

```ts
class SurveysWithCounts extends makeStore(SurveyModel) {
  all = this.collection(api.listSurveys);
  counts = lazy(api.surveyCounts);

  override onModelEvent(type: ModelEventType, model: SurveyInstance) {
    super.onModelEvent(type, model);
    if (type === "created") this.counts.invalidate();
  }
}
```

### What a store deliberately isn't

- **Ordering a paged list.** A comparator only ever sees the page in front of it, so `sort` is not
  among a [paged collection](#accumulating-lists--pagedcollection)'s options and a store-level
  `sort` is not inherited by one. The order is the server's, for the same reason the filtering is.
- **Jumping to a page.** Collections accumulate; they don't window. Discrete page-number
  pagination is `collectionMap` keyed on the page number, which fetches each page as its own list.

### Full example

```ts
import { makeModel, makeStore } from "@jayalfredprufrock/mobx-toolbox/model";
import * as T from "typebox";

const UserSchema = T.Object({
  id: T.Number(),
  name: T.String(),
  email: T.String(),
});

const UserModel = makeModel(UserSchema, {
  keys: ["id"],
  get: ({ id }) => api.get(`/users/${id}`),
  create: (body) => api.post("/users", body),
  update: ({ id }, body) => api.patch(`/users/${id}`, body),
  delete: ({ id }) => api.delete(`/users/${id}`),
});

export const userStore = createStore(UserModel, {
  sort: (a, b) => a.name.localeCompare(b.name),
  collections: {
    all: (options) => api.get("/users", options),
  },
});

// In a component (observer):
const users = userStore.all.value; // loads on first observation; undefined until it lands

// Imperatively:
const user = await userStore.get({ id: 42 });
await user.update({ name: "New Name" });
await user.delete(); // removed from every list over this model
```

---

## Key types

```ts
import type {
  ModelSchema, // a TObject, or a union of TObjects (see DiscriminatedUnion)
  ModelConfig, // config object passed to makeModel
  ModelConstructor, // the class returned by makeModel
  UnionModelConstructor, // the class makeModel returns for a discriminated union
  ModelVariant, // one variant of a union model: ModelVariant<typeof Payment, "card">
  ModelListener, // what a store exposes to hear about mutations
  ModelEventType, // "created" | "updated" | "deleted"
  ModelIdentity, // the identity-map statics — only on a model that declared identity
  ModelEvents, // the mutation fan-out statics, on every model class
  KeySpec, // what `keys` accepts: the field tuple, or false
  StoreConfig, // config object passed to makeStore
  CreateStoreConfig, // StoreConfig plus the `collections` createStore requires
  CollectionSpec, // a collections entry: a fetch, or a fetch plus that list's options
  CollectionOptions, // options for collection() — lazy options, invalidateOn, sort, optimisticCreate
  PagedCollectionOptions, // options for pagedCollection() — lazyPages options, minus `sort`
  PagedCollectionSpec, // a pagedCollections entry: a page fetch, or one plus that list's options
  UsePagedCollectionOptions, // PagedCollectionOptions plus the params the hook feeds the fetch
  CollectionMap, // what collectionMap returns: call it with a key, plus forget/clear
  CollectionMapOptions, // CollectionOptions plus keyOf, for a free-form collectionMap key
  UseCollectionOptions, // CollectionOptions plus the params useCollection feeds the fetch
  UseModelOptions, // LazyObservableOptions plus discardOnChange, for a keyed model
  Comparator, // (a: M, b: M) => number, what `sort` takes
  AnyModelClass, // a model class accepted as makeStore's first argument
  StoreConstructor, // the class returned by makeStore
  LazyObservableArray, // the type of each collection
  LazyObservablePages, // the type of each paged collection
  AnnotationMapEntry, // re-export from mobx: what one entry of `annotations` may be
  FieldAnnotations, // the shape of the `annotations` config option, keyed by schema field
} from "@jayalfredprufrock/mobx-toolbox/model";
```

---

## Agent notes

**`buildParams` returns `undefined` for `keys: []` and `keys: false`.** All internal method implementations branch on `params === undefined` to decide whether to prepend the params argument. If you override `buildParams()` and return `undefined`, the methods behave as if no keys were configured.

**A model holds no reference to a store.** Mutations travel by event to listeners registered on the model _class_, held in a `WeakRef` set. So there is no ownership, no ordering to get wrong, and every store over the resource is notified — not just whichever one loaded the record first.

**Loads never emit events; only mutations do.** `create`, `update`, `delete`, and custom `actions` notify. `reload`, `get`, and list loads do not — which is why no suppression is needed when a 50k-row list refreshes.

**Models are built by the store from the class you pass it** — `Model.instantiate(data)`, or `new Model(data)` when the model declared `keys: false` and so has no identity to map through. To get a subclass in a list, pass the subclass: `createStore(Admin, …)`.

**`makeStore` requires a model class.** The schema form is gone: `makeModel(schema)` is the one extra line, and having a single source for the schema, keys, identity, and endpoints is what keeps the store's type surface from being inference-derived.

**A store's collections are whatever you named them.** `createStore` requires `collections` and puts each one on the instance under its own name; `makeStore` takes none, and a subclass declares each as a field built with `this.collection(...)`. Both go through the same code path, so a store never mixes the two.

**A keyed collection is registered exactly like any other, which `optimisticCreate` does not know about.** With `optimisticCreate` on, a created record is spliced into every list that opted in — including the lists of _other_ keys, which it does not belong to. It is `false` by default, so this is opt-in breakage rather than a trap, but leave it off on a store that uses `collectionMap`, or restrict it to the collections a new record certainly joins.

**`serializeKey` is shared by the identity map and by keyed collections, deliberately.** One value passes through as it stands, so a numeric id stays a number; several join on `\u0000`, which no real id contains. That is what lets a record and the params that select its list spell the same key.

**`collectionMap`'s declared-fields form rebuilds the params from the declared fields.** The fetch closure captures those, not the object the first caller happened to pass — so selecting a list with a whole model is the same call as selecting it with the fields alone, and no stray field leaks into a list every later caller shares.

**`useCollection` builds one store per component, and one store _class_ per model.** `makeStore` builds a class, so the class is cached in a `WeakMap` keyed by the model and every component instantiates it. Nothing needs disposing: the model holds its listeners weakly, so an unmounted component's store is garbage.

**`useCollection` reads `model` and the fetch once.** Both are captured on the first render, as `useState`'s initial value is. `params` is the reactive channel — everything else about the collection is fixed for the component's lifetime.

**`create` inserts nothing unless a list set `optimisticCreate`.** It always marks lists stale via the `created` event, so the server decides position and membership. Where a list does opt in, the row is placed by that list's `sort` if it has one and prepended otherwise, and a record the list already holds is never inserted twice.

**`remove(model)` drops the model from every list on the store but keeps its identity.** Removing from a list is not the same as the record ceasing to exist, so a later payload for that key still updates the same instance. `model.delete()` forgets identity, because there the record really is gone.

**A subclass may call `makeObservable(this, annotations)` but not pass an options object.** The generated base constructor already made the instance observable, and mobx rejects a second options argument with "Options can't be provided for already observable objects."

**`updateData` is local-only by design, and its three omissions are load-bearing.** No `updated` event (a store would refetch and discard the edit), no load-stamp refresh (`cache` would treat an edited record as freshly loaded), and no patching identity keys (the identity map is keyed on them and `updateData` does not re-register). It is sugar for a hand-written `runInAction`, not a quieter `update()`.

**A paged collection registers exactly like any other, and that is what makes the event handling free.** `LazyObservablePages` _is_ a `LazyObservableArray`, so `remove`, `invalidateCollections` and `onModelEvent` reach it through the same `_collections` entry with no branching. The only field that differs is `sort`, which is forced to `undefined`: a comparator can only see one page, so a store-level sort must not reach it — which also means `optimisticCreate` prepends rather than placing.

**`pagedCollection` spreads the envelope rather than rebuilding it.** `lazyPages` treats the _presence_ of a `cursor` key as authoritative for `hasMore`, so `{ ...page, items: mapped }` is load-bearing: rebuilding the object from named fields would drop a `cursor: null` and turn the last page into "a short page", which is a different rule.

**Both collection hooks separate their overloads with `params?: never`.** Without it, options carrying `params` _and_ any other key resolved to neither overload — the no-params one is rejected only by an excess-property check, which TypeScript stops applying once another key matches, so the fetch's parameters lost their contextual type and read as implicit `any`. Nothing at runtime noticed. `collection-hooks.test-d.ts` pins it by leaving every fetch parameter un-annotated.

**`invalidateOn` is about lists, not records.** A mutated record needs no event to re-render, because the instance is identity-mapped and shared — the event exists for what a per-record change cannot express: membership, ordering, pagination. That is why `setData` and `updateData` stay silent while `update`/`create`/`delete` emit: the event belongs to the layer that talked to the server, not the layer that mutated the record. Loads never emit.

**Narrowing-dependent return types are inferred from `this`, not indexed off it.** `toJSON` resolves its variant with `Self extends Record<D, infer V>` rather than `Self[D]`, because the interface constrains `D` against `Resource<S>` only — TypeScript rejects it as a key of `this`. Same reason `updateData` picks its patch fields via `Extract<FieldName<S>, keyof Self>`.

**`updateData`'s union patch type is derived from `this`, not from the schema.** That is what makes narrowing flow into it: un-narrowed, `keyof this` exposes only the shared fields, and `is`/`as` widen `this` to a variant so its fields become patchable.

**`updateData` re-checks only the identity keys and the discriminator at runtime, not every field.** Excess-property checking does not reach a widened patch object, so something has to hold underneath — but only where the failure survives. An unknown field is ignored by `toJSON` and a foreign variant's field is dropped by its variant lookup, so guarding those would cost a lookup per key to prevent a no-op. A patched identity key desyncs the identity map from `buildParams`, and a patched discriminator serializes a payload invalid against the schema. Those two are guarded, and the check runs over the whole patch before any assignment, because a mobx action batches notifications but does not roll back.

**A subclass can annotate only the members it adds, never a schema field.** Mobx forbids re-annotating, so `makeObservable(this, { tags: observable })` for a field the base already annotated throws "Cannot apply 'observable'". Changing a schema field's annotation is what the `annotations` config option is for. The reverse also holds: `annotations` reaches only schema fields, because it is applied by the base constructor — which runs before any subclass field initializer exists.

**Request bodies are typed by what you supply.** `create` and `update` leave the body unconstrained so any shape attaches; the type callers see comes from the function you attach or annotate. A `Partial<Resource>` default was tried and reverted — TypeScript's weak-type rule rejects any body sharing no field names with the resource, and a rejected slot makes the whole config fall back to its constraint, silently removing every generated method.

# @mobx-toolbox/form

MobX-powered form state management for React. Built on TypeBox for schema-driven validation and value coercion.

## Setup

```tsx
import { useForm, MobxForm } from "@jayalfredprufrock/mobx-toolbox/form";
import * as T from "typebox";

const LoginSchema = T.Object({
  email: T.String({ format: "email" }),
  password: T.String({ format: "password", minLength: 8 }),
});

function LoginForm() {
  const form = useForm(LoginSchema, {
    handleSubmit: async (data) => {
      await api.login(data);
    },
  });

  return (
    <MobxForm store={form}>
      <input {...form.fields.email.props()} type="email" placeholder="Email" />
      <input {...form.fields.password.props()} type="password" placeholder="Password" />
      {form.fields.email.touched && <span>{form.fields.email.errorMessage}</span>}
      <button type="submit" disabled={form.submitting}>
        Login
      </button>
    </MobxForm>
  );
}
```

`useForm` creates a `FormModel` once and persists it across renders. `MobxForm` renders a `<form>` element with the `onSubmit` handler pre-wired.

### Focus on invalid submit

When a submit fails with a field in error, `MobxForm` moves focus to the first element inside it, in
document order, marked `aria-invalid="true"`. That covers failed validation and a `handleSubmit` that
calls `field.setError(...)` and then throws (see Setting errors by hand). A throw with no field
error leaves focus alone.

It relies on your inputs setting `aria-invalid` when invalid. Chakra's `Field.Root invalid` does this.
An input that doesn't set it is simply never focused. A match that won't take focus, like a hidden
native `<select>` behind a custom control, is skipped in favor of the next one. Calling `form.props()`
on a plain `<form>` doesn't do this. Watch `form.invalidSubmits` to do your own.

## `FormModel`

```ts
const form = new FormModel(schema, {
  handleSubmit: async (data) => {
    /* ... */
  },
  handleError: (error, form) => {
    /* optional — see Handling submit errors */
  },
  initialValues: { email: "user@example.com" },
  rules: {
    /* optional — see Rules */
  },
});
```

### Properties

| Property         | Type            | Description                                                 |
| ---------------- | --------------- | ----------------------------------------------------------- |
| `fields`         | `FormFields<T>` | Map of field name → `FormFieldModel`                        |
| `valid`          | `boolean`       | `true` when all fields pass validation                      |
| `submitting`     | `boolean`       | `true` while `handleSubmit` is in-flight                    |
| `submitted`      | `boolean`       | `true` after the first successful submit                    |
| `submitError`    | `unknown`       | Last error thrown by `handleSubmit` (narrow before reading) |
| `invalidSubmits` | `number`        | Count of submits that ended with a field in error           |

### Methods

```ts
form.validate(); // touch all fields and return valid boolean
form.reset(); // restore initial values, clear errors and touched state

form.dirty; // any field differs from its initial value — observable, so it can drive a navigation blocker
form.setInitialValues(data); // replace the baseline (e.g. once fetched data arrives) and reset to it
form.toJSON(); // { fieldName: value, ... } — what handleSubmit receives
form.props(); // { onSubmit } — spread onto a <form> element
form.setSubmitError(e); // set or clear (pass undefined) the submit error
```

### Submit lifecycle

`form.props().onSubmit`:

1. Ignores the event entirely if a submit is already in flight
2. Clears `submitError` and `submitted`
3. Calls `form.validate()` — if invalid, increments `invalidSubmits` and stops here
4. Sets `submitting = true`
5. Calls `handleSubmit(form.toJSON())`
6. On success: sets `submitted = true`
7. On error: stores the error in `submitError`, increments `invalidSubmits` if a field has an error set, then calls `handleError` if given, otherwise `console.error`s it
8. Finally: sets `submitting = false`

### Handling submit errors

`handleSubmit` rejecting is the normal way to report failure. The form stores the error and then hands
it to `handleError`:

```ts
const form = useForm(UserSchema, {
  handleSubmit: async (data) => {
    const res = await api.save(data);
    if (res.error) throw res.error;
  },
  handleError: (error, form) => {
    if ((error as ApiError).code === "NAME_TAKEN") {
      // put it where the user is looking, and don't also show a form-level banner
      form.fields.name.setError("That name is taken.");
      form.setSubmitError(undefined);
      return;
    }
    toast.error("Something went wrong. Please try again.");
    reportToSentry(error);
  },
});
```

Two things to know:

**Suppressing `submitError`.** It is stored _before_ `handleError` runs, so clearing it with
`form.setSubmitError(undefined)` inside the handler is how you take over presentation completely —
useful when the message belongs on a field, or when you only want a toast. Per-error, so you can
suppress the banner for expected failures and keep it for unexpected ones.

**Providing `handleError` replaces the default log.** With no handler the form `console.error`s, because
its own `catch` has already consumed the rejection — without that, a network failure or a plain bug in
`handleSubmit` produces no console output, no unhandled rejection, and no visible change beyond the
spinner stopping. If you take the hook, reporting unexpected failures becomes your job.

## `FormFieldModel`

Each field in `form.fields` is a `FormFieldModel` with its own reactive state.

### Properties

| Property       | Type                     | Description                                                         |
| -------------- | ------------------------ | ------------------------------------------------------------------- | ----------------------------------------------- |
| `name`         | `string`                 | Field key from the schema                                           |
| `value`        | `Static<T> \| undefined` | Current value (TypeBox-coerced)                                     |
| `initialValue` | `Static<T> \| undefined` | Baseline for `dirty` and `reset`; moved by each successful submit   |
| `touched`      | `boolean`                | Set to `true` on blur or explicit `setTouched(true)`                |
| `submitValue`  | `Static<T> \| undefined` | `value` as submitted: trimmed, empty optional values `undefined`    |
| `dirty`        | `boolean`                | `value` deeply differs from `initialValue` (undoing an edit cleans) |
| `valid`        | `boolean`                | Passes the schema check and its rule, with no manual error          |
| `ruleError`    | `string \| undefined`    | The field's rule message, ignoring `touched` (see Rules)            |
| `clearable`    | `boolean`                | Optional and `x-clearable`: an empty value is submitted as `null`   |
| `error`        | `string                  | undefined`                                                          | Manually-set error (see below); blocks validity |
| `errorMessage` | `string`                 | `error` when set, else the schema message when `touched && !valid`  |

### Methods

```ts
field.setValue(value?)   // update value (runs through TypeBox Value.Convert)
field.setTouched(bool)   // manually mark as touched/untouched
field.setError(msg?)     // set or clear a manual error
field.reset()            // restore initialValue, clear touched
field.setInitialValue(v) // replace the baseline and reset to it
field.props()            // { name, value, onChange, onBlur } — spread onto any input
field.toJSON()           // submitValue as plain data; null when empty and clearable
```

### Value coercion

TypeBox's `Value.Convert` runs on every `setValue` call. This means `"42"` converts to `42` for `T.Number()` schemas, `"true"` converts to `true` for `T.Boolean()`, etc. Undefined coerces to `""` for string fields.

### Empty values and `null`

An optional field that is empty — `undefined`, or a string that trims to `""` — is submitted as `undefined`, not `""`. `value` still holds what was typed, so the input is unaffected. An emptied control on a non-string field (`""` from a number input) is `undefined` too, rather than being converted to `0`: optional, it isn't submitted; required, it fails with "This field is required.". A required string still holds and submits `""`, and fails `minLength: 1` with the same message. An empty array is a value, not empty: a multi-select with nothing chosen submits `[]`.

`null` is never converted. It stays `null` when the field's schema accepts it (`T.Union([T.String(), T.Null()])`, `T.Unknown()`) and becomes `undefined` otherwise, so a record loaded with nulls seeds a blank form rather than the string `"null"`.

### Clearable fields

Leaving an optional field out of a PATCH keeps the stored value, so emptying it can't clear it. Mark the field clearable and an empty value goes out as `null` instead, which the server takes as "remove":

```ts
const Profile = T.Object({
  name: T.String(),
  nickname: Clearable(T.String()), // handshake: T.Optional(...) carrying "x-clearable": true
});

form.fields.nickname.setValue("");
form.toJSON(); // { name: "Ada", nickname: null }
```

The form recognises the `x-clearable: true` keyword on an optional schema, so any builder that writes it works (`IsClearable(schema)` tests for it). `T.Required(...)` keeps the keyword but drops the optionality, which switches it off. The `null` exists only in `toJSON()` and `handleSubmit`: the field holds `undefined`, so validity, `dirty` and `reset` behave as for any optional field, and a successful submit rebases the `null` back to `undefined`, leaving the form clean. Fields not marked clearable keep sending `undefined`, which a JSON body omits.

`handleSubmit`'s `data` and `toJSON()` are typed `T | null` for a clearable field when its schema type carries the brand (`TClearable`, `{ "x-clearable": true }`). TypeBox drops schema options from types, so an unbranded keyword submits `null` at runtime without the type saying so.

### Edge whitespace

String values are trimmed of leading and trailing whitespace, but only when read as data. `value` (and so the input) keeps exactly what was typed, so the space in "John Smith" isn't eaten as it's typed. `submitValue` is the trimmed version, and validity, error messages, `dirty` and `toJSON` all read it. **What is validated is what is submitted**, so there's no need to trim in `handleSubmit`. `"   "` counts as blank: it fails `minLength: 1` with "This field is required.", and an edit that only adds edge whitespace isn't dirty. Only top-level string fields are trimmed; strings inside array or object fields are left alone.

There is no per-field opt-out, with one exception: fields with `format: "password"` are never trimmed, because silently changing a password would lock the user out. The field reads the `format` keyword straight off its schema, so no format is registered with TypeBox. Give every password field this format: a plain `T.String()` password is trimmed like any other string.

### Formats

The library registers no string formats of its own. TypeBox validates its built-in formats (`email`, `uri`, `uuid`, `date-time`, …) and accepts any format nobody has registered, so `format: "phone"` validates nothing until you register a check. To add or override one, use TypeBox's registry, which applies to all TypeBox validation in the app:

```ts
import * as Format from "typebox/format";

Format.Set("phone", (value) => /^\+?[\d\s()-]{7,}$/.test(value));
```

### Error messages

| Condition                                            | Message                           |
| ---------------------------------------------------- | --------------------------------- |
| `error` is set (via `setError`)                      | That message, even if untouched   |
| `!touched`                                           | `""` (no message shown)           |
| Required field is blank (`""`) or `undefined`        | `"This field is required."`       |
| Schema passes but the field's rule fails             | The rule's message                |
| Schema has `errorMessage: string`                    | That string                       |
| Schema has `errorMessage: (value, schema) => string` | Result of the function            |
| String with `format` constraint                      | `"Please enter a valid {format}"` |
| Anything else                                        | TypeBox's default error message   |

To require a non-empty string, use `T.String({ minLength: 1 })`. Plain `T.String()` accepts `""` as valid.

### Rules

Some rules need more than one field — "the hourly rate is required when pay is `STUDY_RATE`". Give
the field a rule in `rules`. It returns a message to fail, `undefined` to pass:

```ts
const form = useForm(StudySchema, {
  rules: {
    hourlyRate: (value, form) =>
      form.fields.pay.submitValue === "STUDY_RATE" && value === undefined
        ? "Say what the rate is."
        : undefined,
  },
  handleSubmit,
});
```

`value` is the field's `submitValue`, typed; `form` is the typed form. A rule is derived like
`valid`, not stored, so there's nothing to clear:

- **It feeds `field.valid`, and so `form.valid`.** Picking `STUDY_RATE` makes the form invalid at
  once, so `disabled={!form.valid}` on a submit button covers the rule too.
- **Its message waits for `touched`,** like a schema error: it shows after the field is blurred or a
  submit is attempted, never the moment the user picks `STUDY_RATE`. A rule never touches a field.
  The gate is the field's own `touched`, so if the rate was blurred earlier, switching `pay` shows
  the message straight away. `field.ruleError` is the message without the gate.
- **It runs only once the schema passes,** so `value` is always schema-valid, and a schema error's
  message wins over the rule's. It does run on an empty optional field, which is what makes
  "optional unless" work. A manual `setError` wins over both.
- **It doesn't apply to a field the active union variant lacks.**

Read other fields through `form.fields.x.submitValue`: the rule then re-runs only when those fields
change. `form.toJSON()` works, but re-runs every rule that calls it on every edit to any field.

A rule doesn't narrow types: `handleSubmit` still receives `hourlyRate: number | undefined`. Use a
[discriminated union](#discriminated-unions) instead when a whole group of fields comes and goes
with a choice, or when the handler should receive the narrowed type. A rule is for one field that
is conditionally required or constrained.

### Setting errors by hand

Not every rule fits a schema, or runs in the browser. `field.setError(message)` marks a field invalid with a message of your
own — for a server response, a cross-field rule, or a companion model that isn't finished working:

```ts
const uploader = useUploader({ requestUpload });

const form = useForm(DocumentSchema, {
  handleSubmit: async (data) => {
    // uploader.invalid is true while anything is pending, uploading or failed
    if (uploader.invalid) {
      form.fields.document.setError("Wait for the upload to finish.");
      throw new Error("not ready");
    }

    const res = await api.save(data);
    if (res.error === "NAME_TAKEN") {
      form.fields.name.setError("That name is taken.");
      throw new Error(res.error);
    }
  },
});
```

Manual errors display immediately, without the field being `touched` — a file or picker field may never
be touched, and you set the message deliberately. They take precedence over the schema's message, and
they make the field (and the form) invalid.

They clear on their own at the three moments where they stop describing reality:

| Cleared by                         | Why                                                                                                                                             |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `field.setValue(...)`              | The message described the previous value                                                                                                        |
| `form.validate()`, so every submit | Each attempt is judged fresh — otherwise an unedited field keeps the form invalid and the next submit silently does nothing instead of retrying |
| `field.reset()` / `form.reset()`   | Obvious                                                                                                                                         |

**You have to throw.** `handleSubmit` resolving is what sets `submitted = true`, so setting an error and
returning normally reports success. Throwing routes into `submitError` as usual — which is why the
examples above throw something cheap after setting the field error. If you don't want a form-level
banner alongside the field message, check `submitError` before rendering one, or clear it with
`form.setSubmitError(undefined)`.

## Dirty state

`field.dirty` and `form.dirty` compare current values with each field's `initialValue`. The comparison is by value, so typing and then undoing an edit makes the field clean again.

**A successful submit rebases.** The submitted values become the new baseline, so the form is clean once the save finishes, and a dirty-form navigation blocker doesn't block the redirect after a save. Edits made while the submit was in flight stay dirty. `reset()` restores the **saved** values from then on. A "save another" create form that should go blank afterwards calls `form.setInitialValues({})`.

For a union form, only the active variant's fields count. If you switch variants, edit a field, and switch back, the form is clean again.

## Discriminated unions

`FormModel` accepts a union of objects as its root schema, not just a single `T.Object`, built with `DiscriminatedUnion(propertyName, variants)` (from `/util`) so the schema records which field selects the variant. A plain `T.Union` is refused. The fields of every variant are merged into one field map, and any field shared across variants (most importantly the discriminator) is unioned — so the discriminator field validates against, and a `<select>` can offer, every variant's literal.

For a union, `form.fields` exposes only the **shared** fields (those present in every variant, including the discriminator); variant-specific fields are reached through `<FormWhen>` (typed, narrowed) or `form.rawFields` (the lower-level escape hatch holding every field across all variants). Both views point at the same underlying field instances — prefer `<FormWhen>`; reach for `rawFields` only for imperative/non-React access.

The discriminator field's value picks the **active variant** (`form.activeVariant`), and each field is judged against that variant's own schema for it — so a field required by one variant and optional in another is required exactly when its variant is selected, and its error message says so. A field the active variant doesn't have is never invalid, even with a stale manual error on it. `form.toJSON()` emits only the active variant's fields, so values left over from a previously-selected variant are dropped. `form.valid` also checks the assembled object against the whole union, which keeps the form invalid until a variant is selected; together these guarantee `handleSubmit` receives a valid `Static<T>`.

```ts
const PaymentSchema = DiscriminatedUnion("method", [
  T.Object({
    method: T.Literal("card"),
    holder: T.String({ minLength: 1 }),
    cardNumber: T.String({ minLength: 4 }),
  }),
  T.Object({
    method: T.Literal("bank"),
    holder: T.String({ minLength: 1 }),
    routing: T.String({ minLength: 4 }),
  }),
]);

const form = useForm(PaymentSchema, {
  handleSubmit: async (data) => {
    /* data is the narrowed union */
  },
});
```

Variants can be grouped and the groups composed to any depth — `DiscriminatedUnion("method", [Electronic, Manual])`,
where each of those is a plain `T.Union`; the builder flattens them into one flat `anyOf`. A union of unions is treated as the one flat union of leaf
variants that `T.Static` already reads it as, so field merging, `fields`/`rawFields`, `<FormWhen>`
narrowing and `toJSON` all behave identically. The discriminator has to be a `T.Literal` in every
leaf variant, not just in every top-level member.

### `<FormWhen>`

Render variant-specific fields without manual conditionals or casts. `FormWhen` renders its children only while the form's discriminator field holds `value`, passing the **fields narrowed to that variant** (`fields.cardNumber` exists in the `card` block; `fields.routing` does not). The form itself is already in scope, so the render prop only hands you the fields. Stack one per variant:

```tsx
<MobxForm form={form}>
  {/* shared + discriminator fields render normally */}
  <input {...form.fields.holder.props()} />
  <select {...form.fields.method.props()}>
    <option value="card">Card</option>
    <option value="bank">Bank</option>
  </select>

  <FormWhen form={form} value="card">
    {(fields) => <input {...fields.cardNumber.props()} />}
  </FormWhen>

  <FormWhen form={form} value="bank">
    {(fields) => <input {...fields.routing.props()} />}
  </FormWhen>
</MobxForm>
```

The discriminator comes from the schema, so only `value` is given, and it is constrained to the discriminator's literals — typos are compile errors. The form must be passed as a prop (not read from context) so the union type is preserved for narrowing.

## React helpers

```tsx
import { useForm, MobxForm, useFormContext } from "@jayalfredprufrock/mobx-toolbox/form";

// useForm — create (once) and persist a FormModel
const form = useForm(schema, config);

// MobxForm — renders <form onSubmit={...}> with FormProvider
<MobxForm store={form}>...</MobxForm>;

// useFormContext — access current form inside children of MobxForm
const form = useFormContext();
// pass the schema type for a typed form (unchecked, like any typed context read)
const settings = useFormContext<typeof SettingsSchema>();
```

## Key types

```ts
import type {
  FormConfig, // { handleSubmit, handleError?, initialValues?, rules? }
  FormRules, // { [fieldName]?: (value, form) => string | undefined }
  FormFields, // { [fieldName]: FormFieldModel }
} from "@jayalfredprufrock/mobx-toolbox/form";
```

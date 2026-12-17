/**
 * Type-level tests for `useFormContext<S>()`. This file passing `vp check` *is* the test.
 */
import * as T from "typebox";
import { useFormContext, useFormContextIfAvailable } from "./form.context";
import type { FormModel } from "./form.model";
import { DiscriminatedUnion } from "../util/union-schema";

type Equal<A, B> =
  (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;
const assertTrue = <_ extends true>(): void => {};

const Settings = T.Object({ name: T.String(), public: T.Boolean() });
const Payment = DiscriminatedUnion("method", [
  T.Object({ method: T.Literal("card"), cardNumber: T.String() }),
  T.Object({ method: T.Literal("wire"), swift: T.String() }),
]);

// without a type argument it is the plain FormModel it always was
const plain = useFormContext();
assertTrue<Equal<typeof plain, FormModel>>();

// with one, the form is typed by that schema — no cast
const settings = useFormContext<typeof Settings>();
assertTrue<Equal<typeof settings, FormModel<typeof Settings>>>();
settings.fields.name.value satisfies string | undefined;
// @ts-expect-error — not a field of this schema
void settings.fields.nmae;

// a discriminated union works too
const payment = useFormContext<typeof Payment>();
assertTrue<Equal<typeof payment, FormModel<typeof Payment>>>();

const maybe = useFormContextIfAvailable<typeof Settings>();
assertTrue<Equal<typeof maybe, FormModel<typeof Settings> | undefined>>();

// @ts-expect-error — not a form schema
useFormContext<T.TString>();

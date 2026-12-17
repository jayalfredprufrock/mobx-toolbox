import { createContext, useContext } from "react";
import type { FormModel } from "./form.model";
import type { FormSchema } from "./form.types";
import type { TObject } from "typebox";

export const formContext = createContext<FormModel | undefined>(undefined);

/**
 * The nearest `FormModel` — from `<MobxForm>` or a `<FormProvider>` of your own.
 *
 * Pass the schema type to get a typed form back: `useFormContext<typeof Settings>().values`.
 * Nothing checks it — context can't carry a type — so it is the same trust as any typed context
 * read. Without one it is a plain `FormModel`, as before.
 */
export const useFormContext = <S extends FormSchema = TObject>(): FormModel<S> => {
  const context = useContext(formContext);
  if (!context) {
    throw new Error(
      "Form context not available. Make sure you are within the <Form> component or providing the form context manually.",
    );
  }
  return context as unknown as FormModel<S>;
};

export const FormProvider = formContext.Provider;

/** {@link useFormContext}, or `undefined` outside a form. */
export const useFormContextIfAvailable = <S extends FormSchema = TObject>():
  | FormModel<S>
  | undefined => useContext(formContext) as unknown as FormModel<S> | undefined;

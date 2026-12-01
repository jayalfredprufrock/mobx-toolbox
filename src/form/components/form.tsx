import { forwardRef, useCallback, useEffect, useRef } from "react";
import { observer } from "mobx-react-lite";
import { FormProvider } from "../form.context";
import type { FormModel } from "../form.model";

export interface MobxFormProps extends Omit<
  React.HTMLProps<HTMLFormElement>,
  "form" | "action" | "method"
> {
  form: FormModel<any, any>;
}

export const MobxForm = observer(
  forwardRef<HTMLFormElement, MobxFormProps>(function MobxForm(
    { form, children, ...formProps },
    ref,
  ) {
    const formEl = useRef<HTMLFormElement | null>(null);
    const setRef = useCallback(
      (el: HTMLFormElement | null) => {
        formEl.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      },
      [ref],
    );

    // Read in render so the effect runs after the commit that shows the errors, by which point the
    // inputs carry `aria-invalid`.
    // Compared with the count at mount, so remounting a form that already failed doesn't steal focus.
    const invalidSubmits = form.invalidSubmits;
    const seen = useRef(invalidSubmits);
    useEffect(() => {
      if (invalidSubmits === seen.current) return;
      seen.current = invalidSubmits;
      if (formEl.current) focusFirstInvalid(formEl.current);
    }, [invalidSubmits]);

    return (
      // Through `unknown`: relating `FormModel<any>` to the context's `FormModel` makes TS measure the
      // class's variance through TypeBox's `Static`, which is expensive.
      <FormProvider value={form as unknown as FormModel}>
        <form noValidate {...formProps} ref={setRef} {...form.props()}>
          {children}
        </form>
      </FormProvider>
    );
  }),
);

/**
 * Focus the first element, in document order, marked `aria-invalid="true"` that will take focus. A
 * match that doesn't (a hidden native `<select>` behind a custom control, say) is skipped.
 */
function focusFirstInvalid(root: HTMLElement): void {
  for (const el of root.querySelectorAll<HTMLElement>('[aria-invalid="true"]')) {
    el.focus();
    if (document.activeElement === el) return;
  }
}

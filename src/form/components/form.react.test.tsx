// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { observer } from "mobx-react-lite";
import * as T from "typebox";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { FormModel } from "../form.model";
import type { FormFieldModel } from "../form-field.model";
import { MobxForm } from "./form";

const Schema = T.Object({
  name: T.String({ minLength: 1 }),
  email: T.String({ minLength: 1 }),
});

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const c of containers.splice(0)) c.remove();
});

// Stands in for a design-system input: `aria-invalid` follows the field's error.
const Input = observer(({ field }: { field: FormFieldModel<any> }) => (
  <input
    name={field.name}
    value={field.value ?? ""}
    onChange={(e) => field.setValue(e.target.value)}
    aria-invalid={field.errorMessage ? true : undefined}
  />
));

const render = async (form: FormModel<typeof Schema>, extra?: React.ReactNode) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  const root = createRoot(container);
  const ui = (
    <MobxForm form={form}>
      {extra}
      <Input field={form.fields.name} />
      <Input field={form.fields.email} />
      <button type="submit">Save</button>
    </MobxForm>
  );
  await act(async () => root.render(ui));
  const input = (name: string) => container.querySelector(`input[name="${name}"]`)!;
  const submit = () =>
    act(async () => {
      container.querySelector("form")!.requestSubmit();
    });
  return { container, root, ui, input, submit };
};

const makeForm = (handleSubmit = vi.fn().mockResolvedValue(undefined)) =>
  new FormModel(Schema, { handleSubmit, initialValues: { name: "", email: "" } });

describe("MobxForm focus on invalid submit", () => {
  test("focuses the first invalid input in document order", async () => {
    const form = makeForm();
    const view = await render(form);

    await view.submit();

    expect(document.activeElement).toBe(view.input("name"));
  });

  test("a second failed submit focuses again", async () => {
    const form = makeForm();
    const view = await render(form);
    await view.submit();
    (document.activeElement as HTMLElement).blur();

    await act(async () => form.fields.name.setValue("Ada"));
    await view.submit();

    expect(document.activeElement).toBe(view.input("email"));
  });

  test("skips a match that can't take focus", async () => {
    const form = makeForm();
    const view = await render(form, <select aria-invalid="true" disabled />);

    await view.submit();

    expect(document.activeElement).toBe(view.input("name"));
  });

  test("focuses a field error set by a handleSubmit that throws", async () => {
    const form = new FormModel(Schema, {
      initialValues: { name: "Ada", email: "taken@example.com" },
      handleSubmit: async () => {
        form.fields.email.setError("Already in use.");
        throw new Error("conflict");
      },
      handleError: () => {},
    });
    const view = await render(form);

    await view.submit();

    expect(document.activeElement).toBe(view.input("email"));
  });

  test("a thrown error with no field error doesn't move focus", async () => {
    const form = new FormModel(Schema, {
      initialValues: { name: "Ada", email: "ada@example.com" },
      handleSubmit: vi.fn().mockRejectedValue(new Error("network")),
      handleError: () => {},
    });
    const view = await render(form);

    await view.submit();

    expect(form.invalidSubmits).toBe(0);
    expect(document.activeElement).toBe(document.body);
  });

  test("remounting a form that already failed doesn't steal focus", async () => {
    const form = makeForm();
    const view = await render(form);
    await view.submit();
    (document.activeElement as HTMLElement).blur();

    await act(async () => view.root.unmount());
    const again = await render(form);

    expect(again.input("name")).not.toBe(document.activeElement);
  });
});

// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { Table } from "./components";
import { TableModel } from "./table.model";

// happy-dom has no layout: every element reports these scroll and client sizes.
const size = { scrollWidth: 600, clientWidth: 600, scrollHeight: 120, clientHeight: 120 };
const stubbed = Object.keys(size) as (keyof typeof size)[];

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  globalThis.requestAnimationFrame = (cb) => {
    cb(0);
    return 0;
  };
  for (const key of stubbed) {
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => size[key] });
  }
  Object.assign(size, { scrollWidth: 600, clientWidth: 600, scrollHeight: 120, clientHeight: 120 });
});

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const c of containers.splice(0)) c.remove();
  for (const key of stubbed)
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
});

const mount = async (el: React.ReactNode) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  containers.push(container);
  await act(async () => {
    createRoot(container).render(el);
  });
  return container.querySelector<HTMLElement>(".table-viewport")!;
};

const sized = () => {
  const table = new TableModel({ data: [{ id: 1, name: "alpha" }] });
  table.setWidth(600);
  table.setHeight(120);
  return table;
};

describe("overflow marks", () => {
  test("the root marks each way the scrolling box overflows, and follows the content", async () => {
    const table = sized();
    const root = await mount(
      <Table.Root table={table}>
        <Table.Scroll />
      </Table.Root>,
    );
    expect(table.overflowY).toBe(false);
    expect(root.hasAttribute("data-overflow-y")).toBe(false);

    size.scrollHeight = 400;
    size.scrollWidth = 900;
    await act(async () => table.appendRows([{ id: 2, name: "beta" }]));

    expect(table.overflowX).toBe(true);
    expect(table.overflowY).toBe(true);
    expect(root.hasAttribute("data-overflow-x")).toBe(true);
    expect(root.hasAttribute("data-overflow-y")).toBe(true);
  });

  test("the box resizing re-reads it too", async () => {
    const table = sized();
    const root = await mount(
      <Table.Root table={table}>
        <Table.Scroll />
      </Table.Root>,
    );
    size.clientHeight = 60;
    await act(async () => table.setHeight(60));
    expect(root.hasAttribute("data-overflow-y")).toBe(true);
  });
});

describe("Table.Root", () => {
  test("forwards div props and a ref, merging className and style", async () => {
    const table = sized();
    let ref: HTMLDivElement | null = null;
    const root = await mount(
      <Table.Root
        table={table}
        id="people"
        aria-label="People"
        data-dense=""
        className="mine"
        style={{ height: "auto" }}
        ref={(el) => {
          ref = el;
        }}
      >
        <Table.Scroll />
      </Table.Root>,
    );
    expect(root.id).toBe("people");
    expect(root.getAttribute("aria-label")).toBe("People");
    expect(root.hasAttribute("data-dense")).toBe(true);
    expect(root.className).toBe("table-viewport mine");
    expect(root.style.height).toBe("auto");
    expect(root.style.display).toBe("flex");
    expect(ref).toBe(root);
  });

  test("publishes the status bar's height while one is mounted", async () => {
    const table = sized();
    const Frame = ({ bar }: { bar: boolean }) => (
      <Table.Root table={table}>
        <Table.Scroll />
        {bar && <Table.StatusBar height={40}>Showing 1</Table.StatusBar>}
      </Table.Root>
    );
    const container = document.createElement("div");
    document.body.appendChild(container);
    containers.push(container);
    const reactRoot = createRoot(container);
    await act(async () => reactRoot.render(<Frame bar />));
    const root = container.querySelector<HTMLElement>(".table-viewport")!;
    expect(root.style.getPropertyValue("--table-status-bar-height")).toBe("40px");

    await act(async () => reactRoot.render(<Frame bar={false} />));
    expect(root.style.getPropertyValue("--table-status-bar-height")).toBe("0px");
  });
});

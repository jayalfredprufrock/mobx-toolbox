// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test } from "vite-plus/test";
import { Table } from "./components";
import { TableModel } from "./table.model";

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

test("renders a header above each group's first row, outside the data rows' indexes", async () => {
  const rows = [
    { id: 1, day: "b" },
    { id: 2, day: "a" },
    { id: 3, day: "b" },
  ];
  const table = new TableModel({
    data: rows,
    columns: ["id", "day"],
    rowHeight: 40,
    groupHeaderHeight: 24,
  });
  table.setWidth(600);
  table.setHeight(400);
  table.setGroupBy("day");

  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    createRoot(container).render(
      <Table.Root table={table}>
        <Table.Scroll>
          <Table.Body>
            {(row) => {
              const group = table.groupStartingAt(row);
              return (
                <>
                  {group && (
                    <Table.GroupHeader group={group} className="gh">
                      {String(group.key)} ({group.rows.length})
                    </Table.GroupHeader>
                  )}
                  <Table.Row row={row}>
                    {(column) => (
                      <Table.Cell column={column}>{String(column.getValue(row))}</Table.Cell>
                    )}
                  </Table.Row>
                </>
              );
            }}
          </Table.Body>
        </Table.Scroll>
      </Table.Root>,
    );
  });

  const rowEls = [...container.querySelectorAll('[role="row"]')];
  expect(
    rowEls.map((el) => [el.hasAttribute("data-group-header"), el.getAttribute("aria-rowindex")]),
  ).toEqual([
    [true, "2"],
    [false, "3"],
    [true, "4"],
    [false, "5"],
    [false, "6"],
  ]);
  const headers = container.querySelectorAll<HTMLElement>(".gh");
  expect([...headers].map((h) => h.textContent)).toEqual(["a (1)", "b (2)"]);
  expect(headers[0]!.getAttribute("aria-colspan")).toBe("2");
  expect((rowEls[0] as HTMLElement).style.height).toBe("24px");

  // ungrouping removes them
  await act(async () => table.setGroupBy());
  expect(container.querySelectorAll("[data-group-header]")).toHaveLength(0);
});

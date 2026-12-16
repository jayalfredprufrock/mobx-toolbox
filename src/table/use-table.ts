import { runInAction } from "mobx";
import { useEffect, useRef } from "react";
import { TableModel } from "./table.model";
import type { RowData, UseTableConfig } from "./table.types";

/**
 * Creates a `TableModel` that lives as long as the component.
 *
 * The config is read once, at construction — with four exceptions: `data`, `select`, `loading` and
 * `error` are kept in sync, because a route's params can change without remounting the page (same component
 * type at the same tree position), and a table that ignored the new data would keep rendering the
 * previous org's rows.
 *
 * How "changed" is decided depends on which shape of `config.data` you pass, and the difference
 * matters — see {@link TableConfig.data}. An **array** is re-applied when its identity changes, so
 * it must be referentially stable. A **getter** is tracked by MobX instead, and must read
 * observables. A **lazy** is re-pointed when you hand over a different one, which is what makes a
 * keyed collection work: `data={store.byOrg({ orgId })}` is a new lazy each time `orgId` changes.
 *
 * A lazy also knows whether a request is running and how the last one ended, so it needs no help
 * describing itself and `loading` / `error` are ignored. The other two shapes carry no such story,
 * which is what those props are for — pass what your fetching already knows and the table derives
 * `loading`, `error` and `isEmpty` from it just the same.
 *
 * `select` narrows a lazy's rows while leaving the lazy to describe the request — one org's list
 * shown as status tabs, say. It can be an inline arrow; see {@link TableConfig.select}.
 *
 * Everything else (`columns`, `getRowId`, `onStateChange`) is captured at construction; change them
 * through the model (`setColumns`/`addColumn`/`removeColumn`, `applyState`) rather than by
 * re-rendering. Per-column filters need none of that — they are instances the caller holds and
 * mutates directly, and the model reads through to them.
 */
export const useTable = <T extends RowData = RowData>(
  config?: UseTableConfig<T>,
): TableModel<T> => {
  const tableRef = useRef<TableModel<T> | undefined>(undefined);
  if (!tableRef.current) {
    tableRef.current = new TableModel(config);
  }
  const table = tableRef.current;

  // What the model has actually been given, so the first render doesn't re-apply what the
  // constructor already applied — and a StrictMode remount doesn't either.
  const data = config?.data;
  const appliedData = useRef(data);

  // `select` lands with `data`, in one action: a route change usually swaps both (a new org's lazy,
  // a new tab's filter), and applied apart the rows reaction would run once against a mismatched pair.
  // Set every render it changes, which for an inline arrow is every render — cheap, because the model
  // only takes a result that differs from the last one.
  const select = config?.select as ((rows: T[]) => T[]) | undefined;
  useEffect(() => {
    runInAction(() => {
      // `select` first when it goes away, `data` first when it arrives: either way the pair is never
      // checked half-swapped (a select against the array that replaced its lazy, say).
      if (!select) table.setSelect(undefined);
      if (data !== appliedData.current) {
        appliedData.current = data;
        table.setData(data ?? []);
      }
      if (select) table.setSelect(select);
    });
  }, [table, data, select]);

  // Mirrored rather than read once: these are ordinary React values that change between renders,
  // and the model is where every state derived from them is computed. Written in an effect so the
  // render itself stays side-effect free; the model lands them one commit later, which no indicator
  // is fast enough to show. A lazy answers for itself, so this is skipped entirely for one.
  const loading = config?.loading ?? false;
  const error = config?.error;
  useEffect(() => {
    if (table.lazy) return;
    table.setStatus(loading, error);
  }, [table, loading, error]);

  // The model's reactions must die with the component or they leak past unmount.
  // activate/dispose as an effect pair (not dispose alone) because StrictMode dev remounts run
  // cleanup against a model the surviving ref will hand out again.
  useEffect(() => {
    table.activate();
    return () => table.dispose();
  }, [table]);

  return table;
};

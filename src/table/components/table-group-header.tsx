import { observer } from "mobx-react-lite";
import type { FC, HTMLAttributes } from "react";
import { useScrollportGuard, useTableContext } from "../table.context";
import type { TableGroup } from "../table.types";

export interface TableGroupHeaderProps extends HTMLAttributes<HTMLDivElement> {
  group: TableGroup;
}

/**
 * The header band above a group's first row. Render it inside `<Table.Body>`'s render-prop,
 * immediately before the row's `<Table.Row>`, for the group `table.groupStartingAt(row)` returns.
 *
 * Owns the geometry like `<Table.Expansion>`: exactly `groupHeaderHeight` tall, with the cell pinned
 * to the viewport so the label stays put under horizontal scrolling. Cosmetics and other DOM props
 * go to the cell.
 */
export const TableGroupHeader: FC<TableGroupHeaderProps> = observer(({ group, style, ...rest }) => {
  const table = useTableContext();
  useScrollportGuard("GroupHeader");
  return (
    <div
      role="row"
      aria-rowindex={table.ariaRowIndex(group.start, true)}
      data-group-header=""
      style={{ gridColumn: "1 / -1", height: `${table.groupHeaderHeight}px`, minWidth: 0 }}
    >
      <div
        {...rest}
        role="cell"
        aria-colspan={table.visualColumns.length}
        data-group-header=""
        style={{
          position: "sticky",
          left: 0,
          width: "var(--table-scroll-width)",
          height: "100%",
          ...style,
        }}
      />
    </div>
  );
});

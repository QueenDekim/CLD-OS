import { Fragment, useEffect, useRef, useState } from 'react';
import type { Key, ReactNode, RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { VirtualItem } from '@tanstack/react-virtual';
import { Frame } from './design';

type Rows<T> = { rows: T[]; rowKey: (row: T) => Key; label: string };

export function useVirtualRows<T>(scroll: RefObject<HTMLDivElement>, rows: T[], rowKey: (row: T) => Key,
  rowHeight: number, columnWidth?: number, scrollMargin = 0) {
  const [columns, setColumns] = useState(1);
  useEffect(() => {
    const element = scroll.current;
    if (!element || !columnWidth) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setColumns(previous => width ? Math.max(1, Math.floor(width / columnWidth)) : previous);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [columnWidth, scroll]);

  const count = columnWidth ? columns : 1;
  const list = useVirtualizer({
    count: Math.ceil(rows.length / count),
    getScrollElement: () => scroll.current,
    getItemKey: index => rowKey(rows[index * count]),
    estimateSize: () => rowHeight,
    overscan: 4,
    scrollMargin,
    scrollPaddingStart: scrollMargin,
  });
  return { list, columns: count };
}

export function VirtualRows<T>({ rows, rowKey, columns, items, size, offset = 0, render }: {
  rows: T[]; rowKey: (row: T) => Key; columns: number; items: VirtualItem[]; size: number;
  offset?: number; render: (row: T) => ReactNode;
}) {
  if (!rows.length) return null;
  return <div className="virtual-volume" style={{ height: size }}>
    {items.map(item => <div key={item.key} className="virtual-system-row"
      style={{ transform: 'translateY(' + (item.start - offset) + 'px)', height: item.size, gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))' }}>
      {rows.slice(item.index * columns, (item.index + 1) * columns)
        .map(row => <Fragment key={rowKey(row)}>{render(row)}</Fragment>)}
    </div>)}
  </div>;
}

export function VirtualSystemList<T>({ rows, rowKey, label, className, rowHeight, columnWidth, render, empty }: Rows<T> & {
  className: string; rowHeight: number; columnWidth?: number; render: (row: T) => ReactNode; empty?: string;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const { list, columns } = useVirtualRows(scroll, rows, rowKey, rowHeight, columnWidth);
  return <Frame className={'inset scroll fill ' + className} aria-label={label} ref={scroll}>
    <VirtualRows rows={rows} rowKey={rowKey} columns={columns} items={list.getVirtualItems()} size={list.getTotalSize()} render={render}/>
    {!rows.length && empty && <p className="empty">{empty}</p>}
  </Frame>;
}

export function VirtualSystemTable<T>({ rows, rowKey, label, headers, columns, render, selected }: Rows<T> & {
  headers: string[]; columns?: string[]; render: (row: T) => ReactNode; selected?: (row: T) => boolean;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const rowHeight = 30;
  const table = useVirtualizer({ count: rows.length, getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight, getItemKey: index => rowKey(rows[index]), overscan: 5 });
  const visible = table.getVirtualItems();
  const before = visible[0]?.start ?? 0;
  const after = table.getTotalSize() - (visible.at(-1)?.end ?? 0);
  return <Frame className="inset scroll fill system-table-wrap" ref={scroll}>
    <table className="system-table" aria-label={label} aria-rowcount={rows.length + 1}>
      {columns && <colgroup>{columns.map((width, index) => <col key={index} style={{ width }}/>)}</colgroup>}
      <thead><tr aria-rowindex={1}>{headers.map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
      <tbody>
        {before > 0 && <tr aria-hidden="true"><td className="virtual-table-spacer" colSpan={headers.length} style={{ height: before }}/></tr>}
        {visible.map(item => {
          const row = rows[item.index];
          return <tr key={item.key} style={{ height: item.size }} aria-rowindex={item.index + 2} data-selected={selected?.(row)}>
            {render(row)}
          </tr>;
        })}
        {after > 0 && <tr aria-hidden="true"><td className="virtual-table-spacer" colSpan={headers.length} style={{ height: after }}/></tr>}
      </tbody>
    </table>
  </Frame>;
}

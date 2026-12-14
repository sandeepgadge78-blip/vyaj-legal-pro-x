import { clearNode, el } from './dom-utils.js';

export function mountVirtualList<T>(params: {
  container: HTMLElement;
  items: T[];
  rowHeightPx: number;
  maxViewportPx?: number;
  renderItem: (item: T, index: number) => HTMLElement;
}): () => void {
  const { container, items, rowHeightPx, maxViewportPx = 680, renderItem } = params;
  clearNode(container);

  // For small lists (< 25), render directly without scroll container overhead
  if (items.length <= 25) {
    for (let i = 0; i < items.length; i++) {
      container.appendChild(renderItem(items[i]!, i));
    }
    return () => {};
  }

  const scroller = el('div', {
    style: `max-height:${maxViewportPx}px;overflow-y:auto;position:relative;`,
  });
  const spacer = el('div', { style: `height:${items.length * rowHeightPx}px;position:relative;` });
  const content = el('div', { style: 'position:absolute;left:0;right:0;top:0;' });
  spacer.appendChild(content);
  scroller.appendChild(spacer);
  container.appendChild(scroller);

  const renderWindow = (): void => {
    const scrollTop = scroller.scrollTop;
    const startIdx = Math.max(0, Math.floor(scrollTop / rowHeightPx) - 3);
    const visibleCount = Math.ceil(maxViewportPx / rowHeightPx) + 6;
    const endIdx = Math.min(items.length, startIdx + visibleCount);
    content.style.transform = `translateY(${startIdx * rowHeightPx}px)`;
    clearNode(content);
    for (let i = startIdx; i < endIdx; i++) {
      content.appendChild(renderItem(items[i]!, i));
    }
  };

  scroller.addEventListener('scroll', renderWindow, { passive: true });
  renderWindow();
  return () => scroller.removeEventListener('scroll', renderWindow);
}

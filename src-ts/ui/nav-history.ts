export class RouteStack<T> {
  private items: T[];

  constructor(initial: T) {
    this.items = [initial];
  }

  current(): T {
    return this.items[this.items.length - 1]!;
  }

  depth(): number {
    return this.items.length;
  }

  canGoBack(): boolean {
    return this.items.length > 1;
  }

  push(route: T): void {
    this.items.push(route);
  }

  pop(): T {
    if (this.items.length > 1) {
      this.items.pop();
    }
    return this.current();
  }

  reset(root: T): void {
    this.items = [root];
  }
}

interface ModalBackEntry {
  id: string;
  closeFromPop: () => void;
}

const modalStack: ModalBackEntry[] = [];
let pendingProgrammaticModalPops = 0;

export function registerModalBack(id: string, closeFromPop: () => void): void {
  modalStack.push({ id, closeFromPop });
  if (typeof window !== 'undefined' && window.history && typeof window.history.pushState === 'function') {
    window.history.pushState({ vyajModalId: id }, '');
  }
}

export function unregisterModalBack(id: string, triggeredByPopstate: boolean): void {
  const idx = modalStack.findIndex((m) => m.id === id);
  if (idx >= 0) modalStack.splice(idx, 1);
  if (
    !triggeredByPopstate &&
    typeof window !== 'undefined' &&
    window.history &&
    (window.history.state as { vyajModalId?: string } | null)?.vyajModalId === id
  ) {
    pendingProgrammaticModalPops += 1;
    window.history.back();
  }
}

export function handleTopModalPop(): boolean {
  if (pendingProgrammaticModalPops > 0) {
    pendingProgrammaticModalPops -= 1;
    return true;
  }
  const top = modalStack.pop();
  if (!top) return false;
  top.closeFromPop();
  return true;
}

export function getOpenModalCount(): number {
  return modalStack.length;
}

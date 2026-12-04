import { getStore, type MatDialogRef, type Store } from './library';

interface LocalInterface {
  mutate(): void;
}

class LocalStore {
  private state = 0;
  mutate(x: number): void {
    this.state = x;
  }
}

class Example {
  private items: number[] = [];
  private selected = new Set<number>();
  constructor(private store: Store, private dialogRef: MatDialogRef) {}
  update(store: Store, localInterface: LocalInterface) {
    this.store.dispatch({});
    store.dispatch({});
    const alias = this.store;
    alias.dispatch({});
    const _store = getStore();
    _store.select('example').subscribe(() => {});
    this.store.select('example').subscribe(() => {});
    this.dialogRef.afterClosed().subscribe(() => {});
    document.querySelector('main')?.scrollIntoView();
    this.items.push(1);
    this.selected.add(1);
    localInterface.mutate();
    const localStore = new LocalStore();
    localStore.mutate(1);
    const items: number[] = [];
    items.push(1);
    const copy = (): number[] => [];
    copy().push(1);
  }
}
export {};

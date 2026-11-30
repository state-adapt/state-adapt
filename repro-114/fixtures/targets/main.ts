import { Store, OtherStore } from './library';
class App {
  constructor(
    private readonly _store: Store,
    private readonly extraStore: Store,
    private readonly otherStore: OtherStore,
  ) {}
  private readonly store = this._store;
  run() {
    this._store.dispatch('one');
    this.store.dispatch(2);
    this.extraStore.dispatch('three');
    this.otherStore.dispatch('four');
    this._store.select();
  }
}

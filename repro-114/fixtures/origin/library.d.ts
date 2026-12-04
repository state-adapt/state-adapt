export interface Subscription {
  unsubscribe(): void;
}
export interface Observable<T> {
  subscribe(fn: (x: T) => void): Subscription;
}
export interface Store {
  dispatch(x: unknown): void;
  select(x: string): Observable<string>;
}
export interface MatDialogRef {
  afterClosed(): Observable<string>;
}
export declare function getStore(): Store;

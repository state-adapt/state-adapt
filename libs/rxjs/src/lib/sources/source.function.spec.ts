import { Observable, Subject, combineLatest, isObservable, merge } from 'rxjs';
import { map, takeUntil, withLatestFrom } from 'rxjs/operators';
import { source } from './source.function';

describe('source', () => {
  it('should expect number payload', () => {
    const onClick = source<number>('CLICKO');
    let result = 0;
    onClick.subscribe(payload => (result = payload));
    onClick(4);
    expect(result).toBe(4);
    // @ts-expect-error Payload should be a number
    onClick('4');
  });

  it('should handle regular .next()', () => {
    const onClick = source<number>('CLICKO');
    let result = 0;
    onClick.subscribe(payload => (result = payload));
    onClick.next(4);
    expect(result).toBe(4);
  });

  it('should default to void', () => {
    const onClick = source('CLICKO');
    let result = 0;
    onClick.subscribe(() => (result = 4));
    onClick();
    expect(result).toBe(4);
    // @ts-expect-error Payload should be void
    onClick(4);
  });

  it('should allow RxJS operators', () => {
    const onClick = source<number>('CLICKO');
    let result = 0;
    onClick.pipe(map(n => n * 2)).subscribe(payload => (result = payload));
    onClick(4);
    expect(result).toBe(8);
  });

  it('should be recognized by RxJS as an observable and subject', () => {
    const onClick = source<number>('CLICKO');

    expect(isObservable(onClick)).toBe(true);
    expect(onClick instanceof Observable).toBe(true);
    expect(onClick instanceof Subject).toBe(true);
  });

  it('should work with RxJS combinators and operators', () => {
    const a$ = source<number>('a$');
    const b$ = source<number>('b$');
    const stop$ = source('stop$');

    const merged: number[] = [];
    merge(a$, b$).subscribe(v => merged.push(v));
    a$(1);
    b$(2);
    expect(merged).toEqual([1, 2]);

    const combined: [number, number][] = [];
    combineLatest([a$, b$]).subscribe(v => combined.push(v));
    a$(10);
    b$(20);
    expect(combined).toEqual([[10, 20]]);

    const taken: number[] = [];
    a$.pipe(takeUntil(stop$)).subscribe(v => taken.push(v));
    a$(3);
    stop$();
    a$(4);
    expect(taken).toEqual([3]);

    const withLatest: [number, number][] = [];
    a$.pipe(withLatestFrom(b$.asObservable())).subscribe(v => withLatest.push(v));
    b$(99);
    a$(5);
    expect(withLatest).toEqual([[5, 99]]);
  });

  it('should stop emitting after complete', () => {
    const a$ = source<number>('a$');
    const values: number[] = [];
    a$.subscribe(v => values.push(v));

    a$(1);
    a$.complete();
    a$(2);

    expect(values).toEqual([1]);
  });

  it('should preserve method identity and support spying on next', () => {
    const a$ = source<number>('a$');

    expect(a$.next).toBe(a$.next);

    const spy = jest.spyOn(a$, 'next');
    a$(4);
    expect(spy).toHaveBeenCalledWith(4);
    spy.mockRestore();
  });
});

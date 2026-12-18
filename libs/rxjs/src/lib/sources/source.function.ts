import { Subject } from 'rxjs';

const hasOwn = (obj: object, prop: PropertyKey) =>
  Object.prototype.hasOwnProperty.call(obj, prop);

/**
 *  `source` returns an object that extends an RxJS [Subject](https://rxjs.dev/guide/subject) with an extra `type: string` property, and is also callable directly.
 *  When using a `source`, you can provide a `type` argument, which will appear as the action type in Redux DevTools:
 *
 *  ![Action Type in Redux Devtools](https://state-adapt.github.io/assets/devtools-add$.png)
 *
 *  In the future we want to add a build step to add this annotation automatically. That is why source types are optional.
 *
 *  #### Example: Creating a source without a type
 *
 *  ```typescript
 *  import { source } from '@state-adapt/rxjs';
 *
 *  const add$ = source<number>();
 *
 *  add$.subscribe(console.log);
 *
 *  add$.next(1);
 *  // 1
 *
 *  add$(2)
 *  // 2
 *  ```
 *
 *  #### Example: Creating a source with a type
 *  ```typescript
 *  const add$ = source<number>('add$');
 *  ```
 *
 *  #### Example: Creating a source with onEvent naming convention
 *  ```typescript
 *  import { source } from '@state-adapt/rxjs';
 *
 *  const onAdd = source<number>();
 *
 *  onAdd.subscribe(console.log);
 *
 *  onAdd(1)
 *  // 1
 *  ```
 *
 *  > **Note (RxJS 6 & 7):** Call `.asObservable()` when passing a `source` as the last
 *  > argument to `withLatestFrom`, `combineLatestWith`, `zip`, `zipWith`, or variadic
 *  > `combineLatest`/`forkJoin` (e.g. `a$.pipe(withLatestFrom(b$.asObservable()))`).
 */
export function source<T>(type = '') {
  const subject = new Subject<T>();
  (subject as any).type = type;

  const onEvent = function (payload: T): void {
    subject.next(payload);
  };
  onEvent.prototype.name = type;

  const boundMethods = new Map<PropertyKey, { raw: unknown; bound: unknown }>();
  const getBound = (
    owner: object,
    prop: PropertyKey,
    value: (...args: unknown[]) => unknown,
  ) => {
    let cached = boundMethods.get(prop);
    if (!cached || cached.raw !== value) {
      cached = { raw: value, bound: value.bind(owner) };
      boundMethods.set(prop, cached);
    }
    return cached.bound;
  };

  return new Proxy(onEvent, {
    apply(_target, _thisArg, args: [T]) {
      subject.next(args[0]);
    },
    get(target, prop) {
      const owner = prop in subject ? subject : target;
      const value = Reflect.get(owner, prop, owner);
      return prop !== 'constructor' && typeof value === 'function' && !hasOwn(owner, prop)
        ? getBound(owner, prop, value)
        : value;
    },
    set(target, prop, value) {
      if (prop in subject) {
        boundMethods.delete(prop);
        return Reflect.set(subject, prop, value, subject);
      }
      return Reflect.set(target, prop, value, target);
    },
    has(target, prop) {
      return prop in subject || prop in target;
    },
    getPrototypeOf() {
      return Object.getPrototypeOf(subject);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (hasOwn(target, prop)) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
      }
      const desc = Reflect.getOwnPropertyDescriptor(subject, prop);
      return desc && desc.configurable ? desc : undefined;
    },
    defineProperty(target, prop, descriptor) {
      if (hasOwn(target, prop) || !descriptor.configurable) {
        return Reflect.defineProperty(target, prop, descriptor);
      }
      boundMethods.delete(prop);
      return Reflect.defineProperty(subject, prop, descriptor);
    },
    deleteProperty(target, prop) {
      if (hasOwn(target, prop)) {
        return Reflect.deleteProperty(target, prop);
      }
      boundMethods.delete(prop);
      return Reflect.deleteProperty(subject, prop);
    },
  }) as unknown as SourceFn<T>;
}

export type SourceFn<T> = (unknown extends T ? () => void : (payload: T) => void) &
  Subject<T>;

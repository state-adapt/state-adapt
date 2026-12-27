# Effects (Sinks)

Data flows through a reactive application in one direction:

```text
Events (Sources)  →  State  →  Derived State  →  Effects (Sinks)
```

**Effects** are where data flow ends. They are the boundary where state leaves your application and affects something outside it: the DOM, `localStorage`, the URL, `document.title`, or Redux DevTools.

Modern frameworks already handle most DOM effects declaratively, and StateAdapt handles state and derived state declaratively.

Other effects are where imperative code usually sneaks back in, because most browser and library APIs are exposed as imperative function calls.

## Declarative Code vs. Declarative Syntax

Putting something in HTML or JSX does not make it declarative.

As covered in [The Imperative Trap](./imperative-trap), the difference between imperative and declarative code is **_structural_**. Declarative programming is when every declaration is complete from the start, rather than modified later by step-by-step commands from elsewhere.

HTML works for DOM nodes because a template element _is_ the single canonical description of that node. Even though the browser renders it through layers of internal imperative code, your template is the one place you look to understand everything that node does.

HTML does _not_ automatically make non-DOM effects declarative. In an older article ([Wrapping Imperative APIs in Angular](https://dev.to/playfulprogramming-angular/wrapping-imperative-apis-in-angular-550b)), I showed examples that wrapped `localStorage` and router redirects in template tags like `<app-local-storage>` and `<app-navigate>`. That was a mistake. It confused declarative **_syntax_** for declarative **_structure_**:

```html
<!-- ❌ Declarative syntax, imperative structure -->
<app-local-storage key="theme" [value]="theme()" />
<app-navigate [url]="redirectUrl()" />
```

Nothing stops a hundred different components from rendering `<app-local-storage key="theme">` and silently overwriting the same key. Nothing stops five components from rendering `<app-navigate>` and fighting over the URL. Those tags don't create a single source of truth—they just disguise imperative commands inside markup.

Conversely, effects can be described declaratively in plain JavaScript syntax. Calling `React.createElement` or hyperscript (`div(...)`) describes the exact same DOM elements as JSX, using ordinary function calls without a single angle bracket. What determines whether an effect is declarative isn't its syntax—it's whether there is one canonical definition you can jump to that authoritatively owns everything about that effect (see [Functional Languages Are Heavily Imperative](https://dev.to/playfulprogramming/functional-languages-are-heavily-imperative-4c1) for more on structure vs. syntax and purity).

::: tip KEY CONCEPT
_**Declarative effects don't require HTML syntax—they require one canonical owner for every effect.**_
:::

## You can only declare what you own.

Not every side effect can be a declarative sink.

For example, sending an HTTP `POST`, `PUT`, or `DELETE` request changes data on a server, so developers often wonder how to make those mutations declarative in frontend code.

But you don't get to, because you don't own server state in client code. Declaring what changes in a database is the job of server code. Client code is fundamentally missing every other source that can change that database—other clients, background jobs, other services—so it can at most hold a partial declaration, which cannot give you the single-source-of-truth benefits of declarative code.

What client code _does_ own is the request's local lifecycle—loading state, submitting state, and error state—along with how client state reacts to the response, which is an event source.

Only declare sinks for things your client code actually owns: DOM elements, `localStorage` keys, URL segments, `document.title`, and similar browser targets.

## DOM Sinks

For anything visual or attached to the DOM, the template _is_ the canonical owner.

Prefer built-in declarative bindings first—native attributes, class bindings, template-driven form bindings, or a UI library's own reactive props (like `[opened]` on a drawer).

When an API only exposes imperative methods—like `dialog.open()`, `snackBar.open()`, `window.scrollTo()`, or imperative form commands (`setErrors()`, `disable()`, `reset()`—see [Isn't Angular Reactive Forms Basically Just jQuery?](https://dev.to/playfulprogramming-angular/isn-t-angular-reactive-forms-basically-just-jquery-22ol))—wrap it in a thin, domain-agnostic component or directive:

::: code-group

```angular-ts [Angular]
@Component({
  selector: 'app-profile',
  template: `
    <button (click)="open.set(true)">Delete Account</button>

    <ui-dialog [open]="open()" (closed)="open.set(false)">
      <ng-template>
        <h2>Delete account?</h2>
        <button (click)="delete$.next()">Confirm</button>
      </ng-template>
    </ui-dialog>
  `,
})
export class ProfileComponent {
  open = signal(false);
  delete$ = source<void>();
}
```

```tsx [React]
export function Profile() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button onClick={() => setOpen(true)}>Delete Account</button>

      <Dialog open={open} onClose={() => setOpen(false)}>
        <h2>Delete account?</h2>
        <button onClick={() => onDelete()}>Confirm</button>
      </Dialog>
    </>
  );
}
```

```svelte [Svelte]
<script>
  let open = $state(false);
</script>

<button onclick={() => (open = true)}>Delete Account</button>

<Dialog {open} onclose={() => (open = false)}>
  <h2>Delete account?</h2>
  <button onclick={() => delete$.next()}>Confirm</button>
</Dialog>
```

```tsx [Solid]
export function Profile() {
  const [open, setOpen] = createSignal(false);

  return (
    <>
      <button onClick={() => setOpen(true)}>Delete Account</button>

      <Dialog open={open()} onClose={() => setOpen(false)}>
        <h2>Delete account?</h2>
        <button onClick={() => delete$.next()}>Confirm</button>
      </Dialog>
    </>
  );
}
```

```vue [Vue]
<script setup>
import { ref } from 'vue';

const open = ref(false);
</script>

<template>
  <button @click="open = true">Delete Account</button>

  <Dialog :open="open" @close="open = false">
    <h2>Delete account?</h2>
    <button @click="delete$.next()">Confirm</button>
  </Dialog>
</template>
```

:::

Declarative code is allowed to wrap internal imperative code, as long as the wrapper only controls what it owns. Keeping that imperative glue inside a small, generic wrapper keeps your application code completely declarative.

:::: details Example: Wrapping an Imperative Dialog API

A generic wrapper translates a declarative `open` input into the underlying imperative `.open()` / `.close()` calls and cleans up on destroy:

::: code-group

```angular-ts [Angular]
@Component({
  selector: 'ui-dialog',
  template: '',
})
export class DialogComponent {
  private dialog = inject(MatDialog);
  private template = contentChild(TemplateRef);
  private ref: MatDialogRef<unknown> | null = null;

  open = input(false);
  closed = output<void>();

  constructor() {
    effect(() => {
      const shouldOpen = this.open();
      untracked(() => (shouldOpen ? this.show() : this.hide()));
    });
    inject(DestroyRef).onDestroy(() => this.hide());
  }

  private show() {
    const template = this.template();
    if (this.ref || !template) return;
    const ref = this.dialog.open(template);
    this.ref = ref;
    ref.afterClosed().subscribe(() => {
      if (this.ref !== ref) return;
      this.ref = null;
      this.closed.emit();
    });
  }

  private hide() {
    const ref = this.ref;
    this.ref = null;
    ref?.close();
  }
}
```

```tsx [React]
export function Dialog({ open, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;

    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog ref={ref} onClose={onClose}>
      {children}
    </dialog>
  );
}
```

:::

::::

## Persisted State Sinks

Browser storage like `localStorage` and `sessionStorage` should be owned by the store that manages that state.

This is the same way StateAdapt treats Redux DevTools and the global store: you write stores as if they were local, but each store claims a path in the global store object and syncs behind the scenes.

::: info FUTURE API
StateAdapt will soon have a dedicated API to directly support sinks like `localStorage` and `sessionStorage`.
:::

Until the new sinks API is released, you can persist a StateAdapt store by reading the initial value with a factory function and syncing state changes inside the same store definition using the built-in `noop` reaction. Every StateAdapt adapter includes `noop`, which lets a store subscribe to a side-effect stream on `store.state$` without modifying state or looping:

::: code-group

```ts [Angular]
import { Injectable } from '@angular/core';
import { adapt } from '@state-adapt/angular';
import { tap } from 'rxjs';

const THEME_KEY = 'theme';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  theme = adapt(() => localStorage.getItem(THEME_KEY) ?? 'dark', {
    path: THEME_KEY,
    sources: store => ({
      noop: store.state$.pipe(
        tap(theme => localStorage.setItem(THEME_KEY, theme)),
      ),
    }),
  });

  // Keep the root store active even when no template is reading it
  private activeSub = this.theme.state$.subscribe();
}
```

```tsx [React]
import { useAdapt } from '@state-adapt/react';
import { tap } from 'rxjs';

const THEME_KEY = 'theme';

export function ThemeToggle() {
  const [theme, setTheme] = useAdapt(
    () => localStorage.getItem(THEME_KEY) ?? 'dark',
    {
      path: THEME_KEY,
      sources: store => ({
        noop: store.state$.pipe(
          tap(value => localStorage.setItem(THEME_KEY, value)),
        ),
      }),
    },
  );

  return (
    <button onClick={() => setTheme(theme.state === 'dark' ? 'light' : 'dark')}>
      Theme: {theme.state}
    </button>
  );
}
```

```ts [Solid / Svelte]
import { adapt } from '../store'; // Your configured StateAdapt instance
import { tap } from 'rxjs';

const THEME_KEY = 'theme';

export const themeStore = adapt(
  () => localStorage.getItem(THEME_KEY) ?? 'dark',
  {
    path: THEME_KEY,
    sources: store => ({
      noop: store.state$.pipe(
        tap(theme => localStorage.setItem(THEME_KEY, theme)),
      ),
    }),
  },
);
```

:::

Now one store owns both the in-memory `theme` state and `localStorage['theme']`. There is only one place to look for how that key is read, updated, or cleared, and no other component can collide with it.

## Routing Sinks

The URL is a shared browser sink with an extra complication: the user controls it directly. Users can type a URL into the address bar, click an external link, refresh the page, or press Back.

Because of that, routing splits cleanly into two kinds of changes, each with its own canonical owner.

### User-Initiated Navigation

As noted at the end of [Imperative Conditioning](./imperative-conditioning#the-last-fundamental-limitation), modern frameworks already require a single imperative trigger from the template before entering reactive flow, and links are the web's built-in version of that boundary. When a user clicks a link (or triggers a link-backed control like a dynamic search link or paginator), the template declares the next URL directly as a reactive expression, and the user is directly triggering that transition—it isn't an asynchronous effect firing out of nowhere, so it's not as confusing as most imperative code.

### Automatic Redirects

Automatic redirects are harder: after a form saves, a checkout completes, or a session expires, the app needs to move to a new route without the user clicking a link.

Scattering `router.navigate(...)` across event handlers or effects breaks single ownership. Putting `<Navigate>` tags inside components also breaks single ownership—any component can claim the URL, and nothing shows the overall flow between routes.

The goal is to split ownership to where it belongs. With Angular Router, each URL segment is already defined in a route config—that config owns what the segment can be, and with redirects it declares how it can change. Since we already have to maintain that description, we should complete it and make it canonical. Instead of letting a route component command an imperative redirect, the component declares only what it owns: its own state or lifecycle events, like a form succeeding or a workflow being canceled. The route config owns its reaction to those events. If you want to know why a URL segment has its current value, you don't have to search the whole codebase for every reference to the `router.navigate` method. There is only one place to look, and it directly references everything that can affect it spontaneously.

You can achieve this ownership split with a small generic helper (`transitions`) read by a directive on `<router-outlet libRouteTransitions />`:

```ts
export const routes: Routes = [
  {
    // Componentless parent: applies while any child route is active
    path: '',
    data: transitions(
      () => inject(AuthService).loggedOut$.pipe(map(() => '/')),
    ),
    children: [
      {
        path: 'checkout',
        component: CheckoutComponent,
        canActivate: [redirectUnless(() => inject(AuthService).signedIn$, '/login')],
        data: transitions<CheckoutComponent>(
          // Reacts to the routed component's own lifecycle event
          ({ component }) =>
            component.completedOrder$.pipe(map(order => ['/orders', order.id])),
          // Reacts to shared app state
          () =>
            inject(CartService).cart.count$.pipe(
              filter(count => count === 0),
              map(() => '/'),
            ),
        ),
      },
      { path: 'orders/:id', component: OrderComponent },
    ],
  },
];
```

Notice what moved: `CheckoutComponent` no longer decides where the app goes next. It only exposes its own lifecycle (`completedOrder$`), while the route config owns the transition from `/checkout` to `/orders/:id`, right next to the routes themselves.

## Wrapping Other Imperative APIs

No guide can predict every browser API or third-party SDK your app will need to integrate. When you run into a new imperative API, ask two questions:

1. **Do I own the target?** If not—like a server database behind a `POST` request—don't try to declare it as a sink. Treat the response as an event source and only declare the client state you own (loading, errors, results).
2. **What is the one canonical owner?**
   - **DOM elements and UI overlays** → the template.
   - **Persisted client state (`localStorage`, `sessionStorage`, IndexedDB)** → the store that owns that state.
   - **The URL** → links for user intent, and the route config for guards and automatic transitions.
   - **Pre-existing partial ownership** → if a framework or API already requires you to describe part of a behavior somewhere (like a route config describing URL segments), extend that place to make the description complete and canonical instead of scattering overrides elsewhere.

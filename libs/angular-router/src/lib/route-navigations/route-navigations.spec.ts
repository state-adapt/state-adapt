import { Component, inject, Injectable } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet, Routes } from '@angular/router';
import { BehaviorSubject, defer, NEVER, of, Subject } from 'rxjs';
import { filter, finalize, map } from 'rxjs/operators';
import { navigations, RouteNavigationsDirective } from '.';

@Component({
  selector: 'sa-test-shell',
  imports: [RouterOutlet, RouteNavigationsDirective],
  template: '<router-outlet saRouteNavigations />',
})
class TestShellComponent {}

@Component({
  selector: 'sa-test-home',
  template: '<p>home</p>',
})
class HomeComponent {}

@Component({
  selector: 'sa-test-order',
  template: '<p>order</p>',
})
class OrderComponent {}

@Component({
  selector: 'sa-test-checkout',
  template: `
    <p>checkout</p>
    <button type="button" (click)="completedOrder$.next(42)">Complete</button>
  `,
})
class CheckoutComponent {
  readonly completedOrder$ = new Subject<number>();
}

@Component({
  selector: 'sa-test-item',
  template: '<p>item</p>',
})
class ItemComponent {}

@Component({
  selector: 'sa-test-layout',
  imports: [RouterOutlet, RouteNavigationsDirective],
  template: '<div class="layout"><router-outlet saRouteNavigations /></div>',
})
class NestedLayoutComponent {}

describe('RouteNavigationsDirective & navigations()', () => {
  const setup = async (routes: Routes, initialUrl = '/') => {
    TestBed.configureTestingModule({
      providers: [provideRouter(routes)],
    });

    const router = TestBed.inject(Router);
    const fixture = TestBed.createComponent(TestShellComponent);
    fixture.detectChanges();

    await router.navigateByUrl(initialUrl);
    fixture.detectChanges();

    return { router, fixture };
  };

  const flushNavigation = async (fixture: { detectChanges: () => void }) => {
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    fixture.detectChanges();
  };

  it('navigates when a routed component emits a navigation event', async () => {
    const { router, fixture } = await setup(
      [
        { path: '', component: HomeComponent },
        {
          path: 'checkout',
          component: CheckoutComponent,
          data: navigations<CheckoutComponent>(({ component }) =>
            component.completedOrder$.pipe(map(id => ['/orders', id])),
          ),
        },
        { path: 'orders/:id', component: OrderComponent },
      ],
      '/checkout',
    );

    expect(router.url).toBe('/checkout');

    const button: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('button');
    button?.click();
    await flushNavigation(fixture);

    expect(router.url).toBe('/orders/42');
    expect(fixture.nativeElement.textContent).toContain('order');
  });

  it('supports multiple navigations and inject() inside navigation factories', async () => {
    @Injectable({ providedIn: 'root' })
    class SessionService {
      readonly expired$ = new Subject<void>();
      readonly cartEmpty$ = new Subject<void>();
    }

    const { router, fixture } = await setup(
      [
        { path: '', component: HomeComponent },
        { path: 'login', component: OrderComponent },
        {
          path: 'checkout',
          component: CheckoutComponent,
          data: navigations(
            () => inject(SessionService).expired$.pipe(map(() => '/login')),
            () => inject(SessionService).cartEmpty$.pipe(map(() => '/')),
          ),
        },
      ],
      '/checkout',
    );

    const session = TestBed.inject(SessionService);
    session.expired$.next();
    await flushNavigation(fixture);
    expect(router.url).toBe('/login');

    await router.navigateByUrl('/checkout');
    fixture.detectChanges();

    session.cartEmpty$.next();
    await flushNavigation(fixture);
    expect(router.url).toBe('/');
  });

  it('supports relative commands, UrlTree, NavigationExtras, and query param merging', async () => {
    @Injectable({ providedIn: 'root' })
    class TargetTriggers {
      readonly relative$ = new Subject<void>();
      readonly urlTree$ = new Subject<void>();
      readonly extras$ = new Subject<void>();
      readonly cleanQuery$ = new Subject<void>();
    }

    const { router, fixture } = await setup(
      [
        {
          path: 'section',
          children: [
            {
              path: 'start',
              component: HomeComponent,
              data: navigations(
                () => inject(TargetTriggers).relative$.pipe(map(() => ['../sibling'])),
                () => {
                  const r = inject(Router);
                  return inject(TargetTriggers).urlTree$.pipe(
                    map(() =>
                      r.createUrlTree(['/orders', 7], { queryParams: { ref: 'promo' } }),
                    ),
                  );
                },
                () =>
                  inject(TargetTriggers).extras$.pipe(
                    map(() => ({
                      commands: ['/orders', 9],
                      extras: { queryParams: { tab: 'items' }, fragment: 'top' },
                    })),
                  ),
                () =>
                  inject(TargetTriggers).cleanQuery$.pipe(
                    map(() => ({
                      commands: [],
                      extras: {
                        queryParams: { secret: null, clean: 'yes' },
                        queryParamsHandling: 'merge' as const,
                      },
                    })),
                  ),
              ),
            },
            { path: 'sibling', component: OrderComponent },
          ],
        },
        { path: 'orders/:id', component: OrderComponent },
      ],
      '/section/start?keep=1&secret=abc',
    );

    const triggers = TestBed.inject(TargetTriggers);

    // Merging queryParams keeps existing params, removes null keys, adds new keys
    triggers.cleanQuery$.next();
    await flushNavigation(fixture);
    expect(router.url).toBe('/section/start?keep=1&clean=yes');

    // Relative commands resolve against the declaring route
    triggers.relative$.next();
    await flushNavigation(fixture);
    expect(router.url).toBe('/section/sibling');

    // UrlTree
    await router.navigateByUrl('/section/start');
    fixture.detectChanges();
    triggers.urlTree$.next();
    await flushNavigation(fixture);
    expect(router.url).toBe('/orders/7?ref=promo');

    // Commands with NavigationExtras
    await router.navigateByUrl('/section/start');
    fixture.detectChanges();
    triggers.extras$.next();
    await flushNavigation(fixture);
    expect(router.url).toBe('/orders/9?tab=items#top');
  });

  it('runs componentless parent navigations once for active children without duplicating', async () => {
    let parentSubscriptions = 0;

    @Injectable({ providedIn: 'root' })
    class AuthService {
      readonly loggedOut$ = new Subject<void>();
    }

    const { router, fixture } = await setup(
      [
        {
          path: '',
          data: navigations(() => {
            const auth = inject(AuthService);
            return defer(() => {
              parentSubscriptions++;
              return auth.loggedOut$.pipe(map(() => '/logged-out'));
            });
          }),
          children: [
            { path: 'dashboard', component: HomeComponent },
            { path: 'orders', component: OrderComponent },
          ],
        },
        { path: 'logged-out', component: CheckoutComponent },
      ],
      '/dashboard',
    );

    expect(parentSubscriptions).toBe(1);

    TestBed.inject(AuthService).loggedOut$.next();
    await flushNavigation(fixture);
    expect(router.url).toBe('/logged-out');
  });

  it('does not re-run a component-bearing parent route navigation in a nested outlet', async () => {
    let layoutSubscriptions = 0;

    const { router } = await setup(
      [
        {
          path: 'app',
          component: NestedLayoutComponent,
          data: navigations(() =>
            defer(() => {
              layoutSubscriptions++;
              return NEVER;
            }),
          ),
          children: [{ path: 'child', component: HomeComponent }],
        },
      ],
      '/app/child',
    );

    expect(router.url).toBe('/app/child');
    expect(layoutSubscriptions).toBe(1);
  });

  it('waits for activation navigation to settle before running synchronous navigations', async () => {
    const { router, fixture } = await setup(
      [
        { path: 'done', component: OrderComponent },
        {
          path: 'redirect-me',
          component: HomeComponent,
          data: navigations(() => of('/done')),
        },
      ],
      '/redirect-me',
    );

    await flushNavigation(fixture);
    expect(router.url).toBe('/done');
  });

  it('waits for activation to settle with reactive queryParamMap stripping', async () => {
    const { router, fixture } = await setup(
      [
        {
          path: 'callback',
          component: HomeComponent,
          data: navigations(({ route }) =>
            route.queryParamMap.pipe(
              filter(params => params.has('token')),
              map(() => ({
                commands: [],
                extras: {
                  queryParams: { token: null },
                  queryParamsHandling: 'merge' as const,
                },
              })),
            ),
          ),
        },
      ],
      '/callback?token=secret&step=2',
    );

    await flushNavigation(fixture);
    expect(router.url).toBe('/callback?step=2');
  });

  it('unsubscribes when leaving a route and when the host outlet is destroyed', async () => {
    const lifecycle: string[] = [];

    @Injectable({ providedIn: 'root' })
    class EventBus {
      readonly go$ = new Subject<string>();
    }

    const { router, fixture } = await setup(
      [
        { path: '', component: HomeComponent },
        {
          path: 'watched',
          component: CheckoutComponent,
          data: navigations(() => {
            const bus = inject(EventBus);
            return defer(() => {
              lifecycle.push('subscribed');
              return bus.go$.pipe(
                finalize(() => lifecycle.push('unsubscribed')),
              );
            });
          }),
        },
        { path: 'other', component: OrderComponent },
      ],
      '/watched',
    );

    expect(lifecycle).toEqual(['subscribed']);

    // Leaving the route unsubscribes
    await router.navigateByUrl('/other');
    fixture.detectChanges();
    expect(lifecycle).toEqual(['subscribed', 'unsubscribed']);

    // Emissions after deactivation do not navigate
    TestBed.inject(EventBus).go$.next('/');
    await flushNavigation(fixture);
    expect(router.url).toBe('/other');

    // Re-entering subscribes again, and destroying the host fixture unsubscribes
    await router.navigateByUrl('/watched');
    fixture.detectChanges();
    expect(lifecycle).toEqual(['subscribed', 'unsubscribed', 'subscribed']);

    fixture.destroy();
    expect(lifecycle).toEqual([
      'subscribed',
      'unsubscribed',
      'subscribed',
      'unsubscribed',
    ]);
  });

  it('keeps navigation subscriptions alive when a component is reused across param changes', async () => {
    let subscriptionCount = 0;
    const trigger$ = new BehaviorSubject<string | null>(null);

    const { router, fixture } = await setup(
      [
        { path: 'done', component: OrderComponent },
        {
          path: 'items/:id',
          component: ItemComponent,
          data: navigations(() =>
            defer(() => {
              subscriptionCount++;
              return trigger$.pipe(filter((url): url is string => url !== null));
            }),
          ),
        },
      ],
      '/items/1',
    );

    expect(subscriptionCount).toBe(1);

    await router.navigateByUrl('/items/2');
    fixture.detectChanges();
    expect(router.url).toBe('/items/2');
    expect(subscriptionCount).toBe(1);

    trigger$.next('/done');
    await flushNavigation(fixture);
    expect(router.url).toBe('/done');
  });

  it('does not run navigations on a router-outlet without the saRouteNavigations attribute', async () => {
    @Component({
      selector: 'sa-test-plain-shell',
      imports: [RouterOutlet, RouteNavigationsDirective],
      template: '<router-outlet />',
    })
    class PlainShellComponent {}

    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'done', component: OrderComponent },
          {
            path: 'start',
            component: HomeComponent,
            data: navigations(() => of('/done')),
          },
        ]),
      ],
    });

    const router = TestBed.inject(Router);
    const fixture = TestBed.createComponent(PlainShellComponent);
    fixture.detectChanges();

    await router.navigateByUrl('/start');
    await flushNavigation(fixture);

    expect(router.url).toBe('/start');
  });
});

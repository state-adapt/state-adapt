import {
  DestroyRef,
  Directive,
  EnvironmentInjector,
  inject,
  runInInjectionContext,
} from '@angular/core';
import {
  ActivatedRoute,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  Router,
  RouterOutlet,
} from '@angular/router';
import { EMPTY, Observable, defer, merge, of } from 'rxjs';
import { filter, map, switchMap, take } from 'rxjs/operators';
import { navigateTo } from './navigate-to.function';
import { NavigationTarget } from './navigation-target.type';
import { RouteNavigation } from './route-navigation.type';
import { ROUTE_NAVIGATIONS } from './route-navigations.const';

/**
 * Runs the `navigations(...)` declared by the routes this outlet renders. This is the only place
 * that turns navigation events into router calls; when several fire, the Router's own rule applies
 * (the latest navigation wins).
 *
 * Navigations are subscribed to once the navigation that activated the route has settled, and are
 * unsubscribed from when the route's component is deactivated.
 */
@Directive({ selector: 'router-outlet[saRouteNavigations]' })
export class RouteNavigationsDirective {
  private readonly _router = inject(Router);
  private readonly _outlet = inject(RouterOutlet, { self: true });
  private readonly _injector = inject(EnvironmentInjector);

  constructor() {
    const subscription = merge(
      this._outlet.activateEvents.pipe(map(() => true)),
      this._outlet.deactivateEvents.pipe(map(() => false)),
    )
      .pipe(
        switchMap(active =>
          active
            ? this._navigationSettled().pipe(switchMap(() => this._targets()))
            : EMPTY,
        ),
      )
      .subscribe(({ target, route }) => void navigateTo(this._router, target, route));

    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
  }

  /** Emits once no navigation is in flight, so a navigation never interrupts its own activation. */
  private _navigationSettled(): Observable<unknown> {
    return defer(() =>
      this._router.getCurrentNavigation()
        ? this._router.events.pipe(
            filter(
              event =>
                event instanceof NavigationEnd ||
                event instanceof NavigationCancel ||
                event instanceof NavigationError ||
                event instanceof NavigationSkipped,
            ),
            take(1),
          )
        : of(null),
    );
  }

  private _targets(): Observable<{ target: NavigationTarget; route: ActivatedRoute }> {
    if (!this._outlet.isActivated) return EMPTY;
    const component = this._outlet.component;
    const streams: Observable<{ target: NavigationTarget; route: ActivatedRoute }>[] = [];
    for (const route of this._ownRoutes()) {
      for (const navigation of declaredNavigations(route)) {
        streams.push(
          runInInjectionContext(this._injector, () =>
            navigation({ route, component }),
          ).pipe(map(target => ({ target, route }))),
        );
      }
    }
    return merge(...streams);
  }

  /** The rendered route preceded by its componentless ancestors (no other outlet runs those). */
  private _ownRoutes(): ActivatedRoute[] {
    const routes = [this._outlet.activatedRoute];
    for (let parent = routes[0].parent; parent && !parent.component; parent = parent.parent) {
      routes.unshift(parent);
    }
    return routes;
  }
}

/** Reads the route's own config (not `route.data`, which inherits from componentless parents). */
function declaredNavigations(route: ActivatedRoute): readonly RouteNavigation[] {
  return (
    (route.routeConfig?.data?.[ROUTE_NAVIGATIONS] as
      | readonly RouteNavigation[]
      | undefined) ?? []
  );
}

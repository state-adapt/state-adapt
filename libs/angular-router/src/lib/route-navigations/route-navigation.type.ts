import { ActivatedRoute } from '@angular/router';
import { Observable } from 'rxjs';
import { NavigationTarget } from './navigation-target.type';

/**
 * A function that returns an observable of navigation targets for an active route.
 * Whenever the observable emits, the router navigates to that target.
 *
 * Runs in an injection context so it can `inject()` services and event sources.
 */
export type RouteNavigation<C = unknown> = (context: {
  /** The activated route that declared the navigation. Relative targets resolve against it. */
  route: ActivatedRoute;
  /** The component rendered for the route (for a componentless route: for its active child). */
  component: C;
}) => Observable<NavigationTarget>;

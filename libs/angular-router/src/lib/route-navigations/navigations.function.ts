import { Data } from '@angular/router';
import { RouteNavigation } from './route-navigation.type';
import { ROUTE_NAVIGATIONS } from './route-navigations.const';

/**
 * Declares, in the route config, every reactive navigation out of a route:
 *
 * ```ts
 * {
 *   path: 'editor',
 *   component: EditorComponent,
 *   data: navigations<EditorComponent>(
 *     ({ component }) => component.saved$.pipe(map(doc => ['/docs', doc.id])),
 *     () => inject(Session).expired$.pipe(map(() => '/')),
 *   ),
 * }
 * ```
 *
 * Put navigations that apply everywhere on a componentless parent route. They run while an
 * outlet with `saRouteNavigations` renders the route (`<router-outlet saRouteNavigations />`).
 */
export function navigations<C = unknown>(
  ...routeNavigations: RouteNavigation<C>[]
): Data {
  return { [ROUTE_NAVIGATIONS]: routeNavigations };
}

import { NavigationExtras, UrlTree } from '@angular/router';

/**
 * Where a navigation goes: a URL string, a `UrlTree`, a commands array (what `routerLink` takes),
 * or commands with `NavigationExtras`. Relative commands resolve against the route that declared
 * the target.
 */
export type NavigationTarget =
  | string
  | UrlTree
  | readonly unknown[]
  | { commands: readonly unknown[]; extras?: NavigationExtras };

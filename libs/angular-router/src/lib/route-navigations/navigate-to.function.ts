import { ActivatedRoute, Router, UrlTree } from '@angular/router';
import { NavigationTarget } from './navigation-target.type';

/** The single place this library hands a target to the Router. */
export function navigateTo(
  router: Router,
  target: NavigationTarget,
  relativeTo?: ActivatedRoute | null,
): Promise<boolean> {
  if (typeof target === 'string' || target instanceof UrlTree) {
    return router.navigateByUrl(target);
  }
  const { commands, extras } = isCommands(target)
    ? { commands: target, extras: {} }
    : target;
  return router.navigate([...commands], { relativeTo, ...extras });
}

function isCommands(target: object): target is readonly unknown[] {
  return Array.isArray(target);
}
